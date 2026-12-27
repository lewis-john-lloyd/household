"""The year's tax figures as booked: what the books can say, what stands in for a typed estimate, and the
overview's rows."""

import pandas as pd

from household import projection, schema, tax, taxbook, wisconsin
from test_care import HOUSE, line
from test_projection import stubs_through

PARAMS = pd.DataFrame(
    [
        {"jurisdiction": "household", "key": k, "value": v}
        for k, v in (
            ("tax_mortgage_interest_categories", "household"),
            ("tax_property_tax_categories", "misc"),
            ("tax_interest_categories", "transfer"),
            ("dcfsa_categories", "kids"),
            ("medical_categories", "media"),
        )
    ],
    columns=list(schema.table(schema.LEDGER, "parameters").columns),
).fillna("")
CATEGORIES = pd.DataFrame({"category": ["gifts", "kids"], "group": ["giving", "family"], "priority": ["", ""]})
ACCOUNTS = pd.DataFrame({"account_id": ["broker", "ira"], "tax_treatment": ["taxable", "roth"]})
ACTIVITY = pd.DataFrame(
    [
        {"account_id": "broker", "date": "2013-03-01", "kind": "dividend", "amount": 40},
        {"account_id": "broker", "date": "2013-06-01", "kind": "reinvest", "amount": -30},
        {"account_id": "broker", "date": "2013-06-01", "kind": "interest", "amount": 5},
        {"account_id": "broker", "date": "2012-06-01", "kind": "dividend", "amount": 99},  # another year
        {"account_id": "ira", "date": "2013-06-01", "kind": "dividend", "amount": 500},  # not taxable
    ]
)


def typed(i, date, payee, amount, what, **more):
    return line(i, date, payee, amount, category=what) | {"type": what, "status": "decided", "decided_by": "you"} | more


LINES = pd.DataFrame(
    [
        typed(1, "2013-01-05", "WILLOW ST", -900.0, "household"),
        typed(2, "2013-07-05", "WILLOW ST", -300.0, "misc"),
        typed(3, "2013-02-01", "ACME WIDGETS", 10.0, "transfer"),  # bank interest: money in
        typed(4, "2013-03-01", "QUILL & INK", -80.0, "media"),
        typed(5, "2013-06-01", "PAGE TURNER BOOKS", -600.0, "kids", tax_eligible="yes"),
        typed(6, "2013-06-08", "PAGE TURNER BOOKS", -200.0, "kids"),
        typed(7, "2012-06-08", "WILLOW ST", -700.0, "household"),  # another year
    ]
)
NONE = pd.DataFrame(columns=["proposal_key", "kind", "decided_at", "decision", "note"])


def test_booked_is_what_the_books_can_say_and_leaves_out_what_they_cannot():
    had = taxbook.booked(2013, LINES, PARAMS, NONE, CATEGORIES, ACTIVITY, ACCOUNTS, HOUSE)
    lines = had.pop("care_lines")
    assert had == {
        "mortgage_interest": 900.0,
        "real_estate_tax": 300.0,
        "taxable_interest": 15.0,
        "ordinary_dividends": 70.0,
        "medical": 80.0,
        "care_paid": 800.0,
        "care_expenses": 600.0,
        "care_unmarked": 200.0,
        "care_persons": 1,
    }  # no charity: no recipient is marked deductible
    assert lines["txn_id"].tolist() == ["t5", "t6"]
    assert set(taxbook.booked(2011, LINES, PARAMS, NONE, CATEGORIES, ACTIVITY, ACCOUNTS, HOUSE)) == {
        "care_lines",
        "care_paid",
        "care_expenses",
        "care_unmarked",
        "care_persons",
    }  # nothing booked that year, and one child under 13


def test_a_booked_figure_stands_in_for_the_estimate_and_care_earns_both_credits():
    stubs = stubs_through(24)
    facts = pd.DataFrame(
        [
            {"year": "2026", "kind": "estimate", "key": "charity", "person": "", "value": "5000"},
            {"year": "2026", "kind": "estimate", "key": "mortgage_interest", "person": "", "value": "9000"},
        ],
        columns=["year", "kind", "key", "person", "value", "source_doc"],
    ).fillna("")
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    plain, _ = projection.inputs_for(2026, stubs, sales, facts)
    assert (plain["charity"], plain["mortgage_interest"], "care_credit" in plain) == (5000, 9000, False)
    had = {"mortgage_interest": 12000.0, "taxable_interest": 50.0, "care_expenses": 9000.0, "care_persons": 2}
    i, pos = projection.inputs_for(2026, stubs, sales, facts, booked=had)
    assert (i["charity"], i["mortgage_interest"], i["taxable_interest"]) == (5000, 12000.0, 50.0)  # no booked charity
    credit = i["care_credit"]
    benefits = sum(p["dependent_care"] for p in pos.values())
    assert credit["excluded"] == round(min(benefits, 9000.0))
    assert credit["wi"] == round((9000 - credit["excluded"]) * credit["rate"])
    assert i["nonrefundable_credits"] == credit["federal"] and i["wi_care_credit"] == credit["wi"]
    federal = tax.federal_return(i, 2026)
    state = wisconsin.wisconsin_return({**i, "federal_agi": federal["11a"]}, 2026)
    without = wisconsin.wisconsin_return({**i, "wi_care_credit": 0, "federal_agi": federal["11a"]}, 2026)
    assert state["wi_care_credit"] == credit["wi"]
    assert without["wi_net_tax"] - state["wi_net_tax"] == credit["wi"]

    targets = pd.DataFrame(
        {"month": ["2026-01", "2026-02", "2025-12"], "category": ["kids"] * 3, "target": [100, 100, 7]}
    )
    booked = had | {"care_paid": 9500.0, "care_unmarked": 500.0}
    table = taxbook.overview(2026, booked, i, federal, state, targets, PARAMS, CATEGORIES).set_index("key")
    assert table.index.tolist() == [
        "charity", "state_income_tax", "real_estate_tax", "salt", "mortgage_interest", "deduction", "care",
        "medical", "capital_gains", "investment_income",
    ]  # fmt: skip
    assert table.loc["care", ["budgeted", "booked", "counts"]].tolist() == [
        200.0,
        9500.0,
        credit["federal"] + credit["wi"],
    ]
    assert "500 is not marked tax eligible yet" in table.loc["care", "note"]
    assert table.loc["mortgage_interest", "booked"] == 12000.0
    assert table.loc["charity", "booked"] == "" and "a typed estimate of " in table.loc["charity", "note"]
    assert table.loc["deduction", "counts"] == federal["12e"]
