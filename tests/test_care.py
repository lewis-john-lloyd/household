"""Dependent care: which lines count, the credit's rate by income, and the federal and Wisconsin credits."""

import pandas as pd

from household import care, people, schema, taxuse


def folks(*rows):
    columns = list(schema.table(schema.LEDGER, "people").columns)
    table = pd.DataFrame(
        [dict(zip(("person_id", "name", "role", "birth_date", "line_items"), r)) | {"recorded_at": "1"} for r in rows],
        columns=columns,
        dtype=object,
    ).fillna("")
    return people.in_force(table)


HOUSE = folks(("alex", "Alex", "adult", "", ""), ("sam", "Sam", "child", "2001-02-03", "hobby"))


def line(i, date, payee, amount, line_item="kids", eligible="", key=None):
    return {
        "txn_id": f"t{i}",
        "date": date,
        "payee_raw": payee,
        "amount": amount,
        "line_item": line_item,
        "type": "kids",
        "splits": "",
        "type_splits": "",
        "era": "ledger",
        "key": key or payee,
        "tax_eligible": eligible,
    }


def test_the_rate_steps_down_with_income_and_the_2026_law_starts_higher():
    assert [care.rate(a, 2025) for a in (15_000, 15_001, 43_000, 43_001, 900_000)] == [0.35, 0.34, 0.21, 0.20, 0.20]
    assert [care.rate(a, 2026) for a in (15_000, 15_001, 45_000, 150_000)] == [0.50, 0.49, 0.35, 0.35]
    assert [care.rate(a, 2026) for a in (150_001, 206_000, 206_001, 900_000)] == [0.34, 0.21, 0.20, 0.20]


def test_a_care_line_counts_when_it_is_marked_and_the_child_was_under_13_that_day():
    lines = pd.DataFrame(
        [
            line(1, "2013-06-01", "WILLOW ST", -100.0, eligible="yes"),
            line(2, "2013-06-02", "WILLOW ST", -50.0),  # no one has said
            line(3, "2013-06-03", "WILLOW ST", -30.0, eligible="no"),
            line(4, "2013-06-04", "WILLOW ST", 20.0, eligible="yes"),  # a refund
            line(5, "2013-06-05", "ACME WIDGETS FSA", 90.0, eligible="yes"),  # the FSA paying back
            line(
                6, "2014-02-02", "WILLOW ST", -40.0, line_item="hobby", eligible="yes"
            ),  # Sam's own, the day before 13
            line(7, "2014-02-03", "WILLOW ST", -60.0, line_item="hobby", eligible="yes"),  # Sam's own, at 13
            line(8, "2014-02-03", "WILLOW ST", -70.0, eligible="yes"),  # no one's own, and no child is under 13
        ]
    )
    got = care.lines(lines, HOUSE, {"kids"}, "widgets fsa").set_index("txn_id")
    assert "t5" not in got.index
    assert got[["amount", "person", "age", "counts", "why"]].values.tolist() == [
        [100.0, "", "", "yes", ""],
        [50.0, "", "", "no", "not marked tax eligible yet"],
        [30.0, "", "", "no", "marked not tax eligible"],
        [-20.0, "", "", "yes", ""],
        [40.0, "sam", 12, "yes", ""],
        [60.0, "sam", 13, "no", "Sam was 13"],
        [70.0, "", "", "no", "no child under 13 that day"],
    ]
    facts = care.year_facts(got.reset_index(), HOUSE, 2013)
    assert facts == {"paid": 160.0, "expenses": 80.0, "unmarked": 50.0, "persons": 1}
    assert care.year_facts(got.reset_index(), HOUSE, 2014)["persons"] == 1  # 12 on January 1
    assert care.year_facts(got.reset_index(), HOUSE, 2015)["persons"] == 0
    assert care.lines(lines, HOUSE, set()).empty


def test_the_credits_take_the_fsa_off_first_and_wisconsin_allows_more_expenses():
    pay = [90_000.0, 60_000.0]
    # no FSA: the federal limit for two, Wisconsin's larger one
    assert care.credit(16_000, 2, 0, pay, 300_000, 2026) == {
        "excluded": 0, "rate": 0.2, "federal_base": 6_000, "federal": 1_200, "wi_base": 16_000, "wi": 3_200,
    }  # fmt: skip
    # the FSA covers more than the federal limit: no federal credit, and Wisconsin's on what is left
    assert care.credit(16_000, 2, 7_500, pay, 300_000, 2026) == {
        "excluded": 7_500, "rate": 0.2, "federal_base": 0, "federal": 0, "wi_base": 8_500, "wi": 1_700,
    }  # fmt: skip
    one = care.credit(30_000, 1, 2_000, pay, 300_000, 2026)
    assert (one["federal_base"], one["wi_base"]) == (1_000, 10_000)
    # expenses below the FSA: only what was spent is excluded, and nothing is left to credit
    assert care.credit(3_000, 2, 5_000, pay, 300_000, 2025)["excluded"] == 3_000
    assert care.credit(3_000, 2, 5_000, pay, 300_000, 2025)["wi"] == 0
    assert care.credit(16_000, 0, 0, pay, 300_000, 2026)["federal"] == 0  # no qualifying person
    assert care.credit(16_000, 2, 0, pay, 300_000, 2023)["wi"] == 0  # before Wisconsin's own limits


def decided(*rows):
    return pd.DataFrame(
        [
            {"proposal_key": f"tax_eligible:{k}", "kind": "tax_eligible", "decided_at": at, "decision": d, "note": n}
            for k, d, n, at in rows
        ],
        columns=["proposal_key", "kind", "decided_at", "decision", "note"],
    )


def test_a_line_is_marked_by_its_own_answer_then_its_merchants_and_only_where_it_is_asked():
    lines = pd.DataFrame(
        [
            line(1, "2013-06-01", "WILLOW ST", -100.0),
            line(2, "2013-06-02", "WILLOW ST", -50.0, eligible="no"),
            line(3, "2013-06-03", "QUILL & INK", -30.0),
            line(4, "2013-06-04", "ACME GROCER", -20.0, line_item="food", eligible="yes") | {"type": "food"},
            line(5, "2013-06-05", "BLUE PUMP FUEL", -10.0, line_item="petrol") | {"type": "petrol"},
            line(6, "2013-06-06", "PAGE TURNER BOOKS", -5.0)
            | {"type": "media"},  # care by its category, typed as media
        ]
    )
    said = decided(
        ("WILLOW ST", "approve", "yes", "1"),
        ("QUILL & INK", "approve", "yes", "1"),
        ("QUILL & INK", "reject", "", "2"),  # taken back
        ("BLUE PUMP FUEL", "approve", "yes", "1"),
    )
    household = {"dcfsa_categories": "kids", "tax_mortgage_interest_categories": "petrol"}
    got = taxuse.apply(lines, said, household).set_index("txn_id")
    assert got[["tax_use", "tax_eligible", "tax_eligible_by"]].values.tolist() == [
        ["care", "yes", "merchant"],
        ["care", "no", "you"],
        ["care", "", ""],
        ["", "", ""],  # not a care line: no one is asked
        ["mortgage_interest", "", ""],
        ["care", "", ""],
    ]
    assert taxuse.uses({"tax_care_categories": "Hobby, gifts", "dcfsa_categories": "kids"})["care"] == {
        "hobby",
        "gifts",
    }
    assert taxuse.decision("WILLOW ST", "", "3")["decision"] == "reject"
