"""The Taxes overview: one-off pay found on the stubs, what it did to the bottom line, and what another 1,000
of each thing still decided would do."""

import pandas as pd

from household import projection, taxlevers, withholding
from test_projection import stubs_through, vest_stub

FACTS = pd.DataFrame(columns=["year", "kind", "key", "person", "value", "source_doc"])
SALES = pd.DataFrame(columns=["sale_date", "gain", "term"])
CATEGORIES = pd.DataFrame({"category": ["gifts"], "group": ["giving"], "priority": [""]})
TARGETS = pd.DataFrame({"month": ["2026-01", "2026-02"], "category": ["gifts", "gifts"], "target": [50, 50]})


def named(rows, income):
    return [{**r, "line_item": income} if r["kind"] == "income" else r for r in rows]


def year_of_stubs():
    """Twenty paychecks, three vests, a bonus, and a taxable reimbursement."""
    extra = (
        vest_stub("2026-07-15", "v1")
        + vest_stub("2026-08-14", "v2")
        + named(vest_stub("2026-03-13", "b1", base=2_000.0), "Annual Bonus")
        + named(vest_stub("2026-09-17", "v3", base=3_000.0), "Stock Award")
        + named(vest_stub("2026-09-18", "s1", base=30.0), "Gym")
    )
    return pd.concat([stubs_through(20), pd.DataFrame(extra)], ignore_index=True)


def estimates(**values):
    rows = [{"year": "2026", "kind": "estimate", "key": k, "person": "", "value": str(v)} for k, v in values.items()]
    return pd.DataFrame(rows, columns=list(FACTS.columns)).fillna("")


def overview(facts=FACTS, sales=SALES, had=None):
    stubs = year_of_stubs()
    i, pos = projection.inputs_for(2026, stubs, sales, facts)
    flat, _ = projection.inputs_for(2026, stubs, sales, facts, {"stock_price": 0.0})
    paid = taxlevers.one_off(2026, stubs, withholding.backtest(stubs))
    plans = projection.elections(2026, stubs)
    table = taxlevers.table(2026, i, flat, None, pos, paid, had or {}, TARGETS, CATEGORIES, plans)
    return table.set_index("key"), i, flat, pos, paid


def test_a_stub_says_which_one_off_pay_it_is_by_its_income_line():
    stubs = year_of_stubs()
    paid = taxlevers.one_off(2026, stubs, withholding.backtest(stubs))
    vests, bonus, other = paid[taxlevers.VESTS], paid[taxlevers.BONUS], paid[taxlevers.OTHER]
    assert (vests["stubs"], vests["pay"], vests["wages"]) == (3, 13_000.0, 13_000.0)
    assert vests["federal"] == 13_000 * 0.22 and vests["days"] == {"2026-07-15", "2026-08-14", "2026-09-17"}
    assert (bonus["stubs"], bonus["pay"], bonus["by_person"]) == (1, 2_000.0, {"alex": 2_000.0})
    assert (other["stubs"], other["pay"]) == (1, 30.0)  # neither stock nor a bonus
    assert taxlevers.one_off(2025, stubs, withholding.backtest(stubs))[taxlevers.VESTS]["stubs"] == 0


def test_what_one_off_pay_did_is_the_returns_worked_again_without_it():
    table, i, flat, pos, paid = overview()
    assert table.index.tolist() == ["vests", "bonus", "other_pay", "capital_gains", "charity", "pre_tax"]
    assert table["section"].tolist() == ["moved", "moved", "moved", "decide", "decide", "decide"]
    assert table["label"].tolist()[:3] == ["Vests", "Bonus", "Other one-off pay"]
    base = taxlevers.owed(i, 2026)[0]
    to_come = sum(v["vest_wages_left"] for v in pos.values())
    assert to_come > 0 and table.loc["vests", "amount"] == round(13_000 + to_come)
    without = taxlevers.without(flat, paid[taxlevers.VESTS])
    assert without["wages"] == i["wages"] - 13_000 - to_come
    assert table.loc["vests", "effect"] == base - taxlevers.owed(without, 2026)[0]
    assert "on 3 vest days so far" in table.loc["vests", "note"] and "to come in" in table.loc["vests", "note"]
    assert (table.loc["bonus", "amount"], table.loc["other_pay", "amount"]) == (2_000, 30)
    assert table.loc["bonus", "effect"] == base - taxlevers.owed(taxlevers.without(i, paid[taxlevers.BONUS]), 2026)[0]
    # the tax a bonus adds, less what was withheld on it, is what it moved
    adds = table.loc["bonus", "effect"] + round(2_000 * 0.22)
    assert (
        f"It adds about {adds:,.0f} of tax, and {2_000 * 0.22:,.0f} was withheld on it." in table.loc["bonus", "note"]
    )


def test_each_thing_still_decided_says_what_another_thousand_does():
    table, i, _, _, _ = overview()
    base = taxlevers.owed(i, 2026)[0]
    more = lambda **k: taxlevers.owed({**i, **{a: i.get(a, 0) + b for a, b in k.items()}}, 2026)[0] - base  # noqa: E731
    assert table.loc["capital_gains", "effect"] == more(capital_gain_long=1000) >= 0
    assert table.loc["capital_gains", "amount"] == 0 and "A 1,000 loss saves" in table.loc["capital_gains", "note"]
    assert table.loc["pre_tax", "effect"] == more(wages=-1000) < 0
    assert "401(k) elective deferral: 7,800 of" in table.loc["pre_tax", "note"]
    assert "alex, 401(k)" in table.loc["pre_tax", "note"] and "Room left this year" in table.loc["pre_tax", "note"]
    # nothing given counts while the standard deduction is the larger
    assert table.loc["charity", "effect"] == 0 and (
        table.loc["charity", "amount"],
        "typed" in table.loc["charity", "note"],
    ) == (0, False)
    assert "The budget planned 100. Nothing counts while the standard deduction" in table.loc["charity", "note"]


def test_giving_counts_once_the_year_itemizes_and_a_loss_past_the_limit_saves_nothing():
    facts = estimates(mortgage_interest=40_000, charity=2_000)
    sales = pd.DataFrame({"sale_date": ["2026-02-02"], "gain": [-5_000.0], "term": ["short_term"]})
    table, i, _, _, _ = overview(facts, sales)
    assert table.loc["charity", "effect"] < 0 and table.loc["charity", "amount"] == 2_000
    assert "It counts above" in table.loc["charity", "note"] and "A typed estimate" in table.loc["charity", "note"]
    assert table.loc["capital_gains", "amount"] == -5_000
    assert "saves nothing this year: the net loss is past the 3,000 that counts" in table.loc["capital_gains", "note"]
    booked, _, _, _, _ = overview(facts, sales, {"charity": 2_000.0, "care_paid": 800.0, "care_expenses": 600.0})
    assert "A typed estimate" not in booked.loc["charity", "note"]
    assert booked.loc["care", "section"] == "also" and "600 of 800 paid counts as care" in booked.loc["care", "note"]


def test_status_counts_the_years_care_lines_no_one_has_marked():
    from types import SimpleNamespace

    from household import stage_compute

    lines = pd.DataFrame(
        [
            {"txn_id": "t1", "date": "2026-03-01", "payee": "PAGE TURNER BOOKS", "amount": 60.0, "eligible": ""},
            {"txn_id": "t2", "date": "2026-04-01", "payee": "PAGE TURNER BOOKS", "amount": 30.0, "eligible": ""},
            {"txn_id": "t3", "date": "2026-04-02", "payee": "QUILL & INK", "amount": 50.0, "eligible": "yes"},
            {"txn_id": "t4", "date": "2026-04-03", "payee": "QUILL & INK", "amount": -20.0, "eligible": ""},  # a refund
            {"txn_id": "t5", "date": "2025-04-03", "payee": "QUILL & INK", "amount": 40.0, "eligible": ""},  # last year
        ]
    )
    c = SimpleNamespace(log=[])
    assert stage_compute._care_waiting(c, 2026, {"care_lines": lines}) == 2
    assert stage_compute._care_waiting(c, 2026, {"care_lines": lines.iloc[2:3]}) == 0
    assert stage_compute._care_waiting(c, 2026, {}) == 0
