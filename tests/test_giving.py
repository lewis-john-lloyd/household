"""Giving by recipient: gifts per month and recipient, and whether each recipient is deductible."""

import json

import pandas as pd

from household import giving
from household.parsers import changes

LINE_ITEMS = pd.DataFrame(
    [["gifts", "giving", "low"], ["food", "food", "high"]], columns=["line_item", "group", "priority"]
)


def line(txn_id, date, amount, payee, line_item, key="", splits=""):
    return {
        "txn_id": txn_id,
        "date": date,
        "amount": amount,
        "payee_raw": payee,
        "payee_text": payee,
        "key": key,
        "line_item": line_item,
        "splits": splits,
    }


CATEGORIZED = pd.DataFrame(
    [
        line("t1", "2026-03-02", -50.0, "QUILL & INK DONATION", "gifts", "QUILL & INK"),
        line("t2", "2026-03-20", -25.0, "QUILL & INK DONATION", "gifts", "QUILL & INK"),
        line("t3", "2026-03-05", -40.0, "WILLOW ST FUND", "gifts", "WILLOW ST"),
        line("t4", "2026-03-06", -30.0, "ACME GROCER", "food", "ACME GROCER"),
        line("t5", "2026-04-01", -90.0, "ACME GROCER", "food", "ACME GROCER", "food -80; gifts -10"),
        line("t6", "2025-12-30", -60.0, "WILLOW ST FUND", "gifts", "WILLOW ST"),
    ]
)


def decisions(*answers):
    return pd.DataFrame(
        [
            {"proposal_key": giving.PREFIX + k, "kind": giving.KIND, "decided_at": at, "decision": d, "note": ""}
            for k, d, at in answers
        ],
        columns=["proposal_key", "kind", "decided_at", "decision", "note"],
    )


def test_gifts_are_summed_per_month_and_recipient_with_the_latest_answer():
    said = decisions(("QUILL & INK", "reject", "2026-01-01"), ("QUILL & INK", "approve", "2026-02-01"))
    out = giving.by_recipient(CATEGORIZED, LINE_ITEMS, said)
    rows = out[["month", "key", "given", "gifts", "deductible"]].values.tolist()
    assert rows == [
        ["2025-12", "WILLOW ST", 60.0, 1, ""],
        ["2026-03", "QUILL & INK", 75.0, 2, "yes"],
        ["2026-03", "WILLOW ST", 40.0, 1, ""],
        ["2026-04", "ACME GROCER", 10.0, 1, ""],  # the gift part of a split line
    ]
    assert out.loc[1, "name"] == "QUILL & INK DONATION"  # the payee seen most, when no name was given
    assert giving.deductible_total(out, 2026) == 75.0
    assert giving.deductible_total(out, 2025) == 0.0


def test_no_giving_group_means_no_gifts():
    out = giving.by_recipient(CATEGORIZED, LINE_ITEMS.assign(group="food"), None)
    assert out.empty and list(out.columns) == giving.COLUMNS


def test_a_recipient_edit_becomes_a_deductible_answer():
    text = json.dumps(
        {
            "format": changes.FORMAT,
            "version": 1,
            "created_at": "2026-01-31T12:00:00Z",
            "base_run": "r1",
            "edits": [
                {"kind": "recipient", "key": "QUILL & INK", "deductible": "yes"},
                {"kind": "recipient", "key": "WILLOW ST", "deductible": "no"},
            ],
        }
    )
    result = changes.parse(text)
    rows = result.tables["proposal_decisions"][["proposal_key", "kind", "decision"]].values.tolist()
    assert rows == [
        ["deductible:QUILL & INK", "deductible", "approve"],
        ["deductible:WILLOW ST", "deductible", "reject"],
    ]
    assert "recipient QUILL & INK: deductible" in result.notes
    said = giving.deductible(result.tables["proposal_decisions"])
    assert said == {"QUILL & INK": "yes", "WILLOW ST": "no"}


def test_a_recipient_edit_must_say_yes_or_no():
    text = json.dumps(
        {
            "format": changes.FORMAT,
            "version": 1,
            "created_at": "2026-01-31T12:00:00Z",
            "base_run": "r1",
            "edits": [{"kind": "recipient", "key": "WILLOW ST", "deductible": "maybe"}],
        }
    )
    try:
        changes.parse(text)
    except Exception as e:  # ParseError
        assert "deductible 'maybe' is not yes or no" in str(e)
    else:
        raise AssertionError("refused")


def test_a_gift_with_no_payee_is_kept_under_no_payee():
    blank = pd.DataFrame([line("t9", "2026-05-01", -20.0, "", "gifts")])
    out = giving.by_recipient(blank, LINE_ITEMS, None)
    assert out[["key", "name", "given"]].values.tolist() == [["", "No payee", 20.0]]


def test_each_gift_line_names_its_recipient_so_the_views_can_list_a_recipients_gifts():
    out = giving.gift_lines(CATEGORIZED, LINE_ITEMS)
    assert list(out.columns) == giving.LINE_COLUMNS
    assert out.values.tolist() == [
        ["t6", "2025-12", "WILLOW ST", "gifts", ""],
        ["t1", "2026-03", "QUILL & INK", "gifts", ""],
        ["t2", "2026-03", "QUILL & INK", "gifts", ""],
        ["t3", "2026-03", "WILLOW ST", "gifts", ""],
        ["t5", "2026-04", "ACME GROCER", "gifts", ""],  # a split line's gift part: its key, its giving category
    ]
    # a line with no merchant key gets the recipient its gifts are summed under, the same one by_recipient uses
    keyless = pd.DataFrame([line("t9", "2026-05-01", -20.0, "WILLOW ST FUND", "gifts")])
    summed = giving.by_recipient(keyless, LINE_ITEMS, None)
    assert giving.gift_lines(keyless, LINE_ITEMS)["key"].tolist() == summed["key"].tolist()
    assert giving.gift_lines(pd.DataFrame(), LINE_ITEMS).empty


def merged(*answers):
    return pd.DataFrame(
        [
            {"proposal_key": f"{giving.MERGE}:{k}", "kind": giving.MERGE, "decided_at": at, "decision": d, "note": into}
            for k, into, d, at in answers
        ],
        columns=["proposal_key", "kind", "decided_at", "decision", "note"],
    )


def test_two_keys_that_are_one_recipient_count_as_one_and_each_gift_keeps_its_own_key():
    same = merged(("WILLOW ST", "QUILL & INK", "approve", "2026-01-01"))
    out = giving.by_recipient(CATEGORIZED, LINE_ITEMS, same)
    march = out[out["month"] == "2026-03"][["key", "given", "gifts"]].values.tolist()
    assert march == [["QUILL & INK", 115.0, 3]]  # its own two gifts and WILLOW ST's one
    lines = giving.gift_lines(CATEGORIZED, LINE_ITEMS, same)
    assert lines[lines["txn_id"] == "t3"][["key", "from_key"]].values.tolist() == [["QUILL & INK", "WILLOW ST"]]
    assert lines[lines["txn_id"] == "t1"][["key", "from_key"]].values.tolist() == [["QUILL & INK", ""]]
    # separated again (a blank same_as is a reject), it is on its own
    apart = merged(("WILLOW ST", "QUILL & INK", "approve", "2026-01-01"), ("WILLOW ST", "", "reject", "2026-02-01"))
    assert "WILLOW ST" in set(giving.by_recipient(CATEGORIZED, LINE_ITEMS, apart)["key"])
    # a cycle merges nothing
    loop = merged(
        ("WILLOW ST", "QUILL & INK", "approve", "2026-01-01"), ("QUILL & INK", "WILLOW ST", "approve", "2026-01-02")
    )
    assert giving.merges(loop) == {}
