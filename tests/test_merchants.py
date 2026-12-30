"""Merchants: keys that are one merchant, a merchant asked about line by line, an answer given over its
lines' own, an answer taken back, and the list the views show."""

import pandas as pd

from household import categorize, compute, merchants
from test_categorize import frame, history, txn

COLUMNS = ["proposal_key", "kind", "decided_at", "decision", "note"]


def said(*rows):
    """Decisions from (prefix, key, note or None to reject, when) rows; the kind follows the prefix."""
    kinds = {"payee": "line_item", "owner": "owner"}
    return pd.DataFrame(
        [
            {
                "proposal_key": f"{prefix}:{key}",
                "kind": kinds.get(prefix, prefix),
                "decided_at": at,
                "decision": "reject" if note is None else "approve",
                "note": note or "",
            }
            for prefix, key, note, at in rows
        ],
        columns=COLUMNS,
    )


LINES = [
    txn(1, "2025-08-01", "QUILL & INK 12", -30.0),
    txn(2, "2025-08-09", "QUILL & INK 12", -20.0),
    txn(3, "2025-09-01", "QUILLINK ONLINE", -50.0),
    txn(4, "2025-09-02", "ACME GROCER 7", -40.0),
]
FOOD = ("payee", "QUILL & INK", "hobby", "2026-01-01T00:00:00")


def run(decided, corrections=None, lines=LINES):
    effective = compute.effective_transactions(frame(history() + lines), corrections)
    out = categorize.categorize(effective, decisions=decided)
    return out[out["era"] != "legacy"].set_index("txn_id")


def corrected(*rows):
    return pd.DataFrame(
        [{"txn_id": t, "field": f, "value": v, "recorded_at": at} for t, f, v, at in rows],
        columns=["txn_id", "field", "value", "recorded_at"],
    )


def test_a_merchant_asked_line_by_line_reopens_every_line_its_answer_decided():
    one = run(said(FOOD))
    assert (
        one.loc[["t1", "t2"], ["line_item", "decided_by", "status"]].values.tolist()
        == [["hobby", "your decision", "decided"]] * 2
    )
    asked = run(said(FOOD, ("merchant_ask", "QUILL & INK", "", "2026-02-01T00:00:00")))
    assert (
        asked.loc[["t1", "t2"], ["guess", "decided_by", "status", "ask"]].values.tolist()
        == [["hobby", "merchant, asks each time", "open", "line"]] * 2
    )
    # a line with an answer of its own is not asked again, and saying no to asking goes back to the one answer
    mine = corrected(("t1", "line_item", "gifts", "2026-01-15T00:00:00"))
    assert run(said(FOOD, ("merchant_ask", "QUILL & INK", "", "2026-02-01")), mine).loc["t1", "decided_by"] == "you"
    back = run(
        said(
            FOOD, ("merchant_ask", "QUILL & INK", "", "2026-02-01"), ("merchant_ask", "QUILL & INK", None, "2026-03-01")
        )
    )
    assert back.loc["t2", ["line_item", "status"]].tolist() == ["hobby", "decided"]


def test_an_answer_given_over_its_lines_replaces_the_answers_before_it_and_not_those_after():
    mine = corrected(
        ("t1", "line_item", "gifts", "2026-01-15T00:00:00"), ("t2", "split", "gifts 5; kids", "2026-01-16T00:00:00")
    )
    kept = run(said(FOOD), mine)
    assert kept.loc[["t1", "t2"], "decided_by"].tolist() == ["you", "you, split"]
    swept = said(FOOD, ("merchant_sweep", "QUILL & INK", "2026-02-01T00:00:00Z", "2026-02-01T00:00:00Z"))
    over = run(swept, mine)
    assert (
        over.loc[["t1", "t2"], ["line_item", "decided_by", "splits"]].values.tolist()
        == [["hobby", "your decision", ""]] * 2
    )
    later = pd.concat([mine, corrected(("t1", "line_item", "kids", "2026-02-02 08:00:00"))])
    assert run(swept, later).loc[["t1", "t2"], ["line_item", "decided_by"]].values.tolist() == [
        ["kids", "you"],
        ["hobby", "your decision"],
    ]
    # taken back, the lines' own answers stand again
    undone = pd.concat([swept, said(("merchant_sweep", "QUILL & INK", None, "2026-03-01"))])
    assert run(undone, mine).loc[["t1", "t2"], "decided_by"].tolist() == ["you", "you, split"]


def test_an_answer_taken_back_leaves_the_merchant_to_be_asked_about_again():
    gone = run(said(FOOD, ("payee", "QUILL & INK", None, "2026-02-01")))
    assert set(gone.loc[["t1", "t2"], "decided_by"]) != {"your decision"}
    assert categorize.payee_decisions(said(FOOD, ("payee", "QUILL & INK", None, "2026-02-01"))) == {}


def test_keys_a_person_said_are_one_merchant_count_under_one_key():
    apart = run(said(FOOD))
    assert apart.loc["t3", "key"] == "QUILLINK ONLINE" and apart.loc["t3", "decided_by"] != "your decision"
    one = run(said(FOOD, ("merchant_merge", "QUILLINK ONLINE", "QUILL & INK", "2026-02-01")))
    assert one.loc["t3", ["key", "line_item", "decided_by"]].tolist() == ["QUILL & INK", "hobby", "your decision"]
    chain = said(
        ("merchant_merge", "A", "B", "1"), ("merchant_merge", "B", "C", "1"), ("merchant_merge", "X", "Y", "1"),
        ("merchant_merge", "Y", "X", "1"), ("merchant_merge", "D", "C", "1"), ("merchant_merge", "D", None, "2"),
    )  # fmt: skip
    assert categorize.merchant_merges(chain) == {"A": "C", "B": "C"}  # a circle and a merge undone are left out


def test_the_list_says_how_each_merchant_is_decided_and_what_was_said_of_it():
    decided = said(
        FOOD,
        ("merchant_merge", "QUILLINK ONLINE", "QUILL & INK", "2026-02-01"),
        ("merchant_sweep", "QUILL & INK", "2026-02-03T00:00:00", "2026-02-03T00:00:00"),
        ("owner", "QUILL & INK", "kids", "2026-02-01"),
        ("payee", "PAGE TURNER", "media", "2026-02-01"),
        ("merchant_ask", "BLUE PUMP", "", "2026-02-01"),
    )
    mine = corrected(("t1", "line_item", "gifts", "2026-02-04T00:00:00"))
    out = run(decided, mine).reset_index()
    got = merchants.table(out, decided).set_index("key")
    assert got.index.tolist() == ["QUILL & INK", "ACME GROCER", "BLUE PUMP", "PAGE TURNER"]
    quill = got.loc["QUILL & INK"]
    assert quill[["answer", "line_item", "filed", "owner", "lines", "total", "first", "last"]].tolist() == [
        "every", "hobby", "hobby", "kids", 3, -100.0, "2025-08-01", "2025-09-01",
    ]  # fmt: skip
    assert quill[["open", "by_hand", "by_answer", "decided", "merged", "swept"]].tolist() == [
        0, 1, 2, "your decision", "QUILLINK ONLINE", "2026-02-03",
    ]  # fmt: skip
    assert quill["example"].split(" | ")[0] == "QUILL & INK 12"
    assert got.loc["ACME GROCER", ["answer", "line_item", "lines"]].tolist() == ["", "", 1]
    # a standing answer with no lines is listed, so it can be changed or taken back
    assert got.loc["BLUE PUMP", ["answer", "lines"]].tolist() == ["ask", 0]
    assert got.loc["PAGE TURNER", ["answer", "line_item", "lines"]].tolist() == ["every", "media", 0]
    assert merchants.table(out.iloc[0:0], None).columns.tolist() == merchants.COLUMNS
    # the tax year's lines that wait to be marked are counted under the merchant each is listed with: a key that
    # begins with a merchant's standing answer is that merchant's
    assert got["tax_waiting"].tolist() == [0, 0, 0, 0]
    waiting = pd.DataFrame({"key": ["QUILL & INK", "QUILL & INK 12", "ACME GROCER", "PAGE TURNER BOOKS", "WILLOW ST"]})
    counted = merchants.table(out, decided, tax_waiting=waiting).set_index("key")["tax_waiting"]
    assert counted.to_dict() == {"QUILL & INK": 2, "ACME GROCER": 1, "BLUE PUMP": 0, "PAGE TURNER": 1}
    assert (
        merchants.roots(decided)("PAGE TURNER BOOKS") == "PAGE TURNER"
        and merchants.roots(None)("WILLOW ST") == "WILLOW ST"
    )
