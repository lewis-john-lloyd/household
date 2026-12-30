"""Type, owner and event: what a line bought, who it was for, and what it was part of (owners.py)."""

import json

import pandas as pd

from household import categorize, compute, owners
from test_categorize import decisions as line_item_decisions
from test_categorize import frame, history, txn

# hobby and gifts say what was bought; kids and family are who it can be for
HOUSEHOLD = {"owned_types": "hobby, gifts", "owned_from": "2026-01-01"}
LINE_ITEMS = ["food", "household", "hobby", "gifts", "kids", "family", "misc", "transfer"]


def owner_decisions(*pairs):
    return pd.DataFrame(
        [
            {
                "proposal_key": f"owner:{k}",
                "kind": "owner",
                "decided_at": f"2026-02-0{n + 1}",
                "decision": "approve" if o else "reject",
                "note": o,
            }
            for n, (k, o) in enumerate(pairs)
        ],
        columns=["proposal_key", "kind", "decided_at", "decision", "note"],
    )


def corrections(*rows):
    return pd.DataFrame(
        [
            {"txn_id": t, "field": f, "value": v, "recorded_at": f"2026-03-0{n + 1}", "reason": "", "source": "hand"}
            for n, (t, f, v) in enumerate(rows)
        ],
        columns=["txn_id", "field", "value", "recorded_at", "reason", "source"],
    )


def lines(rows, corrected=None, decided=None, household=HOUSEHOLD):
    """The rows categorized and owned, by txn_id."""
    effective = compute.effective_transactions(frame(history() + rows), corrected)
    out = categorize.categorize(effective, decisions=decided, line_items=LINE_ITEMS)
    return owners.apply(out, decided, household).set_index("txn_id")


def test_a_line_of_an_owned_type_keeps_its_type_and_asks_who_it_was_for():
    out = lines(
        [txn(1, "2026-03-01", "QUILL & INK", -30.0, "hobby"), txn(2, "2026-03-02", "ACME GROCER", -50.0, "food")]
    )
    assert (out.at["t1", "type"], out.at["t1", "line_item"], out.at["t1", "owner_by"]) == ("hobby", "hobby", "ask")
    assert (out.at["t2", "type"], out.at["t2", "line_item"], out.at["t2", "owner_by"]) == ("food", "food", "")


def test_the_line_s_own_answer_beats_the_merchant_s_and_the_default():
    rows = [
        txn(1, "2026-03-01", "QUILL & INK", -30.0, "hobby"),
        txn(2, "2026-03-02", "QUILL & INK", -20.0, "hobby"),
        txn(3, "2026-03-03", "WILLOW ST", -10.0, "gifts"),
    ]
    out = lines(
        rows,
        corrections(("t1", "owner", "Family")),
        owner_decisions(("QUILL & INK", "kids")),
        HOUSEHOLD | {"default_owner": "misc"},
    )
    assert list(out.loc[["t1", "t2", "t3"], "line_item"]) == ["family", "kids", "misc"]
    assert list(out.loc[["t1", "t2", "t3"], "owner_by"]) == ["you", "merchant", "default"]
    assert list(out.loc[["t1", "t2", "t3"], "type"]) == ["hobby", "hobby", "gifts"]


def test_an_answer_taken_back_asks_again():
    rows = [txn(1, "2026-03-01", "QUILL & INK", -30.0, "hobby")]
    out = lines(rows, decided=owner_decisions(("QUILL & INK", "kids"), ("QUILL & INK", "")))
    assert out.at["t1", "owner_by"] == "ask"
    out = lines(rows, corrections(("t1", "owner", "kids"), ("t1", "owner", "")))
    assert (out.at["t1", "line_item"], out.at["t1", "owner_by"]) == ("hobby", "ask")


def test_lines_before_the_day_and_with_no_setting_are_left_alone():
    rows = [txn(1, "2025-12-31", "QUILL & INK", -30.0, "hobby"), txn(2, "2026-01-01", "QUILL & INK", -30.0, "hobby")]
    out = lines(rows, decided=owner_decisions(("QUILL & INK", "kids")))
    assert list(out.loc[["t1", "t2"], "line_item"]) == ["hobby", "kids"]
    assert out.at["t1", "owner_by"] == ""
    out = lines(rows, decided=owner_decisions(("QUILL & INK", "kids")), household={})
    assert list(out.loc[["t1", "t2"], "line_item"]) == ["hobby", "hobby"]
    assert list(out.loc[["t1", "t2"], "type"]) == ["hobby", "hobby"]


def test_a_person_can_give_any_line_an_owner_whatever_its_type_or_date():
    rows = [txn(1, "2025-06-01", "ACME GROCER", -50.0, "food")]
    out = lines(rows, corrections(("t1", "owner", "family")))
    assert (out.at["t1", "type"], out.at["t1", "line_item"], out.at["t1", "owner_by"]) == ("food", "family", "you")


def test_a_split_line_s_owned_parts_take_the_owner_and_the_rest_stay():
    rows = [txn(1, "2026-03-01", "PAGE TURNER BOOKS", -50.0)]
    split = ("t1", "split", "hobby 30; household 20")
    out = lines(rows, corrections(split))
    assert (out.at["t1", "splits"], out.at["t1", "owner_by"]) == ("hobby -30.00; household -20.00", "ask")
    out = lines(rows, corrections(split, ("t1", "owner", "kids")))
    assert out.at["t1", "splits"] == "kids -30.00; household -20.00"
    assert out.at["t1", "type_splits"] == "hobby -30.00; household -20.00"
    assert (out.at["t1", "line_item"], out.at["t1", "type"]) == ("kids", "hobby")
    parts = categorize.actual_rows(out.reset_index())
    parts = parts[parts["txn_id"] == "t1"]
    assert sorted(zip(parts["line_item"], parts["type"], parts["amount"])) == [
        ("household", "household", -20.0),
        ("kids", "hobby", -30.0),
    ]


def test_a_split_part_can_name_its_own_owner():
    rows = [txn(1, "2026-03-01", "PAGE TURNER BOOKS", -60.0)]
    out = lines(rows, corrections(("t1", "split", "hobby@kids 30; hobby@family 10; household 20")))
    assert out.at["t1", "splits"] == "kids -30.00; family -10.00; household -20.00"
    assert out.at["t1", "type_splits"] == "hobby -30.00; hobby -10.00; household -20.00"
    assert out.at["t1", "owner_by"] == "you"
    # a part with no owner of its own still asks, and takes the line's answer
    out = lines(rows, corrections(("t1", "split", "hobby@kids 30; gifts 10; household 20")))
    assert (out.at["t1", "owner_by"], out.at["t1", "splits"]) == ("ask", "kids -30.00; gifts -10.00; household -20.00")


def test_a_line_item_no_longer_used_is_asked_about_again_from_the_day():
    rows = [
        txn(1, "2025-12-01", "WILLOW ST", -30.0, "misc"),
        txn(2, "2026-02-01", "WILLOW ST", -30.0, "misc"),
        txn(3, "2026-02-02", "12345", -30.0, "misc"),
    ]
    out = lines(rows, household=HOUSEHOLD | {"retired_categories": "misc"})
    assert list(out.loc[["t1", "t2", "t3"], "status"]) == ["decided", "open", "open"]
    assert list(out.loc[["t2", "t3"], "ask"]) == ["payee", "line"]
    assert out.at["t2", "decided_by"] == "misc is no longer used"
    # a split that names it is asked about as one line, its parts kept until it is answered
    split = lines(
        [txn(4, "2026-02-03", "WILLOW ST", -30.0)],
        corrections(("t4", "split", "misc 10; food 20")),
        household=HOUSEHOLD | {"retired_categories": "misc"},
    )
    assert (split.at["t4", "status"], split.at["t4", "ask"]) == ("open", "line")
    assert split.at["t4", "decided_by"] == "its split names misc, no longer used"
    assert split.at["t4", "splits"] == "misc -10.00; food -20.00"


def test_a_line_item_ends_on_its_own_day_when_it_gives_one():
    rows = [
        txn(1, "2026-02-01", "WILLOW ST", -30.0, "misc"),
        txn(2, "2026-06-01", "WILLOW ST", -30.0, "misc"),
        txn(3, "2026-02-02", "QUILL & INK", -30.0, "household"),
        txn(4, "2026-06-02", "QUILL & INK", -30.0, "household"),
    ]
    # misc from its own day, household from the cutover day; neither needs a type that asks
    ended = {"owned_from": "2026-01-01", "retired_categories": "misc@2026-05-01, household"}
    assert owners.ended(ended) == {"misc": "2026-05-01", "household": "2026-01-01"}
    assert owners.settings(ended)["retired"] == {"misc", "household"}
    out = lines(rows, household=ended)
    assert list(out.loc[["t1", "t2", "t3", "t4"], "status"]) == ["decided", "open", "open", "open"]
    # a split is asked about again only once the line is past the day of a part it names
    split = lines(
        [txn(5, "2026-02-03", "WILLOW ST", -30.0), txn(6, "2026-06-03", "WILLOW ST", -30.0)],
        corrections(("t5", "split", "misc 10; food 20"), ("t6", "split", "misc 10; food 20")),
        household={"retired_categories": "misc@2026-05-01"},
    )
    assert list(split.loc[["t5", "t6"], "status"]) == ["decided", "open"]
    # with neither its own day nor a cutover day it has not ended, and Status says so
    none = lines(rows, household={"retired_categories": "misc"})
    assert list(none.loc[["t1", "t2"], "status"]) == ["decided", "decided"]
    said = owners.problems(None, None, {"retired_categories": "misc"}, LINE_ITEMS, None)
    assert "retired_categories names misc with no day, and owned_from is not set" in " ".join(said)
    assert owners.rules_into_retired(
        pd.DataFrame(
            [
                {"pattern": "WILLOW", "line_item": "misc", "precedence": "", "effective": "2025-01-01", "ask": ""},
                {"pattern": "QUILL", "line_item": "hobby", "precedence": "", "effective": "2025-01-01", "ask": ""},
            ]
        ),
        {"retired_categories": "misc"},
        "2026-03-01",
    ) == [("WILLOW", "misc")]


def test_review_asks_once_per_merchant_then_per_line_and_reads_the_answers():
    rows = [
        txn(1, "2026-03-01", "QUILL & INK", -30.0, "hobby"),
        txn(2, "2026-03-02", "QUILL & INK 22", -20.0, "hobby"),
        txn(3, "2026-03-03", "WILLOW ST", -10.0, "gifts"),
        txn(4, "2026-03-04", "0042", -5.0, "gifts"),
    ]
    out = lines(rows).reset_index()
    asked = owners.questions(out)
    assert list(asked["key"]) == ["who:QUILL & INK", "who:WILLOW ST", "who:t4"]
    assert list(asked["kind"]) == ["owner", "owner", "owner_line"]
    assert list(asked["lines"]) == [2, 1, 1]
    assert list(asked["guessed_by"]) == ["hobby", "gifts", "gifts"]

    asked["answer"] = ["kids", "hobby", "family"]  # an owned type is not who something was for
    may = owners.may_own(LINE_ITEMS, HOUSEHOLD)
    decided, corrected, left = owners.harvest(asked, may, "2026-03-05T00:00:00+00:00")
    assert list(decided["proposal_key"]) == ["owner:QUILL & INK"] and list(decided["note"]) == ["kids"]
    assert corrected[["txn_id", "field", "value"]].values.tolist() == [["t4", "owner", "family"]]
    assert list(left["note"]) == ["not a Line Item to give it to: hobby"]
    kept = owners.questions(out, carry=left)
    assert kept.set_index("key").at["who:WILLOW ST", "answer"] == "hobby"

    after = lines(rows, corrected, decided)
    assert list(after.loc[["t1", "t2", "t3", "t4"], "line_item"]) == ["kids", "kids", "gifts", "family"]
    assert list(owners.questions(after.reset_index())["key"]) == ["who:WILLOW ST"]


def test_a_tag_changes_nothing_but_the_event():
    rows = [txn(1, "2026-03-01", "QUILL & INK", -30.0, "hobby"), txn(2, "2026-03-02", "ACME GROCER", -50.0, "food")]
    plain = lines(rows, corrections(("t1", "owner", "kids")))
    tagged = lines(rows, corrections(("t1", "owner", "kids"), ("t1", "event", "lake"), ("t2", "event", "lake")))
    assert list(tagged.loc[["t1", "t2"], "event"]) == ["lake", "lake"]
    same = ["date", "amount", "line_item", "type", "owner_by", "status"]
    assert tagged[same].equals(plain[same])


def test_an_event_s_cost_by_type_and_by_who_paid():
    rows = [
        txn(1, "2025-11-01", "WILLOW ST", -200.0, "gifts"),  # booked the year before
        txn(2, "2026-03-02", "ACME GROCER", -50.0, "food"),
        txn(3, "2026-03-03", "PAGE TURNER BOOKS", -60.0),
        txn(4, "2026-03-04", "QUILL & INK", -30.0, "hobby"),  # not part of it
    ]
    corrected = corrections(
        ("t3", "split", "hobby 40; household 20"),
        ("t3", "owner", "kids"),
        ("t1", "owner", "family"),
        ("t1", "event", "lake"),
        ("t2", "event", "lake"),
        ("t3", "event", "lake"),
    )
    events = pd.DataFrame(
        [
            {"event_id": "lake", "name": "Lake", "date": "2026-03-01", "note": "", "removed": "", "recorded_at": "1"},
            {
                "event_id": "lake",
                "name": "The lake",
                "date": "2026-03-02",
                "note": "",
                "removed": "",
                "recorded_at": "2",
            },
            {
                "event_id": "fair",
                "name": "Fair",
                "date": "2026-08-01",
                "ends": "2026-08-03",
                "note": "",
                "removed": "",
                "recorded_at": "1",
            },
            {"event_id": "gone", "name": "Gone", "date": "2026-01-01", "note": "", "removed": "", "recorded_at": "1"},
            {
                "event_id": "gone",
                "name": "Gone",
                "date": "2026-01-01",
                "note": "",
                "removed": "TRUE",
                "recorded_at": "2",
            },
        ]
    )
    out = lines(rows, corrected).reset_index()
    totals = owners.event_totals(categorize.actual_rows(out), events).set_index("event_id")
    assert list(totals.index) == ["lake", "fair"]
    assert (totals.at["lake", "name"], totals.at["lake", "date"]) == ("The lake", "2026-03-02")
    # an event spans its first day to its last; one with no last day is a single day
    assert (totals.at["fair", "date"], totals.at["fair", "ends"], totals.at["lake", "ends"]) == (
        "2026-08-01",
        "2026-08-03",
        "",
    )
    assert (totals.at["lake", "lines"], totals.at["lake", "total"]) == (3, 310.0)
    assert json.loads(totals.at["lake", "by_type"]) == {"gifts": 200.0, "food": 50.0, "hobby": 40.0, "household": 20.0}
    assert json.loads(totals.at["lake", "by_line_item"]) == {
        "family": 200.0,
        "food": 50.0,
        "kids": 40.0,
        "household": 20.0,
    }
    assert (totals.at["fair", "lines"], totals.at["fair", "total"], totals.at["fair", "by_type"]) == (0, 0.0, "{}")


def test_spending_by_type_moves_only_what_was_filed_under_an_owner():
    rows = [
        txn(1, "2026-03-01", "QUILL & INK", -30.0, "hobby"),
        txn(2, "2026-03-01", "ACME GROCER", -50.0, "food"),
        txn(3, "2026-03-01", "WILLOW ST", -10.0, "hobby"),
    ]
    out = lines(rows, corrections(("t1", "owner", "kids"))).reset_index()
    recent = out[out["era"] != "legacy"]
    moved = compute.daily_types(categorize.actual_rows(recent))
    assert moved.values.tolist() == [["2026-03-01", "kids", "hobby", 30.0, 0.0]]


def test_merchant_answers_are_separate_from_what_the_merchant_is():
    rows = [txn(1, "2026-03-01", "QUILL & INK", -30.0)]
    decided = pd.concat([line_item_decisions(("QUILL & INK", "hobby")), owner_decisions(("QUILL & INK", "kids"))])
    out = lines(rows, decided=decided)
    assert (out.at["t1", "type"], out.at["t1", "line_item"], out.at["t1", "owner_by"]) == ("hobby", "kids", "merchant")


def test_an_answer_that_can_no_longer_be_used_is_passed_over_and_said():
    rows = [
        txn(1, "2026-03-01", "QUILL & INK", -30.0, "hobby"),
        txn(2, "2026-03-02", "WILLOW ST", -10.0, "hobby"),
        txn(3, "2026-03-03", "PAGE TURNER BOOKS", -40.0),
        txn(4, "2026-03-04", "ACME GROCER", -50.0, "food"),
    ]
    corrected = corrections(
        ("t1", "owner", "gifts"),  # an owned type since: not who anything is for
        ("t3", "split", "hobby@petrol 30; household 10"),  # not a category
        ("t4", "event", "gone"),
    )
    decided = owner_decisions(("WILLOW ST", "misc"))
    household = HOUSEHOLD | {
        "default_owner": "hobby",
        "retired_categories": "misc, trips",
        "owners": "kids, gifts, family",
    }
    effective = compute.effective_transactions(frame(history() + rows), corrected)
    out = categorize.categorize(effective, decisions=decided, line_items=LINE_ITEMS + ["petrol"])
    out = owners.apply(out, decided, household, LINE_ITEMS).set_index("txn_id")
    # each falls through to being asked about, under what it is
    assert list(out.loc[["t1", "t2", "t3"], "owner_by"]) == ["ask", "ask", "ask"]
    assert list(out.loc[["t1", "t2"], "line_item"]) == ["hobby", "hobby"]
    assert out.at["t3", "splits"] == "hobby -30.00; household -10.00"
    said = owners.problems(effective, decided, household, LINE_ITEMS, None)
    assert said == [
        "retired_categories names trips, not a Line Item in the ledger: it does nothing until it is one",
        "default_owner is hobby, which a Transaction can't be given to: Transactions with no owner are asked about",
        "owners names gifts, which a Transaction can't be given to",
        "1 merchants' standing owners are no longer Line Items a Transaction can be given to, so their Transactions are asked "
        "about again: WILLOW ST",
        "1 Transactions and 1 splits name an owner that is no longer a Line Item a Transaction can be given to: each is treated "
        "as having none",
        "1 Transactions are tagged with an event that is not in the list (gone): the tag counts toward nothing until the "
        "event is added again",
    ]
    assert owners.problems(effective.iloc[0:0], None, {"owned_types": "hobby"}, LINE_ITEMS, None) == [
        "owned_types is set and owned_from is not: no Transaction is filed under who it was for until it is"
    ]
    assert owners.problems(effective.iloc[0:0], None, HOUSEHOLD, LINE_ITEMS, None) == []
