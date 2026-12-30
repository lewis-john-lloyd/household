"""Facts kept on the record of the thing they are about.

A setting is something the household chose: a target refund, the order of the pages. A fact about a thing the
ledger has a record of (a job, a grant, a tax bill, a kind of home test) is kept on that thing's record, in
its own table, and not in the settings beside it. Each record here is a key, its fields and what kind of
value each holds (valuekinds). The ledger's tab is append only: the latest row for a key stands, and one
marked removed takes the record out.

The views edit a record whole: an edit names the key, gives every field as it should stand and, in `was`,
every field as the page read it (null for a new record), so a change made against a record that has since
changed is refused. parsers/rowkinds.py turns each record here into an edit kind; the views' copy is
RECORD_KINDS in web/src/edits.ts, and tests/test_edit_contract.py holds the two together.
"""

from dataclasses import dataclass

import pandas as pd

from . import valuekinds


@dataclass(frozen=True)
class Record:
    kind: str  # the edit kind
    table: str  # the ledger table
    key: dict[str, str]  # key field -> value kind, in the table's order
    fields: dict[str, str]  # field -> value kind
    words: str  # what the log calls one

    @property
    def columns(self) -> tuple[str, ...]:
        return (*self.key, *self.fields, "removed", "recorded_at")


RECORDS = {
    r.kind: r
    for r in (
        Record(
            "job_terms",
            "jobs",
            {"person": "name", "employer": "text"},
            {
                "ended": "day",
                "match_rate": "share",
                "match_up_to": "share",
                "match_true_up": "yes_no",
                "max_deferral": "share",
                "bonus_target": "share",
                "next_bonus": "amount",
                "next_bonus_date": "day",
                "next_bonus_deferral": "share",
                "after_tax_to_roth": "yes_no",
                "note": "text",
            },
            "job",
        ),
        Record(
            "election",
            "supplemental_elections",
            {"person": "name", "employer": "text", "effective": "day"},
            {"rate": "share"},
            "supplemental withholding election",
        ),
        Record(
            "grant_about",
            "grants",
            {"grant_id": "text"},
            {"person": "name", "employer": "text", "name": "text", "grant_price": "amount", "note": "text"},
            "grant",
        ),
        Record("type", "types", {"type": "name"}, {"asks": "yes_no"}, "type"),
        Record(
            "line_item_word",
            "line_item_words",
            {"source": "name", "word": "name"},
            {"line_item": "name"},
            "word for a Line Item",
        ),
        Record(
            "home_test_kind",
            "home_test_kinds",
            {"test": "name"},
            {"name": "text", "level": "number", "every": "whole"},
            "kind of home test",
        ),
        Record(
            "tax_paid",
            "property_tax_payments",
            {"property_id": "id", "tax_year": "year"},
            {"paid": "day"},
            "property tax payment",
        ),
    )
}
BY_TABLE = {r.table: r for r in RECORDS.values()}
WORD_SOURCES = ("bank", "store")


def problems(record, edit):
    """What is wrong with a record edit's values ([] when nothing)."""
    out = []
    for f, kind in record.key.items():
        value = str(edit.get(f, ""))
        if not value:
            out.append(f"{f} is empty")
        elif "|" in value:  # a record's id joins its key by | (editor.record_fields)
            out.append(f"{f} can't have a | in it")
        elif why := valuekinds.problem(kind, value):
            out.append(f"{f} {value!r} {why}")
    for f, kind in record.fields.items():
        if why := valuekinds.problem(kind, edit.get(f, "")):
            out.append(f"{f} {edit.get(f, '')!r} {why}")
    if edit.get("remove", "") not in ("", "yes"):
        out.append("remove must be yes")
    if record.kind == "line_item_word" and edit.get("source", "") not in WORD_SOURCES:
        out.append(f"source must be one of {', '.join(WORD_SOURCES)}")
    return out


def row(record, edit, at):
    """The ledger row a record edit becomes."""
    out = {f: str(edit.get(f, "")) for f in (*record.key, *record.fields)}
    out.update(removed="TRUE" if edit.get("remove", "") == "yes" else "", recorded_at=at)
    return out


def words(record, edit):
    """A record edit in words, for the log."""
    name = " ".join(str(edit[f]) for f in record.key)
    if edit.get("remove", "") == "yes":
        return f"{record.words} {name}: removed"
    said = ", ".join(f"{f} {edit[f]}" for f in record.fields if edit.get(f, ""))
    return f"{record.words} {name}: {said or 'nothing set'}"


def in_force(rows, record):
    """The records that stand: the latest row per key, the removed ones left out, every value as text."""
    columns = [*record.key, *record.fields]
    if rows is None or rows.empty:
        return pd.DataFrame(columns=columns)
    key = list(record.key)
    clean = rows.assign(**{k: rows[k].astype(str).str.strip() for k in key})
    latest = clean.sort_values("recorded_at", kind="stable").drop_duplicates(key, keep="last")
    removed = latest["removed"].astype(str).str.strip().str.upper() == "TRUE"
    out = latest.loc[~removed, columns].astype(str).apply(lambda c: c.str.strip())
    return out.sort_values(key, kind="stable").reset_index(drop=True)


def history(rows, record):
    """[(key values, field, n, value, day recorded)] for every field of a record that has held more than one
    value: each value in the order the ledger took it (n from 1, the last in force), a removed record's fields
    blank. A field that has only ever held one value has no history to show."""
    if rows is None or rows.empty:
        return []
    key = list(record.key)
    clean = rows.assign(**{k: rows[k].astype(str).str.strip() for k in key})
    out = []
    for at, g in clean.sort_values("recorded_at", kind="stable").groupby(key, sort=True):
        gone = g["removed"].astype(str).str.strip().str.upper() == "TRUE"
        for f in record.fields:
            steps: list[tuple[str, str]] = []
            for value, removed, recorded in zip(g[f].astype(str).str.strip(), gone, g["recorded_at"].astype(str)):
                value = "" if removed else value
                if not steps or steps[-1][0] != value:
                    steps.append((value, recorded[:10]))
            if len(steps) > 1:
                out += [(at, f, n, value, day) for n, (value, day) in enumerate(steps, start=1)]
    return out


def current(record, edit, rows):
    """The record an edit replaces as it stands ({field: value}), or None when there is none."""
    standing = in_force(rows, record)
    for k in record.key:
        standing = standing[standing[k] == str(edit[k]).strip()]
    return None if standing.empty else {f: standing.iloc[0][f] for f in record.fields}


def lookup(rows, record):
    """{key (a value, or a tuple of them): {field: value}} for the records that stand."""
    standing = in_force(rows, record)
    key = list(record.key)
    out = {}
    for r in standing.to_dict("records"):
        k = tuple(r[c] for c in key)
        out[k[0] if len(k) == 1 else k] = {f: r[f] for f in record.fields}
    return out
