"""Education savings for the return (education.py)."""

import pandas as pd

from household import education, taxdata


def _accounts(*rows):
    return pd.DataFrame(rows, columns=["account_id", "institution", "owner", "type"])


def _activity(*rows):
    return pd.DataFrame(rows, columns=["account_id", "date", "kind", "amount"])


ACCOUNTS = _accounts(
    ("edvest_alex", "edvest", "alex", "education"),
    ("other_sam", "another state's plan", "sam", "education"),
    ("brokerage", "broker", "partner", "taxable"),
)


def _facts(*rows):
    return pd.DataFrame(rows, columns=["year", "kind", "key", "person", "value"])


def test_each_education_account_has_its_year_and_the_year_its_whole_with_the_tuition_paid():
    limit = taxdata.WI_COLLEGE_SAVINGS[2026]
    moved = _activity(
        ("edvest_alex", "2026-01-05", "contribution", "6000"),
        ("edvest_alex", "2026-02-05", "contribution", "1000"),
        ("edvest_alex", "2026-03-01", "transfer_in", "400"),  # a rollover in is no contribution
        ("other_sam", "2026-04-01", "contribution", "50"),
        ("brokerage", "2026-04-01", "contribution", "70"),  # no education account
        ("edvest_alex", "2026-05-01", "dividend", "3"),
    )
    out = education.by_year(moved, ACCOUNTS, {"2026": 950.0}).set_index("account_id")
    alex = out.loc["edvest_alex"]
    assert [alex["contributed"], alex["rolled_in"], alex["withdrawn"]] == [7000.0, 400.0, 0.0]
    # more went in than Wisconsin subtracts: the limit is subtracted and the rest carries over
    assert [alex["limit"], alex["subtraction"], alex["carryover_out"]] == [limit, limit, 7000.0 - limit]
    assert [alex["carryover_in"], alex["within_365"], alex["added_back"]] == [0.0, 0.0, 0.0]
    sam = out.loc["other_sam"]
    assert [sam["limit"], sam["subtraction"], sam["carryover_out"]] == ["", "", ""]  # not Wisconsin's plan
    whole = out.loc[education.ALL]
    assert [whole["contributed"], whole["withdrawn"], whole["tuition_paid"]] == [7050.0, 0.0, 950.0]
    assert [whole["subtraction"], whole["added_back"]] == [limit, 0.0]
    assert "brokerage" not in out.index


def test_a_year_with_tuition_and_no_movement_still_has_its_row_and_nothing_at_all_is_empty():
    out = education.by_year(_activity(), ACCOUNTS, {"2001": 80.0})
    assert out[["year", "account_id", "tuition_paid", "subtraction"]].values.tolist() == [["2001", "", 80.0, ""]]
    assert education.by_year(_activity(), ACCOUNTS, {}).empty
    assert education.by_year(None, None, None).empty


def test_what_a_year_put_in_above_the_limit_carries_over_and_is_subtracted_later():
    was, now = taxdata.WI_COLLEGE_SAVINGS[2025], taxdata.WI_COLLEGE_SAVINGS[2026]
    moved = _activity(
        ("edvest_alex", "2025-03-01", "contribution", str(was + 1000)),
        ("edvest_alex", "2026-03-01", "contribution", "100"),
    )
    cs = education.schedule_cs(moved, ACCOUNTS)
    first, second = cs[("2025", "alex")], cs[("2026", "alex")]
    assert [first["subtraction"], first["carryover_out"]] == [was, 1000.0]
    # the year's own deposits and the carryover together, under the limit: all of it, and nothing carries on
    assert [second["carryover_in"], second["deposited"], second["subtraction"]] == [1000.0, 100.0, 1100.0]
    assert second["carryover_out"] == 0.0 and now > 1100
    whole = education.for_return(2026, moved, ACCOUNTS)
    assert (whole["subtraction"], whole["added_back"], whole["room"]) == (1100.0, 0.0, now - 1100.0)
    assert education.for_return(2024, moved, ACCOUNTS) is None  # no Schedule CS year for anyone
    # a year with no movement between two that have some still carries over
    gap = _activity(
        ("edvest_alex", "2024-03-01", "contribution", "9000"), ("edvest_alex", "2026-03-01", "dividend", "1")
    )
    late = _activity(
        ("edvest_alex", "2024-03-01", "contribution", "9000"), ("edvest_alex", "2026-03-01", "withdrawal", "-1")
    )
    assert ("2025", "alex") not in education.schedule_cs(gap, ACCOUNTS)  # nothing moved after 2024
    years = education.schedule_cs(late, ACCOUNTS)
    assert years[("2025", "alex")]["subtraction"] == 9000 - taxdata.WI_COLLEGE_SAVINGS[2024]  # all of what carried


def test_a_withdrawal_takes_the_oldest_money_first_and_what_it_takes_within_365_days_is_added_back():
    limit = taxdata.WI_COLLEGE_SAVINGS[2025]
    moved = _activity(
        ("edvest_alex", "2025-08-01", "contribution", "9000"),
        ("edvest_alex", "2025-09-01", "contribution", "1000"),
        ("edvest_alex", "2026-06-01", "withdrawal", "-9500"),  # 9,000 of August's, then 500 of September's
        ("edvest_alex", "2026-07-01", "contribution", "200"),
    )
    lots = [("2025-08-01", 9000, True), ("2025-09-01", 1000, True)]
    assert education._within_365(lots, [("2026-06-01", 9500)]) == {("2026", "2025"): 9500.0}
    year = education.schedule_cs(moved, ACCOUNTS)[("2026", "alex")]
    # all 9,500 was put in less than 365 days before: what 2025's return subtracted of it is added back, and
    # the rest never was subtracted, so it leaves the carryover
    assert [year["within_365"], year["added_back"]] == [9500.0, float(limit)]
    carried = 10000 - limit
    assert year["carryover_in"] == carried
    assert year["subtraction"] == min(taxdata.WI_COLLEGE_SAVINGS[2026], carried + 200 - (9500 - limit))
    whole = education.for_return(2026, moved, ACCOUNTS)
    assert (whole["subtraction"], whole["added_back"]) == (year["subtraction"], float(limit))
    assert "withdrawn within 365 days of its deposit" in whole["back"] and whole["said"].startswith("Schedule CS")
    # a contribution that sat a year or more is taken first and adds nothing back
    old = _activity(
        ("edvest_alex", "2024-01-01", "contribution", "3000"),
        ("edvest_alex", "2025-09-01", "contribution", "1000"),
        ("edvest_alex", "2026-06-01", "withdrawal", "-3500"),
    )
    late = education.schedule_cs(old, ACCOUNTS)[("2026", "alex")]
    assert [late["within_365"], late["added_back"]] == [500.0, 500.0]


def test_a_rollover_in_is_money_already_saved_taken_in_its_turn_and_counted_for_nothing():
    limit = taxdata.WI_COLLEGE_SAVINGS[2025]
    moved = _activity(
        ("edvest_alex", "2025-08-01", "transfer_in", "9000"),  # rolled in from another plan
        ("edvest_alex", "2025-09-01", "contribution", "1000"),
        ("edvest_alex", "2026-06-01", "withdrawal", "-8000"),  # all of it out of what was rolled in
        ("edvest_alex", "2026-07-01", "contribution", "200"),
    )
    cs = education.schedule_cs(moved, ACCOUNTS)
    # the rollover is no contribution: 2025 subtracts its 1,000 and carries nothing over
    assert [cs[("2025", "alex")][k] for k in ("deposited", "subtraction", "carryover_out")] == [1000.0, 1000.0, 0.0]
    assert 1000 < limit
    # and the withdrawal took none of a contribution made within 365 days: nothing is added back
    year = cs[("2026", "alex")]
    assert [year["within_365"], year["added_back"], year["subtraction"]] == [0.0, 0.0, 200.0]
    # past what was rolled in, it reaches the contributions
    more = pd.concat([moved, _activity(("edvest_alex", "2026-08-01", "withdrawal", "-1500"))])
    late = education.schedule_cs(more, ACCOUNTS)[("2026", "alex")]
    assert [late["within_365"], late["added_back"]] == [500.0, 500.0]  # 1,000 of the rollover, then 500 of September's
    # the account's row still says what was rolled in
    row = education.by_year(moved, ACCOUNTS, {}).set_index(["year", "account_id"]).loc[("2025", "edvest_alex")]
    assert [row["contributed"], row["rolled_in"]] == [1000.0, 9000.0]


def test_a_typed_carryover_or_subtraction_stands_ahead_of_what_is_worked_out():
    limit = taxdata.WI_COLLEGE_SAVINGS[2026]
    moved = _activity(
        ("edvest_alex", "2025-08-01", "contribution", "9000"),
        ("edvest_alex", "2026-06-01", "withdrawal", "-9000"),
        ("edvest_alex", "2026-07-01", "contribution", "300"),
    )
    # last year's return subtracted less than the limit (a part-year return prorates it), and carried over more
    facts = _facts(
        ("2025", "input", "wi_college_savings", "alex", "2000"),
        ("2026", "input", "wi_college_carryover", "alex", "7000"),
    )
    cs = education.schedule_cs(moved, ACCOUNTS, facts)
    assert cs[("2025", "alex")]["subtraction"] == 2000.0 and cs[("2025", "alex")]["typed"] == ["wi_college_savings"]
    year = cs[("2026", "alex")]
    assert [year["carryover_in"], year["added_back"], year["typed"]] == [7000.0, 2000.0, ["wi_college_carryover"]]
    table = education.by_year(moved, ACCOUNTS, {}, facts).set_index(["year", "account_id"])
    assert table.loc[("2026", "edvest_alex"), ["typed_carryover", "typed_subtraction"]].tolist() == [7000.0, ""]
    assert table.loc[("2025", "edvest_alex"), ["typed_carryover", "typed_subtraction"]].tolist() == ["", 2000.0]
    assert year["subtraction"] == 300.0 and year["subtraction"] < limit  # 7,000 + 300 less the 7,000 never subtracted
    # two accounts for one beneficiary share one limit, and the figures are on the first
    two = _accounts(("edvest_a", "edvest", "alex", "education"), ("edvest_b", "edvest", "alex", "education"))
    both = _activity(
        ("edvest_a", "2026-01-05", "contribution", "4000"), ("edvest_b", "2026-01-05", "contribution", "4000")
    )
    out = education.by_year(both, two, {}).set_index("account_id")
    assert [out.loc["edvest_a", "subtraction"], out.loc["edvest_b", "subtraction"]] == [limit, ""]
    assert out.loc[education.ALL, "subtraction"] == limit


WHOSE = {"kids": "alex", "hobby": "sam"}  # each child's own tuition Line Item
BIRTHS = {"alex": "2015-03-01", "sam": "2011-03-01"}  # sam is 14 on 2025-09-01: grade 9 from that school year
LOW, HIGH = taxdata.WI_PRIVATE_TUITION


def test_private_school_tuition_is_each_childs_own_less_what_a_wisconsin_plan_paid_up_to_the_limit():
    paid = [
        ("2024-07-01", "kids", -9000.0),  # alex
        ("2024-02-01", "kids", 500.0),  # a refund takes away from what was paid for alex
        ("2024-07-01", "hobby", -3000.0),  # sam, under the limit
        ("2024-08-01", "gifts", -700.0),  # a tuition Line Item that is no child's own
    ]
    moved = _activity(
        ("edvest_alex", "2024-06-20", "withdrawal", "-6000"),  # what alex's Wisconsin plan paid does not count
        ("other_sam", "2024-06-20", "withdrawal", "-2000"),  # another state's plan takes nothing away
    )
    school = education.private_school(paid, WHOSE, BIRTHS, moved, ACCOUNTS)
    alex, sam = school[("2024", "alex")], school[("2024", "sam")]
    assert alex == {"paid": 8500.0, "from_plan": 6000.0, "limit": LOW, "subtraction": 2500.0, "typed_subtraction": ""}
    assert (sam["paid"], sam["from_plan"], sam["subtraction"]) == (3000.0, 0.0, 3000.0)
    assert school[("2024", education.NO_ONE)]["subtraction"] == 0.0  # whose it is has to be said first
    # with nothing from the plan the limit binds
    assert education.private_school(paid, WHOSE, BIRTHS, None, ACCOUNTS)[("2024", "alex")]["subtraction"] == LOW
    # a refund in a year with nothing paid subtracts nothing
    back = education.private_school([("2026-02-01", "kids", 900.0)], WHOSE, BIRTHS, None, ACCOUNTS)
    assert back[("2026", "alex")]["subtraction"] == 0.0
    whole = education.tuition_for_return(2024, school)
    assert whole["subtraction"] == 5500.0
    assert "alex: 2,500 of 8,500 paid less 6,000 from a Wisconsin college savings plan" in whole["said"]
    assert education.tuition_for_return(2023, school) is None
    rows = education.school_years(school)
    assert list(rows.columns) == education.SCHOOL and rows["person"].tolist() == ["", "alex", "sam"]


def test_the_year_a_pupil_moves_up_counts_each_part_under_its_limit_and_a_typed_figure_stands_ahead():
    # sam: the first half of 2025 is grade 8, and what is paid from July is grade 9
    paid = [("2025-01-10", "hobby", -6000.0), ("2025-08-01", "hobby", -2000.0)]
    sam = education.private_school(paid, WHOSE, BIRTHS, None, ACCOUNTS)[("2025", "sam")]
    assert (sam["limit"], sam["subtraction"]) == (HIGH, LOW + 2000.0)  # the first part up to its limit, all the second
    more = education.private_school([*paid, ("2025-09-01", "hobby", -5000.0)], WHOSE, BIRTHS, None, ACCOUNTS)
    assert more[("2025", "sam")]["subtraction"] == HIGH  # the whole year stops at the higher limit
    after = education.private_school([("2026-01-10", "hobby", -12000.0)], WHOSE, BIRTHS, None, ACCOUNTS)
    assert after[("2026", "sam")] | {"paid": 0} == {
        "paid": 0,
        "from_plan": 0.0,
        "limit": HIGH,
        "subtraction": HIGH,
        "typed_subtraction": "",
    }
    # a child with no birth date is held to the lower limit
    assert education.private_school(paid, WHOSE, {}, None, ACCOUNTS)[("2025", "sam")]["subtraction"] == LOW
    typed = _facts(("2025", "estimate", education.TUITION, "sam", "1234"))
    mine = education.private_school(paid, WHOSE, BIRTHS, None, ACCOUNTS, typed)[("2025", "sam")]
    assert (mine["subtraction"], mine["typed_subtraction"]) == (1234.0, 1234.0)
    assert (
        "sam: 1,234 of 8,000 paid, your figure" in education.tuition_for_return(2025, {("2025", "sam"): mine})["said"]
    )


def test_a_year_after_the_last_limit_on_file_takes_that_limit_and_carries_on():
    last = max(taxdata.WI_COLLEGE_SAVINGS)
    assert taxdata.wi_college_limit(last + 1) == taxdata.WI_COLLEGE_SAVINGS[last]
    assert taxdata.wi_college_limit(min(taxdata.WI_COLLEGE_SAVINGS) - 1) is None
    moved = _activity(
        ("edvest_alex", f"{last}-03-01", "contribution", "9000"),
        ("edvest_alex", f"{last + 1}-03-01", "contribution", "100"),
    )
    cs = education.schedule_cs(moved, ACCOUNTS)
    limit = taxdata.WI_COLLEGE_SAVINGS[last]
    assert cs[(str(last + 1), "alex")]["carryover_in"] == 9000 - limit  # the carryover is not lost at the new year
    assert cs[(str(last + 1), "alex")]["subtraction"] == min(limit, 9000 - limit + 100)
