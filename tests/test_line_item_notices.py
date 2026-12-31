"""What a Line Item still needs from the household (stage_compute._line_item_notices)."""

from types import SimpleNamespace

import pandas as pd

from household import schema, stage_compute


def _table(name, *rows):
    return pd.DataFrame(list(rows), columns=list(schema.table(schema.LEDGER, name).columns)).fillna("")


def _budget(line, line_item, rule="fixed", effective="2001-01-01"):
    return {
        "line": line,
        "effective": effective,
        "line_item": line_item,
        "rule": rule,
        "amount": "50",
        "per": "monthly",
    }


def _notices(items, rules, retired="", people=None, tuition="", aliases=None):
    said = []
    c = SimpleNamespace(things={}, log=lambda line: said.append(str(line.text if hasattr(line, "text") else line)))
    kept = [
        {"jurisdiction": "household", "key": "retired_categories", "value": retired},
        {"jurisdiction": "household", "key": "tax_tuition_line_items", "value": tuition},
    ]
    books = {"line_items": items, "parameters": _table("parameters", *kept), "aliases": aliases}
    return stage_compute._line_item_notices(c, books, rules, people), c.things, said


def _person(person_id, role, line_items="", birth_date="2000-01-01"):
    return {
        "person_id": person_id,
        "name": person_id.title(),
        "role": role,
        "birth_date": birth_date,
        "line_items": line_items,
        "recorded_at": "2001-01-01T00:00:00+00:00",
    }


def test_a_line_item_with_no_name_no_group_or_several_budgets_is_counted_and_listed():
    items = _table(
        "line_items",
        {"line_item": "food", "group": "living"},
        {"line_item": "needs_name_1", "group": "living"},
        {"line_item": "hobby", "group": ""},
        {"line_item": "kids", "group": "family"},
    )
    rules = _table(
        "budget_rules",
        _budget("food", "food"),
        _budget("camp alex", "kids"),
        _budget("camp sam", "kids"),
        _budget("old", "kids"),
        _budget("old", "kids", rule="end", effective="2001-06-01"),
        {"line": "dated", "effective": "2001-03-01", "line_item": "food", "rule": "scheduled", "amount": "20"},
    )
    counts, things, said = _notices(items, rules)
    assert counts == {
        "line_items_unnamed": 1,
        "line_items_ungrouped": 1,
        "line_items_shared_names": 0,
        "line_items_many_budgets": 1,
        "line_items_no_child": 0,
    }
    assert things["line_items_unnamed"] == [
        {"title": "needs_name_1", "detail": "Needs a name", "link": "line_item:needs_name_1"}
    ]
    assert things["line_items_ungrouped"] == [{"title": "hobby", "detail": "Needs a Group", "link": "line_item:hobby"}]
    # a budget that ended and a dated amount are no second budget
    assert things["line_items_many_budgets"] == [
        {"title": "kids", "detail": "2 budgets: camp alex, camp sam", "link": "budget:kids"}
    ]
    assert len(said) == 3 and "split it into Line Items or merge its budgets" in said[2]


def test_a_line_item_that_ended_needs_nothing_and_a_tidy_ledger_says_nothing():
    items = _table("line_items", {"line_item": "food", "group": "living"}, {"line_item": "hobby", "group": ""})
    counts, things, said = _notices(items, _table("budget_rules", _budget("food", "food")), retired="hobby@2001-01-01")
    assert counts == {
        "line_items_unnamed": 0,
        "line_items_ungrouped": 0,
        "line_items_shared_names": 0,
        "line_items_many_budgets": 0,
        "line_items_no_child": 0,
    }
    assert not any(things.values()) and said == []


def test_a_childrens_line_item_that_is_no_childs_own_needs_a_child():
    items = _table(
        "line_items",
        {"line_item": "kids", "group": "children"},  # in the children's Group, and no one's
        {"line_item": "hobby", "group": "children"},  # alex's own
        {"line_item": "gifts", "group": "living"},  # counts as tuition, and no one's
        {"line_item": "media", "group": "living"},  # partner's own, in a Group with an adult's: not the children's
        {"line_item": "food", "group": "living"},
        {"line_item": "misc", "group": "children"},  # ended: it needs nothing
    )
    folks = _table("people", _person("alex", "child", "hobby", "2015-03-01"), _person("partner", "adult", "media"))
    counts, things, said = _notices(items, _table("budget_rules"), retired="misc", people=folks, tuition="gifts")
    assert counts["line_items_no_child"] == 2
    assert things["line_items_no_child"] == [
        {"title": "gifts", "detail": "Needs a child", "link": "line_item:gifts"},
        {"title": "kids", "detail": "Needs a child", "link": "line_item:kids"},
    ]
    assert any("2 Line Items of the children's with no child named: gifts, kids" in line for line in said)
    # once each is someone's, nothing is asked
    theirs = _table(
        "people", _person("alex", "child", "hobby, kids, gifts", "2015-03-01"), _person("partner", "adult", "media")
    )
    assert (
        _notices(items, _table("budget_rules"), retired="misc", people=theirs, tuition="gifts")[0][
            "line_items_no_child"
        ]
        == 0
    )


def test_a_line_item_renamed_into_another_needs_nothing_of_its_own():
    items = _table(
        "line_items",
        {"line_item": "kids", "group": "children"},  # renamed hobby, and no one's under its old name
        {"line_item": "hobby", "group": "children"},  # alex's own
        {"line_item": "misc", "group": ""},  # merged into food, and in no Group under its old name
        {"line_item": "food", "group": "living"},
    )
    folks = _table("people", _person("alex", "child", "hobby", "2015-03-01"))
    renamed = pd.DataFrame([{"alias": "kids", "line_item": "hobby"}, {"alias": "misc", "line_item": "food"}])
    counts, things, _ = _notices(items, _table("budget_rules"), people=folks, tuition="kids", aliases=renamed)
    assert (counts["line_items_no_child"], counts["line_items_ungrouped"]) == (0, 0)
    assert things["line_items_no_child"] == []
    # without the renaming, each is asked about
    counts, _, _ = _notices(items, _table("budget_rules"), people=folks, tuition="kids")
    assert (counts["line_items_no_child"], counts["line_items_ungrouped"]) == (1, 1)


def test_a_line_item_and_a_group_may_not_share_a_name():
    items = _table(
        "line_items",
        {"line_item": "media", "group": "media"},  # in a Group of its own name
        {"line_item": "hobby", "group": "media"},
        {"line_item": "food", "group": "living"},
        {"line_item": "living", "group": "misc"},  # named as another Line Item's Group is
        {"line_item": "gifts", "group": "gifts"},  # ended: its Group keeps the name
        {"line_item": "petrol", "group": "gifts"},
    )
    counts, things, said = _notices(items, _table("budget_rules"), retired="gifts@2001-01-01")
    assert counts["line_items_shared_names"] == 2
    assert [t["title"] for t in things["line_items_shared_names"]] == ["living", "media"]
    assert len(said) == 1 and "sharing a name with a Group (living, media)" in said[0]


def test_the_budget_of_a_month_leaves_out_what_is_not_spending_whatever_its_group_is_called():
    items = _table(
        "line_items",
        {"line_item": "food", "group": "living"},
        {"line_item": "transfer", "group": "misc"},  # a transfer is no spending in any Group
        {"line_item": "gifts", "group": "taxes"},  # nor is what the taxes Group holds
        {"line_item": "hobby", "group": "savings"},
    )
    targets = pd.DataFrame(
        [
            {"month": "2001-01", "line_item": name, "target": amount}
            for name, amount in (("food", 60), ("transfer", 20), ("gifts", 30), ("hobby", 40))
        ]
    )
    assert stage_compute._budget_a_month(targets, items, 2001) == 60.0
