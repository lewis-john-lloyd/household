import json
from pathlib import Path

import pandas as pd
import pytest

from household import budget

RULES = ["line", "effective", "line_item", "account", "priority", "rule", "amount", "per", "note"]


def rules(*rows):
    return pd.DataFrame(rows, columns=RULES)


def actuals(rows):
    return pd.DataFrame(rows, columns=["month", "line_item", "spend"])


def by(df, *keys):
    return df.set_index(list(keys))


def test_fixed_amounts_normalize_to_a_month():
    out = by(
        budget.targets(
            rules(
                ["gifts", "2026-01-01", "gifts", "bills", "high", "fixed", "60", "monthly", ""],
                ["media", "2026-01-01", "media", "bills", "low", "fixed", "120", "biweekly", ""],
                ["registration", "2026-01-01", "kids", "yearly", "high", "fixed", "36", "annually", ""],
                ["misc", "2026-01-01", "misc", "bills", "high", "fixed", "170", "semi_annually", ""],
            ),
            None,
            "2026-01",
        ),
        "line",
    )
    assert out["target"].to_dict() == {"media": 260.0, "gifts": 60.0, "registration": 3.0, "misc": 28.33}


def test_changes_take_effect_from_their_month_and_end_stops_a_line():
    out = budget.targets(
        rules(
            ["gifts", "2026-01-01", "gifts", "bills", "high", "fixed", "60", "monthly", ""],
            ["gifts", "2026-03-15", "gifts", "bills", "high", "fixed", "75", "monthly", "new plan"],
            ["gifts", "2026-05-01", "gifts", "bills", "high", "end", "", "", "cancelled"],
        ),
        None,
        "2026-06",
    )
    assert out[["month", "target"]].values.tolist() == [
        ["2026-01", 60.0],
        ["2026-02", 60.0],
        ["2026-03", 75.0],
        ["2026-04", 75.0],
    ]


def test_seasonal_uses_the_three_months_centered_a_year_earlier():
    history = actuals(
        [
            ["2025-09", "food", 900.0],
            ["2025-10", "food", 1000.0],
            ["2025-11", "food", 1100.0],
            ["2025-12", "food", 5000.0],
        ]
    )
    out = by(
        budget.targets(
            rules(["food", "2026-10-01", "food", "bills", "high", "seasonal", "1500", "monthly", ""]),
            history,
            "2026-10",
        ),
        "month",
    )
    assert out.loc["2026-10", "target"] == pytest.approx(1000 + 0.25 * 100)  # sd of 900, 1000, 1100 is 100
    assert "2025-09 to 2025-11" in out.loc["2026-10", "basis"]


def test_lookback_uses_the_twelve_months_before():
    months = [f"{y}-{m:02d}" for y, m in [(2025, 10), (2025, 11), (2025, 12)] + [(2026, m) for m in range(1, 10)]]
    history = actuals([[m, "food", 1000.0 + 10 * i] for i, m in enumerate(months)] + [["2026-10", "food", 9999.0]])
    out = budget.targets(
        rules(["food", "2026-10-01", "food", "bills", "high", "lookback", "1500", "monthly", ""]), history, "2026-10"
    )
    values = pd.Series([1000.0 + 10 * i for i in range(12)])
    assert out["target"].tolist() == [pytest.approx(round(values.mean() + 0.25 * values.std(), 2))]
    assert "2025-10 to 2026-09" in out["basis"].iloc[0]


def test_trailing_uses_the_four_months_before():
    history = actuals(
        [
            ["2026-05", "petrol", 9999.0],
            ["2026-06", "petrol", 100.0],
            ["2026-07", "petrol", 200.0],
            ["2026-08", "petrol", 300.0],
            ["2026-10", "petrol", 9999.0],
        ]
    )  # September spent nothing
    out = budget.targets(
        rules(["petrol", "2026-10-01", "petrol", "bills", "high", "trailing", "500", "monthly", ""]), history, "2026-10"
    )
    values = [100.0, 200.0, 300.0, 0.0]
    mean, sd = sum(values) / 4, pd.Series(values).std()
    assert out["target"].tolist() == [pytest.approx(round(mean + 0.25 * sd, 2))]
    assert "2026-06 to 2026-09" in out["basis"].iloc[0]


def test_trailing_falls_back_without_recent_history():
    out = budget.targets(
        rules(["petrol", "2026-10-01", "petrol", "bills", "high", "trailing", "500", "monthly", ""]),
        actuals([]),
        "2026-10",
    )
    assert out["target"].tolist() == [500.0] and "fallback" in out["basis"].iloc[0]


def test_lookback_falls_back_without_history():
    out = budget.targets(
        rules(["food", "2026-10-01", "food", "bills", "high", "lookback", "1500", "monthly", ""]),
        actuals([]),
        "2026-10",
    )
    assert out["target"].tolist() == [1500.0] and "fallback" in out["basis"].iloc[0]


def test_scheduled_amounts_land_in_their_month():
    out = budget.targets(
        rules(
            ["school", "2026-08-01", "kids", "school", "high", "scheduled", "7500", "", "fall"],
            ["school", "2027-01-01", "kids", "school", "high", "scheduled", "7500", "", "spring"],
        ),
        None,
        "2027-01",
    )
    assert out[["month", "target"]].values.tolist() == [["2026-08", 7500.0], ["2027-01", 7500.0]]


def test_a_bad_amount_is_a_warning_not_an_error():
    out = budget.targets(
        rules(["gym", "2026-01-01", "hobby", "hobby", "low", "fixed", "abc", "monthly", ""]), None, "2026-01"
    )
    assert out["target"].tolist() == [0.0] and "no usable amount" in out["basis"].iloc[0]


def test_versus_and_sinking_funds():
    planned = budget.targets(
        rules(
            ["food", "2026-01-01", "food", "bills", "high", "fixed", "1000", "monthly", ""],
            ["repairs", "2026-01-01", "kids", "emergency", "high", "sinking_fund", "1200", "annually", ""],
        ),
        None,
        "2026-03",
    )
    spent = actuals(
        [
            ["2026-01", "food", 900.0],
            ["2026-02", "food", 1100.0],
            ["2026-02", "kids", 250.0],
            ["2026-02", "hobby", 40.0],
            ["2026-02", "transfer", 500.0],
            ["2026-02", "pay", -4000.0],
            ["2026-02", "misc", -9000.0],
        ]
    )
    cats = pd.DataFrame(
        {"line_item": ["food", "kids", "pay"], "group": ["food", "family", "income"], "priority": ["high", "high", ""]}
    )
    v = by(budget.versus(planned, spent, cats), "month", "line_item")
    assert v.loc[("2026-02", "food"), ["target", "actual", "remaining"]].tolist() == [1000.0, 1100.0, -100.0]
    assert v.loc[("2026-02", "hobby"), ["target", "actual", "priority"]].tolist() == [0.0, 40.0, ""]
    assert v.loc[("2026-01", "kids"), "group"] == "family"
    assert not {"transfer", "pay", "misc"} & set(v.index.get_level_values("line_item"))
    s = budget.sinking_funds(planned, spent)
    assert s["balance"].tolist() == [100.0, -50.0, 50.0]


def test_an_annual_fund_starts_each_year_from_zero():
    planned = budget.targets(
        rules(["repairs", "2025-11-01", "kids", "emergency", "high", "sinking_fund", "1200", "annually", ""]),
        None,
        "2026-02",
    )
    spent = actuals([["2025-12", "kids", 50.0], ["2026-01", "kids", 30.0]])
    s = budget.sinking_funds(planned, spent).set_index("month")["balance"]
    assert s.loc["2025-11"] == 100.0 and s.loc["2025-12"] == 150.0  # the first year: set aside, less spent
    assert s.loc["2026-01"] == 70.0  # January starts from zero: nothing carried from December
    assert s.loc["2026-02"] == 170.0


def test_budget_rules_seed_keys_on_line_and_date():
    from household.parsers import seed

    text = (
        "line,effective,line_item,account,priority,rule,amount,per,note\n"
        "school,2026-08-01,kids,school,high,scheduled,7500,,fall\n"
        "school,2027-01-01,kids,school,high,scheduled,7500,,spring\n"
    )
    assert seed.parse(text).keys == {"budget_rules": ["line", "effective"]}


def test_a_line_name_with_stray_spaces_or_symbols_is_still_one_line():
    out = budget.targets(
        rules(
            ["Kids' food & snacks", "2026-01-01", "food", "bills", "high", "fixed", "100", "monthly", ""],
            ["Kids' food & snacks ", "2026-03-01", "food", "bills", "high", "end", "", "", ""],
        ),
        None,
        "2026-04",
    )
    assert out["line"].unique().tolist() == ["Kids' food & snacks"]
    assert out["month"].tolist() == ["2026-01", "2026-02"]


def test_a_billed_line_lands_whole_in_the_months_its_bill_comes():
    out = budget.targets(
        rules(["water", "2026-02-01", "household", "bills", "high", "billed", "90", "quarterly", ""]), None, "2026-08"
    )
    got = dict(zip(out["month"], out["target"]))  # no bills paid yet: the line's start is the first bill's month
    assert got == {
        "2026-02": 90.0,
        "2026-03": 0.0,
        "2026-04": 0.0,
        "2026-05": 90.0,
        "2026-06": 0.0,
        "2026-07": 0.0,
        "2026-08": 90.0,
    }
    weekly = budget.targets(
        rules(["water", "2026-02-01", "household", "bills", "high", "billed", "10", "weekly", ""]), None, "2026-02"
    )
    assert round(weekly["target"].iloc[0], 2) == round(10 * 52 / 12, 2)  # no month of its own: spread


def test_a_billed_line_finds_its_months_from_the_bills_paid():
    paid = actuals([["2026-01", "household", 88], ["2026-04", "household", 91]])
    out = budget.targets(
        rules(["water", "2026-02-01", "household", "bills", "high", "billed", "90", "quarterly", ""]), paid, "2026-08"
    )
    got = dict(zip(out["month"], out["target"]))
    assert got == {
        "2026-02": 0.0,
        "2026-03": 0.0,
        "2026-04": 90.0,
        "2026-05": 0.0,
        "2026-06": 0.0,
        "2026-07": 90.0,
        "2026-08": 0.0,
    }
    assert out.loc[out["month"] == "2026-05", "basis"].iloc[0] == (
        "billed: 90.00 quarterly, not due this month (the last bill 2026-04)"
    )


def test_a_loan_line_budgets_its_part_of_each_months_scheduled_payment():
    from household import mortgage

    loan = {"loan_id": "home", "originated": "2019-12-15", "principal": "200000", "rate": "6", "term_months": "360"}
    sched, _ = mortgage.schedule(pd.DataFrame([loan]), None, None, "2020-03")
    splits = {"home": [("household", "interest"), ("misc", "principal"), ("family", 50.0)]}
    parts = budget.loan_parts(sched, splits)
    assert parts[("household", "2020-02")] == (1000.0, "interest")
    assert parts[("misc", "2020-03")] == (200.1, "principal")
    # one Line Item named for both holds the two together
    one = budget.loan_parts(sched, {"home": [("household", "interest"), ("household", "principal")]})
    assert one[("household", "2020-03")] == (1199.1, "principal and interest")
    # and so do two parts whose Line Items were since counted under one
    counted = budget.loan_parts(sched, splits, {"household": "hobby", "misc": "hobby"})
    assert counted[("hobby", "2020-03")] == (1199.1, "principal and interest")
    assert ("household", "2020-03") not in counted and ("misc", "2020-03") not in counted
    out = by(
        budget.targets(
            rules(
                ["interest", "2020-02-01", "household", "", "high", "loan", "", "monthly", ""],
                ["principal", "2020-02-01", "misc", "", "high", "loan", "", "monthly", ""],
                ["cover", "2020-02-01", "family", "", "high", "fixed", "50", "monthly", ""],
                ["odd", "2020-02-01", "food", "", "low", "loan", "", "monthly", ""],
            ),
            None,
            "2020-03",
            loan=parts,
        ),
        "line",
        "month",
    )
    assert out.loc[("interest", "2020-03"), "target"] == 999.0  # the balance fell, so did the interest
    assert out.loc[("principal", "2020-02"), "basis"] == "loan: scheduled principal 199.10"
    assert out.loc[("odd", "2020-02"), "target"] == 0.0  # no loan part for its category


def test_a_floating_targets_working_lists_each_month_it_averages_and_what_one_offs_left_out():
    usual = actuals(
        [["2026-06", "petrol", 40.0], ["2026-07", "petrol", 60.0], ["2026-08", "petrol", 50.0]]
    )  # September spent nothing
    every = actuals([["2026-06", "petrol", 40.0], ["2026-07", "petrol", 90.0], ["2026-08", "petrol", 50.0]])
    planned = budget.targets(
        rules(
            ["petrol", "2026-10-01", "petrol", "bills", "high", "trailing", "", "monthly", ""],
            ["gifts", "2026-10-01", "gifts", "bills", "high", "fixed", "60", "monthly", ""],
        ),
        usual,
        "2026-10",
    )
    work = budget.target_inputs(planned, usual, every, "2026-10")
    assert list(work.columns) == budget.INPUT_COLUMNS
    assert work[["month", "line", "input", "spend", "left_out"]].values.tolist() == [
        ["2026-10", "petrol", "2026-06", 40.0, 0.0],
        ["2026-10", "petrol", "2026-07", 60.0, 30.0],  # a 30 line marked one-off
        ["2026-10", "petrol", "2026-08", 50.0, 0.0],
        ["2026-10", "petrol", "2026-09", 0.0, 0.0],  # a month with no spending counts as zero
    ]  # the fixed line has no working
    row = work.iloc[0]
    values = pd.Series([40.0, 60.0, 50.0, 0.0])
    assert row["mean"] == pytest.approx(values.mean()) and row["spread"] == pytest.approx(round(values.std(), 2))
    assert row["sigma"] == budget.LOOKBACK_SIGMA
    # the working's value is the target the line was given: one formula for both
    assert row["value"] == planned.set_index("line").loc["petrol", "target"]


def test_a_floating_target_that_fell_back_to_its_amount_or_is_before_since_has_no_working():
    planned = budget.targets(
        rules(["petrol", "2026-09-01", "petrol", "bills", "high", "trailing", "45", "monthly", ""]),
        actuals([["2026-09", "petrol", 40.0]]),
        "2026-10",
    )  # September: no history, so its amount; October: September's spending
    assert budget.target_inputs(planned, actuals([["2026-09", "petrol", 40.0]]), None, "2026-01")[
        "month"
    ].unique().tolist() == ["2026-10"]
    assert budget.target_inputs(planned, actuals([["2026-09", "petrol", 40.0]]), None, "2026-11").empty
    work = budget.target_inputs(planned, actuals([["2026-09", "petrol", 40.0]]), None, "2026-01")
    assert work["left_out"].tolist() == [0.0, 0.0, 0.0, 0.0]  # with no actuals to compare, nothing was left out


def test_the_floating_formula_matches_the_fixture_the_views_preview_checks_too():
    # the same file is read by web/test/shape.test.ts for the page's preview (floatingValue)
    doc = json.loads((Path(__file__).parent / "fixtures" / "floating_targets.json").read_text())
    for case in doc["cases"]:
        months = [str(i) for i in range(len(case["values"]))]
        _, mean, spread, value = budget.history("x", months, dict(zip([("x", m) for m in months], case["values"])))
        assert case["sigma"] == budget.LOOKBACK_SIGMA, case["why"]
        assert (mean, spread, value) == pytest.approx((case["mean"], case["spread"], case["value"])), case["why"]


def test_the_months_ahead_of_now_are_budgeted_the_averaging_lines_at_this_month_s_target():
    history = actuals([["2026-07", "petrol", 40.0], ["2026-08", "petrol", 60.0], ["2026-09", "petrol", 50.0]])
    out = by(
        budget.targets(
            rules(
                ["petrol", "2026-09-01", "petrol", "bills", "high", "trailing", "", "monthly", ""],
                ["gifts", "2026-01-01", "gifts", "yearly", "low", "fixed", "1200", "annually", ""],
                ["lessons", "2026-12-01", "kids", "school", "high", "scheduled", "90", "", ""],
            ),
            history,
            "2026-12",
            now="2026-10",
        ),
        "month",
        "line",
    )
    # a trailing line's months ahead keep October's target: November's average would count a month not over
    assert out.loc[("2026-11", "petrol"), "target"] == out.loc[("2026-12", "petrol"), "target"]
    assert out.loc[("2026-11", "petrol"), "target"] == out.loc[("2026-10", "petrol"), "target"]
    assert "as 2026-10" in out.loc[("2026-12", "petrol"), "basis"]
    # a fixed line and a scheduled amount are worked out for their own months, so the year adds up whole
    assert out.xs("gifts", level="line")["target"].sum() == 1200
    assert out.loc[("2026-12", "lessons"), "target"] == 90


def test_a_bill_can_be_budgeted_at_the_average_of_its_last_bills():
    history = actuals(
        [["2026-01", "water", 60.0], ["2026-04", "water", 90.0], ["2026-07", "water", 30.0], ["2026-10", "water", 0]]
    )
    out = by(
        budget.targets(
            rules(["water", "2026-01-01", "water", "bills", "high", "billed_average", "", "quarterly", ""]),
            history,
            "2026-11",
        ),
        "month",
    )["target"]
    # due in the bills' months (every third from the last one, July), at the average of the three before it
    assert out["2026-10"] == 60.0
    assert out["2026-11"] == 0.0
    assert out["2026-07"] == 75.0  # January and April: only two bills came before it
    assert out["2026-01"] == 0.0  # nothing to average yet
