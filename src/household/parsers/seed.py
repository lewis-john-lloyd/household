"""Seed files: a CSV whose header is exactly the columns of one seedable ledger table.

The accounts, the Line Item set, the aliases that map old Line Item names onto
it, the payee rules, household parameters, loans and the history of pay changes, homes, their values and
improvements, allocation targets, securities and stock splits are short lists a person
decides once and edits rarely, so they arrive as a file in the inbox like
everything else. Rows are keyed on the first column (a payee rule on its
pattern and effective date, a parameter on its year, jurisdiction and key): a
seed that repeats a key adds nothing, so changing an existing row is a
correction, not a new seed.
"""

import csv
import io
import re

import pandas as pd

from .common import ParseError, Result
from .. import schema

NAME = "seed"
SEEDABLE = (
    "accounts",
    "line_items",
    "line_item_aliases",
    "payee_rules",
    "parameters",
    "budget_rules",
    "loans",
    "comp_events",
    "loan_balances",
    "properties",
    "property_values",
    "improvements",
    "allocation_targets",
    "securities",
    "property_taxes",
    "stock_splits",
    "loan_facts",
    "activity_corrections",
    "people",
)
TABLES = {name: schema.table(schema.LEDGER, name) for name in SEEDABLE}
# a payee rule changes over time: one pattern, several effective dates
KEYS = {
    "payee_rules": ["pattern", "effective"],
    "parameters": ["year", "jurisdiction", "key"],
    "budget_rules": ["line", "effective"],
    "comp_events": ["effective", "person", "employer"],
    "loan_balances": ["as_of", "loan_id"],
    "property_values": ["as_of", "property_id", "source"],
    "improvements": ["date", "property_id", "description"],
    "property_taxes": ["tax_year", "property_id"],
    "stock_splits": ["symbol", "date"],
    "loan_facts": ["loan_id", "key", "as_of"],
    "allocation_targets": ["effective", "node"],
    "activity_corrections": ["activity_id", "field", "value"],
    # a security's later row with another class or quote is its new description (the last row wins)
    "securities": ["symbol", "name", "asset_class", "expense_ratio", "quote", "wash_group"],
}


# columns a table gained at its end since seed files for it were first written: a seed may leave them out
LATER_COLUMNS = {"improvements": 1, "accounts": 3, "line_items": 3, "securities": 1, "people": 1}


# a seed file written before 0.82.0 heads the Line Item's column `line_item`: it is read as the column of now
OLD_HEADS = {"category": "line_item"}


def _header(text):
    """A seed's header as the names of now, whichever it was written in (OLD_HEADS)."""
    first = text.lstrip("\ufeff").splitlines()[0] if text.strip() else ""
    return tuple(OLD_HEADS.get(c.strip(), c.strip()) for c in first.split(","))


def _table(text):
    header = _header(text)
    for t in TABLES.values():
        if header == t.columns or header in [t.columns[:-n] for n in range(1, LATER_COLUMNS.get(t.name, 0) + 1)]:
            return t
    return None


def sniff(text: str) -> bool:
    return _table(text) is not None


def parse(text: str) -> Result:
    table = _table(text)
    df = pd.DataFrame(list(csv.DictReader(io.StringIO(text.lstrip("﻿")))), dtype=str).fillna("")
    df = df.rename(columns={c: OLD_HEADS.get(str(c).strip(), c) for c in df.columns})  # a seed from before
    df = df.apply(lambda c: c.str.strip())
    carried = schema.CARRIED.get(table.name, ([], ()))[1]  # left out, these keep what the ledger has (inbox)
    for column in table.columns:  # a column the table gained later, left out of an older seed
        if column not in df.columns and column not in carried:
            df[column] = ""
    keys = KEYS.get(table.name, [table.columns[0]])
    repeated = df.duplicated(keys)
    if repeated.any():
        raise ParseError(
            f"{NAME}: duplicate {', '.join(keys)} in {table.name}: "
            f"{df.loc[repeated, keys].astype(str).agg('/'.join, axis=1).tolist()}"
        )
    for column, allowed in table.enums.items():
        bad = sorted(set(df[column]) - set(allowed) - {""})
        if bad:
            raise ParseError(f"{NAME}: {table.name}.{column} has {bad}")
    if table.name == "payee_rules":
        for pattern in df["pattern"]:
            try:
                re.compile(pattern)
            except re.error as e:
                raise ParseError(f"{NAME}: payee_rules pattern {pattern!r}: {e}") from e
    if table.name == "line_item_aliases":
        blank = df[df["line_item"] == ""]
        if not blank.empty:
            raise ParseError(f"{NAME}: alias with no Line Item: {list(blank['alias'])}")
    return Result(
        kind=f"{table.name}_seed",
        parser=NAME,
        label=f"{table.name}_seed",
        tables={table.name: df},
        keys={table.name: keys},
        notes=[f"{table.name}: {len(df)} rows"],
    )
