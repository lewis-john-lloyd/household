"""Projection of a year in progress on synthetic stubs."""

from datetime import date

import pandas as pd

from household import jobs as jobs_, projection, records, withholding


def test_remaining_pay_dates_move_new_years_day_to_december_31():
    dates = projection.remaining_pay_dates("2026-12-04", 2026)
    assert dates == [date(2026, 12, 18), date(2026, 12, 31)]
    assert projection.remaining_pay_dates("2026-12-18", 2026) == [date(2026, 12, 31)]
    assert projection.remaining_pay_dates("2025-12-19", 2025) == []


def regular(pay_date, stub_id, gross=5_000.0, pretax=500.0, fit=None, k401=300.0, hsa=100.0):
    taxable = gross - pretax
    fit = withholding.regular_withholding(taxable, 26, 2026) + 200 if fit is None else fit
    common = {
        "pay_date": pay_date,
        "period_start": "2026-01-01",
        "period_end": "2026-01-14",
        "person": "alex",
        "employer": "Acme",
        "stub_id": stub_id,
        "doc_id": "d",
    }
    n = int(stub_id)
    items = [
        ("Regular Pay", "income", gross, gross * n),
        ("401k", "pre_tax", k401, k401 * n),
        ("HSA Employee", "pre_tax", hsa, hsa * n),
        ("Medical", "pre_tax", pretax - k401 - hsa, (pretax - k401 - hsa) * n),
        ("Federal Income Tax", "tax", fit, fit * n),
        ("Employee Medicare", "tax", gross * 0.0145, gross * 0.0145 * n),
        ("Gross", "memo", gross, gross * n),
        ("FIT Taxable Wages", "memo", taxable, taxable * n),
    ]
    return [{**common, "line_item": a, "kind": k, "amount": v, "ytd_amount": y} for a, k, v, y in items]


def stubs_through(last_index):
    rows = []
    d = date(2026, 1, 2)
    for n in range(1, last_index + 1):
        rows += regular(d.isoformat(), str(n))
        d = date.fromordinal(d.toordinal() + 14)
    return pd.DataFrame(rows)


def test_elections_count_only_paychecks_with_deductions():
    stubs = stubs_through(24)  # last pay date 2026-11-20; three more: Dec 4, Dec 18, Dec 31
    plans = projection.elections(2026, stubs).set_index("plan")
    assert plans.loc["401(k) elective deferral", "projected"] == 300 * 26  # the 27th has none
    assert plans.loc["HSA, family (employee + employer)", "projected"] == 100 * 26


def test_scenarios_change_withholding_not_tax():
    stubs = stubs_through(24)
    facts = pd.DataFrame(columns=["year", "kind", "key", "person", "value"])
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    lines, notes, detail, _ = projection.project(2026, stubs, sales, facts)
    lines = lines.set_index("scenario")
    as_is = detail[detail["scenario"] == "as is"].set_index("key")
    assert as_is.loc["11a", "value"] == lines.loc["as is", "agi"]
    assert set(detail["form"]) == {"Form 1040", "Wisconsin Form 1"}
    assert lines["total_tax"].nunique() == 1
    assert lines.loc["no extra withholding", "withheld"] < lines.loc["as is", "withheld"]
    assert any("27 paychecks" in n for n in notes)


def test_the_return_lines_read_like_the_forms_and_sit_beside_a_filed_return():
    stubs = stubs_through(24)
    facts = pd.DataFrame(
        [
            {"year": 2026, "kind": "filed", "key": "24", "person": "", "value": 9000},
            {"year": 2026, "kind": "filed", "key": "11a", "person": "", "value": 120000},
        ]
    )
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    _, _, detail, _ = projection.project(2026, stubs, sales, facts)
    federal = detail[(detail["scenario"] == "as is") & (detail["form"] == "Form 1040")]
    assert federal["line"].tolist()[:4] == ["1z", "7", "9", "11"]  # no interest or dividends: left out
    assert federal.set_index("key").loc["24", "filed"] == 9000
    assert federal.set_index("key").loc["15", "filed"] is None or pd.isna(federal.set_index("key").loc["15", "filed"])
    assert set(detail["scenario"]) == {"as is"}  # the forms show the year as it stands
    assert federal["label"].iloc[-1] in ("Refund", "Amount owed")


def test_the_withholding_plan_gives_a_refund_no_balance_and_owing_for_each_return():
    stubs = stubs_through(20)  # last paid Sep 25: seven paychecks left, Oct 9 to Dec 31
    facts = pd.DataFrame(columns=["year", "kind", "key", "person", "value"])
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    plan = projection.withholding_plan(2026, stubs, sales, facts, target=2000)
    assert [(r["return"], r["target"]) for r in plan.to_dict("records")] == [
        ("federal", 2000),
        ("federal", 0),
        ("federal", -2000),
        ("wisconsin", 2000),
        ("wisconsin", 0),
        ("wisconsin", -2000),
    ]
    federal = plan[plan["return"] == "federal"].set_index("target")
    assert (federal["paychecks_left"] == 7).all() and (federal["current_extra"] == 200).all()
    # the stubs over-withhold: even none extra leaves more than a 2,000 refund, so each target lands where none does
    assert federal["projected"].iloc[0] - 200 * 7 > 2000
    assert (federal["suggested_extra"] == 0).all() and (federal["lands_at"] == federal["projected"] - 200 * 7).all()
    assert federal["penalty_free"].all()  # a refund owes no penalty
    # stubs that under-withhold reach every target, and owing 2,000 is checked for the penalty
    under = stubs.copy()
    fit = under["line_item"] == "Federal Income Tax"
    under.loc[fit, "amount"] = under.loc[fit, "amount"] * 0.5
    under.loc[fit, "ytd_amount"] = under.loc[fit, "ytd_amount"] * 0.5
    short = projection.withholding_plan(2026, under, sales, facts, target=2000)
    short = short[short["return"] == "federal"].set_index("target")
    assert all(abs(short.loc[goal, "lands_at"] - goal) < 1 for goal in (2000, 0))
    assert short.loc[0, "suggested_extra"] < short.loc[2000, "suggested_extra"]
    # owing 2,000 would take less than no extra withholding: it lands as close as none gets, and says if a
    # penalty is possible
    assert short.loc[-2000, "suggested_extra"] == 0 and short.loc[-2000, "lands_at"] > -2000
    assert short.loc[0, "penalty_free"] and short.loc[-2000, "penalty_free"] in (True, False)
    assert plan[plan["return"] == "wisconsin"]["note"].iloc[0].startswith("no Wisconsin settings")


def test_the_penalty_rule():
    from household import tax

    assert tax.penalty_free(owe=999, withheld=0, total_tax=50_000)  # under 1,000 owed
    assert tax.penalty_free(owe=5_000, withheld=45_000, total_tax=50_000)  # 90% of this year's tax
    assert not tax.penalty_free(owe=5_000, withheld=40_000, total_tax=50_000)
    assert tax.penalty_free(owe=5_000, withheld=40_000, total_tax=50_000, harbor=39_000)  # last year's safe harbor


def test_elections_show_the_year_so_far_and_say_a_backdoor_roth_is_not_tracked():
    plans = projection.elections(2026, stubs_through(24)).set_index("plan")
    assert plans.loc["401(k) elective deferral", "ytd"] == 300 * 24
    assert plans.loc["Backdoor Roth IRA", "status"].startswith("not tracked")


def ira_accounts():
    return pd.DataFrame(
        [
            {"account_id": "alex_trad_ira", "type": "ira", "tax_treatment": "pre_tax", "owner": "alex"},
            {"account_id": "alex_roth_ira", "type": "ira", "tax_treatment": "roth", "owner": "alex"},
            {"account_id": "sam_roth_ira", "type": "ira", "tax_treatment": "roth", "owner": "sam"},
            {"account_id": "joint_brokerage", "type": "brokerage", "tax_treatment": "taxable", "owner": "joint"},
        ]
    )


def ira_activity(*rows):
    return pd.DataFrame(
        [{"account_id": a, "date": d, "kind": k, "amount": m} for a, d, k, m in rows],
        columns=["account_id", "date", "kind", "amount"],
    )


def test_a_backdoor_roth_ira_is_read_from_the_ira_histories():
    activity = ira_activity(
        ("alex_trad_ira", "2026-05-01", "contribution", 7_500),
        ("alex_trad_ira", "2026-05-03", "conversion_out", -7_500),
        ("alex_roth_ira", "2026-05-03", "conversion_in", 7_500),
        ("alex_trad_ira", "2025-05-01", "contribution", 7_000),  # last year's
        ("joint_brokerage", "2026-05-01", "contribution", 50),
    )
    rows = {r["person"]: r for r in projection.backdoor_roth(2026, activity, ira_accounts())}
    alex = rows["alex"]
    assert (alex["ytd"], alex["limit"], alex["gap"]) == (7_500, 7_500, 0)
    assert alex["status"].startswith("at limit; 7,500 converted to Roth")
    assert "no birth date" in alex["status"]
    assert alex["detail"] == (
        "2026-05-01 contribution 7,500.00 (alex_trad_ira); 2026-05-03 converted 7,500.00 (alex_roth_ira)"
    )
    # sam has a Roth IRA and nothing in it this year
    assert rows["sam"]["status"].startswith("room left; nothing in yet this year")
    assert set(rows) == {"alex", "sam"}  # a joint account is nobody's IRA


def test_the_backdoor_roth_ira_warns_of_the_pro_rata_rule_and_counts_the_catch_up_at_50():
    activity = ira_activity(("alex_trad_ira", "2026-03-01", "contribution", 8_600))
    today = pd.DataFrame([{"owner": "alex", "bucket": "ira_pretax", "value": 90}])
    (alex,) = [
        r
        for r in projection.backdoor_roth(2026, activity, ira_accounts(), today, {"alex": "1976-02-01"})
        if r["person"] == "alex"
    ]
    assert alex["limit"] == 7_500 + 1_100 and alex["status"].startswith("at limit; not converted to Roth yet")
    assert "pro-rata rule" in alex["status"] and "may be for last year" in alex["status"]


def test_elections_take_the_backdoor_roth_ira_from_the_histories_by_person():
    iras = {"activity": ira_activity(("alex_trad_ira", "2026-05-01", "contribution", 50)), "accounts": ira_accounts()}
    plans = projection.elections(2026, stubs_through(24), iras=iras)
    backdoor = plans[plans["plan"] == "Backdoor Roth IRA"].set_index("person")
    assert backdoor.loc["alex", "ytd"] == 50 and backdoor.loc["alex", "limit"] == 7_500
    assert "sam" in backdoor.index  # an IRA owner with no pay stubs still gets a row


def test_the_mega_backdoor_row_says_whether_the_plan_converts_after_tax_money():
    rows = stubs_through(10).to_dict("records")
    for stub in {r["stub_id"]: r for r in rows}.values():  # an after-tax 401(k) contribution on every stub
        rows.append(
            {
                **stub,
                "line_item": "401k After-Tax",
                "kind": "post_tax",
                "amount": 50.0,
                "ytd_amount": 50.0 * int(stub["stub_id"]),
            }
        )
    stubs = pd.DataFrame(rows)
    plain = projection.elections(2026, stubs).set_index("plan").loc["Mega backdoor Roth (after-tax 401(k))"]
    assert plain["ytd"] == 500 and "; Roth conversion not tracked (if the plan" in plain["status"]
    job = {"person": stubs["person"].iloc[0], "employer": stubs["employer"].iloc[0], "after_tax_to_roth": "yes"}
    said = pd.DataFrame([records.row(records.RECORDS["job_terms"], job, "2026-01-01T00:00:00+00:00")])
    auto = projection.elections(2026, stubs, job_rows=said).set_index("plan")
    assert auto.loc["Mega backdoor Roth (after-tax 401(k))", "status"].endswith("converts it to Roth automatically")


def test_wisconsin_lines_carry_the_form_s_line_numbers_and_say_when_they_are_last_year_s():
    stubs = stubs_through(24)
    facts = pd.DataFrame(columns=["year", "kind", "key", "person", "value"])
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    _, notes, detail, _ = projection.project(2026, stubs, sales, facts)
    wi = detail[(detail["scenario"] == "as is") & (detail["form"] == "Wisconsin Form 1")].set_index("key")
    assert wi.loc["wi_income", "line"] == "7" and wi.loc["wi_net_tax", "line"] == "22"
    assert wi.loc["wi_owe_or_refund", "line"] == ("40" if wi.loc["wi_owe_or_refund", "label"] == "Refund" else "45")
    assert "Wisconsin 2026: Form 1 line numbers are the 2025 form's until the 2026 form is on file" in notes


def test_a_limited_purpose_fsa_is_projected_against_the_health_fsa_limit():
    rows = stubs_through(24).to_dict("records")
    for stub in {r["stub_id"]: r for r in rows}.values():
        rows.append(
            {
                **stub,
                "line_item": "Ltd Purpose FSA",
                "kind": "pre_tax",
                "amount": 50.0,
                "ytd_amount": 50.0 * int(stub["stub_id"]),
            }
        )
    fsa = projection.elections(2026, pd.DataFrame(rows)).set_index("plan").loc["Limited-purpose FSA"]
    assert (fsa["person"], fsa["ytd"], fsa["projected"], fsa["limit"]) == ("alex", 50 * 24, 50 * 26, 3_400)
    assert fsa["status"] == "room left"


def jobs(*rows):
    return pd.DataFrame(
        [
            {"effective": e, "person": p, "employer": m, "salary": "", "band": "", "rating": "", "fte": "", "note": ""}
            for e, p, m in rows
        ]
    )


def test_a_job_goes_on_until_comp_events_records_the_next_one():
    left = stubs_through(10)  # alex's last paycheck from Acme Widgets: 2026-05-08
    left["employer"] = "Acme Widgets, LLC"
    stubs = pd.concat([left, stubs_through(24)], ignore_index=True)  # Acme pays through 2026-11-20
    # no job change recorded: both jobs go on, whatever the gap in stubs
    pos = projection.positions(stubs, 2026)
    assert pos[("alex", "Acme Widgets, LLC")]["paychecks_left"] == 17 and pos[("alex", "Acme")]["paychecks_left"] == 3
    # a raise at Acme Widgets ends nothing; the move to Willow St on May 18 ends it
    events = jobs(
        ("2025-01-01", "alex", "Acme Widgets"),
        ("2026-03-01", "alex", "Acme Widgets"),
        ("2026-05-18", "alex", "Willow St"),
        ("2026-06-01", "sam", "Quill & Ink"),
    )
    gone = projection.positions(stubs, 2026, comp_events=events)[("alex", "Acme Widgets, LLC")]
    assert gone["paychecks_left"] == 0 and gone["wages"] == 10 * 4_500
    assert any("ends 2026-05-18" in n for n in gone["notes"])
    # a change later in the year stops the paychecks from then
    later = projection.positions(stubs, 2026, comp_events=jobs(("2026-12-10", "alex", "Willow St")))
    assert later[("alex", "Acme")]["paychecks_left"] == 1  # Dec 4, not Dec 18 or 31
    # a job the person went back to goes on: its stint starts at the latest row naming it
    back = jobs(("2025-01-01", "alex", "Acme"), ("2025-06-01", "alex", "Willow St"), ("2026-01-01", "alex", "Acme"))
    assert projection.positions(stubs_through(24), 2026, comp_events=back)[("alex", "Acme")]["paychecks_left"] == 3


def test_a_year_that_is_over_is_not_projected():
    stubs = pd.concat([stubs_through(24), pd.DataFrame(regular("2027-01-08", "1"))], ignore_index=True)
    over = projection.positions(stubs, 2026)[("alex", "Acme")]
    assert over["paychecks_left"] == 0 and over["wages"] == 24 * 4_500 and over["notes"] == []


def facts_of(rows, year="2025"):
    return pd.DataFrame([{"year": year, "kind": k, "key": key, "person": p, "value": str(v)} for k, key, p, v in rows])


def test_a_filed_year_is_laid_out_from_its_own_figures_beside_every_filed_line():
    rows = [
        ("input", "wages", "alex", 90_000),
        ("input", "wages", "sam", 60_000),
        ("input", "federal_withheld", "alex", 15_000),
        ("input", "federal_withheld", "sam", 8_000),
        ("input", "taxable_interest", "", 20),
        ("input", "capital_gain_short", "", 1_000),
        ("input", "wi_income", "", 75_510),
        ("input", "wi_exemptions", "", 2),
        ("input", "wi_withheld", "", 4_000),
        ("input", "wi_earned_income", "alex", 50_000),
        ("input", "wi_earned_income", "sam", 25_000),
        ("input", "pa_compensation", "", 50_000),
        ("input", "pa_withheld", "", 1_500),
    ]
    facts = facts_of(rows)
    r = projection.tax.federal_return(projection.tax.inputs_from_facts(facts, 2025), 2025)
    filed = [
        ("filed", "11a", "", r["11a"]),
        ("filed", "24", "", r["24"]),
        ("filed", "wi1npr_32", "", 0.5),
        ("filed", "pa40_12", "", 50),
    ]  # the last one off
    detail = projection.as_filed(2025, pd.concat([facts, facts_of(filed)], ignore_index=True))
    assert list(dict.fromkeys(detail["form"])) == ["Form 1040", "Wisconsin Form 1NPR", "Pennsylvania PA-40"]
    by = detail.set_index("key")
    assert by.loc["1z", "value"] == 150_000 and by.loc["taxable_interest", "line"] == "2b"
    assert by.loc["11a", "filed"] == by.loc["11a", "value"] and pd.isna(by.loc["1z", "filed"])
    assert (by.loc["wi1npr_32", "value"], by.loc["wi1npr_32", "line"]) == (0.5, "32")
    assert by.loc["pa40_12", "value"] == round(0.0307 * 50_000) != by.loc["pa40_12", "filed"]
    assert detail["label"].iloc[-1] in ("Refund", "Amount owed") and set(detail["scenario"]) == {"as is"}
    assert projection.has_return(facts, 2025) and not projection.has_return(facts, 2026)


def test_each_projected_line_is_made_of_parts_that_add_up_to_it():
    stubs = stubs_through(24)  # last paid Nov 20: three more paychecks, the 27th without deductions
    facts = pd.DataFrame(
        [
            {
                "year": 2026,
                "kind": "estimate",
                "key": "charity",
                "person": "",
                "value": 50,
                "source_doc": "",
                "note": "a guess",
            }
        ]
    )
    sales = pd.DataFrame(
        [
            {"sale_date": "2026-03-02", "gain": 40.0, "term": "short_term"},
            {"sale_date": "2026-05-02", "gain": 25.0, "term": "short_term"},
            {"sale_date": "2026-06-02", "gain": -10.0, "term": "long_term"},
            {"sale_date": "2025-06-02", "gain": 99.0, "term": "long_term"},  # another year: not this one's
        ]
    )
    _, _, detail, parts = projection.project(2026, stubs, sales, facts)
    assert list(parts.columns) == projection.WORKING_COLUMNS
    lines = detail.set_index("key")["value"]
    for key in ("1z", "25a", "wi_withheld"):  # a person's wages and withholding: so far, then to come
        mine = parts[parts["key"] == key]
        assert abs(mine["amount"].sum() - lines[key]) < 0.5, key  # the return rounds some lines to whole dollars
        assert mine["part"].tolist() == ([] if key == "wi_withheld" else ["so far", "paychecks"])  # none withheld
    wages = parts[parts["key"] == "1z"].set_index("part")
    assert wages.loc["so far", "detail"] == "24 pay stubs through 2026-11-20"
    assert wages.loc["paychecks", "detail"].startswith(
        "3 more paychecks like the latest, of 2026-11-20, each with 200.00 extra"
    )
    assert wages.loc["paychecks", "detail"].endswith("; the 27th carries no deductions")
    gains = parts[parts["key"] == "7a"]
    assert gains[["part", "amount", "detail"]].values.tolist() == [
        ["short-term", 65.0, "2 sales on Form 8949"],
        ["long-term", -10.0, "1 sale on Form 8949"],
    ]
    assert gains["amount"].sum() == lines["7a"]
    est = parts[parts["key"] == "charity"]
    assert est[["part", "amount", "detail"]].values.tolist() == [
        ["estimate", 50.0, "your estimate in return_facts: a guess"]
    ]


def test_an_estimate_set_from_the_views_stands_in_for_the_parts_before_it():
    def fact(value, doc="", note=""):
        row = {"year": "2026", "kind": "estimate", "key": "charity", "person": "", "value": value}
        return row | {"source_doc": doc, "note": note}

    facts = pd.DataFrame(
        [fact("30", note="a"), fact("20", note="b"), fact("60", "views", "set from the views 2026-11-13")]
    )
    _, _, _, parts = projection.project(2026, stubs_through(24), pd.DataFrame(), facts)
    est = parts[parts["key"] == "charity"]
    assert est[["amount", "detail"]].values.tolist() == [[60.0, "set from the views 2026-11-13"]]


def vest_stub(pay_date, stub_id, base=5_000.0, rate=0.22):
    common = {
        "pay_date": pay_date,
        "period_start": pay_date,
        "period_end": pay_date,
        "person": "alex",
        "employer": "Acme",
        "stub_id": stub_id,
        "doc_id": "d",
    }
    items = [
        ("RSU Vest", "income", base),
        ("Federal Income Tax", "tax", base * rate),
        ("Employee Medicare", "tax", base * 0.0145),
        ("Gross", "memo", base),
        ("FIT Taxable Wages", "memo", base),
    ]
    return [{**common, "line_item": a, "kind": k, "amount": v, "ytd_amount": v} for a, k, v in items]


def test_the_plan_previews_a_new_vest_rate_and_extra_as_a_rerun_would_plan_them():
    # two monthly vests so far: four more to come at the recent size, Sep to Dec
    stubs = pd.concat(
        [stubs_through(20), pd.DataFrame(vest_stub("2026-07-15", "v1") + vest_stub("2026-08-14", "v2"))],
        ignore_index=True,
    )
    facts = pd.DataFrame(columns=["year", "kind", "key", "person", "value"])
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    at_35 = projection.withholding_plan(2026, stubs, sales, facts, target=2000, supplemental_rate=0.35)
    at_22 = projection.withholding_plan(2026, stubs, sales, facts, target=2000, supplemental_rate=0.22)
    first = at_35.iloc[0]
    assert first["vest_wages_left"] == 4 * 5_000 and first["vest_rate"] == 0.35
    assert 0.1 < first["marginal_rate"] < 0.4 and first["total_tax"] > 0 and first["withheld"] > 0
    assert at_35["marginal_rate"].nunique() == 2  # federal and Wisconsin each have their own
    for a, b in zip(at_35.to_dict("records"), at_22.to_dict("records")):
        # the preview from the plan at 35% is the plan a run at 22% makes, at every target and either extra
        assert projection.plan_extra(a, 0.22, b["target"]) == b["suggested_extra"]
        assert projection.plan_preview(a, 0.22, b["suggested_extra"]) == (b["lands_at"], b["penalty_free"])
        assert projection.plan_preview(a, 0.22, a["current_extra"])[0] == b["projected"]


def test_the_plan_preview_matches_the_shared_cases():
    import json
    from pathlib import Path

    doc = json.loads((Path(__file__).parent / "fixtures" / "withholding_preview.json").read_text())
    for c in doc["cases"]:
        assert projection.plan_preview(c["row"], c["rate"], c["extra"]) == (c["lands"], c["penalty_free"]), c["why"]
        assert projection.plan_extra(c["row"], c["rate"], 0) == c["goal_extra"], c["why"]
        assert projection.plan_rate(c["row"], c["extra"], 0, doc["floor"], doc["ceiling"]) == c["goal_rate"], c["why"]
    # the bounds are the law's: the flat rate on supplemental pay and the top rate
    p = projection.taxdata.params(2026)
    assert (doc["floor"], doc["ceiling"]) == (p["supplemental_flat_rate"], p["supplemental_mandatory_rate"])


def test_the_plan_names_the_vest_rate_when_the_extra_cannot_reach_the_goal():
    # two monthly vests so far (5,000 each): four more to come, September to December
    stubs = pd.concat(
        [stubs_through(20), pd.DataFrame(vest_stub("2026-07-15", "v1") + vest_stub("2026-08-14", "v2"))],
        ignore_index=True,
    )
    facts = pd.DataFrame(columns=["year", "kind", "key", "person", "value"])
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    plan = projection.withholding_plan(2026, stubs, sales, facts, target=6000, supplemental_rate=0.35)
    fed = plan[plan["return"] == "federal"].set_index("target")
    aimed = fed.loc[6000]
    # dropping the extra to nothing leaves more refund than the goal: the rate on the four vests makes it up
    assert aimed["suggested_extra"] == 0 and aimed["lands_at"] > 6000
    shift = (aimed["suggested_rate"] - 0.35) * aimed["vest_wages_left"]
    assert aimed["rate_lands_at"] == 6000 and abs(aimed["lands_at"] + shift - 6000) < 2  # to a hundredth of a point
    assert (aimed["vests_left"], aimed["next_vest"]) == (4, "2026-09-14")
    # each vest moves it by 13 points of 5,000: the gap needs three of them, so October's is the last chance
    assert aimed["rate_by"] == "2026-10-14"
    # a goal even the flat rate can't reach: as near as it goes, and no later than the next vest
    owing = fed.loc[-6000]
    assert owing["suggested_rate"] == 0.22 and owing["rate_lands_at"] > -6000 and owing["rate_by"] == "2026-09-14"
    # Wisconsin has no vest rate, and a plan the extra lands needs none
    wi = plan[plan["return"] == "wisconsin"]
    assert wi["suggested_rate"].isna().all() and wi["rate_by"].isna().all()
    reached = projection.withholding_plan(2026, stubs, sales, facts, target=8000, supplemental_rate=0.35)
    assert pd.isna(reached[reached["return"] == "federal"].iloc[0]["suggested_rate"])


def test_the_plan_counts_only_what_is_still_to_come_as_of_today():
    # two scheduled vests paid, the second at a rate the person elected (27.5%); one more scheduled
    stubs = pd.concat(
        [
            stubs_through(20),  # the last paycheck 2026-09-25; seven more to 2026-12-31
            pd.DataFrame(vest_stub("2026-07-15", "v1", rate=0.35) + vest_stub("2026-08-18", "v2", rate=0.275)),
        ],
        ignore_index=True,
    )
    facts = pd.DataFrame(columns=["year", "kind", "key", "person", "value"])
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    vests = {"schedule": [("2026-07-14", 50), ("2026-08-14", 50), ("2026-11-14", 50)], "price": 100.0}

    def plan(today=None):
        made = projection.withholding_plan(2026, stubs, sales, facts, 2000, 0.275, vests=vests, today=today)
        return made[made["return"] == "federal"].set_index("target").loc[2000]

    # the August vest is in the stubs, at its elected rate: it is not still to come, so not counted twice
    before = plan()
    assert (before["vests_left"], before["next_vest"], before["vest_wages_left"]) == (1, "2026-11-14", 5_000)
    assert before["paychecks_left"] == 7
    # run in October with no stub since September: the paychecks since are projected and can't be changed
    october = plan("2026-10-24")
    assert (october["paychecks_left"], october["vests_left"], october["next_vest"]) == (5, 1, "2026-11-14")
    assert october["projected"] == before["projected"] and pd.notna(october["suggested_rate"])
    # the day of the vest is too late for it: nothing is left for the rate to act on, so none is suggested
    after = plan("2026-11-14")
    assert (after["vests_left"], after["next_vest"], after["vest_wages_left"]) == (0, "", 0)
    assert pd.isna(after["suggested_rate"]) and after["projected"] == before["projected"]
    assert after["paychecks_left"] == 4
    # past the year's last paycheck there is nothing to change at all, and the plan says so
    done = projection.withholding_plan(2026, stubs, sales, facts, 2000, 0.275, vests=vests, today="2026-12-31")
    assert len(done) == 1 and done.iloc[0]["note"] == "no paychecks left this year to change"
    assert done.iloc[0]["vests_left"] == 0 and pd.isna(done.iloc[0]["suggested_rate"])


def test_the_last_vest_that_can_still_close_a_gap():
    vests = [("2026-10-14", 5000.0), ("2026-11-14", 5000.0), ("2026-12-14", 5000.0)]
    assert projection.rate_by(vests, 600, 0.13) == "2026-12-14"  # one vest's 650 is enough: the last will do
    assert projection.rate_by(vests, 700, 0.13) == "2026-11-14"  # two are needed
    assert projection.rate_by(vests, 1900, 0.13) == "2026-10-14"  # all three
    assert projection.rate_by(vests, 5000, 0.13) == "2026-10-14"  # more than they can move: as soon as can be


def test_each_vest_to_come_is_withheld_at_the_election_in_force_on_its_day():
    # the job's own elections, as the ledger keeps them: a percent is read as one, a removed one is gone
    record = records.RECORDS["election"]
    at = "2026-07-01T00:00:00+00:00"
    job = {"person": "alex", "employer": "Acme Widgets"}
    kept = pd.DataFrame(
        [
            records.row(record, {**job, "effective": "2026-10-01", "rate": "0.37"}, at),
            records.row(record, {**job, "effective": "2026-08-01", "rate": "22%"}, at),
            records.row(record, {**job, "effective": "2026-09-01", "rate": "0.3"}, at),
            records.row(record, {**job, "effective": "2026-09-01", "remove": "yes"}, "2026-07-02T00:00:00+00:00"),
            records.row(
                record, {"person": "sam", "employer": "Blue Pump Fuel", "effective": "2026-01-01", "rate": "0.3"}, at
            ),
        ],
        columns=list(record.columns),
    )
    by_job = jobs_.elections(kept)
    rates = jobs_.elections_of(by_job, "alex", "Acme")  # the stubs name the employer their own way
    assert jobs_.elections(kept, "alex", "Acme") == rates and jobs_.elections_of(by_job, "alex", "Other Co") == []
    facts = pd.DataFrame(columns=["year", "kind", "key", "person", "value"])
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    assert rates == [("2026-08-01", 0.22), ("2026-10-01", 0.37)]  # in date order, a percent read as one
    assert [projection.rate_on(rates, d) for d in ("2026-07-31", "2026-08-01", "2026-12-25")] == [None, 0.22, 0.37]
    stubs = pd.concat(
        [stubs_through(14), pd.DataFrame(vest_stub("2026-06-15", "v1") + vest_stub("2026-07-15", "v2", rate=0.35))]
    )
    schedule = [(f"2026-{m:02d}-15", 100.0) for m in range(6, 13)]
    vests = {"schedule": schedule, "price": 50.0, "months": 3, "latest": 50.0, "price_date": "2026-07-15"}
    plain, pos = projection.inputs_for(2026, stubs, sales, facts, None, None, vests)
    left = [v for v in pos.values() if v["vests_left"]][0]
    assert [d for d, _ in left["vests"]] == [f"2026-{m:02d}-15" for m in range(8, 13)]  # five to come, 5,000 each
    elected, pos2 = projection.inputs_for(2026, stubs, sales, facts, None, None, {**vests, "rates": rates})
    # August and September at 22%, October to December at 37%, in place of the rate seen on the stubs
    seen = left["vest_rate"]
    # with no election, that is the latest vest's rate: the one rate in force, not an average of two elections
    assert seen == 0.35 and left["stub_rate"] == (0.35, "2026-07-15")
    moved = 5_000 * (2 * 0.22 + 3 * 0.37) - 5 * 5_000 * seen
    assert round(elected["federal_withheld"] - plain["federal_withheld"], 2) == round(moved, 2)
    assert [v for v in pos2.values() if v["vests_left"]][0]["vest_rate"] == round((2 * 0.22 + 3 * 0.37) / 5, 4)
    # a question that asks for one rate still gets it, whatever was elected
    asked, _ = projection.inputs_for(
        2026, stubs, sales, facts, {"supplemental_rate": 0.22}, None, {**vests, "rates": rates}
    )
    one, _ = projection.inputs_for(2026, stubs, sales, facts, {"supplemental_rate": 0.22}, None, vests)
    assert asked["federal_withheld"] == one["federal_withheld"]
    # a vest stub withheld at another rate than the election in force that day is found; one before any is not
    late = pd.concat(
        [stubs, pd.DataFrame(vest_stub("2026-08-14", "v3", rate=0.35) + vest_stub("2026-10-15", "v4", rate=0.37))]
    )
    off = projection.election_checks(2026, late, withholding.backtest(late), by_job)
    assert off == [("2026-08-14", "alex", 0.35, 0.22, "vest")]
    assert projection.election_checks(2026, late, withholding.backtest(late), {}) == []


def supplemental_stub(pay_date, stub_id, base, rate, person="alex", employer="Acme", item="Bonus"):
    rows = vest_stub(pay_date, stub_id, base, rate)
    return [
        {
            **r,
            "person": person,
            "employer": employer,
            "line_item": item if r["line_item"] == "RSU Vest" else r["line_item"],
        }
        for r in rows
    ]


def test_supplemental_pay_has_one_rate_a_vest_or_a_bonus_the_election_in_force_or_else_the_latest_stubs():
    facts = pd.DataFrame(columns=["year", "kind", "key", "person", "value"])
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    stubs = pd.concat(
        [
            stubs_through(14),
            pd.DataFrame(
                vest_stub("2026-05-15", "v0", rate=0.35)
                + vest_stub("2026-06-15", "v1", rate=0.35)
                + vest_stub("2026-07-15", "v2", rate=0.3125)
                + supplemental_stub("2026-07-17", "s1", 30.0, 0.22)  # a small payment payroll withheld its own way
            ),
        ]
    )
    bt = withholding.backtest(stubs)
    # the latest vest's rate, not the small payment after it, and not the average of the three vests
    assert projection.latest_rate(bt[bt["kind"] == "supplemental"]) == (0.3125, "2026-07-15")
    small = bt[(bt["kind"] == "supplemental") & (bt["base"] < 100)]
    assert projection.latest_rate(small) == (0.22, "2026-07-17")  # all there is, so it is the rate
    assert projection.latest_rate(bt[bt["kind"] == "regular"].head(0)) is None
    assert [projection.percent(r) for r in (0.35, 0.3125, 0.22)] == ["35%", "31.25%", "22%"]
    # the rate over time, read from the stubs: the first day at each rate, the small payment left out
    history = projection.rate_history(bt[bt["kind"] == "supplemental"])
    assert history == [("2026-05-15", 0.35), ("2026-07-15", 0.3125)]
    assert projection.rate_history(small) == [("2026-07-17", 0.22)]
    assert projection.rate_history(bt[bt["kind"] == "regular"].head(0)) == []
    # with the elections recorded: the latest on or before a day is in force, an election until a later stub
    over = projection.rates_over_time(history, [("2026-06-01", 0.3), ("2026-08-01", 0.3)])
    assert [(d, s) for d, _, s in over] == [
        ("2026-05-15", "stub"),
        ("2026-06-01", "election"),
        ("2026-07-15", "stub"),
        ("2026-08-01", "election"),
    ]
    days = ("2026-05-01", "2026-05-20", "2026-06-15", "2026-07-20", "2026-09-01")
    # after the election of June the stubs moved on to another rate: what payroll did is the record
    assert [projection.rate_on(over, d) for d in days] == [None, 0.35, 0.3, 0.3125, 0.3]
    assert projection.rate_in_force(over, "2026-08-01", 0.22) == (0.3, "election 2026-08-01")
    assert projection.rate_in_force(over, "2026-07-31", 0.22) == (0.3125, "stub 2026-07-15")
    assert projection.rate_in_force([], "2026-07-31", 0.22) == (0.22, "none")
    # the vests to come, with no election: every one at 31.25%, and the note says the rate as it was elected
    schedule = [(f"2026-{m:02d}-15", 100.0) for m in range(5, 13)]
    vests = {"schedule": schedule, "price": 50.0, "months": 3, "latest": 50.0, "price_date": "2026-07-15"}
    _, pos = projection.inputs_for(2026, stubs, sales, facts, None, None, vests)
    left = [v for v in pos.values() if v["vests_left"]][0]
    assert left["vest_rate"] == 0.3125
    assert any("withheld at 31.25%" in n for n in left["notes"])
    # the plan's rows say the one rate and what says so, with vests left or none
    plan = projection.withholding_plan(2026, stubs, sales, facts, 2000, None, None, vests, today="2026-07-20")
    assert set(zip(plan["supplemental_rate"], plan["supplemental_from"])) == {(0.3125, "stub 2026-07-15")}
    assert set(plan[plan["return"] == "federal"]["vest_rate"]) == {0.3125}
    elected = projection.withholding_plan(
        2026, stubs, sales, facts, 2000, None, None, {**vests, "rates": [("2026-07-18", 0.3)]}, today="2026-07-20"
    )
    assert set(zip(elected["supplemental_rate"], elected["supplemental_from"])) == {(0.3, "election 2026-07-18")}
    ahead = projection.withholding_plan(
        2026, stubs, sales, facts, 2000, None, None, {**vests, "rates": [("2026-09-01", 0.3)]}, today="2026-07-20"
    )
    assert set(ahead["supplemental_from"]) == {"stub 2026-07-15"}  # an election not yet in force is not the rate today
    # held to the election: the vest job's bonus too, not another job's
    paid = pd.concat(
        [
            stubs,
            pd.DataFrame(
                supplemental_stub("2026-08-14", "b1", 2_000.0, 0.22)
                + supplemental_stub("2026-08-14", "b2", 2_000.0, 0.22, person="sam", employer="Blue Pump Fuel")
                + vest_stub("2026-08-15", "v3", rate=0.3)
            ),
        ]
    )
    # each stub is held to its own job's election: alex's bonus to alex's, and sam's to none, having none
    mine = {("alex", "Acme"): [("2026-08-01", 0.3)]}
    off = projection.election_checks(2026, paid, withholding.backtest(paid), mine)
    assert off == [("2026-08-14", "alex", 0.22, 0.3, "supplemental pay")]
