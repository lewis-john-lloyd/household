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
