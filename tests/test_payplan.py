"""Next year's paychecks under the two ways of reaching the 401(k) limit, on made-up jobs."""

import json
from datetime import date, timedelta
from pathlib import Path

import pandas as pd
import pytest

from household import payplan, records, taxdata, withholding
from household.payplan import Job, Lot
from test_nudges import params
from test_projection import stubs_through, vest_stub

YEAR, LAW = 2027, 2026
DATES = tuple((date(2027, 1, 8) + timedelta(days=14 * n)).isoformat() for n in range(26))


def terms(person="alex", employer="Acme Widgets", **fields):
    """The ledger's jobs table with one job's record: what no stub says of it."""
    record = records.RECORDS["job_terms"]
    edit = {"person": person, "employer": employer, **fields}
    return pd.DataFrame([records.row(record, edit, "2026-12-01T00:00:00+00:00")], columns=list(record.columns))


def job(**more):
    base = dict(
        person="alex",
        employer="Acme Widgets",
        gross=4_000.0,
        taxable=3_800.0,
        imputed=0.0,
        other=300.0,
        fica_wages=3_800.0,
        pay_dates=DATES,
        limit=14_300.0,
        match_rate=0.5,
        max_share=0.75,  # this plan's own limit; with none set a paycheck can all be deferred (the test below)
    )
    return Job(**(base | more))


def test_with_no_limit_of_the_plans_a_paycheck_defers_all_it_can_spare():
    # all of a paycheck but its benefits and the payroll taxes that must still be paid from it
    whole = job(max_share=payplan.MAX_SHARE)
    assert payplan.MAX_SHARE == 1.0
    assert payplan.most(whole, "paycheck", 4_000.0) == round(4_000 - 300 - payplan.FICA_MOST * 3_800, 2)
    # extra withholding asked for on the W-4 comes out of it too
    assert payplan.most(payplan.replace(whole, step4c=100.0), "paycheck", 4_000.0) == round(
        3_700 - 100 - payplan.FICA_MOST * 3_800, 2
    )
    # a bonus carries no benefits: all of it but the payroll taxes
    assert payplan.most(whole, "bonus", 10_000.0) == round(10_000 * (1 - payplan.FICA_MOST), 2)
    # the plan's own share still holds when it is the smaller, and nothing is deferred from a paycheck with none to spare
    assert payplan.most(job(), "paycheck", 4_000.0) == 3_000
    assert payplan.most(payplan.replace(whole, other=5_000.0), "paycheck", 4_000.0) == 0
    front = payplan.deferrals(whole, "front")
    assert [d for *_, d in front[:5]] == [3_375.1, 3_375.1, 3_375.1, 3_375.1, 799.6]  # the limit in five paychecks
    assert round(sum(d for *_, d in front), 2) == 14_300


def test_front_loading_defers_all_the_plan_allows_until_the_limit_and_level_spreads_it():
    front = payplan.deferrals(job(), "front")
    assert [d for *_, d in front[:6]] == [3_000, 3_000, 3_000, 3_000, 2_300, 0]  # 75% of a paycheck, then the rest
    level = payplan.deferrals(job(), "level")
    assert {d for *_, d in level} == {550.0}  # a twenty-sixth each
    odd = payplan.deferrals(job(limit=10_000.0), "level")  # to the cent, when it won't divide
    assert sum(d for *_, d in odd) == pytest.approx(10_000, abs=0.005)
    # a plan that lets less be deferred takes longer, and level is cut short where its part is over the cap
    slow = payplan.deferrals(job(max_share=0.1), "front")
    assert [d for *_, d in slow] == [400.0] * 26  # never reaches the limit
    assert sum(d for *_, d in payplan.deferrals(job(max_share=0.1), "level")) == 10_400


def test_a_bonus_takes_its_own_share_in_the_level_plan_and_all_it_can_in_the_front_loaded_one():
    with_bonus = job(bonus=("2027-03-15", 5_200.0), bonus_deferral=0.5)
    level = payplan.deferrals(with_bonus, "level")
    bonus = [e for e in level if e[1] == "bonus"]
    assert bonus == [("2027-03-15", "bonus", 5_200.0, 2_600.0)]
    assert {d for _, kind, _, d in level if kind == "paycheck"} == {450.0}  # the 11,700 left, over 26
    front = payplan.deferrals(with_bonus, "front")
    assert sum(d for *_, d in front) == 14_300 and front[5][1:] == ("bonus", 5_200.0, 0.0)  # reached before it comes


def test_a_match_capped_by_pay_is_lost_to_front_loading_unless_the_plan_trues_up():
    capped = job(match_rate=1.0, match_up_to=0.05)
    rows, _ = payplan.paychecks(capped, "front", YEAR, LAW)
    assert payplan.match_for_year(capped, rows) == (1_000.0, 0.0, 4_200.0)  # 200 a paycheck for five, 5,200 in all
    assert payplan.match_for_year(job(match_rate=1.0, match_up_to=0.05, true_up=True), rows) == (1_000.0, 4_200.0, 0.0)
    level, _ = payplan.paychecks(capped, "level", YEAR, LAW)
    assert payplan.match_for_year(capped, level) == (5_200.0, 0.0, 0.0)
    # a match on every dollar deferred comes to the same either way, only sooner
    plain, _ = payplan.paychecks(job(), "front", YEAR, LAW)
    assert payplan.match_for_year(job(), plain) == (7_150.0, 0.0, 0.0)
    assert sum(r["match"] for r in plain[:5]) == 7_150


def test_a_paychecks_net_is_its_gross_less_the_deferral_the_taxes_payroll_would_withhold_and_the_rest():
    front, _ = payplan.paychecks(job(step4c=10.0), "front", YEAR, LAW)
    first, later = front[0], front[6]
    federal = withholding.regular_withholding(3_800 - 3_000, 26, LAW, step4c=10.0)
    assert first["federal"] == federal and first["deferral"] == 3_000 and first["deferred_so_far"] == 3_000
    fica = round(3_800 * (0.062 + 0.0145), 2)
    assert first["fica"] == fica
    assert first["net"] == round(4_000 - 3_000 - federal - first["state"] - fica - 300, 2)
    assert later["deferral"] == 0 and later["net"] > first["net"] + 2_000  # the limit reached, the pay comes back
    level, _ = payplan.paychecks(job(step4c=10.0), "level", YEAR, LAW)
    assert max(r["net"] for r in level) - min(r["net"] for r in level) < 1  # flat
    # the year's taxes differ only by timing: the same pay, the same deferral
    assert sum(r["fica"] for r in front) == pytest.approx(sum(r["fica"] for r in level))
    assert sum(r["deferral"] for r in front) == pytest.approx(sum(r["deferral"] for r in level), abs=0.01)


def test_social_security_stops_at_the_wage_base_with_the_vests_counted_in_their_place():
    p = taxdata.params(LAW)
    big = job(gross=10_000.0, taxable=10_000.0, fica_wages=10_000.0, other=0.0, limit=0.0)
    rows, lots = payplan.paychecks(big, "level", YEAR, LAW)
    medicare = 260_000 * p["medicare_rate"] + 60_000 * p["addl_medicare_rate"]
    assert sum(r["fica"] for r in rows) == pytest.approx(p["ss_wage_base"] * p["ss_rate"] + medicare, abs=0.05)
    assert lots == []
    # a vest of 100 shares at 100 a share on Feb 1: its wages come before the later paychecks'
    vesting = payplan.replace(big, vests=(("2027-02-01", 100.0), ("2028-02-01", 100.0)), supplemental_rate=0.22)
    with_vest, lots = payplan.paychecks(vesting, "level", YEAR, LAW, price=100.0)
    assert sum(r["fica"] for r in with_vest) < sum(r["fica"] for r in rows)  # the base is reached a paycheck sooner
    assert len(lots) == 1 and lots[0].acquired == "2027-02-01"  # next year's vest only
    kept = 100 * (1 - 0.22 - (p["ss_rate"] + p["medicare_rate"]))  # no state settings: no state tax
    assert lots[0].shares == pytest.approx(kept, abs=0.001) and lots[0].basis == 100.0


def test_shares_are_sold_dearest_first_and_a_loss_is_disallowed_for_shares_acquired_within_thirty_days():
    lots = [Lot("2026-05-01", 10, 120.0), Lot("2026-08-01", 10, 80.0)]
    assert payplan.sell(lots, "2027-01-15", 500, 100.0) == (5.0, -100.0, 0.0)  # five at a 20 loss each, no wash
    assert [x.shares for x in lots] == [5, 10]
    # with a vest ten days later, three of the five sold are replaced: their loss moves into the vest's basis
    lots = [Lot("2026-05-01", 10, 120.0), Lot("2027-01-25", 3, 100.0)]
    assert payplan.sell(lots, "2027-01-15", 500, 100.0) == (5.0, -100.0, 60.0)
    assert lots[1].basis == 120.0 and lots[1].replaced == 3  # 60 over its 3 shares
    # each share replaces once: the next sale finds none left to wash against
    assert payplan.sell(lots, "2027-01-20", 200, 100.0) == (2.0, -40.0, 0.0)
    # a share not vested yet can't be sold, and a gain is never washed
    lots = [Lot("2027-03-01", 10, 50.0), Lot("2026-01-01", 2, 90.0)]
    assert payplan.sell(lots, "2027-02-15", 1_000, 100.0) == (2.0, 20.0, 0.0)
    assert payplan.sell([], "2027-02-15", 1_000, 100.0) == (0.0, 0.0, 0.0)


def test_each_month_sets_the_paychecks_against_spending_and_sells_shares_for_what_is_short():
    rows = [{"date": "2027-01-08", "net": 1_000.0}, {"date": "2027-01-22", "net": 1_000.0}]
    rows += [{"date": "2027-02-05", "net": 4_000.0}, {"date": "2027-02-19", "net": 4_000.0}]
    held = [Lot("2026-05-01", 30, 120.0)]
    got = payplan.months(YEAR, "front", rows, [Lot("2027-02-01", 5, 100.0)], held, 100.0, 5_000.0)
    january, february, march = got[0], got[1], got[2]
    assert (january["net_pay"], january["from_shares"], january["shares_sold"]) == (2_000, 3_000, 30)
    assert (january["realized"], january["washed"]) == (-600.0, 100.0)  # five replaced by February's vest
    assert (january["cash"], january["shares_left"]) == (0, 0)
    assert (february["from_shares"], february["cash"], february["vest_shares"]) == (0, 3_000, 5)
    assert (february["shares_left"], february["value_left"]) == (5, 500)
    # March has no pay: February's surplus goes first, then the shares there are, and the rest is short
    assert (march["from_shares"], march["shares_left"], march["cash"]) == (500, 0, -1_500)
    # the lots handed in are left as they were, for the other scenario
    assert held[0].shares == 30
    assert payplan.months(YEAR, "level", rows, [], held, 100.0, 5_000.0, start_cash=3_000)[0]["from_shares"] == 0


def test_the_plan_sets_the_two_side_by_side_and_says_the_difference_as_dollars_and_months():
    pay, by_month, said = payplan.plan(YEAR, LAW, [job()], [Lot("2026-05-01", 200, 120.0)], 100.0, 4_500.0)
    assert set(pay["scenario"]) == {"front", "level"} and len(pay) == 52 and len(by_month) == 24
    of = {(r["scenario"], r["person"], r["key"]): r for r in said.to_dict("records")}
    assert of[("front", "alex", "limit_reached")]["value"] == "2027-03-05"  # the fifth paycheck
    assert of[("level", "alex", "limit_reached")]["value"] == DATES[-1]
    assert of[("front", "alex", "deferred")]["value"] == of[("level", "alex", "deferred")]["value"] == 14_300
    assert of[("front", "alex", "match")]["value"] == of[("level", "alex", "match")]["value"] == 7_150
    assert of[("level", "alex", "match_lost")]["value"] == 0  # the paychecks' rounding is no match missed
    assert of[("front", "alex", "lowest_paycheck")]["detail"] == "2027-01-08"
    # the same 21,450 goes in either way: front-loaded, each dollar has about five more months in the year
    months = (
        of[("front", "alex", "dollar_months")]["value"] - of[("level", "alex", "dollar_months")]["value"]
    ) / 21_450
    assert 4 < months < 5.5
    # living on shares while the paychecks are small: sold from January to March, none in the level plan
    assert of[("front", "", "months_from_shares")]["detail"] == "2027-01, 2027-02, 2027-03"
    assert of[("level", "", "months_from_shares")]["value"] == 0
    assert of[("front", "", "realized")]["value"] < 0 and of[("front", "", "short")]["value"] == 0


def test_the_plan_is_built_from_each_adults_latest_paycheck_and_says_everything_it_assumes():
    stubs = pd.concat([stubs_through(25), pd.DataFrame(vest_stub("2026-12-01", "90"))], ignore_index=True)
    vests = {"schedule": [("2027-02-01", 10.0), ("2027-03-01", 10.0), ("2028-01-01", 10.0)], "price": 50.0}
    lots = pd.DataFrame(
        [
            {"symbol": "ACME", "acquired": "2026-06-01", "shares": 40, "basis": 2_400},
            {"symbol": "ELSE", "acquired": "2026-06-01", "shares": 9, "basis": 9},
        ]
    )
    set_ = params()
    kept = terms(match_true_up="yes", max_deferral="50%", next_bonus="2000", next_bonus_deferral="1")
    pay, by_month, said, assumed, notes = payplan.build(stubs, set_, vests, lots, {"ACME"}, 36_000.0, job_rows=kept)
    assert notes == [] and set(pay["person"]) == {"alex"}
    checks = pay[(pay["scenario"] == "front") & (pay["kind"] == "paycheck")]
    assert len(checks) == 27 and checks.iloc[0]["date"] == "2027-01-01"  # every two weeks on from the latest
    assert checks.iloc[0]["deferral"] == 2_500 and checks.iloc[0]["gross"] == 5_000  # half, as its plan allows
    assert pay[pay["kind"] == "bonus"]["date"].unique().tolist() == ["2027-03-15"]
    a = {(r["key"], r["person"]): r for r in assumed.to_dict("records")}
    assert a[("law_year", "")]["value"] == 2026  # 2027's law is not on file: said, not hidden
    assert a[("limit", "alex")]["value"] == taxdata.PLAN_LIMITS[2027]["elective_deferral_402g"]
    assert "Notice 2026-66, page 1" in a[("limit", "alex")]["about"]
    # what the plan takes from the job's record names the field that changes it, and whose job it is
    most = a[("max_share", "alex")]
    assert (most["value"], most["setting"], most["employer"]) == (0.5, "job:max_deferral", "Acme Widgets")
    assert a[("match_rate", "alex")]["value"] == 0  # the stubs show no match, and the job's record gives none
    assert a[("match_rate", "alex")]["about"].endswith("as the paycheck of 2026-12-04 has it")
    assert a[("match_true_up", "alex")]["value"] == "yes"
    assert (a[("spending", "")]["value"], a[("shares_held", "")]["value"], a[("price", "")]["value"]) == (3_000, 40, 50)
    assert by_month[by_month["scenario"] == "front"]["vest_shares"].sum() > 10  # two vests, less the shares withheld
    # with no limit of the plan's set, all of a paycheck can go; and the budget, when there is one, is the spending
    free = terms(bonus_target="20%")
    _, _, _, loose, _ = payplan.build(stubs, set_, vests, lots, {"ACME"}, 36_000.0, budget_month=2_500.0, job_rows=free)
    b = {(r["key"], r["person"]): r for r in loose.to_dict("records")}
    assert b[("max_share", "alex")]["value"] == 1.0
    assert "all of it, unless the plan's own limit is set" in b[("max_share", "alex")]["about"]
    assert b[("spending", "")]["value"] == 2_500
    assert b[("spending", "")]["about"].startswith("What the household spends a month: the budget's targets")
    assert "the last 12 full months spent 3,000 a month" in b[("spending", "")]["about"]
    # a target bonus, with no amount set: its share of a year's base pay, on the usual day
    assert b[("bonus", "alex")]["value"] == 0.2 * 5_000 * 26
    assert "20% of a year's base pay, the job's target" in b[("bonus", "alex")]["about"]
    # nothing to plan from, nothing planned
    assert payplan.build(None, set_)[0].empty
    assert payplan.jobs_from(stubs, set_, 2029) == ([], [], ["pay plan: no retirement plan limits on file for 2029"])


# ---- the fixture the views' Next year part is drawn from in its tests ----

FIXTURE = Path(__file__).parent / "fixtures" / "payplan_tabs.json"


def fixture_case():
    """Two adults on made-up pay: one with vests, a bonus and a match on every dollar; one whose plan matches
    up to a share of pay and trues up."""
    alex = job(
        bonus=("2027-03-15", 5_720.0), bonus_deferral=0.5, vests=tuple((f"2027-{m:02d}-01", 20.0) for m in range(2, 13))
    )
    sam = job(person="sam", gross=3_000.0, taxable=2_900.0, fica_wages=2_900.0, other=200.0)
    sam = payplan.replace(sam, match_rate=1.0, match_up_to=0.05, true_up=True)
    held = [Lot("2026-05-01", 60, 120.0), Lot("2026-09-01", 40, 90.0)]
    pay, by_month, said = payplan.plan(YEAR, LAW, [alex, sam], held, 100.0, 6_000.0)
    assumed = pd.DataFrame(
        [
            [
                YEAR,
                "law_year",
                "",
                "",
                LAW,
                "",
                "Withholding is worked out under 2026's law: 2027's is not on file yet.",
            ],
            [
                YEAR,
                "limit",
                "alex",
                "Acme Widgets",
                14_300.0,
                "",
                "The 2027 limit on elective deferrals, made up for this fixture.",
            ],
            [
                YEAR,
                "max_share",
                "alex",
                "Acme Widgets",
                0.75,
                "job:max_deferral",
                "The most of a paycheck the plan lets be deferred",
            ],
            [
                YEAR,
                "match_true_up",
                "sam",
                "Acme Widgets",
                "yes",
                "job:match_true_up",
                "Whether the plan makes up a match missed",
            ],
            [
                YEAR,
                "bonus",
                "alex",
                "Acme Widgets",
                5_720.0,
                "job:next_bonus",
                "Paid 2027-03-15, half of it deferred in the level plan",
            ],
            [YEAR, "spending", "", "", 6_000.0, "payplan_monthly_spending", "What the household spends a month"],
            [YEAR, "sales", "", "", "", "", "Shares are sold on the 15th of a month the paychecks fall short."],
        ],
        columns=payplan.ASSUMPTION_COLUMNS,
    )
    tab = lambda df: json.loads(
        json.dumps([list(df.columns)] + df.astype(object).where(df.notna(), "").values.tolist())
    )  # noqa: E731
    return {
        "about": "A made-up pay plan as payplan.py works it out, for the views' tests (tests/test_payplan.py).",
        "payplan_paychecks": tab(pay),
        "payplan_months": tab(by_month),
        "payplan_summary": tab(said),
        "payplan_assumptions": tab(assumed),
    }


def test_the_fixture_the_views_draw_the_plan_from_is_the_engines():
    assert json.loads(FIXTURE.read_text()) == fixture_case()


if __name__ == "__main__":
    FIXTURE.write_text(json.dumps(fixture_case(), indent=1) + "\n")


def test_a_job_whose_stubs_are_late_is_planned_while_its_pay_still_arrives():
    # sam's stubs stop in the autumn; alex's run to the year's end
    sam = stubs_through(20).assign(person="sam", employer="Blue Pump Fuel")
    sam["stub_id"] = "s" + sam["stub_id"].astype(str)
    stubs = pd.concat([stubs_through(25), sam], ignore_index=True)
    last = str(sam["pay_date"].max())[:10]
    # with nothing to say the pay goes on, a job silent this long is taken to have ended
    jobs, _, notes = payplan.jobs_from(stubs, params(), 2027)
    assert [j.person for j in jobs] == ["alex"]
    assert notes == ["pay plan: sam at Blue Pump Fuel is left out (the job ended, or its paychecks stopped)"]
    # a pay deposit since the last stub, with no stub: the job goes on, planned from the stub there is
    jobs, _, notes = payplan.jobs_from(stubs, params(), 2027, paid_after={"sam": "2026-12-11"})
    assert sorted(j.person for j in jobs) == ["alex", "sam"]
    assert notes == [
        f"pay plan: sam at Blue Pump Fuel is planned from the stub of {last}: pay has arrived since (2026-12-11) "
        "with no stub, so the job goes on and its newer stubs are missing"
    ]
    # a deposit from before the last stub says nothing, and an older job of the same person is not brought back
    assert [j.person for j in payplan.jobs_from(stubs, params(), 2027, paid_after={"sam": last})[0]] == ["alex"]
    old = stubs_through(4).assign(person="sam", employer="Quill & Ink")
    old["stub_id"] = "q" + old["stub_id"].astype(str)
    both = pd.concat([stubs, old], ignore_index=True)
    jobs, _, _ = payplan.jobs_from(both, params(), 2027, paid_after={"sam": "2026-12-11"})
    assert sorted((j.person, j.employer) for j in jobs) == [("alex", "Acme"), ("sam", "Blue Pump Fuel")]


def test_the_match_is_read_from_the_latest_paycheck_that_deferred_anything():
    # the limit is reached in the autumn: the paychecks after it defer nothing, and say nothing of the match
    from test_projection import regular

    rows = []
    for n, day in enumerate(("2026-10-02", "2026-10-16", "2026-10-30", "2026-11-13"), start=1):
        deferring = n <= 2
        stub = regular(day, str(n), k401=300.0 if deferring else 0.0, pretax=500.0 if deferring else 200.0)
        if deferring:
            stub.append(
                {**stub[0], "line_item": "401k Match", "kind": "employer", "amount": 150.0, "ytd_amount": 150.0 * n}
            )
        rows += stub
    stubs = pd.DataFrame(rows)
    _, said, _ = payplan.jobs_from(stubs, params(), 2027)
    match = next(r for r in said if r["key"] == "match_rate")
    assert (match["value"], match["about"]) == (
        0.5,
        "What the employer adds for each dollar deferred: as the paycheck of 2026-10-16 has it",
    )
    # the job's own record still says it over the stubs, and a job that never deferred has no match to read
    _, said, _ = payplan.jobs_from(stubs, params(), 2027, job_rows=terms(match_rate="1"))
    assert next(r for r in said if r["key"] == "match_rate")["value"] == 1.0
    none = pd.DataFrame([r for n in (1, 2) for r in regular(f"2026-11-{13 + n}", str(n), k401=0.0, pretax=200.0)])
    _, said, _ = payplan.jobs_from(none, params(), 2027)
    assert next(r for r in said if r["key"] == "match_rate")["about"].endswith("no paycheck with a deferral says")


def test_a_jobs_own_record_says_whether_it_goes_on_and_is_read_for_that_job_alone():
    sam = stubs_through(20).assign(person="sam", employer="Blue Pump Fuel")
    sam["stub_id"] = "s" + sam["stub_id"].astype(str)
    stubs = pd.concat([stubs_through(25), sam], ignore_index=True)
    last = str(sam["pay_date"].max())[:10]
    # a record with no end keeps a job whose stubs are late, with no deposit needed to say so
    kept = terms("sam", "Blue Pump Fuel", match_rate="1")
    jobs, said, notes = payplan.jobs_from(stubs, params(), 2027, job_rows=kept)
    assert [j.person for j in jobs] == ["alex", "sam"]
    assert notes == [
        f"pay plan: sam at Blue Pump Fuel is planned from the stub of {last}: the job's record gives it no end, "
        "so it goes on; its newer stubs are missing"
    ]
    # the match on sam's record is sam's job's: alex's is still read from alex's own stubs
    match = {(r["person"], r["employer"]): r["value"] for r in said if r["key"] == "match_rate"}
    assert match[("sam", "Blue Pump Fuel")] == 1.0 and match[("alex", "Acme")] != 1.0  # alex's, as the stubs name it
    # an end on the record takes the job out, whatever arrives after
    ended = terms("sam", "Blue Pump Fuel", ended=last)
    jobs, _, notes = payplan.jobs_from(stubs, params(), 2027, job_rows=ended, paid_after={"sam": "2026-12-11"})
    assert [j.person for j in jobs] == ["alex"]
    assert notes == ["pay plan: sam at Blue Pump Fuel is left out (the job ended, or its paychecks stopped)"]
