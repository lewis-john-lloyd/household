"""The editor tables compute publishes for the views."""

import pandas as pd

from household import budget, editor, schema


def table(name, *records):
    return pd.DataFrame(list(records), columns=list(schema.table(schema.LEDGER, name).columns)).fillna("")


def actuals(*rows):
    return pd.DataFrame(list(rows), columns=["month", "line_item", "spend"])


def test_each_budget_line_is_its_row_in_force_in_words_with_this_month_and_a_year_of_spending():
    rules = table(
        "budget_rules",
        {
            "line": "groceries",
            "effective": "2025-01-01",
            "line_item": "food",
            "rule": "fixed",
            "amount": "500",
            "per": "monthly",
        },
        {
            "line": "groceries",
            "effective": "2026-01-01",
            "line_item": "food",
            "rule": "fixed",
            "amount": "600",
            "per": "monthly",
        },
        {"line": "books", "effective": "2025-01-01", "line_item": "media", "rule": "lookback", "amount": "20"},
        {"line": "books", "effective": "2026-01-01", "rule": "end"},
        {"line": "camp", "effective": "2026-06-01", "line_item": "kids", "rule": "scheduled", "amount": "90"},
    )
    spent = actuals(
        ("2025-12", "food", 70.0), ("2025-02", "food", 30.0), ("2024-12", "food", 999.0), ("2025-11", "media", 12.0)
    )
    targets = budget.targets(rules, spent, "2026-01")
    out = editor.budget_lines(rules, targets, spent, "2026-01").set_index("line")
    assert out.at["groceries", "amount"] == "600" and out.at["groceries", "in_words"] == "600.00 a month"
    assert out.at["groceries", "this_month"] == 600 and out.at["groceries", "last_12_months"] == 100
    assert (out.at["books", "in_force"], out.at["books", "in_words"]) == ("ended", "ended 2026-01-01")
    assert out.at["books", "spends_from"] == "media" and out.at["books", "last_12_months"] == 12
    assert out.at["camp", "in_force"] == "scheduled only" and out.at["camp", "scheduled"] == "2026-06-01 90.00"


def test_rules_in_words():
    assert editor.in_words({"rule": "seasonal", "amount": "40", "per": "monthly", "effective": ""}) == (
        "what the same three months a year earlier spent, plus 0.25 standard deviations; 40.00 a month until "
        "there is history"
    )
    assert editor.in_words({"rule": "sinking_fund", "amount": "1200", "per": "annually", "effective": ""}) == (
        "set aside 1,200.00 a year, spent from a running balance"
    )


def test_settings_in_force_are_the_last_row_per_key():
    rules = table(
        "payee_rules",
        {"pattern": "ACME", "line_item": "food", "effective": "2025-01-01"},
        {"pattern": "ACME", "line_item": "", "effective": "2026-01-01"},
        {"pattern": "^CHECK", "line_item": "", "effective": "2025-01-01", "ask": "TRUE"},
    )
    out = editor.payee_rules(rules).set_index("pattern")
    assert out.at["ACME", "status"] == "stopped" and out.at["^CHECK", "status"] == "in force"
    params = table(
        "parameters",
        {"jurisdiction": "household", "key": "transfer_account", "value": "checking"},
        {"jurisdiction": "federal", "key": "rate", "value": "1"},
        {"jurisdiction": "household", "key": "transfer_account", "value": "savings"},
    )
    out = editor.parameters(params).set_index("key")
    assert out.at["transfer_account", "value"] == "savings" and "rate" not in out.index
    # every known setting shows, set or not, with what it is for
    assert out.at["payroll_url", "source"] == "not set" and "W-4" in out.at["payroll_url", "about"]
    assert "before an account's history" in out.at["transfer_account", "about"]
    assert (out.at["payroll_url", "group"], out.at["transfer_account", "group"]) == ("Pay and withholding", "Books")


def test_no_settings_yet_publishes_empty_tables_with_their_columns():
    books = {
        "rules": table("payee_rules"),
        "line_items": table("line_items"),
        "aliases": table("line_item_aliases"),
        "parameters": table("parameters"),
    }
    out = editor.publish(
        books, None, table("budget_rules"), pd.DataFrame(columns=budget.TARGET_COLUMNS), actuals(), "2026-01"
    )
    for name, df in out.items():
        assert list(df.columns) == [c for c in schema.table(schema.REPORTS, name).columns if c != "run_id"]


def test_each_scheduled_amount_in_force_is_published_once_per_line_and_date():
    rules = pd.DataFrame(
        [
            {"line": "camp", "effective": "2026-06-01", "line_item": "kids", "rule": "scheduled", "amount": "90"},
            {"line": "camp ", "effective": "2026-06-01", "line_item": "kids", "rule": "scheduled", "amount": "0"},
            {"line": "camp", "effective": "2026-07-01", "line_item": "kids", "rule": "scheduled", "amount": "40"},
            {"line": "groceries", "effective": "2026-01-01", "line_item": "food", "rule": "fixed", "amount": "500"},
        ]
    )
    out = editor.scheduled(rules)
    assert out[["line", "effective", "amount"]].values.tolist() == [
        ["camp", "2026-06-01", "0"],
        ["camp", "2026-07-01", "40"],
    ]
    assert list(out.columns) == [c for c in schema.table(schema.REPORTS, "editor_scheduled").columns if c != "run_id"]


def test_each_line_item_names_the_loan_whose_payment_splits_into_it():
    cats = pd.DataFrame(
        [{"line_item": c, "group": "home", "priority": "high"} for c in ("interest", "principal", "hobby")]
    )
    params = pd.DataFrame(
        [
            {
                "jurisdiction": "household",
                "key": "loan_split:acme_loan",
                "value": "interest=interest, principal=principal, hobby=20",
                "source": "web",
            }
        ]
    )
    out = editor.line_items(cats, params)
    assert dict(zip(out["line_item"], out["loan"])) == {
        "hobby": "acme_loan",
        "interest": "acme_loan",
        "principal": "acme_loan",
    }
    assert set(editor.line_items(cats, None)["loan"]) == {""}


def test_a_settings_history_is_every_value_it_has_had_in_order_with_its_day():
    params = pd.DataFrame(
        [
            {"year": "", "jurisdiction": "household", "key": "transfer_account", "value": "checking", "source": "seed"},
            {"year": "2026", "jurisdiction": "federal", "key": "rate", "value": "0.1", "source": "law"},
            {"year": "", "jurisdiction": "household", "key": "vest_rate", "value": "0.22", "source": "seed"},
            {"year": "", "jurisdiction": "household", "key": "transfer_account", "value": "savings", "source": "web"},
            {
                "year": "",
                "jurisdiction": "household",
                "key": "transfer_account",
                "value": "brokerage",
                "source": "web 2026-11-13",
            },
        ]
    )
    h = editor.parameter_history(params)
    assert h.values.tolist() == [
        ["transfer_account", 1, "checking", "seed"],
        ["vest_rate", 1, "0.22", "seed"],
        ["transfer_account", 2, "savings", "web"],  # saved before rows kept their day
        ["transfer_account", 3, "brokerage", "web 2026-11-13"],
    ]  # the household's own settings only, in the ledger's order
    assert editor.parameter_history(None).empty
