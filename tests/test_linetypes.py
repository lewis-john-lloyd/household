"""Types: where a line's type comes from, what stays untyped, a type counted as another, and the list."""

import pandas as pd

from household import categorize, compute, facts, linetypes, settings
from test_merchants import said

HOUSEHOLD = {"owned_types": "hobby", "types": "media, petrol, gifts"}


def line(i, line_item, key="WILLOW ST", **more):
    return {
        "txn_id": f"t{i}",
        "date": "2025-09-01",
        "amount": -10.0,
        "payee_raw": key,
        "line_item": line_item,
        "type": line_item,
        "key": key,
        "era": "ledger",
        "splits": "",
        "type_splits": "",
        "owner_by": "",
        "own_type": "",
    } | more


def test_a_line_takes_its_type_from_itself_then_its_merchant_then_its_line_item_and_else_has_none():
    lines = pd.DataFrame(
        [
            line(1, "household"),  # nothing says: untyped
            line(2, "household", own_type="Gifts"),
            line(3, "household", key="BLUE PUMP FUEL"),
            line(4, "family"),  # its category's lines are usually media
            line(5, "petrol"),  # its category is itself a type
            line(6, "kids", type="hobby", owner_by="merchant", key="BLUE PUMP FUEL"),  # an asking type keeps its own
            line(7, "family", own_type="food"),  # not a type on the list: passed over, so the category's
            line(8, "household", splits="household -4.00; family -6.00", type_splits="household -4.00; family -6.00"),
        ]
    )
    decided = said(
        ("merchant_type", "BLUE PUMP", "petrol", "1"),
        ("line_item_type", "family", "media", "1"),
        ("line_item_type", "household", "books", "1"),  # not a type: unused, and said
    )
    got = linetypes.apply(lines, decided, HOUSEHOLD).set_index("txn_id")
    assert "own_type" not in got
    assert got[["type", "type_by"]].values.tolist() == [
        ["household", ""],
        ["gifts", "you"],
        ["petrol", "merchant"],
        ["media", "line_item"],
        ["petrol", "line_item"],
        ["hobby", "asked"],
        ["media", "line_item"],
        ["household", ""],
    ]
    assert got.loc["t8", "type_splits"] == "household -4.00; media -6.00"
    assert linetypes.problems(decided, HOUSEHOLD, ["hobby", "household", "family"]) == [
        "the Line Item household is said to be books, which is not a type"
    ]
    assert linetypes.problems(None, {"owned_types": "hobby"}, ["food"]) == ["the asking type hobby is not a Line Item"]


def test_a_type_counted_as_another_is_read_as_it_wherever_it_was_named():
    decided = said(
        ("line_item_type", "family", "films", "1"),
        ("type_merge", "films", "media", "2"),
        ("type_merge", "gifts", "media", "2"),
        ("type_merge", "gifts", None, "3"),  # on its own again
    )
    assert linetypes.merges(decided) == {"films": "media"}
    got = linetypes.apply(pd.DataFrame([line(1, "family"), line(2, "food", own_type="films")]), decided, HOUSEHOLD)
    assert got[["type", "type_by"]].values.tolist() == [["media", "line_item"], ["media", "you"]]


def test_the_list_counts_what_is_of_each_type():
    lines = pd.DataFrame(
        [line(1, "family"), line(2, "petrol"), line(3, "household"), line(4, "kids", type="hobby", owner_by="you")]
    )
    decided = said(("line_item_type", "family", "media", "1"), ("merchant_type", "BLUE PUMP", "petrol", "1"))
    typed = linetypes.apply(lines, decided, HOUSEHOLD).assign(status="decided", decided_by="you")
    got = linetypes.table(typed, decided, HOUSEHOLD).set_index("type")
    assert sorted(got.index) == ["gifts", "hobby", "media", "petrol"]
    assert got.loc["media", ["asks", "lines", "total", "line_items", "merchants"]].tolist() == ["", 1, -10.0, 1, 0]
    assert got.loc["hobby", ["asks", "lines"]].tolist() == ["TRUE", 1]
    assert got.loc["petrol", ["lines", "merchants"]].tolist() == [1, 1]
    assert got.loc["gifts", "lines"] == 0
    assert linetypes.table(typed.iloc[0:0], None, {}).columns.tolist() == linetypes.COLUMNS


def test_a_lines_own_type_is_a_correction_and_a_renamed_line_item_is_followed():
    txns = pd.DataFrame(
        [{"txn_id": "t1", "date": "2025-09-01", "line_item": "", "payee_raw": "WILLOW ST", "amount": -10.0}]
    )
    corrections = pd.DataFrame([{"txn_id": "t1", "field": "type", "value": "media", "recorded_at": "1"}])
    assert compute.effective_transactions(txns, corrections)["own_type"].tolist() == ["media"]
    aliases = pd.DataFrame({"alias": ["films"], "line_item": ["media"]})
    out = pd.DataFrame(
        {
            "line_item": ["films"],
            "guess": [""],
            "type": ["films"],
            "splits": ["films -4.00; food -6.00"],
            "type_splits": [""],
        }
    )
    assert categorize.rename(out, aliases).iloc[0].tolist() == ["media", "", "media", "media -4.00; food -6.00", ""]
    params = pd.DataFrame(
        [
            {"jurisdiction": "household", "key": "dcfsa_categories", "value": "kids, films, media"},
            {"jurisdiction": "household", "key": "transfer_account", "value": "films"},
        ]
    )
    assert settings.renamed(params, aliases)["value"].tolist() == ["kids, media", "films"]
    # a setting about one Line Item, which names it in its key, follows it too; one already made under the name
    # of now stands, and the old name's is left out
    about = pd.DataFrame(
        [
            {"jurisdiction": "household", "key": "retirement_spending:films", "value": "0"},
            {"jurisdiction": "household", "key": "retirement_spending:food", "value": "5"},
            {"jurisdiction": "2001", "key": "retirement_spending:films", "value": "7"},  # not the household's
        ]
    )
    now = settings.renamed(about, aliases)
    assert now["key"].tolist() == ["retirement_spending:media", "retirement_spending:food", "retirement_spending:films"]
    both = pd.concat([about, about.iloc[[0]].assign(key="retirement_spending:media", value="9")], ignore_index=True)
    kept = settings.renamed(both, aliases)
    assert kept[kept["jurisdiction"] == "household"][["key", "value"]].values.tolist() == [
        ["retirement_spending:food", "5"],
        ["retirement_spending:media", "9"],
    ]


def test_every_setting_that_lists_line_items_follows_a_renaming():
    # a mark kept as a setting names Line Items, so it has to be among the lists a renaming is carried into
    assert set(facts.COUNTS.values()) <= set(settings.CATEGORY_LISTS)
    assert {"hsa_spending_line_items", "retirement_leave_out"} <= set(settings.CATEGORY_LISTS)
