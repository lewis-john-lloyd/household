"""The views and ingest agree on what an edit is: its kinds and fields, the fields `was` must carry, and which
edits replace each other.

A change set is written by the views (web/src/edits.ts) and read by ingest (parsers/changes.py), two copies of
one contract in two languages. A kind added on one side and not the other is refused only when someone saves
one, so this test holds the two side by side. It needs Node and the built web app, like test_end_to_end.
"""

import json
import shutil
import subprocess
from itertools import combinations
from pathlib import Path

import pytest

from household import facts, records, valuekinds
from household.parsers import changes

EDITS_JS = Path(__file__).parent.parent / "web" / "dist" / "edits.js"
pytestmark = pytest.mark.skipif(
    not (shutil.which("node") and EDITS_JS.exists()), reason="needs Node and the built web app"
)

# one made-up edit per kind, and a second that edits the same thing, or a different one, for each
SAMPLES = {
    "payee": [{"key": "ACME GROCER", "line_item": "food"}, {"key": "acme grocer", "line_item": "kids"}],
    "line": [
        {"txn_id": "t1", "field": "split", "value": "food -40; kids"},
        {"txn_id": "t1", "field": "line_item", "value": "food"},
        {"txn_id": "t1", "field": "note", "value": "x"},
    ],
    "budget_line": [
        {"line": "camp", "effective": "2026-01-01", "rule": "fixed", "line_item": "kids", "amount": "50"},
        {"line": "camp", "effective": "2026-02-01", "rule": "end"},
        {"line": "camp", "effective": "2026-06-01", "rule": "scheduled", "line_item": "kids", "amount": "90"},
        {"line": "camp", "effective": "2026-07-01", "rule": "scheduled", "line_item": "kids", "amount": "90"},
    ],
    "payee_rule": [{"pattern": "ACME", "line_item": "food", "effective": "2026-01-01"}],
    "line_item": [{"line_item": "gifts", "group": "family"}],
    "alias": [{"alias": "presents", "line_item": "gifts"}],
    "parameter": [{"key": "transfer_account", "value": "checking"}],
    "explanation": [{"jurisdiction": "federal", "stub_id": "s1", "note": "x"}],
    "not_duplicate": [{"txn_a": "t1", "txn_b": "t2"}, {"txn_a": "t2", "txn_b": "t1"}],
    "item": [{"item_id": "i1", "line_item": "kids"}],
    "job": [
        {"effective": "2026-01-01", "person": "alex", "employer": "Acme Widgets", "salary": "70000"},
        {"effective": "2026-01-01", "person": "alex", "employer": "Acme Widgets", "salary": "80000"},
    ],
    "subscription": [{"key": "PAGE TURNER BOOKS", "subscription": "yes"}],
    "recurring_merge": [{"key": "PAGE TURNER BOOKS", "same_as": "QUILL & INK"}],
    "recurring_name": [{"key": "PAGE TURNER BOOKS", "name": "books"}],
    "recurring_line": [{"key": "PAGE TURNER BOOKS", "line": "books"}],
    "budget_line_name": [{"line": "camp", "name": "summer"}, {"line": "camp", "name": "day camp"}],
    "recipient": [{"key": "WILLOW ST", "deductible": "yes"}, {"key": "willow st", "deductible": "no"}],
    "recipient_merge": [{"key": "WILLOW ST", "same_as": "QUILL & INK"}, {"key": "willow st", "same_as": ""}],
    "looks_right": [
        {"check": "target_high|hobby|t9", "looks_right": "yes"},
        {"check": "target_high|hobby|t9", "looks_right": "no"},
        {"check": "price_changed|WILLOW ST|2001-01-03|9.00", "looks_right": "yes"},
    ],
    "estimate": [
        {"year": "2026", "key": "charity", "value": "60"},
        {"year": "2026", "key": "charity", "value": "70", "note": "x"},
        {"year": "2026", "key": "wi_earned_income", "person": "alex", "value": "70"},
        {"year": "2026", "key": "wi_earned_income", "person": "sam", "value": "70"},
    ],
    "improvement": [
        {"property_id": "home", "date": "2026-05-01", "description": "Deck", "work": "capital", "cost": "90"},
        {"property_id": "home", "date": "2026-05-01", "description": "deck", "work": "removed"},
        {"property_id": "home", "date": "2026-05-02", "description": "Deck", "work": "repair", "cost": "50"},
        {"property_id": "cabin", "date": "2026-05-01", "description": "Deck", "work": "capital", "cost": "90"},
    ],
    "project_document": [
        {
            "property_id": "home",
            "project": "Deck",
            "date": "2026-04-01",
            "document": "quote",
            "link": "https://example.com/quote",
            "amount": "90",
        },
        {
            "property_id": "home",
            "project": "Porch",
            "date": "2026-04-02",
            "document": "removed",
            "link": "https://example.com/quote",
        },
        {
            "property_id": "home",
            "project": "Deck",
            "date": "2026-04-01",
            "document": "invoice",
            "link": "https://example.com/invoice",
        },
        {
            "property_id": "cabin",
            "project": "Deck",
            "date": "2026-04-01",
            "document": "quote",
            "link": "https://example.com/quote",
        },
    ],
    "home_test": [
        {"property_id": "home", "test": "radon", "date": "2026-02-03", "result": "3", "location": "Basement"},
        {"property_id": "home", "test": "Radon", "date": "2026-02-03", "result": "9", "location": "basement"},
        {"property_id": "home", "test": "radon", "date": "2026-02-03", "result": "3", "location": "attic"},
        {"property_id": "home", "test": "radon", "date": "2026-02-04", "result": "3", "location": "basement"},
        {"property_id": "home", "test": "water_nitrate", "date": "2026-02-03", "result": "3"},
    ],
    "medical_line": [
        {"txn_id": "t1", "status": "open"},
        {"txn_id": "t1", "status": "hsa", "reimbursed_on": "2026-03-01"},
        {"txn_id": "t2", "status": "open"},
    ],
    "medical_document": [
        {"txn_id": "t1", "document": "bill", "link": "https://example.com/bill"},
        {"txn_id": "t1", "document": "removed", "link": "https://example.com/bill"},
        {"txn_id": "t1", "document": "eob", "link": "https://example.com/eob"},
        {"txn_id": "t2", "document": "bill", "link": "https://example.com/bill"},
    ],
    "owner": [
        {"key": "ACME GROCER", "owner": "kids"},
        {"key": "acme grocer", "owner": ""},
        {"key": "QUILL & INK", "owner": "family"},
    ],
    "event": [
        {"event_id": "2026-07-04_lake", "name": "Lake", "date": "2026-07-04"},
        {"event_id": "2026-07-04_lake", "name": "The lake", "date": "2026-07-05", "remove": "TRUE"},
        {"event_id": "2026-08-01_fair", "name": "Fair", "date": "2026-08-01"},
    ],
    "merchant": [
        {"key": "ACME GROCER", "answer": "every", "line_item": "food", "sweep": "TRUE"},
        {"key": "acme grocer", "answer": "none"},
        {"key": "QUILL & INK", "answer": "ask", "line_item": "hobby"},
    ],
    "line_item_type": [
        {"line_item": "food", "type": "media"},
        {"line_item": "food", "type": ""},
        {"line_item": "kids", "type": "hobby"},
    ],
    "merchant_type": [
        {"key": "ACME GROCER", "type": "media"},
        {"key": "acme grocer", "type": ""},
        {"key": "QUILL & INK", "type": "hobby"},
    ],
    "type_merge": [
        {"type": "films", "same_as": "media"},
        {"type": "films", "same_as": ""},
        {"type": "games", "same_as": "hobby"},
    ],
    "tax_eligible": [
        {"key": "ACME GROCER", "eligible": "yes"},
        {"key": "acme grocer", "eligible": ""},
        {"key": "QUILL & INK", "eligible": "no"},
    ],
    "merchant_merge": [
        {"key": "ACME GROCER", "same_as": "WILLOW ST"},
        {"key": "acme grocer", "same_as": ""},
        {"key": "QUILL & INK", "same_as": "PAGE TURNER BOOKS"},
    ],
    "person": [
        {"person_id": "alex", "name": "Alex", "role": "adult"},
        {"person_id": "alex", "name": "Alex", "role": "adult", "remove": "TRUE"},
        {"person_id": "sam", "name": "Sam", "role": "child", "birth_date": "2001-02-03", "line_items": "kids"},
    ],
    "account": [
        {"account_id": "checking", "type": "checking"},
        {"account_id": "checking", "type": "savings", "closed": "2001-02-03"},
        {"account_id": "card", "type": "credit_card"},
    ],
    "loan": [
        {"loan_id": "acme_loan", "originated": "2001-02-03", "principal": "9000", "rate": "5", "term_months": "60"},
        {"loan_id": "acme_loan", "originated": "2001-02-03", "principal": "8000", "rate": "5", "term_months": "60"},
        {"loan_id": "other_loan", "originated": "2001-02-03", "principal": "9000", "rate": "5", "term_months": "60"},
    ],
    "loan_event": [
        {"loan_id": "acme_loan", "date": "2001-03-01", "event": "prepayment", "amount": "50"},
        {"loan_id": "acme_loan", "date": "2001-03-01", "event": "prepayment", "amount": ""},
        {"loan_id": "acme_loan", "date": "2001-03-01", "event": "recast", "amount": "50"},
        {"loan_id": "acme_loan", "date": "2001-04-01", "event": "prepayment", "amount": "50"},
    ],
    "tax_bill": [
        {"property_id": "willow", "tax_year": "2001", "amount_due": "90"},
        {"property_id": "willow", "tax_year": "2001", "amount_due": "80", "specials": "5"},
        {"property_id": "willow", "tax_year": "2002", "amount_due": "90"},
    ],
    "home_value": [
        {"property_id": "willow", "as_of": "2001-02-03", "value": "9000"},
        {"property_id": "willow", "as_of": "2001-02-03", "value": "8000", "source": "hand"},
        {"property_id": "willow", "as_of": "2001-02-03", "value": "9000", "source": "appraisal"},
        {"property_id": "willow", "as_of": "2001-03-03", "value": "9000"},
    ],
    "allocation": [{"weights": "stocks=80; bonds=20"}, {"weights": "stocks=70; bonds=30"}],
    "grant": [
        {"grant_id": "G1", "remove": "yes"},
        {
            "grant_id": "G1",
            "award_date": "2001-01-01",
            "symbol": "ACME",
            "award_type": "RSU",
            "shares": "48",
            "first_vest": "2001-02-25",
            "vests": "48",
            "every_months": "1",
        },
        {"grant_id": "G2", "remove": "yes"},
    ],
    "security": [
        {"symbol": "ACME", "asset_class": "SDT"},
        {"symbol": "ACME", "asset_class": "SDT 60, BT 40", "proxy": "VFIAX"},
        {"symbol": "WILLOW", "asset_class": "BT"},
    ],
    "loan_split": [
        {"loan_id": "home_loan", "from_month": "", "parts": "misc=interest, household=principal, gifts=50"},
        {"loan_id": "home_loan", "from_month": "", "parts": "misc=interest, household=principal, gifts=60"},
        {"loan_id": "home_loan", "from_month": "2027-01", "parts": "gifts=70"},
        {"loan_id": "cabin_loan", "from_month": "", "parts": "misc=interest, household=principal"},
    ],
    "job_terms": [
        {"person": "alex", "employer": "Acme Widgets", "match_rate": "50%"},
        {"person": "alex", "employer": "Acme Widgets", "remove": "yes"},
        {"person": "sam", "employer": "Acme Widgets", "bonus_target": "0.2"},
        {"person": "alex", "employer": "Blue Pump Fuel", "ended": "2026-06-30"},
    ],
    "election": [
        {"person": "alex", "employer": "Acme Widgets", "effective": "2026-06-01", "rate": "0.3125"},
        {"person": "alex", "employer": "Acme Widgets", "effective": "2026-06-01", "rate": "22%"},
        {"person": "alex", "employer": "Acme Widgets", "effective": "2026-09-01", "rate": "0.3"},
    ],
    "grant_about": [
        {"grant_id": "G1", "person": "alex", "employer": "Acme Widgets"},
        {"grant_id": "G1", "grant_price": "20"},
        {"grant_id": "G2", "name": "Blue Pump"},
    ],
    "type": [{"type": "hobby", "asks": "yes"}, {"type": "hobby", "asks": "no"}, {"type": "petrol"}],
    "line_item_word": [
        {"source": "bank", "word": "groceries", "line_item": "food"},
        {"source": "bank", "word": "groceries", "line_item": ""},
        {"source": "store", "word": "groceries", "line_item": "food"},
    ],
    "home_test_kind": [
        {"test": "bedroom_co2", "name": "Bedroom CO2", "level": "1000"},
        {"test": "bedroom_co2", "every": "12"},
        {"test": "radon", "level": "2"},
    ],
    "tax_paid": [
        {"property_id": "home", "tax_year": "2026", "paid": "2027-01-15"},
        {"property_id": "home", "tax_year": "2026", "paid": ""},
        {"property_id": "home", "tax_year": "2025", "paid": "2026-01-15"},
    ],
}

# values each kind is asked about on both sides: some it takes, some it does not
VALUES = {
    "text": ["Acme Widgets", "x" * 201, "two\nlines"],
    "day": ["2026-02-28", "2026-02-30", "2026-2-3", "tomorrow"],
    "month": ["2027-01", "2027-13", "2027-1", "January"],
    "share": ["0.5", "50%", "100%", "1", "1.5", "150%", "half", "-0.1"],
    "amount": ["50", "1,000.50", "-5", "fifty"],
    "number": ["50", "-5", "1,000", "fifty"],
    "year": ["2026", "1899", "26"],
    "whole": ["12", "0", "601", "1.5"],
    "true_false": ["TRUE", "false", "yes"],
    "yes_no": ["yes", "No", "TRUE"],
    "name": ["kids", "Kids", "2kids", "kids and"],
    "names": ["kids, hobby", "kids", "kids, Hobby", "kids,,hobby"],
    "id": ["home_loan", "Home", "x" * 61],
    "email": ["alex@example.com", "alex@example", "alex example.com", "a@b.co, c@d.co"],
    "ticker": ["VFIAX", "NYSEARCA:BND", "vfiax", "A" * 21],
    "pattern": ["ACME ?GROCER|WILLOW", "ACME (", "["],
    "link": ["https://example.com", "http://example.com", "example.com"],
}


def views():
    """The views' side of the contract, from the built edits.js."""
    script = (
        EDITS_JS.read_text(encoding="utf-8")
        + "\nconst samples = JSON.parse(process.argv[1]);\n"
        + "const targets = {};\n"
        + "for (const [kind, list] of Object.entries(samples))\n"
        + "  targets[kind] = list.map((e) => editTarget({ kind, ...e }));\n"
        + "const values = JSON.parse(process.argv[2]);\n"
        + "const usable = {};\n"
        + "for (const [kind, list] of Object.entries(values))\n"
        + "  usable[kind] = list.map((v) => valueProblem(kind, v) === '');\n"
        + "const problems = {};\n"
        + "for (const [kind, list] of Object.entries(samples))\n"
        + "  problems[kind] = list.map((e) => editProblems({ kind, ...e }).length);\n"
        + "process.stdout.write(JSON.stringify({ kinds: EDIT_KINDS, was: WAS_FIELDS, targets, usable, problems,\n"
        + "  records: RECORD_KINDS, valueKinds: Object.keys(VALUE_KINDS), counts: LINE_ITEM_COUNTS }));\n"
    )
    done = subprocess.run(
        ["node", "-e", script, json.dumps(SAMPLES), json.dumps(VALUES)],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )
    return json.loads(done.stdout)


def test_both_sides_know_the_same_kinds_and_fields():
    side = views()
    ingest = {k: [sorted(required), sorted(optional)] for k, (required, optional) in changes.KINDS.items()}
    page = {k: [sorted(required), sorted(optional)] for k, (required, optional) in side["kinds"].items()}
    assert page == ingest
    assert {k: list(v) for k, v in changes.WAS_FIELDS.items()} == side["was"]
    assert set(SAMPLES) == set(changes.KINDS), "add a sample for the new kind"


def test_both_sides_agree_on_which_edits_replace_each_other():
    side = views()
    for kind, samples in SAMPLES.items():
        for a in samples:  # every kind has a target on both sides, even one with a single sample
            assert changes._target({"kind": kind, **a}), (kind, a)
        for (i, a), (j, b) in combinations(enumerate(samples), 2):
            same_here = side["targets"][kind][i] == side["targets"][kind][j]
            same_there = changes._target({"kind": kind, **a}) == changes._target({"kind": kind, **b})
            assert same_here == same_there, (kind, a, b)


def test_both_sides_keep_the_same_records_and_hold_a_value_to_its_kind_alike():
    side = views()
    here = {
        kind: {"table": r.table, "key": dict(r.key), "fields": dict(r.fields), "words": r.words}
        for kind, r in records.RECORDS.items()
    }
    assert side["records"] == here
    assert sorted(side["valueKinds"]) == sorted(valuekinds.KINDS) and set(VALUES) == set(valuekinds.KINDS)
    assert side["counts"] == list(facts.COUNTS)
    for kind, values in VALUES.items():
        ingest = [valuekinds.problem(kind, v) == "" for v in values]
        assert side["usable"][kind] == ingest, (kind, values)
        assert True in ingest and False in ingest, f"{kind}: a sample it takes and one it does not"
    # every sample edit is one both sides take as it stands (a record's `was` aside, which each page supplies)
    for kind, samples in SAMPLES.items():
        for sample, problems in zip(samples, side["problems"][kind]):
            mine = changes._shape({"kind": kind, **sample})
            assert bool(problems) == bool(mine), (kind, sample, mine)
