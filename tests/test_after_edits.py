"""The views show a change in hand in every figure that follows from it, worked out by the engine's own rules
(web/src/afteredits.ts). These fixtures hold both sides to one answer: here the engine works out the reports
before and after a list of edits, written as ingest writes them, and web/test/afteredits.test.ts gives the
page's functions the "before" reports and the same edits and expects the "after".

Run this file (python tests/test_after_edits.py) to write the fixtures again when a rule changes on purpose.
"""

import json
import sys
from pathlib import Path

import pandas as pd

from household import categorize, compute, facts, hometests, house, medical, merchants, owners, people, schema
from household.parsers import changes

FIXTURES = Path(__file__).parent / "fixtures"
AT = "2001-06-01T12:00:00.000Z"
TODAY = "2001-06-01"
PARAMETERS = ["year", "jurisdiction", "key", "value", "source"]


def _params(values):
    rows = [{"year": "", "jurisdiction": "household", "key": k, "value": v, "source": "t"} for k, v in values.items()]
    return pd.DataFrame(rows, columns=PARAMETERS)


def _ledger(name, rows):
    columns = list(schema.table(schema.LEDGER, name).columns)
    return pd.DataFrame([dict.fromkeys(columns, "") | r for r in rows], columns=columns)


def _tab(df):
    """A report table as the Sheets connector returns it: the header, then each row."""
    return json.loads(json.dumps([list(df.columns)] + df.astype(object).where(df.notna(), "").values.tolist()))


def _written(edits):
    """The ledger rows the edits become, as ingest writes them."""
    for e in edits:
        problems = changes._values(e["kind"], e)
        assert not problems, (e, problems)
    return {name: table.to_dict("records") for name, table in changes._rows(edits, AT)[0].items()}


def _more(df, name, rows):
    return pd.concat([df, _ledger(name, rows.get(name, []))], ignore_index=True) if rows.get(name) else df


# ---- medical ----


def _line(txn, date, amount, line_item="medical", payee="QUILL & INK", splits=""):
    return {
        "txn_id": txn,
        "date": date,
        "account_id": "checking",
        "amount": amount,
        "payee_raw": payee,
        "payee_text": payee,
        "line_item": line_item,
        "splits": splits,
    }


MEDICAL_BOOKS = [
    _line("m1", "2001-02-01", -80),  # documented
    _line("m2", "2001-02-10", -60, payee="WILLOW ST"),  # a bill, no explanation of benefits
    _line("m3", "2001-03-01", -50, "dental"),
    _line("m4", "2001-03-05", -40, "vision"),  # claimed from the FSA
    _line("m5", "2001-03-09", 30, "vision", payee="ACME BENEFITS"),  # the FSA's deposit
    _line("m6", "2001-04-01", -20),  # paid back from the HSA the year after
    _line("m7", "2000-03-20", -70),  # before the HSA
    _line("m8", "2001-05-01", 10),  # a refund
    _line("m9", "2001-05-02", -100, "food", splits="food -90; medical -10"),  # a split's medical part
    _line("m10", "2000-08-05", -90),  # a year whose return deducted medical expenses
    _line("m11", "2001-05-03", -25, "food"),
]
MEDICAL_STANDS = [
    {"txn_id": "m4", "status": "fsa"},
    {"txn_id": "m6", "status": "hsa", "reimbursed_on": "2002-01-15", "person": "alex"},
]
MEDICAL_PAPERS = [
    {"txn_id": "m1", "kind": "bill", "link": "https://example.test/m1/bill"},
    {"txn_id": "m1", "kind": "eob", "link": "https://example.test/m1/eob"},
    {"txn_id": "m2", "kind": "bill", "link": "https://example.test/m2/bill"},
    {"txn_id": "m9", "kind": "bill", "link": "https://example.test/m9/bill"},
    {"txn_id": "m9", "kind": "eob", "link": "https://example.test/m9/eob"},
]
MEDICAL_SET = {"hsa_established": "2000-06-01", "fsa_payee_pattern": "ACME BENEFITS", "out_of_pocket_max": "200"}
MEDICAL_FACTS = [{"year": "2000", "kind": "input", "key": "medical_deduction", "person": "", "value": "12"}]
MEDICAL_EDITS = [
    {"kind": "medical_document", "txn_id": "m2", "document": "eob", "link": "https://example.test/m2/eob"},
    {
        "kind": "medical_line",
        "txn_id": "m3",
        "status": "open",
        "insurance": "none",
        "person": "sam",
        "service_date": "2001-02-25",
    },
    {"kind": "medical_document", "txn_id": "m3", "document": "receipt", "link": "https://example.test/m3/receipt"},
    {"kind": "medical_line", "txn_id": "m1", "status": "hsa", "reimbursed_on": "2001-05-20"},
    {"kind": "medical_document", "txn_id": "m9", "document": "removed", "link": "https://example.test/m9/eob"},
    {"kind": "medical_line", "txn_id": "m4", "status": "open"},  # not claimed from the FSA after all
    {"kind": "parameter", "key": "hsa_established", "value": "2000-01-01", "was": {"value": "2000-06-01"}},
    {"kind": "parameter", "key": "out_of_pocket_max", "value": "300", "was": {"value": "200"}},
    {"kind": "line", "txn_id": "m6", "field": "line_item", "value": "food"},  # not medical after all
    {"kind": "medical_line", "txn_id": "m10", "status": "open", "service_date": "2001-01-05"},
]


def _medical_tabs(books, stands, papers, params, facts):
    lines, docs, years = medical.build(books, stands, papers, params, TODAY, facts)
    return {
        "medical_lines": _tab(lines),
        "medical_documents": _tab(docs),
        "medical_years": _tab(years),
        "medical_money_back": _tab(medical.money_back(books, params)),
        "medical_history": _tab(medical.history(stands, papers)),
        "medical_facts": _tab(medical.page_facts(params, facts, TODAY)),
    }


def medical_case():
    books, facts = pd.DataFrame(MEDICAL_BOOKS), pd.DataFrame(MEDICAL_FACTS)
    stands = _ledger("medical_lines", MEDICAL_STANDS)
    papers = _ledger("medical_documents", MEDICAL_PAPERS)
    before = _medical_tabs(books, stands, papers, _params(MEDICAL_SET), facts)
    rows = _written(MEDICAL_EDITS)
    settings = MEDICAL_SET | {r["key"]: r["value"] for r in rows.get("parameters", [])}
    moved = {r["txn_id"]: r["value"] for r in rows.get("txn_corrections", []) if r["field"] == "line_item"}
    after_books = books.assign(line_item=[moved.get(t, c) for t, c in zip(books["txn_id"], books["line_item"])])
    after = _medical_tabs(
        after_books,
        _more(stands, "medical_lines", rows),
        _more(papers, "medical_documents", rows),
        _params(settings),
        facts,
    )
    return {
        "about": "Medical lines before and after the edits, as medical.py works them out (tests/test_after_edits.py).",
        "edits": MEDICAL_EDITS,
        "before": before,
        "after": after,
    }


# ---- home tests ----

TEST_ROWS = [
    {"date": "1999-01-10", "property_id": "willow", "test": "radon", "result": "5.2", "location": "basement"},
    {"date": "2000-01-10", "property_id": "willow", "test": "radon", "result": "2.4", "location": "basement"},
    {"date": "2000-01-10", "property_id": "willow", "test": "radon", "result": "0.8", "location": "upstairs"},
    {"date": "2000-05-01", "property_id": "willow", "test": "water_nitrate", "result": "10"},
    {"date": "2000-05-01", "property_id": "willow", "test": "water_coliform", "result": "absent"},
    {"date": "2000-05-01", "property_id": "willow", "test": "water_arsenic", "result": "<2"},
    {"date": "2001-01-05", "property_id": "willow", "test": "bedroom_co2", "result": "1200", "unit": "ppm"},
]
TEST_EDITS = [
    {
        "kind": "home_test",
        "property_id": "willow",
        "test": "radon",
        "date": "2001-05-01",
        "result": "<0.5",
        "location": "Basement",
        "by": "Acme Widgets",
    },
    {
        "kind": "home_test",
        "property_id": "willow",
        "test": "radon",
        "date": "1999-01-10",
        "result": "5.2",
        "location": "basement",
        "remove": "yes",
    },
    {"kind": "home_test", "property_id": "willow", "test": "water_arsenic", "date": "2001-04-01", "result": "3"},
    {"kind": "home_test", "property_id": "willow", "test": "water_coliform", "date": "2001-05-20", "result": "present"},
    # a kind's own level, interval and name are kept on its record, which an edit gives whole
    {"kind": "home_test_kind", "test": "bedroom_co2", "name": "", "level": "1000", "every": "6", "was": None},
    {"kind": "home_test_kind", "test": "radon", "name": "", "level": "0.5", "every": "", "was": None},
    {"kind": "home_test_kind", "test": "kitchen_pm", "name": "Kitchen PM", "level": "", "every": "", "was": None},
    {
        "kind": "home_test",
        "property_id": "willow",
        "test": "kitchen_pm",
        "date": "2001-05-30",
        "result": "12",
        "unit": "ug/m3",
    },
]


def _test_tabs(rows, params):
    tests, kinds = hometests.readings(rows, params, TODAY)
    return {"home_tests": _tab(tests), "home_test_kinds": _tab(kinds)}


def home_tests_case():
    readings = _ledger("home_tests", TEST_ROWS)
    rows = _written(TEST_EDITS)
    kinds = _ledger("home_test_kinds", rows.get("home_test_kinds", []))
    # as the engine reads them: the kinds' records, under the names it asks for a level and an interval by
    settings = facts.as_settings(lambda name: kinds if name == "home_test_kinds" else _ledger(name, []))
    return {
        "about": "Home test readings before and after the edits, as hometests.py works them out "
        "(tests/test_after_edits.py).",
        "today": TODAY,
        "edits": TEST_EDITS,
        "before": _test_tabs(readings, _params({})),
        "after": _test_tabs(_more(readings, "home_tests", rows), _params(settings)),
    }


# ---- people ----

PEOPLE = [
    {
        "person_id": "sam",
        "name": "Sam",
        "role": "child",
        "birth_date": "1991-02-03",
        "line_items": "kids",
        "recorded_at": "1",
    },
    {"person_id": "alex", "name": "Alex", "role": "adult", "email": "alex@example.com", "recorded_at": "1"},
    {"person_id": "partner", "name": "Partner", "role": "adult", "birth_date": "1970-01-01", "recorded_at": "1"},
]
PEOPLE_EDITS = [
    # someone new with an address; an address given, and one taken away; a name changed; someone removed
    {"kind": "person", "person_id": "kit", "name": "Kit", "role": "child", "birth_date": "1995-06-07", "email": ""},
    {
        "kind": "person",
        "person_id": "partner",
        "name": "Partner",
        "role": "adult",
        "birth_date": "1970-01-01",
        "email": "partner@example.com",
    },
    {
        "kind": "person",
        "person_id": "alex",
        "name": "Alexis",
        "role": "adult",
        "email": "",
        "line_items": "Hobby, hobby",
    },
    {
        "kind": "person",
        "person_id": "sam",
        "name": "Sam",
        "role": "child",
        "birth_date": "1991-02-03",
        "remove": "TRUE",
    },
]


def people_case():
    rows = _ledger("people", PEOPLE)
    return {
        "about": "The household's people before and after the edits, as people.py lists them (tests/test_after_edits.py).",
        "edits": PEOPLE_EDITS,
        "before": {"people": _tab(people.in_force(rows))},
        "after": {"people": _tab(people.in_force(_more(rows, "people", _written(PEOPLE_EDITS))))},
    }


# ---- events ----

EVENTS = [
    {"event_id": "lake", "name": "Lake", "date": "2001-07-04", "recorded_at": "1"},
    {"event_id": "fair", "name": "Fair", "date": "2001-08-01", "ends": "2001-08-03", "recorded_at": "1"},
]
EVENT_LINES = pd.DataFrame(
    [
        {"txn_id": "t1", "amount": -60.0, "line_item": "kids", "type": "hobby", "event": "lake"},
        {"txn_id": "t2", "amount": -20.0, "line_item": "household", "type": "household", "event": "lake"},
        {"txn_id": "t3", "amount": -10.0, "line_item": "family", "type": "hobby", "event": "fair"},
    ]
)
EVENT_EDITS = [
    # an event spans days: the lake is given a last day, and the camp is new with one
    {"kind": "event", "event_id": "lake", "name": "The lake", "date": "2001-07-05", "ends": "2001-07-08"},
    {"kind": "event", "event_id": "fair", "name": "Fair", "date": "2001-08-01", "ends": "2001-08-03", "remove": "TRUE"},
    {"kind": "event", "event_id": "2001-09-01_camp", "name": "Camp", "date": "2001-09-01", "ends": "2001-09-02"},
]


def events_case():
    rows = _ledger("events", EVENTS)
    after = _more(rows, "events", _written(EVENT_EDITS))
    return {
        "about": "The events and what each cost before and after the edits, as owners.py works them out "
        "(tests/test_after_edits.py). The lines are as the last run tagged them: an edit of an event moves no line.",
        "edits": EVENT_EDITS,
        "before": {"events": _tab(owners.event_totals(EVENT_LINES, rows))},
        "after": {"events": _tab(owners.event_totals(EVENT_LINES, after))},
    }


# ---- merchants ----

MERCHANT_SAID = [
    {
        "proposal_key": "payee:ACME GROCER",
        "kind": "line_item",
        "decided_at": "2000-12-01T00:00:00",
        "decision": "approve",
        "note": "food",
    },
    {
        "proposal_key": "payee:QUILL & INK",
        "kind": "line_item",
        "decided_at": "2000-12-01T00:00:00",
        "decision": "approve",
        "note": "hobby",
    },
]
MERCHANT_EDITS = [
    {"kind": "merchant", "key": "ACME GROCER", "answer": "ask"},  # asked line by line from here
    {"kind": "merchant", "key": "QUILL & INK", "answer": "every", "line_item": "gifts"},
    {"kind": "owner", "key": "quill & ink", "owner": "Kids"},
    {"kind": "merchant_type", "key": "ACME GROCER", "type": "food"},
    {"kind": "payee", "key": "PAGE TURNER BOOKS", "line_item": "media"},  # a merchant with no line yet
]


def merchants_case():
    from test_categorize import frame, history, txn

    lines = [
        txn(1, "2025-08-01", "QUILL & INK 12", -30.0),
        txn(2, "2025-08-09", "QUILL & INK 12", -20.0),
        txn(4, "2025-09-02", "ACME GROCER 7", -40.0),
    ]
    effective = compute.effective_transactions(frame(history() + lines), None)
    columns = ["proposal_key", "kind", "decided_at", "decision", "note"]
    said = pd.DataFrame(MERCHANT_SAID, columns=columns)

    def listed(decided):
        out = categorize.categorize(effective, decisions=decided)
        return merchants.table(out[out["era"] != "legacy"], decided)

    more = pd.DataFrame(_written(MERCHANT_EDITS).get("proposal_decisions", []), columns=columns)
    return {
        "about": "The merchants before and after the edits, as merchants.py lists them (tests/test_after_edits.py).",
        "edits": MERCHANT_EDITS,
        "before": {"merchants": _tab(listed(said))},
        "after": {"merchants": _tab(listed(pd.concat([said, more], ignore_index=True)))},
    }


# ---- home projects ----

WORK = [
    {
        "date": "2001-03-01",
        "property_id": "willow",
        "description": "Deposit",
        "kind": "capital",
        "cost": "90",
        "project": "Deck",
    },
    {"date": "2001-04-01", "property_id": "willow", "description": "Gutters", "kind": "repair", "cost": "40"},
]
PAPERS = [
    {
        "date": "2001-02-01",
        "property_id": "willow",
        "project": "Deck",
        "kind": "quote",
        "amount": "100",
        "link": "https://example.test/q1",
        "recorded_at": "1",
    }
]
PROJECT_EDITS = [
    # a payment that finishes the deck, a repair taken out, a second quote, and work on another home
    {
        "kind": "improvement",
        "property_id": "willow",
        "date": "2001-05-02",
        "description": "Final",
        "work": "capital",
        "cost": "60",
        "project": "deck",
    },
    {"kind": "improvement", "property_id": "willow", "date": "2001-04-01", "description": "Gutters", "work": "removed"},
    {
        "kind": "project_document",
        "property_id": "willow",
        "project": "Deck",
        "date": "2001-02-10",
        "document": "quote",
        "link": "https://example.test/q2",
        "amount": "80",
    },
    {
        "kind": "improvement",
        "property_id": "elm",
        "date": "2001-05-02",
        "description": "Fence",
        "work": "capital",
        "cost": "70",
    },
]


def _project_tabs(work, papers):
    events = house.project_events(house.improvements(work), house.documents(papers))
    return {"home_project_events": _tab(events), "home_projects": _tab(house.projects(events))}


def projects_case():
    work, papers = _ledger("improvements", WORK), _ledger("project_documents", PAPERS)
    rows = _written(PROJECT_EDITS)
    return {
        "about": "A home's projects and their timelines before and after the edits, as house.py works them out "
        "(tests/test_after_edits.py).",
        "edits": PROJECT_EDITS,
        "before": _project_tabs(work, papers),
        "after": _project_tabs(_more(work, "improvements", rows), _more(papers, "project_documents", rows)),
    }


CASES = {
    "projects_after_edits.json": projects_case,
    "medical_after_edits.json": medical_case,
    "home_tests_after_edits.json": home_tests_case,
    "people_after_edits.json": people_case,
    "events_after_edits.json": events_case,
    "merchants_after_edits.json": merchants_case,
}


def test_the_reports_before_and_after_the_edits_are_the_fixtures_the_views_are_held_to():
    for name, case in CASES.items():
        assert json.loads((FIXTURES / name).read_text()) == json.loads(json.dumps(case())), name


def test_the_medical_fixture_moves_every_kind_of_figure():
    case = medical_case()
    by = {r[0]: dict(zip(case["after"]["medical_lines"][0], r)) for r in case["after"]["medical_lines"][1:]}
    assert {t: r["stands"] for t, r in by.items()} == {
        "m1": "paid back from the HSA",
        "m2": "documented",
        "m3": "documented",  # no plan billed: its receipt is enough
        "m4": "needs papers",
        "m7": "its year's return deducted medical expenses",  # the HSA is older now, so its year decides
        "m9": "needs papers",  # its explanation of benefits was removed
        "m10": "needs papers",  # its date of service is in a year that deducted nothing
    }
    assert "m6" not in by  # moved to a category that is not medical
    years = {r[0]: dict(zip(case["after"]["medical_years"][0], r)) for r in case["after"]["medical_years"][1:]}
    assert years["all"]["fsa_unmatched"] == 30 and years["all"]["oop_max"] == 300
    assert years["all"]["withdrawable"] == 60 + 50 - 10 - 30  # the ready lines, less the refund and the FSA's deposit


def test_the_home_tests_fixture_moves_every_kind_of_figure():
    case = home_tests_case()
    head = case["after"]["home_tests"][0]
    got = {
        (r[head.index("test")], r[head.index("location")], r[head.index("date")]): dict(zip(head, r))
        for r in case["after"]["home_tests"][1:]
    }
    new = got[("radon", "Basement", "2001-05-01")]
    assert (new["verdict"], new["latest"], new["next_due"]) == ("ok", "yes", "2003-05-01")  # below what the lab detects
    assert ("radon", "basement", "1999-01-10") not in got
    assert got[("radon", "upstairs", "2000-01-10")]["verdict"] == "act"  # at the household's own level now
    assert got[("water_arsenic", "", "2001-04-01")]["next_due"] == "2002-04-01"  # found, so yearly from here
    assert got[("water_coliform", "", "2001-05-20")]["verdict"] == "act"
    co2 = got[("bedroom_co2", "", "2001-01-05")]
    assert (co2["verdict"], co2["next_due"]) == ("act", "2001-07-05")
    assert got[("kitchen_pm", "", "2001-05-30")]["name"] == "Kitchen PM"


if __name__ == "__main__":
    for name, case in CASES.items():
        (FIXTURES / name).write_text(json.dumps(case(), indent=1) + "\n")
        print("wrote", name, file=sys.stderr)
