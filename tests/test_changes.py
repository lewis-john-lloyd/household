"""Change sets from the views: shape, checks against the ledger, conflicts, and the inbox run."""

import json

import pandas as pd
import pytest

from household import budget, categorize, compute, decisions, engine, inbox, owners, people, schema, sheets, tax
from household.parsers import ParseError, changes, identify, rowkinds
from test_inbox import FakeDrive, rows
from test_sheets import FakeSpreadsheet

AT = "2026-01-31T12:00:00Z"


def doc(*edits, **top):
    return json.dumps(
        {"format": changes.FORMAT, "version": 1, "created_at": AT, "base_run": "r1", "edits": list(edits)} | top
    )


def table(name, *records):
    return pd.DataFrame(list(records), columns=list(schema.table(schema.LEDGER, name).columns)).fillna("")


def ledger_reader(**tables):
    """read(name) over a few made-up tables; the rest are empty."""

    def read(name):
        return tables.get(name, table(name))

    return read


LEDGER = dict(
    line_items=table(
        "line_items",
        {"line_item": "food", "group": "living", "priority": "high"},
        {"line_item": "kids", "group": "family", "priority": "high"},
        {"line_item": "hobby", "group": "fun", "priority": "low"},
    ),
    transactions=table(
        "transactions",
        {"txn_id": "t1", "date": "2026-01-02", "account_id": "checking", "amount": "-40", "payee_raw": "ACME GROCER"},
        {
            "txn_id": "t2",
            "date": "2026-01-03",
            "account_id": "checking",
            "amount": "-40",
            "payee_raw": "ACME GROCER #2",
        },
    ),
    paystubs=table("paystubs", {"stub_id": "s1", "person": "alex", "employer": "Acme Widgets"}),
    budget_rules=table(
        "budget_rules",
        {
            "line": "groceries",
            "effective": "2025-01-01",
            "line_item": "food",
            "priority": "high",
            "rule": "fixed",
            "amount": 500,
            "per": "monthly",
        },
    ),
    payee_rules=table(
        "payee_rules",
        {"pattern": "ACME GROCER", "line_item": "food", "precedence": "10", "effective": "2025-01-01", "ask": "FALSE"},
    ),
    parameters=table("parameters", {"jurisdiction": "household", "key": "transfer_account", "value": "checking"}),
    order_items=table(
        "order_items",
        {
            "item_id": "i1",
            "service": "amazon",
            "order_id": "o1",
            "kind": "item",
            "item": "Jigsaw Puzzle",
            "amount": "20",
            "department": "toys",
        },
    ),
)


GROCERIES_WAS = {
    "effective": "2025-01-01",
    "line_item": "food",
    "account": "",
    "priority": "high",
    "rule": "fixed",
    "amount": "500.00",
    "per": "monthly",
    "note": "",
}
RULE_WAS = {"line_item": "food", "precedence": "10", "effective": "2025-01-01", "ask": "FALSE"}

EVERY_KIND = [
    {"kind": "payee", "key": "ACME GROCER", "line_item": "food"},
    {"kind": "line", "txn_id": "t1", "field": "split", "value": "food 30; kids"},
    {
        "kind": "budget_line",
        "line": "groceries",
        "effective": "2026-02-01",
        "rule": "fixed",
        "line_item": "food",
        "priority": "high",
        "amount": "600",
        "per": "monthly",
        "was": GROCERIES_WAS,
    },
    {
        "kind": "budget_line",
        "line": "camp",
        "effective": "2026-06-01",
        "rule": "scheduled",
        "line_item": "kids",
        "amount": "90",
    },
    {"kind": "payee_rule", "pattern": "ACME GROCER", "line_item": "", "effective": "2026-02-01", "was": RULE_WAS},
    {"kind": "line_item", "line_item": "gifts", "group": "family", "priority": "medium", "was": None},
    {"kind": "alias", "alias": "presents", "line_item": "gifts", "was": None},
    {"kind": "parameter", "key": "transfer_account", "value": "savings", "was": {"value": "checking"}},
    {"kind": "explanation", "jurisdiction": "federal", "stub_id": "s1", "note": "extra withholding asked for"},
    {"kind": "not_duplicate", "txn_a": "t2", "txn_b": "t1"},
]


def test_every_kind_becomes_its_ledger_row():
    result = changes.parse(doc(*EVERY_KIND))
    result.check(ledger_reader(**LEDGER))
    t = result.tables
    assert t["proposal_decisions"][["proposal_key", "kind", "decision", "note"]].values.tolist() == [
        ["payee:ACME GROCER", "line_item", "approve", "food"],
        ["federal:s1", "withholding", "approve", "extra withholding asked for"],
        ["t1|t2", "duplicate", "reject", "web"],
    ]
    assert t["txn_corrections"][["txn_id", "field", "value", "reason"]].values.tolist() == [
        ["t1", "split", "food 30; kids", "web"]
    ]
    assert t["budget_rules"][["line", "rule", "amount"]].values.tolist() == [
        ["groceries", "fixed", "600"],
        ["camp", "scheduled", "90"],
    ]
    assert t["payee_rules"]["line_item"].tolist() == [""]
    # what the edit does not say of a later column is left to the row it replaces, marked until it is staged
    assert t["line_items"].values.tolist() == [["gifts", "family", "medium", *[schema.CARRY] * 3]]
    assert t["line_item_aliases"].values.tolist() == [["presents", "gifts", ""]]
    assert t["parameters"].values.tolist() == [
        ["", "household", "transfer_account", "savings", "web 2026-01-31"]
    ]  # the day it was saved
    assert set(t["proposal_decisions"]["decided_at"]) == {"2026-01-31T12:00:00.000+00:00"}
    assert result.label == "changes_2026-01-31T120000.000"
    assert "payee rule 'ACME GROCER' stopped from 2026-02-01" in result.notes
    assert len(result.notes) == len(EVERY_KIND) + 1


def test_sniff_knows_a_change_set_and_nothing_else():
    assert identify(doc(EVERY_KIND[0])) is changes
    assert not changes.sniff('{"format": "something_else"}')
    assert not changes.sniff("line_item,group,priority\nfood,living,high\n")


def refused(text, read=None):
    with pytest.raises(ParseError) as e:
        result = changes.parse(text)
        result.check(read or ledger_reader(**LEDGER))
    return str(e.value)


def test_shape_problems_are_all_listed_and_nothing_is_written():
    why = refused(
        doc(
            {
                "kind": "budget_line",
                "line": "camp",
                "effective": "June",
                "rule": "scheduled",
                "line_item": "kids",
                "was": {"amount": "1"},
            },
            {"kind": "payee_rule", "pattern": "ACME (", "line_item": "food", "effective": "2026-01-01"},
            {"kind": "line", "txn_id": "t1", "field": "payee_raw", "value": "x"},
            {"kind": "line_item", "line_item": "Big Spend"},
            {"kind": "explode"},
            {"kind": "payee", "key": "ACME", "line_item": "food", "extra": "1"},
        )
    )
    for reason in (
        "edit 1 (budget_line camp): effective 'June' is not a date",
        "a scheduled line needs an amount",
        "was must give every field the edit replaces",
        "edit 2 (payee_rule ACME (): pattern",
        "field must be one of",
        "Line Item 'Big Spend': use lower case",
        "unknown kind 'explode'",
        "unknown field extra",
    ):
        assert reason in why
    assert why.startswith("changes: refused, nothing written")


@pytest.mark.parametrize(
    "text, reason",
    [
        ('{"format": "household_changes", "format": "household_changes"}', "given twice"),
        (doc(EVERY_KIND[0], version=2), "this engine reads version 1"),
        (doc(EVERY_KIND[0], created_at="2026-01-31 12:00"), "created_at must be a date and time with its zone"),
        (doc(), "at least one edit"),
        (doc(EVERY_KIND[0], author="alex"), "unknown field author"),
        (doc({"kind": "payee", "key": "ACME", "line_item": 3}), "line_item must be a string"),
        (doc({"kind": "payee", "key": "ACME", "line_item": "food "}), "spaces at its ends"),
        (doc({"kind": "payee", "key": "x" * 501, "line_item": "food"}), "longer than 500"),
        (
            doc({"kind": "payee_rule", "pattern": "A" * 201, "line_item": "food", "effective": "2026-01-01"}),
            "longer than 200",
        ),
        (doc({"kind": "parameter", "key": "order_payee:books", "value": "PAGE TURNER ("}), "value 'PAGE TURNER ('"),
        (doc({"kind": "line", "txn_id": "t1", "field": "void", "value": "yes"}), "void must be TRUE or FALSE"),
    ],
)
def test_a_malformed_change_set_is_refused(text, reason):
    assert reason in refused(text)


def test_a_change_set_too_big_or_too_long_is_refused(monkeypatch):
    monkeypatch.setattr(changes, "MAX_EDITS", 2)
    assert "3 edits, more than 2" in refused(doc(*EVERY_KIND[:3]))
    monkeypatch.setattr(changes, "MAX_BYTES", 100)
    assert "over 100 bytes" in refused(doc(EVERY_KIND[0]))


def test_one_thing_edited_twice_in_one_change_set_is_refused():
    why = refused(
        doc(
            {"kind": "line", "txn_id": "t1", "field": "line_item", "value": "food"},
            {"kind": "line", "txn_id": "t1", "field": "split", "value": "food 20; kids"},
        )
    )
    assert "edit 2 (Transaction t1): edits the same thing as edit 1" in why


def test_a_pair_either_way_round_is_one_target():
    why = refused(
        doc(
            {"kind": "not_duplicate", "txn_a": "t1", "txn_b": "t2"},
            {"kind": "not_duplicate", "txn_a": "t2", "txn_b": "t1"},
        )
    )
    assert "edit 2 (not_duplicate" in why and "edits the same thing as edit 1" in why


def test_a_scheduled_amount_is_one_per_line_and_date():
    def scheduled(effective, amount):
        return {
            "kind": "budget_line",
            "line": "camp",
            "effective": effective,
            "rule": "scheduled",
            "line_item": "kids",
            "amount": amount,
            "was": None,
        }

    why = refused(doc(scheduled("2026-06-01", "90"), scheduled("2026-06-01", "50")))
    assert "edits the same thing as edit 1" in why
    assert len(changes.parse(doc(scheduled("2026-06-01", "90"), scheduled("2026-07-01", "90"))).tables) >= 1


def test_edits_that_do_not_fit_the_ledger_are_refused_with_every_reason():
    why = refused(
        doc(
            {"kind": "line", "txn_id": "t9", "field": "line_item", "value": "food"},
            {"kind": "line", "txn_id": "t1", "field": "split", "value": "food 30; kids 20"},
            {"kind": "line", "txn_id": "t2", "field": "line_item", "value": "petrol"},
            {"kind": "payee", "key": "BLUE PUMP FUEL", "line_item": "petrol"},
            {"kind": "explanation", "jurisdiction": "wi", "stub_id": "s9", "note": "moved"},
            {"kind": "not_duplicate", "txn_a": "t1", "txn_b": "t9"},
        )
    )
    for reason in (
        "edit 1 (Transaction t9): no such Transaction",
        "the parts come to 50.00, the Transaction is 40.00",
        "edit 3 (Transaction t2): not a Line Item: petrol",
        "edit 4 (payee BLUE PUMP FUEL): not a Line Item",
        "edit 5 (explanation s9): no such pay stub",
        "no such Transaction t9",
    ):
        assert reason in why


def test_a_line_item_added_in_the_change_set_can_be_used_in_it():
    result = changes.parse(
        doc(
            {"kind": "line_item", "line_item": "petrol", "group": "commute", "was": None},
            {"kind": "line", "txn_id": "t2", "field": "line_item", "value": "petrol"},
        )
    )
    result.check(ledger_reader(**LEDGER))


def test_an_edit_made_on_an_older_view_of_a_setting_is_refused():
    stale = {
        "kind": "budget_line",
        "line": "groceries",
        "effective": "2026-02-01",
        "rule": "fixed",
        "line_item": "food",
        "amount": "600",
        "was": GROCERIES_WAS | {"amount": "450"},
    }
    assert "changed in the ledger since you edited it (amount is '500')" in refused(doc(stale))
    new_but_exists = {"kind": "line_item", "line_item": "food", "group": "living", "was": None}
    assert "the ledger already has it" in refused(doc(new_but_exists))
    gone = {"kind": "alias", "alias": "nosh", "line_item": "food", "was": {"line_item": "food", "note": ""}}
    assert "replaces a row the ledger does not have" in refused(doc(gone))
    # a scheduled amount on a date with none yet is new, even on a line that exists
    changes.parse(
        doc(
            {
                "kind": "budget_line",
                "line": "groceries",
                "effective": "2026-12-01",
                "rule": "scheduled",
                "line_item": "food",
                "amount": "80",
            }
        )
    ).check(ledger_reader(**LEDGER))


def test_the_setting_in_force_is_the_last_row_for_it():
    later = LEDGER | {
        "budget_rules": pd.concat(
            [
                LEDGER["budget_rules"],
                table(
                    "budget_rules",
                    {
                        "line": "groceries",
                        "effective": "2025-01-15",
                        "line_item": "food",
                        "rule": "fixed",
                        "amount": "550",
                        "per": "monthly",
                    },
                ),
            ],
            ignore_index=True,
        )
    }
    edit = {
        "kind": "budget_line",
        "line": "groceries",
        "effective": "2026-02-01",
        "rule": "end",
        "was": GROCERIES_WAS | {"effective": "2025-01-15", "priority": "", "amount": "550"},
    }
    changes.parse(doc(edit)).check(ledger_reader(**later))
    assert "amount is '550'" in refused(doc(edit | {"was": edit["was"] | {"amount": "500"}}), ledger_reader(**later))


CAMP = {"line": "camp", "effective": "2026-06-01", "line_item": "kids", "rule": "scheduled", "amount": "90"}
CAMP_WAS = {
    "effective": "2026-06-01",
    "line_item": "kids",
    "account": "",
    "priority": "",
    "rule": "scheduled",
    "amount": "90",
    "per": "",
    "note": "",
}


def test_a_scheduled_amount_replaces_the_one_on_its_date_and_says_what_it_replaced():
    # the budget keeps the last row on a date (budget.py), so a new amount there replaces the old one
    camp = LEDGER | {
        "budget_rules": pd.concat([LEDGER["budget_rules"], table("budget_rules", CAMP)], ignore_index=True)
    }
    edit = {
        "kind": "budget_line",
        "line": "camp",
        "effective": "2026-06-01",
        "rule": "scheduled",
        "line_item": "kids",
        "amount": "100",
        "was": CAMP_WAS,
    }
    changes.parse(doc(edit)).check(ledger_reader(**camp))
    assert "replacing 90" in changes.parse(doc(edit)).notes[1]
    assert "the ledger already has it" in refused(doc(edit | {"was": None}), ledger_reader(**camp))
    assert "amount is '90'" in refused(doc(edit | {"was": CAMP_WAS | {"amount": "120"}}), ledger_reader(**camp))
    assert "replaces a row the ledger does not have" in refused(
        doc(edit | {"effective": "2026-07-01"}), ledger_reader(**camp)
    )


# --- the ledger's rules for later rows ----------------------------------------------------------------


def test_a_later_budget_row_in_the_same_month_wins_and_a_scheduled_zero_cancels():
    rules = table(
        "budget_rules",
        {
            "line": "groceries",
            "effective": "2026-01-01",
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
        {"line": "camp", "effective": "2026-01-10", "line_item": "kids", "rule": "scheduled", "amount": "90"},
        {"line": "camp", "effective": "2026-01-10", "line_item": "kids", "rule": "scheduled", "amount": "0"},
        {"line": "camp", "effective": "2026-01-20", "line_item": "kids", "rule": "scheduled", "amount": "20"},
    )
    out = budget.targets(rules, pd.DataFrame(columns=["month", "line_item", "spend"]), "2026-01").set_index("line")
    assert out.at["groceries", "target"] == 600
    assert out.at["camp", "target"] == 20


def test_a_payee_rule_row_with_no_line_item_stops_it_and_a_later_row_on_one_date_wins():
    rules = categorize._rules(
        table(
            "payee_rules",
            {"pattern": "ACME", "line_item": "food", "effective": "2025-01-01"},
            {"pattern": "ACME", "line_item": "", "effective": "2026-01-01"},
            {"pattern": "QUILL", "line_item": "hobby", "effective": "2025-01-01"},
            {"pattern": "QUILL", "line_item": "gifts", "effective": "2025-01-01"},
        )
    )
    assert categorize.rule_for("ACME GROCER", "2025-06-01", rules)["line_item"] == "food"
    assert categorize.rule_for("ACME GROCER", "2026-02-01", rules) is None
    assert categorize.rule_for("QUILL & INK", "2025-06-01", rules)["line_item"] == "gifts"


def test_latest_keeps_the_last_row_per_key():
    df = table(
        "line_items",
        {"line_item": "food", "group": "living"},
        {"line_item": "kids", "group": "family"},
        {"line_item": "food ", "group": "groceries"},
    )
    assert compute.latest(df, ["line_item"])[["line_item", "group"]].values.tolist() == [
        ["kids", "family"],
        ["food ", "groceries"],
    ]


# --- through the inbox ------------------------------------------------------------------------------


@pytest.fixture
def box(monkeypatch):
    drive, ledger = FakeDrive(), FakeSpreadsheet("ledger")
    sheets.ensure_tables(ledger, schema.LEDGER)
    for name in ("line_items", "transactions", "paystubs", "budget_rules", "payee_rules", "parameters"):
        sheets.append_rows(ledger, schema.table(schema.LEDGER, name), LEDGER[name])
    inbox_id = drive.folder("inbox")
    record = drive.folder("record_store")
    edits = drive.folder("web_edits", inbox_id)
    monkeypatch.setattr(inbox, "download", lambda d, fid: d.content[fid])
    return drive, ledger, edits, record


def save(drive, folder, name, text):
    return drive.add(name, folder, "application/json", text.encode())


def test_a_change_set_in_the_views_folder_is_written_and_filed(box):
    drive, ledger, edits, record = box
    save(drive, edits, "changes_2026-01-31T120000Z.json", doc(*EVERY_KIND))
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "ingested", summary
    assert summary["appended"]["budget_rules"] == 2
    assert rows(ledger, "parameters")["value"].tolist() == ["checking", "savings"]
    assert drive.names_in(edits) == []
    assert any(n.startswith("changes_2026-01-31T120000.000_") for n in drive.names_in(record))
    assert rows(ledger, "source_documents")["kind"].tolist() == ["changes"]


def test_a_refused_change_set_stays_with_its_reason_and_writes_nothing(box):
    drive, ledger, edits, _ = box
    before = len(rows(ledger, "proposal_decisions"))
    save(
        drive,
        edits,
        "changes_2026-01-31T120000Z.json",
        doc(EVERY_KIND[0], {"kind": "line", "txn_id": "t9", "field": "line_item", "value": "food"}),
    )
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "failed"
    assert "edit 2 (Transaction t9): no such Transaction" in summary["reason"]
    assert drive.names_in(edits) == ["changes_2026-01-31T120000Z.json"]
    assert len(rows(ledger, "proposal_decisions")) == before


def test_change_sets_are_read_oldest_first_and_each_sees_the_last(box):
    drive, ledger, edits, _ = box
    first = {"kind": "parameter", "key": "transfer_account", "value": "savings", "was": {"value": "checking"}}
    second = {"kind": "parameter", "key": "transfer_account", "value": "brokerage", "was": {"value": "savings"}}
    save(drive, edits, "changes_2026-02-01T090000Z.json", doc(second, created_at="2026-02-01T09:00:00Z"))
    save(drive, edits, "changes_2026-01-31T120000Z.json", doc(first))
    out = inbox.process(ledger, drive, "root")
    assert [s["status"] for s in out] == ["ingested", "ingested"]
    assert rows(ledger, "parameters")["value"].tolist() == ["checking", "savings", "brokerage"]


def test_two_people_editing_the_same_line_the_second_is_refused(box):
    drive, ledger, edits, _ = box
    mine = {
        "kind": "budget_line",
        "line": "groceries",
        "effective": "2026-02-01",
        "rule": "fixed",
        "line_item": "food",
        "amount": "600",
        "per": "monthly",
        "priority": "high",
        "was": GROCERIES_WAS,
    }
    save(drive, edits, "changes_2026-01-31T120000Z.json", doc(mine))
    save(
        drive,
        edits,
        "changes_2026-01-31T120500Z.json",
        doc(mine | {"amount": "650"}, created_at="2026-01-31T12:05:00Z"),
    )
    first, second = inbox.process(ledger, drive, "root")
    assert first["status"] == "ingested"
    assert second["status"] == "failed" and "amount is '600'" in second["reason"]


def test_a_change_set_saved_by_a_page_from_before_a_field_keeps_what_the_ledger_says_there(box):
    drive, ledger, edits, _ = box
    people_ = schema.table(schema.LEDGER, "people")
    alex = {"person_id": "alex", "name": "Alex", "role": "adult", "recorded_at": "2026-01-01T00:00:00+00:00"}
    moved = {"email": "alex@example.com", "recorded_at": "2026-03-01T00:00:00+00:00"}  # later than the save below
    sheets.append_rows(ledger, people_, table("people", alex, alex | moved))
    accounts_ = schema.table(schema.LEDGER, "accounts")
    sheets.append_rows(
        ledger, accounts_, table("accounts", {"account_id": "plan", "type": "ira", "shown_as": "a_plan"})
    )
    events_ = schema.table(schema.LEDGER, "events")
    lake = {"event_id": "lake", "name": "Lake", "date": "2026-07-04", "ends": "2026-07-08"}
    sheets.append_rows(ledger, events_, table("events", lake | {"recorded_at": "2026-01-01T00:00:00+00:00"}))
    renamed = {"kind": "event", "event_id": "lake", "name": "The lake", "date": "2026-07-04"}
    # the page that saved these knew nothing of a person's email, an account's shown name or an event's last
    # day: its `was` leaves them out, which says nothing of them, and its rows must not blank them
    old_was = {"name": "Alex", "role": "adult", "birth_date": "", "line_items": ""}
    person = {"kind": "person", "person_id": "alex", "name": "Alex", "role": "adult", "birth_date": "1970-06-01"}
    child = {
        "kind": "person",
        "person_id": "sam",
        "name": "Sam",
        "role": "child",
        "birth_date": "2001-02-03",
        "was": None,
    }
    seen = {f: "" for f in rowkinds.ACCOUNT_WAS if f not in rowkinds.ACCOUNT_FACTS} | {"type": "ira"}
    account = {"kind": "account", "account_id": "plan", "type": "ira", "owner": "alex", "was": seen}
    line_item = {"kind": "line_item", "line_item": "food", "group": "living", "priority": "low"}
    was_food = {"group": "living", "priority": "high"}
    save(
        drive,
        edits,
        "changes_2026-01-31T120000Z.json",
        doc(
            person | {"was": old_was},
            child,
            account,
            line_item | {"was": was_food},
            renamed | {"was": {"name": "Lake", "date": "2026-07-04"}},
        ),
    )
    (done,) = inbox.process(ledger, drive, "root")
    assert done["status"] == "ingested", done
    now = people.in_force(sheets.read_table(ledger, people_)).set_index("person_id")
    assert now.loc["alex", ["birth_date", "email"]].tolist() == ["1970-06-01", "alex@example.com"]
    # the engine gave alex's row its address after this change set was saved (the row is the newer by its
    # time): the edit read nothing that has changed since, so it stands all the same
    written = sheets.read_table(ledger, people_)
    assert written.iloc[-2][["person_id", "birth_date", "recorded_at"]].tolist() == [
        "alex",
        "1970-06-01",
        "2026-03-01T00:00:00+00:00",
    ]
    assert now.loc["sam", ["role", "email"]].tolist() == ["child", ""]
    stands = sheets.read_table(ledger, accounts_).iloc[-1]
    assert (stands["owner"], stands["shown_as"]) == ("alex", "a_plan")
    happening = owners.events_in_force(sheets.read_table(ledger, events_)).iloc[0]
    assert happening[["name", "date", "ends"]].tolist() == ["The lake", "2026-07-04", "2026-07-08"]  # still five days
    for t in (people_, accounts_, events_, schema.table(schema.LEDGER, "line_items")):
        assert not (sheets.read_table(ledger, t).astype(str) == schema.CARRY).any().any()  # the mark is never written


def test_a_was_must_give_every_field_the_edit_replaces():
    partial = {
        "kind": "budget_line",
        "line": "groceries",
        "effective": "2026-02-01",
        "rule": "fixed",
        "line_item": "food",
        "amount": "600",
        "was": {"effective": "2025-01-01", "rule": "fixed", "amount": "500", "per": "monthly", "line_item": "food"},
    }
    assert "was must give every field the edit replaces; missing account, priority, note" in refused(doc(partial))
    assert "was has fields this edit does not replace: line" in refused(
        doc(partial | {"was": GROCERIES_WAS | {"line": "groceries"}})
    )
    alias = {"kind": "alias", "alias": "presents", "line_item": "gifts", "was": {"line_item": "hobby"}}
    assert "missing note" in refused(doc(alias))


def test_a_change_to_any_field_since_the_page_loaded_makes_the_edit_stale():
    # the reviewer's case: someone changed only the account (or priority, or note) after the page loaded
    moved = LEDGER | {
        "budget_rules": pd.concat(
            [
                LEDGER["budget_rules"],
                table(
                    "budget_rules",
                    {
                        "line": "groceries",
                        "effective": "2025-01-01",
                        "line_item": "food",
                        "priority": "high",
                        "rule": "fixed",
                        "amount": "500",
                        "per": "monthly",
                        "account": "savings",
                    },
                ),
            ],
            ignore_index=True,
        )
    }
    edit = {
        "kind": "budget_line",
        "line": "groceries",
        "effective": "2026-02-01",
        "rule": "fixed",
        "line_item": "food",
        "amount": "600",
        "per": "monthly",
        "was": GROCERIES_WAS,
    }
    assert "account is 'savings'" in refused(doc(edit), ledger_reader(**moved))


def test_an_item_s_line_item_becomes_an_item_line_items_row_and_is_checked():
    result = changes.parse(doc({"kind": "item", "item_id": "i1", "line_item": "kids"}))
    result.check(ledger_reader(**LEDGER))
    assert result.tables["item_line_items"][["item_id", "line_item", "source"]].values.tolist() == [
        ["i1", "kids", "web"]
    ]
    why = refused(
        doc(
            {"kind": "item", "item_id": "i9", "line_item": "kids"},
            {"kind": "item", "item_id": "i1", "line_item": "petrol"},
        )
    )
    assert "edit 1 (item i9): no such item" in why and "edit 2 (item i1): not a Line Item: petrol" in why


def test_two_saves_in_one_second_stay_in_order(box):
    # milliseconds keep them apart: the later one's rows supersede the earlier's, and it is read second
    drive, ledger, edits, _ = box
    first = {"kind": "parameter", "key": "transfer_account", "value": "savings", "was": {"value": "checking"}}
    second = {"kind": "parameter", "key": "transfer_account", "value": "brokerage", "was": {"value": "savings"}}
    save(drive, edits, "changes_2026-01-31T120000.250Z_b2.json", doc(second, created_at="2026-01-31T12:00:00.250Z"))
    save(drive, edits, "changes_2026-01-31T120000.125Z_a1.json", doc(first, created_at="2026-01-31T12:00:00.125Z"))
    out = inbox.process(ledger, drive, "root")
    assert [s["status"] for s in out] == ["ingested", "ingested"]
    rows = sheets.read_table(ledger, schema.table(schema.LEDGER, "parameters"))
    assert rows["value"].tolist() == ["checking", "savings", "brokerage"]
    days = rows["source"].tolist()  # a parameter carries the day it was saved; the rows' order is the time order
    assert days[1:] == ["web 2026-01-31", "web 2026-01-31"]
    assert (
        changes.parse(doc(first, created_at="2026-01-31T12:00:00.125Z")).label
        != changes.parse(doc(first, created_at="2026-01-31T12:00:00.250Z")).label
    )


def test_two_people_scheduling_the_same_date_from_one_view_the_second_is_refused(box):
    # both pages showed 90 on June 1; one moves it to 120, the other, saved later, to 100
    drive, ledger, edits, _ = box
    sheets.append_rows(ledger, schema.table(schema.LEDGER, "budget_rules"), table("budget_rules", CAMP))
    mine = {
        "kind": "budget_line",
        "line": "camp",
        "effective": "2026-06-01",
        "rule": "scheduled",
        "line_item": "kids",
        "amount": "120",
        "was": CAMP_WAS,
    }
    save(drive, edits, "changes_2026-01-31T120000Z.json", doc(mine))
    save(
        drive,
        edits,
        "changes_2026-01-31T120500Z.json",
        doc(mine | {"amount": "100"}, created_at="2026-01-31T12:05:00Z"),
    )
    first, second = inbox.process(ledger, drive, "root")
    assert first["status"] == "ingested"
    assert second["status"] == "failed" and "amount is '120'" in second["reason"]
    target = budget.targets(
        rows(ledger, "budget_rules"), pd.DataFrame(columns=["month", "line_item", "spend"]), "2026-06"
    )
    assert target.set_index(["month", "line"]).at[("2026-06", "camp"), "target"] == 120


def test_a_change_set_discarded_after_ingest_read_it_is_still_applied_and_logged_as_ingested(box, monkeypatch):
    # The views trash a discarded file, but an ingest that has already downloaded it holds its own copy and
    # writes it. Nothing here can stop that; what the views rely on is that the run says so: the file is
    # listed by name as ingested, and the views tell a discard the run_log lists as applied anyway.
    drive, ledger, edits, _ = box
    fid = save(drive, edits, "changes_2026-01-31T120000.000Z_e5.json", doc(EVERY_KIND[7]))

    def download_then_discard(d, file_id):
        data = d.content[file_id]
        if file_id == fid:
            d.items[file_id]["trashed"] = True  # Discard lands between the download and the ledger write
        return data

    monkeypatch.setattr(inbox, "download", download_then_discard)
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["file"] == "changes_2026-01-31T120000.000Z_e5.json"
    assert summary["status"] == "ingested"
    assert rows(ledger, "parameters")["value"].tolist() == ["checking", "savings"]


def test_a_change_set_written_whose_filing_failed_is_still_marked_written(box, monkeypatch):
    # its rows reach the ledger, then moving it into record_store fails: the status becomes "error", but the
    # run says the rows were written, so the views can tell a discarded change set was applied anyway
    drive, ledger, edits, _ = box
    fid = save(drive, edits, "changes_2026-01-31T120000.000Z_e5.json", doc(EVERY_KIND[7]))
    monkeypatch.setattr(
        inbox, "move_all", lambda d, moves: {m[0]: RuntimeError("Drive is not answering") for m in moves}
    )
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "error" and "not moved" in summary["reason"]
    assert summary["written"] is True
    assert rows(ledger, "parameters")["value"].tolist() == ["checking", "savings"]
    assert drive.names_in(edits) == ["changes_2026-01-31T120000.000Z_e5.json"] and fid


def test_a_refused_change_set_is_not_marked_written(box):
    drive, ledger, edits, _ = box
    save(
        drive,
        edits,
        "changes_2026-01-31T120000Z.json",
        doc({"kind": "line", "txn_id": "t9", "field": "line_item", "value": "food"}),
    )
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "failed" and "written" not in summary


def test_a_ledger_write_that_fails_leaves_nothing_and_the_next_ingest_writes_the_change_set_and_its_record(box):
    # the edit rows and the source_documents row are one write: a failure can't leave the edits without
    # the record of them, which would make the next run refuse the file as stale
    drive, ledger, edits, _ = box
    fid = save(drive, edits, "changes_2026-01-31T120000.000Z_e5.json", doc(EVERY_KIND[7]))
    ledger.fail_batch = RuntimeError("503: the service is unavailable")
    with pytest.raises(RuntimeError):
        inbox.process(ledger, drive, "root")
    assert rows(ledger, "parameters")["value"].tolist() == ["checking"]
    assert rows(ledger, "source_documents").empty
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "ingested" and summary["written"] is True
    assert rows(ledger, "parameters")["value"].tolist() == ["checking", "savings"]
    written = engine.changes_written(rows(ledger, "source_documents"))
    assert written[["file_id", "file"]].values.tolist() == [[fid, "changes_2026-01-31T120000.000Z_e5.json"]]


def test_a_job_becomes_a_comp_events_row_and_is_checked():
    job = {
        "kind": "job",
        "effective": "2026-03-08",
        "person": "alex",
        "employer": "Acme Widgets",
        "salary": "90,000",
        "fte": "0.6",
        "note": "from the stubs",
    }
    result = changes.parse(doc(job))
    result.check(ledger_reader(**LEDGER))
    assert result.tables["comp_events"].values.tolist() == [
        ["2026-03-08", "alex", "Acme Widgets", "90000", "", "", "0.6", "from the stubs"]
    ]
    assert "job: alex at Acme Widgets at 90,000, 0.6 FTE from 2026-03-08" in result.notes
    why = refused(doc({**job, "effective": "March", "fte": "60", "salary": "lots", "person": "Alex"}))
    for reason in (
        "effective 'March' is not a date",
        "person 'Alex'",
        "salary 'lots' is not a number",
        "fte '60' is not a share of full time",
    ):
        assert reason in why
    assert "no pay stubs or jobs for sam" in refused(doc({**job, "person": "sam"}))
    # two edits for one person, date and employer are one change made twice
    assert "edits the same thing as edit 1" in refused(doc(job, {**job, "salary": "95000"}))


def test_a_change_set_from_the_future_is_refused():
    # its rows would outrank every real edit of the same settings until that day
    later = doc({"kind": "payee", "key": "ACME GROCER", "line_item": "food"}, created_at="2999-01-01T00:00:00Z")
    with pytest.raises(ParseError, match="is in the future"):
        changes.parse(later)


FUND = {"symbol": "ACME", "name": "Acme Total Market", "asset_class": "", "expense_ratio": "0.04", "quote": "ACME"}
FUND_WAS = {k: FUND[k] for k in ("name", "asset_class", "expense_ratio", "quote")} | {
    "wash_group": "total",
    "proxy": "",
}
TARGETS = table(
    "allocation_targets",
    {"effective": "2020-01-01", "node": "stocks", "parent": "", "weight": "80"},
    {"effective": "2020-01-01", "node": "SDT", "parent": "stocks", "weight": "100"},
    {"effective": "2020-01-01", "node": "BT", "parent": "", "weight": "20"},
)
WITH_FUND = LEDGER | {"securities": table("securities", FUND | {"wash_group": "total"}), "allocation_targets": TARGETS}


def test_a_funds_asset_class_is_set_from_the_views_and_its_other_fields_are_carried():
    edit = {"kind": "security", "symbol": "ACME", "asset_class": "SDT 60, BT 40", "was": FUND_WAS}
    result = changes.parse(doc(edit))
    result.check(ledger_reader(**WITH_FUND))
    assert result.tables["securities"].values.tolist() == [
        ["ACME", "Acme Total Market", "SDT 60, BT 40", "0.04", "ACME", "total", ""]  # quote and wash group kept
    ]
    # the fund it stands in for is the fund's own fact: set with it, and carried when the edit does not name it
    stood = WITH_FUND | {"securities": table("securities", FUND | {"wash_group": "total", "proxy": "VFIAX"})}
    kept = changes.parse(doc(edit | {"was": FUND_WAS | {"proxy": "VFIAX"}}))
    kept.check(ledger_reader(**stood))
    assert kept.tables["securities"]["proxy"].tolist() == ["VFIAX"]
    named = changes.parse(doc(edit | {"proxy": "NYSEARCA:BND", "was": FUND_WAS | {"proxy": "VFIAX"}}))
    assert named.tables["securities"]["proxy"].tolist() == ["NYSEARCA:BND"]
    assert "proxy 'not a ticker' is not a ticker" in refused(doc(edit | {"proxy": "not a ticker"}))
    assert "security ACME: asset class SDT 60, BT 40" in result.notes


def test_a_funds_asset_class_must_be_codes_the_targets_know_and_its_row_as_seen():
    wrong = {"kind": "security", "symbol": "ACME", "asset_class": "SDT 60, XYZ 40", "was": FUND_WAS}
    assert "not an asset class in the allocation targets: XYZ" in refused(doc(wrong), ledger_reader(**WITH_FUND))
    garbled = {"kind": "security", "symbol": "ACME", "asset_class": "60 SDT", "was": FUND_WAS}
    assert "is not a code or a blend of codes" in refused(doc(garbled), ledger_reader(**WITH_FUND))
    stale = {"kind": "security", "symbol": "ACME", "asset_class": "SDT", "was": FUND_WAS | {"quote": "OLD"}}
    assert "changed in the ledger since you edited it (quote is 'ACME')" in refused(
        doc(stale), ledger_reader(**WITH_FUND)
    )
    # a fund the ledger doesn't list yet is new: no was, and nothing to carry
    new = {"kind": "security", "symbol": "WILLOW", "asset_class": "BT", "was": None}
    result = changes.parse(doc(new))
    result.check(ledger_reader(**WITH_FUND))
    assert result.tables["securities"].values.tolist() == [["WILLOW", "", "BT", "", "", "", schema.CARRY]]


def test_a_looks_right_change_set_is_read_whole_and_becomes_a_decision():
    edit = {"kind": "looks_right", "check": "target_high|hobby|t9", "looks_right": "yes"}
    result = changes.parse(doc(edit))
    result.check(ledger_reader(**LEDGER))
    assert result.tables["proposal_decisions"][["proposal_key", "kind", "decision"]].values.tolist() == [
        ["looks_right:target_high|hobby|t9", "looks_right", "approve"]
    ]
    twice = doc(edit, dict(edit, looks_right="no"))
    assert "edit 2 (looks_right): edits the same thing as edit 1" in refused(twice)


FACTS = table(
    "return_facts",
    # a made-up estimate in two parts, which add up; and a filed line, which an estimate never touches
    {"year": "2026", "kind": "estimate", "key": "charity", "person": "", "value": "30", "source_doc": "", "note": "a"},
    {"year": "2026", "kind": "estimate", "key": "charity", "person": "", "value": "20", "source_doc": "", "note": "b"},
    {"year": "2025", "kind": "filed", "key": "charity", "person": "", "value": "40", "source_doc": "d1", "note": ""},
)


def test_a_tax_estimate_is_set_from_the_views_as_the_whole_figure():
    edit = {"kind": "estimate", "year": "2026", "key": "charity", "value": "60", "was": {"value": "50"}}
    result = changes.parse(doc(edit))
    result.check(ledger_reader(**(LEDGER | {"return_facts": FACTS})))
    rows = result.tables["return_facts"]
    assert rows[["year", "kind", "key", "person", "value", "source_doc"]].values.tolist() == [
        ["2026", "estimate", "charity", "", "60", "views"]
    ]
    assert rows["note"].iloc[0].startswith("set from the views ")
    assert "estimate 2026 charity: 60" in result.notes
    # the projection reads it as the whole figure: the parts before it no longer add
    after = pd.concat([FACTS, rows], ignore_index=True)
    assert tax.estimate_total(after, "2026", "charity") == 60
    later = table("return_facts", {"year": "2026", "kind": "estimate", "key": "charity", "value": "5"})
    assert tax.estimate_total(pd.concat([after, later], ignore_index=True), "2026", "charity") == 65  # one after adds


def test_a_tax_estimate_must_be_a_number_for_a_year_and_the_figure_as_seen():
    reader = ledger_reader(**(LEDGER | {"return_facts": FACTS}))
    stale = {"kind": "estimate", "year": "2026", "key": "charity", "value": "60", "was": {"value": "30"}}
    assert "changed in the ledger since you edited it (value is '50')" in refused(doc(stale), reader)
    words = {"kind": "estimate", "year": "2026", "key": "charity", "value": "lots", "was": {"value": "50"}}
    assert "value 'lots' is not a number" in refused(doc(words), reader)
    year = {"kind": "estimate", "year": "26", "key": "charity", "value": "60", "was": {"value": "50"}}
    assert "year '26' is not a year" in refused(doc(year), reader)
    # a figure the ledger has no estimate for yet is new, per person when it is one person's
    new = {"kind": "estimate", "year": "2026", "key": "wi_earned_income", "person": "alex", "value": "70", "was": None}
    result = changes.parse(doc(new))
    result.check(reader)
    assert result.tables["return_facts"][["key", "person", "value"]].values.tolist() == [
        ["wi_earned_income", "alex", "70"]
    ]


def test_a_recipient_is_said_to_be_the_same_as_another_and_separated_again():
    result = changes.parse(doc({"kind": "recipient_merge", "key": "willow st", "same_as": "Quill & Ink"}))
    result.check(ledger_reader(**LEDGER))
    assert result.tables["proposal_decisions"][["proposal_key", "kind", "decision", "note"]].values.tolist() == [
        ["recipient_merge:WILLOW ST", "recipient_merge", "approve", "QUILL & INK"]
    ]
    assert "recipient willow st: the same as Quill & Ink" in result.notes
    apart = changes.parse(doc({"kind": "recipient_merge", "key": "WILLOW ST", "same_as": ""}))
    apart.check(ledger_reader(**LEDGER))
    assert apart.tables["proposal_decisions"]["decision"].tolist() == ["reject"]
    assert "same_as must be another key" in refused(
        doc({"kind": "recipient_merge", "key": "WILLOW ST", "same_as": "willow st"}), ledger_reader(**LEDGER)
    )


def test_work_on_a_home_is_added_corrected_and_removed_from_the_views():
    from household import house

    homes = table("properties", {"property_id": "home"})
    reader = ledger_reader(**(LEDGER | {"properties": homes}))
    add = {
        "kind": "improvement",
        "property_id": "home",
        "date": "2026-05-01",
        "description": "Deck",
        "work": "capital",
        "cost": "90",
        "receipt": "t1",
    }
    first = changes.parse(doc(add))
    first.check(reader)
    rows = first.tables["improvements"]
    assert rows[["date", "property_id", "description", "kind", "cost", "receipt"]].values.tolist() == [
        ["2026-05-01", "home", "Deck", "capital", "90", "t1"]
    ]
    assert "improvement home 2026-05-01 Deck: capital 90" in first.notes
    # a later row for the same work corrects it; one marked removed takes it out of the basis
    fix = changes.parse(doc({**add, "description": "deck", "work": "energy_credit", "credit": "30"}))
    fix.check(reader)
    both = pd.concat([rows, fix.tables["improvements"]], ignore_index=True)
    assert house.improvements(both)[["kind", "basis_added"]].values.tolist() == [["energy_credit", 60.0]]
    gone = changes.parse(doc({k: v for k, v in add.items() if k != "cost"} | {"work": "removed"}))
    gone.check(reader)
    assert house.improvements(pd.concat([both, gone.tables["improvements"]], ignore_index=True)).empty


def test_a_projects_papers_and_payments_come_from_the_views_and_hang_on_one_timeline():
    from household import house

    reader = ledger_reader(**(LEDGER | {"properties": table("properties", {"property_id": "home"})}))
    quote = {
        "kind": "project_document",
        "property_id": "home",
        "project": "Deck",
        "date": "2026-04-01",
        "document": "quote",
        "link": "https://example.com/quote",
        "vendor": "Acme Widgets",
        "amount": "100",
    }
    invoice = quote | {
        "date": "2026-05-20",
        "document": "invoice",
        "link": "https://example.com/invoice",
        "amount": "90",
    }
    paid = {
        "kind": "improvement",
        "property_id": "home",
        "date": "2026-05-01",
        "description": "Deposit",
        "work": "capital",
        "cost": "30",
        "project": "deck",
    }
    got = changes.parse(doc(quote, invoice, paid))
    got.check(reader)
    assert "project home Deck: quote 100 of 2026-04-01" in got.notes
    papers = got.tables["project_documents"]
    assert papers[["date", "project", "kind", "vendor", "amount", "link"]].values.tolist() == [
        ["2026-04-01", "Deck", "quote", "Acme Widgets", "100", "https://example.com/quote"],
        ["2026-05-20", "Deck", "invoice", "Acme Widgets", "90", "https://example.com/invoice"],
    ]
    assert got.tables["improvements"]["project"].tolist() == ["deck"]
    events = house.project_events(house.improvements(got.tables["improvements"]), house.documents(papers))
    assert events[["project", "date", "event", "kind", "description", "amount"]].values.tolist() == [
        ["Deck", "2026-04-01", "document", "quote", "Acme Widgets", 100.0],
        ["Deck", "2026-05-01", "payment", "capital", "Deposit", 30.0],  # "deck" is the same project
        ["Deck", "2026-05-20", "document", "invoice", "Acme Widgets", 90.0],
    ]
    one = house.projects(events).iloc[0].to_dict()
    assert (one["status"], one["quoted_low"], one["invoiced"], one["paid"], one["basis_added"]) == (
        "under way",
        100.0,
        90.0,
        30.0,
        30.0,
    )
    # a later row for the same link corrects the paper, and one marked removed takes it out
    gone = changes.parse(doc(invoice | {"document": "removed"}))
    gone.check(reader)
    left = house.documents(pd.concat([papers, gone.tables["project_documents"]], ignore_index=True))
    assert left["kind"].tolist() == ["quote"]


def test_a_projects_paper_needs_a_home_a_name_a_kind_and_an_https_link():
    reader = ledger_reader(**(LEDGER | {"properties": table("properties", {"property_id": "home"})}))
    base = {
        "kind": "project_document",
        "property_id": "home",
        "project": "Deck",
        "date": "2026-04-01",
        "document": "quote",
        "link": "https://example.com/quote",
    }
    assert "no home cabin" in refused(doc(base | {"property_id": "cabin"}), reader)
    for wrong, said in (
        ({"link": "http://example.com/quote"}, "link must be an https link"),
        ({"document": "estimate"}, "document must be one of"),
        ({"project": ""}, "project must be 1 to 80 characters"),
        ({"amount": "about 90"}, "is not a number"),
        ({"date": "April"}, "is not a date"),
    ):
        with pytest.raises(changes.ParseError, match=said):
            changes.parse(doc(base | wrong))


def test_a_home_test_and_a_medical_lines_standing_and_papers_become_their_rows():
    reader = ledger_reader(**(LEDGER | {"properties": table("properties", {"property_id": "home"})}))
    reading = {
        "kind": "home_test",
        "property_id": "home",
        "test": "Radon",
        "date": "2026-02-03",
        "result": "3.1",
        "location": "the  basement",
        "by": "Acme Widgets",
        "link": "https://example.com/report",
    }
    got = changes.parse(
        doc(
            reading,
            reading | {"test": "water_coliform", "result": "Absent", "location": ""},
            reading | {"date": "2026-01-01", "result": "9", "remove": "yes"},
            {"kind": "medical_line", "txn_id": "t1", "status": "hsa", "reimbursed_on": "2026-03-01", "person": "alex"},
            {
                "kind": "medical_line",
                "txn_id": "t2",
                "status": "open",
                "insurance": "none",
                "reimbursed_on": "2026-03-01",
            },
            {"kind": "medical_document", "txn_id": "t1", "document": "eob", "link": "https://example.com/eob"},
        )
    )
    got.check(reader)
    assert "home test home radon, the basement 2026-02-03: 3.1" in got.notes
    assert (
        "medical Transaction t1: hsa on 2026-03-01" in got.notes and "medical Transaction t1: eob attached" in got.notes
    )
    tests = got.tables["home_tests"]
    assert tests[["date", "test", "location", "result", "removed"]].values.tolist() == [
        ["2026-02-03", "radon", "the basement", "3.1", ""],
        ["2026-02-03", "water_coliform", "", "absent", ""],
        ["2026-01-01", "radon", "the basement", "9", "yes"],
    ]
    lines = got.tables["medical_lines"]
    assert lines[["txn_id", "status", "insurance", "reimbursed_on"]].values.tolist() == [
        ["t1", "hsa", "", "2026-03-01"],
        ["t2", "open", "none", ""],  # a day paid back means nothing on a line that wasn't
    ]
    assert got.tables["medical_documents"][["txn_id", "kind", "link"]].values.tolist() == [
        ["t1", "eob", "https://example.com/eob"]
    ]


def test_a_home_test_and_a_medical_edit_are_checked_alone_and_against_the_ledger():
    reader = ledger_reader(**(LEDGER | {"properties": table("properties", {"property_id": "home"})}))
    reading = {"kind": "home_test", "property_id": "home", "test": "radon", "date": "2026-02-03", "result": "3"}
    for wrong, said in (
        ({"result": "high"}, "result must be a number"),
        ({"test": "water_coliform"}, "result must be present or absent"),
        ({"test": "Radon gas!"}, "test must be a name"),
        ({"date": "February"}, "is not a date"),
        ({"link": "http://example.com/r"}, "link must be an https link"),
        ({"remove": "no"}, "remove must be yes"),
    ):
        with pytest.raises(changes.ParseError, match=said):
            changes.parse(doc(reading | wrong))
    assert "no home cabin" in refused(doc(reading | {"property_id": "cabin"}), reader)
    line = {"kind": "medical_line", "txn_id": "t1", "status": "open"}
    for wrong, said in (
        ({"status": "paid"}, "status must be one of"),
        ({"status": "hsa"}, "needs reimbursed_on"),
        ({"service_date": "spring"}, "is not a date"),
        ({"insurance": "maybe"}, "insurance must be billed or none"),
    ):
        with pytest.raises(changes.ParseError, match=said):
            changes.parse(doc(line | wrong))
    paper = {"kind": "medical_document", "txn_id": "t1", "document": "bill", "link": "https://example.com/b"}
    with pytest.raises(changes.ParseError, match="document must be one of"):
        changes.parse(doc(paper | {"document": "invoice"}))
    assert "no such Transaction" in refused(doc(line | {"txn_id": "t99"}), reader)
    assert "no such Transaction" in refused(doc(paper | {"txn_id": "t99"}), reader)


def test_work_on_a_home_names_a_home_the_ledger_has_and_a_receipt_it_can_open():
    reader = ledger_reader(**(LEDGER | {"properties": table("properties", {"property_id": "home"})}))
    base = {
        "kind": "improvement",
        "property_id": "home",
        "date": "2026-05-01",
        "description": "Deck",
        "work": "capital",
    }
    assert "no home cabin" in refused(doc(base | {"cost": "90", "property_id": "cabin"}), reader)
    assert "is neither a Transaction nor an https link" in refused(doc(base | {"cost": "90", "receipt": "t9"}), reader)
    assert "receipt link must be https" in refused(doc(base | {"cost": "90", "receipt": "http://x.test"}), reader)
    assert "cost '' is not a number" in refused(doc(base), reader)
    assert "work must be one of" in refused(doc(base | {"cost": "90", "work": "fancy"}), reader)


def test_an_asset_class_reads_one_way_and_a_long_run_of_spaces_cannot_stall_it():
    import time

    for good in ("SDT", "SDT 60", "SDT: 60", "SDT 60, BT 40", "SDT:60,BT:40", "US_STOCK 82.5, BOND 17.5"):
        assert changes.CLASS_RE.match(good), good
    for bad in ("SDT 60 BT", "60", "SDT,", "SDT 60,", ":60", "SDT :: 60"):
        assert not changes.CLASS_RE.match(bad), bad
    start = time.perf_counter()
    for text in ("A" + " " * 5_000 + "!", "A 1, A" + " " * 5_000 + "!"):
        assert not changes.CLASS_RE.match(text)
    assert time.perf_counter() - start < 0.05


def test_an_alert_recipient_is_one_email_address_or_blank_to_remove_it():
    def one(value):
        return (
            '{"format": "household_changes", "version": 1, "created_at": "2026-11-16T00:00:00Z", "base_run": "r1", '
            '"edits": [{"kind": "parameter", "key": "alert_recipient:sam", "value": "' + value + '", "was": null}]}'
        )

    assert changes.parse(one("sam@example.com")).tables["parameters"].iloc[0]["value"] == "sam@example.com"
    assert changes.parse(one("")).tables["parameters"].iloc[0]["value"] == ""
    with pytest.raises(ParseError, match="one email address"):
        changes.parse(one("sam@example.com, alex@example.com"))


def test_a_budget_line_is_renamed_by_a_dated_answer_and_read_under_its_new_name_from_then_on():
    rename = {"kind": "budget_line_name", "line": "groceries", "name": "food shop"}
    result = changes.parse(doc(rename))
    result.check(ledger_reader(**LEDGER))
    assert result.tables["proposal_decisions"][["proposal_key", "kind", "decision", "note"]].values.tolist() == [
        ["budget_line_name:groceries", "budget_line_name", "approve", "food shop"]
    ]
    renamed = dict(LEDGER, proposal_decisions=result.tables["proposal_decisions"])
    # a change on the old view of the line, under its new name, is held against the line's own rows
    change = {
        "kind": "budget_line",
        "line": "food shop",
        "effective": "2026-02-01",
        "rule": "fixed",
        "line_item": "food",
        "amount": "600",
        "was": GROCERIES_WAS,
    }
    changes.parse(doc(change)).check(ledger_reader(**renamed))
    # a name another line has is a merge, not a rename; a line that isn't there can't be renamed
    camp = table("budget_rules", {"line": "camp", "effective": "2026-01-01", "line_item": "kids", "rule": "fixed"})
    two = dict(renamed, budget_rules=pd.concat([LEDGER["budget_rules"], camp]))
    assert "a budget line is already named food shop: merge the two instead" in refused(
        doc({"kind": "budget_line_name", "line": "camp", "name": "food shop"}), ledger_reader(**two)
    )
    assert "no budget line groceries" in refused(doc(rename), ledger_reader(**renamed))
    assert "name must be a new one" in refused(doc({"kind": "budget_line_name", "line": "camp", "name": "camp"}))


def test_renames_apply_in_order_so_a_second_takes_over_and_renaming_back_undoes_one():
    def answer(at, old, new):
        return {"proposal_key": f"budget_line_name:{old}", "kind": "budget_line_name", "decided_at": at}, new

    rows = [
        answer("2026-01-01T00:00:00Z", "groceries", "food shop")[0] | {"decision": "approve", "note": "food shop"},
        answer("2026-02-01T00:00:00Z", "food shop", "market")[0] | {"decision": "approve", "note": "market"},
        answer("2026-03-01T00:00:00Z", "camp", "summer")[0] | {"decision": "approve", "note": "summer"},
        answer("2026-04-01T00:00:00Z", "summer", "camp")[0] | {"decision": "approve", "note": "camp"},
    ]
    names = decisions.line_names(table("proposal_decisions", *rows))
    # camp went to summer and back: its rows read as camp, and any written as summer meanwhile do too
    assert names == {"groceries": "market", "food shop": "market", "summer": "camp"}


OWNED = table(
    "parameters",
    {"jurisdiction": "household", "key": "owned_types", "value": "hobby"},
    {"jurisdiction": "household", "key": "owned_from", "value": "2026-01-01"},
)


def test_a_change_set_written_in_the_names_from_before_is_read_as_the_names_of_now():
    """A page left open across the release, or a file saved before it, uses the old word for a Line Item: its
    kinds, its fields and the two values that carried the word are read as the ones the engine has now."""
    was_called = "category"
    old = doc(
        {"kind": was_called, was_called: "gifts", "group": "family", "priority": "medium", "was": None},
        {"kind": "payee", "key": "ACME", was_called: "gifts"},
        {"kind": "line", "txn_id": "t1", "field": was_called, "value": "food"},
        {"kind": was_called + "_type", was_called: "food", "type": "food"},
        {"kind": "parameter", "key": "hsa_spending_categories", "value": "family"},
    )
    new = doc(
        {"kind": "line_item", "line_item": "gifts", "group": "family", "priority": "medium", "was": None},
        {"kind": "payee", "key": "ACME", "line_item": "gifts"},
        {"kind": "line", "txn_id": "t1", "field": "line_item", "value": "food"},
        {"kind": "line_item_type", "line_item": "food", "type": "food"},
        {"kind": "parameter", "key": "hsa_spending_line_items", "value": "family"},
    )
    was, now = changes.parse(old), changes.parse(new)
    assert set(was.tables) == set(now.tables)
    for name in now.tables:
        assert was.tables[name].values.tolist() == now.tables[name].values.tolist(), name
    assert was.notes == now.notes
    # and the rows say it in the words of now
    assert now.tables["txn_corrections"]["field"].tolist() == ["line_item"]
    assert "line_item" in now.tables["proposal_decisions"]["kind"].tolist()


def test_owners_events_and_tags_become_their_ledger_rows():
    result = changes.parse(
        doc(
            {"kind": "owner", "key": "acme  grocer", "owner": "kids"},
            {"kind": "owner", "key": "QUILL & INK", "owner": ""},
            {"kind": "event", "event_id": "2026-07-04_lake", "name": " The  lake ".strip(), "date": "2026-07-04"},
            {"kind": "event", "event_id": "2026-08-01_fair", "name": "Fair", "date": "2026-08-01", "remove": "TRUE"},
            {
                "kind": "event",
                "event_id": "2026-09-01_camp",
                "name": "Camp",
                "date": "2026-09-01",
                "ends": "2026-09-03",
            },
            {"kind": "line", "txn_id": "t1", "field": "owner", "value": "kids"},
            {"kind": "line", "txn_id": "t1", "field": "event", "value": "2026-07-04_lake"},
            {"kind": "line", "txn_id": "t2", "field": "event", "value": ""},
            {"kind": "line", "txn_id": "t2", "field": "split", "value": "hobby@kids 30; food"},
        )
    )
    result.check(ledger_reader(**(LEDGER | {"parameters": OWNED})))
    t = result.tables
    assert t["proposal_decisions"][["proposal_key", "kind", "decision", "note"]].values.tolist() == [
        ["owner:ACME GROCER", "owner", "approve", "kids"],
        ["owner:QUILL & INK", "owner", "reject", ""],
    ]
    # an event has a first day and may have a last; a page from before it had one leaves the last day out, and
    # the row then takes what the ledger has (schema.CARRY)
    assert t["events"][["event_id", "name", "date", "ends", "removed"]].values.tolist() == [
        ["2026-07-04_lake", "The lake", "2026-07-04", schema.CARRY, ""],
        ["2026-08-01_fair", "Fair", "2026-08-01", schema.CARRY, "TRUE"],
        ["2026-09-01_camp", "Camp", "2026-09-01", "2026-09-03", ""],
    ]
    assert "event 2026-09-01_camp: Camp from 2026-09-01 to 2026-09-03" in result.notes
    assert "event 2026-07-04_lake: The  lake on 2026-07-04" in result.notes  # one day: said as it was
    assert t["txn_corrections"][["txn_id", "field", "value"]].values.tolist() == [
        ["t1", "owner", "kids"],
        ["t1", "event", "2026-07-04_lake"],
        ["t2", "event", ""],
        ["t2", "split", "hobby@kids 30; food"],
    ]
    assert "owner QUILL & INK: asked again" in result.notes
    assert "event 2026-08-01_fair: removed" in result.notes


def test_a_merchant_edit_becomes_its_decisions_and_is_checked():
    result = changes.parse(
        doc(
            {"kind": "merchant", "key": "acme  grocer", "answer": "every", "line_item": "food", "sweep": "TRUE"},
            {"kind": "merchant", "key": "QUILL & INK", "answer": "ask", "line_item": "hobby"},
            {"kind": "merchant", "key": "BLUE PUMP FUEL", "answer": "ask"},
            {"kind": "merchant", "key": "WILLOW ST", "answer": "none"},
            {"kind": "merchant_merge", "key": "PAGE TURNER", "same_as": "page turner books"},
            {"kind": "merchant_merge", "key": "ACME WIDGETS", "same_as": ""},
        )
    )
    result.check(ledger_reader(**LEDGER))
    got = result.tables["proposal_decisions"]
    assert got[["proposal_key", "kind", "decision", "note"]].values.tolist() == [
        ["payee:ACME GROCER", "line_item", "approve", "food"],
        ["merchant_ask:ACME GROCER", "merchant_ask", "reject", ""],
        ["merchant_sweep:ACME GROCER", "merchant_sweep", "approve", "2026-01-31T12:00:00.000+00:00"],
        ["payee:QUILL & INK", "line_item", "approve", "hobby"],
        ["merchant_ask:QUILL & INK", "merchant_ask", "approve", ""],
        ["merchant_ask:BLUE PUMP FUEL", "merchant_ask", "approve", ""],
        ["payee:WILLOW ST", "line_item", "reject", ""],
        ["merchant_ask:WILLOW ST", "merchant_ask", "reject", ""],
        ["merchant_merge:PAGE TURNER", "merchant_merge", "approve", "PAGE TURNER BOOKS"],
        ["merchant_merge:ACME WIDGETS", "merchant_merge", "reject", ""],
    ]
    for note in (
        "merchant acme  grocer: every Transaction food, its Transactions' own answers too",
        "merchant QUILL & INK: asked Transaction by Transaction",
        "merchant WILLOW ST: no standing answer",
        "merchant PAGE TURNER: the same as page turner books",
        "merchant ACME WIDGETS: on its own",
    ):
        assert note in result.notes
    why = refused(
        doc(
            {"kind": "merchant", "key": "ACME GROCER", "answer": "every"},
            {"kind": "merchant", "key": "QUILL & INK", "answer": "ask", "sweep": "TRUE"},
            {"kind": "merchant", "key": "WILLOW ST", "answer": "none", "line_item": "food"},
            {"kind": "merchant", "key": "BLUE PUMP FUEL", "answer": "sometimes"},
            {"kind": "merchant_merge", "key": "PAGE TURNER", "same_as": "page turner"},
        )
    )
    for reason in (
        "an answer for every Transaction needs a Line Item",
        "sweep is TRUE with an answer for every Transaction, or left out",
        "no standing answer has no Line Item",
        "answer 'sometimes' is not every, ask or none",
        "same_as must be another key",
    ):
        assert reason in why
    assert "not a Line Item: media" in refused(
        doc({"kind": "merchant", "key": "WILLOW ST", "answer": "every", "line_item": "media"})
    )
    # a merge that would go round in a circle, with one already in the ledger or one in the same change set
    merged = table(
        "proposal_decisions",
        {
            "proposal_key": "merchant_merge:WILLOW ST",
            "kind": "merchant_merge",
            "decided_at": "1",
            "decision": "approve",
            "note": "ACME GROCER",
        },
    )
    back = {"kind": "merchant_merge", "key": "ACME GROCER", "same_as": "WILLOW ST"}
    assert "that would be a circle" in refused(doc(back), ledger_reader(**(LEDGER | {"proposal_decisions": merged})))
    undo = {"kind": "merchant_merge", "key": "WILLOW ST", "same_as": ""}
    changes.parse(doc(undo, back)).check(ledger_reader(**(LEDGER | {"proposal_decisions": merged})))


def test_tax_eligible_for_a_merchant_and_for_a_line_become_their_rows():
    result = changes.parse(
        doc(
            {"kind": "tax_eligible", "key": "acme  grocer", "eligible": "yes"},
            {"kind": "tax_eligible", "key": "QUILL & INK", "eligible": "no"},
            {"kind": "tax_eligible", "key": "WILLOW ST", "eligible": ""},
            {"kind": "line", "txn_id": "t1", "field": "tax_eligible", "value": "no"},
            {"kind": "line", "txn_id": "t2", "field": "tax_eligible", "value": ""},
        )
    )
    result.check(ledger_reader(**LEDGER))
    assert result.tables["proposal_decisions"][["proposal_key", "kind", "decision", "note"]].values.tolist() == [
        ["tax_eligible:ACME GROCER", "tax_eligible", "approve", "yes"],
        ["tax_eligible:QUILL & INK", "tax_eligible", "approve", "no"],
        ["tax_eligible:WILLOW ST", "tax_eligible", "reject", ""],
    ]
    assert result.tables["txn_corrections"][["txn_id", "field", "value"]].values.tolist() == [
        ["t1", "tax_eligible", "no"],
        ["t2", "tax_eligible", ""],
    ]
    assert "merchant QUILL & INK: not tax eligible" in result.notes
    why = refused(
        doc(
            {"kind": "tax_eligible", "key": "ACME GROCER", "eligible": "maybe"},
            {"kind": "line", "txn_id": "t1", "field": "tax_eligible", "value": "TRUE"},
        )
    )
    assert "eligible must be yes, no or blank" in why and "tax_eligible must be yes, no or blank" in why


def test_a_type_said_of_a_line_item_a_merchant_or_a_line_is_checked_against_the_list():
    kept = table("parameters", {"jurisdiction": "household", "key": "types", "value": "media, petrol"})
    reader = ledger_reader(**(LEDGER | {"parameters": kept}))
    result = changes.parse(
        doc(
            {"kind": "line_item_type", "line_item": "food", "type": "media"},
            {"kind": "line_item_type", "line_item": "hobby", "type": ""},
            {"kind": "merchant_type", "key": "blue  pump fuel", "type": "petrol"},
            {"kind": "type_merge", "type": "films", "same_as": "media"},
            {"kind": "line", "txn_id": "t1", "field": "type", "value": "petrol"},
            {"kind": "parameter", "key": "types", "value": "media, petrol, gifts", "was": {"value": "media, petrol"}},
            {"kind": "line_item_type", "line_item": "kids", "type": "gifts"},  # added by this change set
        )
    )
    result.check(reader)
    assert result.tables["proposal_decisions"][["proposal_key", "kind", "decision", "note"]].values.tolist() == [
        ["line_item_type:food", "line_item_type", "approve", "media"],
        ["line_item_type:hobby", "line_item_type", "reject", ""],
        ["merchant_type:BLUE PUMP FUEL", "merchant_type", "approve", "petrol"],
        ["type_merge:films", "type_merge", "approve", "media"],
        ["line_item_type:kids", "line_item_type", "approve", "gifts"],
    ]
    assert result.tables["txn_corrections"][["txn_id", "field", "value"]].values.tolist() == [["t1", "type", "petrol"]]
    assert "Line Item food: its Transactions are usually media" in result.notes
    shape = refused(
        doc(
            {"kind": "merchant_type", "key": "WILLOW ST", "type": "Books"},
            {"kind": "type_merge", "type": "media", "same_as": "media"},
        ),
        reader,
    )
    assert "type 'Books': use lower case letters, digits and _" in shape
    assert "a type is counted as another type, or as none" in shape
    why = refused(
        doc(
            {"kind": "line_item_type", "line_item": "food", "type": "gifts"},
            {"kind": "line_item_type", "line_item": "nowhere", "type": "media"},
            {"kind": "type_merge", "type": "films", "same_as": "games"},
            {"kind": "line", "txn_id": "t1", "field": "type", "value": "gifts"},
        ),
        reader,
    )
    for reason in ("not a type: gifts", "not a Line Item: nowhere", "not a type: games"):
        assert reason in why
    assert why.count("not a type: gifts") == 2  # the category's and the line's


def test_a_person_becomes_a_people_row_and_is_checked():
    result = changes.parse(
        doc(
            {"kind": "person", "person_id": "alex", "name": " Alex ".strip(), "role": "adult"},
            {
                "kind": "person",
                "person_id": "sam",
                "name": "Sam",
                "role": "child",
                "birth_date": "2001-02-03",
                "line_items": "Kids, hobby,kids",
            },
            {"kind": "person", "person_id": "partner", "name": "Partner", "role": "child", "remove": "TRUE"},
        )
    )
    result.check(ledger_reader(**LEDGER))
    got = result.tables["people"]
    assert got[["person_id", "name", "role", "birth_date", "line_items", "removed"]].values.tolist() == [
        ["alex", "Alex", "adult", "", "", ""],
        ["sam", "Sam", "child", "2001-02-03", "kids, hobby", ""],
        ["partner", "Partner", "child", "", "", "TRUE"],
    ]
    assert "person sam: Sam, child, born 2001-02-03" in result.notes
    assert "person partner: removed" in result.notes
    why = refused(
        doc(
            {"kind": "person", "person_id": "Sam", "name": "Sam", "role": "child"},
            {"kind": "person", "person_id": "alex", "name": "", "role": "parent", "birth_date": "1970"},
        )
    )
    for reason in (
        "person_id 'Sam' must be lower case letters, digits and _, a letter first",
        "a child needs a birth_date",
        "name must be 1 to 60 characters on one line",
        "role 'parent' is not adult or child",
        "birth_date '1970' is not a date (YYYY-MM-DD)",
    ):
        assert reason in why
    why = refused(doc({"kind": "person", "person_id": "alex", "name": "Alex", "role": "adult", "line_items": "media"}))
    assert "edit 1 (person alex): not a Line Item: media" in why
    twice = {"kind": "person", "person_id": "alex", "name": "Alex", "role": "adult"}
    assert "alex" in refused(doc(twice, twice | {"name": "Al"}))  # one change to a person in a change set


def test_an_owner_or_an_event_that_does_not_fit_is_refused():
    why = refused(
        doc(
            {"kind": "owner", "key": "ACME GROCER", "owner": "hobby"},
            {"kind": "line", "txn_id": "t1", "field": "owner", "value": "petrol"},
            {"kind": "line", "txn_id": "t1", "field": "event", "value": "2026-07-04_lake"},
            {"kind": "line", "txn_id": "t2", "field": "split", "value": "food@hobby 30; food"},
            {"kind": "event", "event_id": "2026-08-01_fair", "name": "Fair", "date": "2026-08-01", "remove": "TRUE"},
            {"kind": "line", "txn_id": "t2", "field": "event", "value": "2026-08-01_fair"},
        ),
        ledger_reader(**(LEDGER | {"parameters": OWNED})),
    )
    for reason in (
        "edit 1 (owner ACME GROCER): not a Line Item to give it to: hobby",  # an owned type is not an owner
        "edit 2 (Transaction t1): not a Line Item to give it to: petrol",
        "edit 3 (Transaction t1): no such event: 2026-07-04_lake",
        "split: not a Line Item to give it to: hobby",
        "edit 6 (Transaction t2): no such event: 2026-08-01_fair",  # removed in the same change set
    ):
        assert reason in why
    why = refused(
        doc(
            {"kind": "event", "event_id": "The Lake", "name": "", "date": "July"},
            {"kind": "line", "txn_id": "t1", "field": "event", "value": "Not An Id"},
            {"kind": "event", "event_id": "camp", "name": "Camp", "date": "2026-09-03", "ends": "2026-09-01"},
            {"kind": "event", "event_id": "fair", "name": "Fair", "date": "2026-08-01", "ends": "soon"},
        )
    )
    for reason in (
        "event_id 'The Lake' must be",
        "name must be 1 to 80",
        "date 'July' is not a date",
        "is not an event's id",
        "ends 2026-09-01 is before the day it starts, 2026-09-03",
        "ends 'soon' is not a date",
    ):
        assert reason in why


def test_a_person_or_an_event_changed_since_the_page_read_it_is_refused():
    sam_now = {"person_id": "sam", "name": "Sam", "role": "child", "birth_date": "2001-02-03", "line_items": "kids"}
    people_now = table("people", sam_now | {"note": "", "removed": "", "recorded_at": "2001-03-01T00:00:00+00:00"})
    lake_now = {"event_id": "lake", "name": "The lake", "date": "2001-07-04", "note": "", "removed": ""}
    events_now = table("events", lake_now).assign(recorded_at="2001-03-01T00:00:00+00:00")
    read = ledger_reader(**LEDGER, people=people_now, events=events_now)
    sam = {"kind": "person", "person_id": "sam", "name": "Sam", "role": "child", "birth_date": "2001-02-04"}
    seen = {"name": "Sam", "role": "child", "birth_date": "2001-02-03", "line_items": "kids", "email": ""}
    changes.parse(doc(sam | {"was": seen})).check(read)  # as the page read it: applied
    changes.parse(doc(sam)).check(read)  # saved by views from before they sent it: applied as it always was

    def why(edit):
        try:
            changes.parse(doc(edit)).check(read)
        except ParseError as e:
            return str(e)
        return ""

    assert "changed in the ledger since you edited it (birth_date is '2001-02-03')" in why(
        sam | {"was": seen | {"birth_date": "2001-01-01"}}
    )
    assert "is new in the change set, but the ledger already has it" in why(sam | {"was": None})
    gone = {"kind": "person", "person_id": "alex", "name": "Alex", "role": "adult", "remove": "TRUE"}
    assert "replaces a row the ledger does not have" in why(gone | {"was": {**seen, "role": "adult"}})
    lake = {"kind": "event", "event_id": "lake", "name": "The lake house", "date": "2001-07-04"}
    assert why(lake | {"was": {"name": "The lake", "date": "2001-07-04"}}) == ""
    assert "changed in the ledger since you edited it (date is '2001-07-04')" in why(
        lake | {"was": {"name": "The lake", "date": "2001-07-05"}}
    )
    assert why({"kind": "event", "event_id": "fair", "name": "The fair", "date": "2001-08-01", "was": None}) == ""
    # the last day is held against the ledger too, once a page sends it; an older page's was leaves it out
    spans = lake | {"ends": "2001-07-06"}
    assert why(spans | {"was": {"name": "The lake", "date": "2001-07-04", "ends": ""}}) == ""
    assert "changed in the ledger since you edited it (ends is '')" in why(
        spans | {"was": {"name": "The lake", "date": "2001-07-04", "ends": "2001-07-05"}}
    )
    assert "was must give every field the edit replaces; missing date" in refused(
        doc(lake | {"was": {"name": "The lake"}})
    )


def _budget(line, line_item, rule="fixed", effective="2026-02-01", **more):
    base = {"kind": "budget_line", "line": line, "effective": effective, "rule": rule, "line_item": line_item}
    amount = {} if rule == "end" else {"priority": "high", "amount": "50", "per": "monthly"}
    return base | amount | more


def test_a_line_item_holds_one_budget_so_a_second_is_refused_and_the_first_can_still_be_changed():
    # a new budget on a Line Item that has one, and one moved onto it
    assert "food already has a budget (groceries)" in refused(doc(_budget("food", "food")))
    reader = ledger_reader(
        **(
            LEDGER
            | {"budget_rules": pd.concat([LEDGER["budget_rules"], table("budget_rules", _budget("kids", "kids"))])}
        )
    )
    assert "food already has a budget (groceries)" in refused(doc(_budget("kids", "food")), reader)
    # the one it has is changed as before, a Line Item with none takes one, and a dated amount is no second budget
    was = {"was": GROCERIES_WAS}
    changes.parse(doc(_budget("groceries", "food", amount="60", **was))).check(ledger_reader(**LEDGER))
    changes.parse(doc(_budget("hobby", "hobby"))).check(ledger_reader(**LEDGER))
    dated = {"kind": "budget_line", "line": "groceries", "effective": "2026-03-01", "rule": "scheduled"}
    changes.parse(doc(dated | {"line_item": "food", "amount": "20"})).check(ledger_reader(**LEDGER))
    # ended in the same change set, the old budget is no longer in the way: a Line Item's budget is replaced
    replaced = doc(_budget("groceries", "food", rule="end", **was), _budget("food", "food"))
    changes.parse(replaced).check(ledger_reader(**LEDGER))


def test_budgets_from_before_that_share_a_line_item_are_still_changed_ended_and_merged():
    both = pd.concat([LEDGER["budget_rules"], table("budget_rules", _budget("treats", "food", effective="2025-01-01"))])
    reader = ledger_reader(**(LEDGER | {"budget_rules": both}))
    was = GROCERIES_WAS | {"amount": "50.00"}
    changes.parse(doc(_budget("treats", "food", amount="70", was=was))).check(reader)  # one of the two, changed
    merged = doc(
        _budget("treats", "food", rule="end", was=was), _budget("groceries", "food", amount="550", was=GROCERIES_WAS)
    )
    changes.parse(merged).check(reader)
    assert "food already has a budget" in refused(doc(_budget("more", "food")), reader)  # but never a third


def test_a_line_item_split_into_two_is_one_change_set_of_the_edits_there_already_are():
    # what the pages keep for a split: the new Line Items, the old budget ended and a new one on the Line Item
    # that takes it, and the old Line Item ended from the day
    new = {"kind": "line_item", "group": "living", "priority": "high", "counts_as": "", "offered": "", "retired": ""}
    split = doc(
        new | {"line_item": "meals"},
        new | {"line_item": "treats"},
        _budget("groceries", "food", rule="end", was=GROCERIES_WAS),
        _budget("meals", "meals"),
        {"kind": "line_item", "line_item": "food", "group": "living", "priority": "high", "retired": "2026-02-01"}
        | {"counts_as": "", "offered": "", "was": {"group": "living", "priority": "high"}},
    )
    result = changes.parse(split)
    result.check(ledger_reader(**LEDGER))
    rules = result.tables["budget_rules"]
    assert rules[["line", "line_item", "rule"]].values.tolist() == [
        ["groceries", "food", "end"],
        ["meals", "meals", "fixed"],
    ]
    assert set(result.tables["line_items"]["line_item"]) == {"meals", "treats", "food"}


def test_a_line_item_and_a_group_may_not_share_a_name_and_one_the_ledger_already_shares_is_not_held_up():
    def new(name, group):
        return {"kind": "line_item", "line_item": name, "group": group, "priority": "low", "was": None}

    # a new Line Item named as a Group is, one put in a Group of its own name, and a Group named as a Line Item is
    assert "living would be both a Line Item and a Group" in refused(doc(new("living", "fun")))
    assert "gifts would be both a Line Item and a Group" in refused(doc(new("gifts", "gifts")))
    assert "food would be both a Line Item and a Group" in refused(doc(new("petrol", "food")))
    changes.parse(doc(new("petrol", "commute"))).check(ledger_reader(**LEDGER))
    # a name the ledger already shares is not this file's doing: an edit that leaves it alone goes through,
    # and so does the one that mends it
    shared = table("line_items", {"line_item": "media", "group": "media", "priority": "low"})
    shares = ledger_reader(**(LEDGER | {"line_items": pd.concat([LEDGER["line_items"], shared])}))
    changes.parse(doc(new("petrol", "commute"))).check(shares)
    was = {"group": "media", "priority": "low", "counts_as": "", "offered": "", "retired": ""}
    mended = {"kind": "line_item", "line_item": "media", "group": "fun", "priority": "low", "was": was}
    changes.parse(doc(mended)).check(shares)
    # a Line Item that ends leaves its name to the Group
    ends = {"kind": "line_item", "line_item": "kids", "group": "kids", "priority": "high", "retired": "2026-01-01"}
    was = {"group": "family", "priority": "high", "counts_as": "", "offered": "", "retired": ""}
    changes.parse(doc(ends | {"was": was})).check(ledger_reader(**LEDGER))
