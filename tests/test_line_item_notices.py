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


def _notices(items, rules, retired=""):
    said = []
    c = SimpleNamespace(things={}, log=lambda line: said.append(str(line.text if hasattr(line, "text") else line)))
    kept = {"jurisdiction": "household", "key": "retired_categories", "value": retired}
    books = {"line_items": items, "parameters": _table("parameters", kept)}
    return stage_compute._line_item_notices(c, books, rules), c.things, said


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
    assert counts == {"line_items_unnamed": 1, "line_items_ungrouped": 1, "line_items_many_budgets": 1}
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
    assert counts == {"line_items_unnamed": 0, "line_items_ungrouped": 0, "line_items_many_budgets": 0}
    assert not any(things.values()) and said == []
