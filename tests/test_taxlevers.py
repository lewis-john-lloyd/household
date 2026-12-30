"""The Taxes overview: one-off pay found on the stubs, what it did to the bottom line, and what another 1,000
of each thing still decided would do."""

import pandas as pd

from household import care, projection, taxlevers, withholding
from test_projection import stubs_through, vest_stub

FACTS = pd.DataFrame(columns=["year", "kind", "key", "person", "value", "source_doc"])
SALES = pd.DataFrame(columns=["sale_date", "gain", "term"])
LINE_ITEMS = pd.DataFrame({"line_item": ["gifts"], "group": ["giving"], "priority": [""]})
TARGETS = pd.DataFrame({"month": ["2026-01", "2026-02"], "line_item": ["gifts", "gifts"], "target": [50, 50]})


def named(rows, income):
    return [{**r, "stub_line": income} if r["kind"] == "income" else r for r in rows]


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
    table = taxlevers.table(2026, i, flat, None, pos, paid, had or {}, TARGETS, LINE_ITEMS, plans)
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


def test_college_savings_say_what_wisconsin_subtracts_the_room_left_and_what_is_added_back():
    assert "college_savings" not in overview()[0].index  # no education account in one of Wisconsin's plans
    stubs = year_of_stubs()
    had = {"wi_college_savings": 4000.0, "wi_college_addback": 500.0, "wi_college_room": 6000.0}
    i, pos = projection.inputs_for(2026, stubs, SALES, FACTS, booked=had)
    paid = taxlevers.one_off(2026, stubs, withholding.backtest(stubs))
    plans = projection.elections(2026, stubs)
    table = taxlevers.table(2026, i, None, None, pos, paid, had, TARGETS, LINE_ITEMS, plans).set_index("key")
    row = table.loc["college_savings"]
    base = taxlevers.owed(i, 2026)[0]
    saved = taxlevers.owed({**i, "wi_college_savings": 5000.0}, 2026)[0] - base
    assert (row["amount"], row["effect_label"], row["effect"]) == (4000, "Each 1,000 more", round(saved)) and saved < 0
    assert "Room left under this year's limits: 6,000. A contribution made by April 15" in row["note"]
    assert "500 is added back: it was withdrawn within 365 days of its deposit" in row["note"]
    # at the limit, more put in saves nothing this year
    full = taxlevers.table(2026, i, None, None, pos, paid, had | {"wi_college_room": 0.0}, TARGETS, LINE_ITEMS, plans)
    at = full.set_index("key").loc["college_savings"]
    assert (at["effect"], at["effect_label"]) == (0, "More put in") and "carries over to a later year" in at["note"]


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


def test_status_counts_the_years_care_lines_no_one_has_marked_and_lists_their_merchants():
    from types import SimpleNamespace

    from household import stage_compute

    def line(txn, day, payee, key, amount, eligible=""):
        return {"txn_id": txn, "date": day, "payee": payee, "key": key, "amount": amount, "eligible": eligible}

    lines = pd.DataFrame(
        [
            # a bank's text that differs line by line is one merchant, by its key
            line("t1", "2026-03-01", "PAGE TURNER BOOKS 0001", "PAGE TURNER", 60.0),
            line("t2", "2026-04-01", "PAGE TURNER BOOKS 0002", "PAGE TURNER", 30.0),
            line("t3", "2026-04-02", "QUILL & INK", "QUILL & INK", 50.0, "yes"),
            line("t4", "2026-04-03", "QUILL & INK", "QUILL & INK", -20.0),  # a refund
            line("t5", "2025-04-03", "QUILL & INK", "QUILL & INK", 40.0),  # last year
            line("t6", "2026-05-01", "WILLOW ST", "", 10.0),  # no merchant: the line itself
        ]
    )
    said: list[str] = []
    c = SimpleNamespace(log=lambda line: said.append(str(line)), things={})
    assert stage_compute._care_waiting(c, 2026, {"care_lines": lines}) == 3
    assert c.things["care_unmarked_lines"] == [
        {"title": "PAGE TURNER", "detail": "2 Transactions, " + "$" + "90", "link": "merchant:PAGE TURNER"},
        {"title": "WILLOW ST", "detail": "$" + "10", "link": "txn:t6", "date": "2026-05-01"},
    ]
    assert "3 of 2026's care Transactions" in said[-1] and "at 1 merchant: PAGE TURNER (2, 90)" in said[-1]
    assert stage_compute._care_waiting(c, 2026, {"care_lines": lines.iloc[2:3]}) == 0
    assert stage_compute._care_waiting(c, 2026, {}) == 0
    # the lines that wait are the same ones wherever they are asked for
    assert care.waiting(lines, 2026)["txn_id"].tolist() == ["t1", "t2", "t6"]
    assert care.waiting(None, 2026).empty
