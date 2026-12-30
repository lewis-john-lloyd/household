"""Compute: derive tables from ledger facts. Pure functions; writing happens in the engine."""

import re

import pandas as pd

DUPLICATE_WINDOW_DAYS = 3


def effective_transactions(transactions, corrections=None):
    """Apply superseding corrections (latest recorded_at per txn_id and field wins).

    A `split` correction divides a line among Line Items ("kids 20; hobby 15.50;
    family", categorize.parse_split); a line's Line Item and its split replace
    each other, so whichever was recorded later stands, in the `split` column.
    An `owner` correction says who the line was for and an `event` correction tags it with an event
    (owners.py); a blank value takes either back. A `tax_eligible` correction (yes or no) says whether the
    line counts for taxes (taxuse.py), and blank takes that back too. A `type` correction says what the line
    was (linetypes.py), kept in own_type until the types are settled.
    answered_at is when the Line Item or split that stands was recorded ("" for a line no one answered), so
    an answer for the line's whole merchant given later can replace it (categorize.merchant_sweeps).
    A `void` correction with value TRUE removes the transaction, which is how a
    confirmed duplicate leaves the books without deleting a ledger row; a later
    `void` FALSE restores it.
    """
    df = transactions.copy()
    for column in ("split", "owner", "event", "tax_eligible", "own_type"):
        if column not in df:
            df[column] = ""
    df["answered_at"] = ""
    if corrections is not None and not corrections.empty:
        latest = (
            corrections.sort_values("recorded_at", kind="stable").groupby(["txn_id", "field"], as_index=False).last()
        )
        either = latest["field"].isin(("line_item", "split"))
        later = latest[either].sort_values("recorded_at", kind="stable").groupby("txn_id").tail(1)
        latest = pd.concat([latest[~either], later])
        said = later[later["value"].astype(str).str.strip() != ""].set_index("txn_id")["recorded_at"].astype(str)
        df["answered_at"] = df["txn_id"].map(said).fillna("")
        for field in ("line_item", "split", "one_off", "note", "owner", "event", "tax_eligible", "type"):
            patch = latest[latest["field"] == field].set_index("txn_id")["value"]
            mask = df["txn_id"].isin(patch.index)
            df.loc[mask, "own_type" if field == "type" else field] = df.loc[mask, "txn_id"].map(patch)
        void = latest[(latest["field"] == "void") & (latest["value"].astype(str).str.upper() == "TRUE")]["txn_id"]
        df = df[~df["txn_id"].isin(set(void))]
    return df.reset_index(drop=True)


def latest(df, keys):
    """The last row per key, in sheet order: a later row for the same thing supersedes an earlier one
    (a Line Item regrouped, an alias pointed elsewhere)."""
    if df is None or df.empty:
        return df
    key = df[keys].astype(str).apply(lambda c: c.str.strip())
    return df[~key.duplicated(keep="last")].reset_index(drop=True)


TRANSFER = "transfer"


def mark_transfers(transactions, ids):
    """Give paired transfer lines the Line Item "transfer", unless a person already categorized them."""
    df = transactions.copy()
    hit = df["txn_id"].isin(ids) & (df["line_item"].astype(str).str.strip() == "")
    df.loc[hit, "line_item"] = TRANSFER
    return df


def apply_aliases(transactions, aliases):
    """Rename old Line Items to the Line Items they now count as (line_item_aliases)."""
    df = transactions.copy()
    if aliases is None or aliases.empty:
        return df
    names = dict(zip(aliases["alias"].astype(str).str.strip(), aliases["line_item"].astype(str).str.strip()))
    df["line_item"] = df["line_item"].map(lambda c: names.get(str(c).strip(), c))
    return df


def _payee_key(payee):
    words = re.sub(r"[^A-Z ]", " ", str(payee).upper()).split()
    return words[0] if words else ""


def possible_duplicates(transactions, dismissed=(), window_days=DUPLICATE_WINDOW_DAYS):
    """Pairs that look like one charge recorded twice: same account and amount, dates within
    a few days, payees starting with the same word, from different source files.

    Rows from one file are never paired (a file listing two identical coffees means
    two coffees), and exact repeats across files never reach the ledger, so what
    remains is mostly a pending charge and its posted version with a shifted date or
    reworded payee. `dismissed` holds "txn_a|txn_b" keys already judged distinct.
    """
    cols = ["account_id", "amount", "txn_a", "date_a", "payee_a", "doc_a", "txn_b", "date_b", "payee_b", "doc_b"]
    if transactions.empty:
        return pd.DataFrame(columns=cols)
    df = transactions.copy()
    df["amount"] = pd.to_numeric(df["amount"]).round(2)
    df["day"] = pd.to_datetime(df["date"].astype(str).str[:10])
    df["doc"] = df["doc_id"].astype(str).replace("", "(none)")
    df["payee_key"] = df["payee_raw"].map(_payee_key)
    pairs = df.merge(df, on=["account_id", "amount", "payee_key"], suffixes=("_a", "_b"))
    pairs = pairs[
        (pairs["txn_id_a"] < pairs["txn_id_b"])
        & (pairs["doc_a"] != pairs["doc_b"])
        & ((pairs["day_a"] - pairs["day_b"]).abs().dt.days <= window_days)
    ]
    keys = pairs["txn_id_a"] + "|" + pairs["txn_id_b"]
    pairs = pairs[~keys.isin(set(dismissed))]
    out = pairs.rename(
        columns={"txn_id_a": "txn_a", "txn_id_b": "txn_b", "payee_raw_a": "payee_a", "payee_raw_b": "payee_b"}
    )
    return out[cols].sort_values(["account_id", "date_a"]).reset_index(drop=True)


def monthly_actuals(transactions):
    """Spend per Line Item per month. Spend is positive for outflows."""
    df = transactions.copy()
    df["amount"] = pd.to_numeric(df["amount"])
    df["month"] = df["date"].astype(str).str[:7]
    out = df.groupby(["month", "line_item"], as_index=False).agg(
        spend=("amount", lambda s: round(-s.sum(), 2)), txn_count=("amount", "size")
    )
    return out.sort_values(["month", "line_item"]).reset_index(drop=True)


def daily_actuals(transactions, leave_out=()):
    """Spend per Line Item per day (positive for outflows), without the Line Items in leave_out, and the part
    of it from lines marked one-off (one_off), which the spending chart can leave out."""
    df = transactions[~transactions["line_item"].astype(str).str.strip().isin(set(leave_out))].copy()
    df["amount"] = pd.to_numeric(df["amount"])
    df["date"] = df["date"].astype(str).str[:10]
    marked = (
        df["one_off"].astype(str).str.strip().str.upper() == "TRUE"
        if "one_off" in df
        else pd.Series(False, index=df.index)
    )
    df["once"] = df["amount"].where(marked, 0.0)
    out = df.groupby(["date", "line_item"], as_index=False).agg(
        spend=("amount", lambda s: round(-s.sum(), 2)), one_off=("once", lambda s: round(-s.sum(), 2))
    )
    return out[out["spend"] != 0].sort_values(["date", "line_item"]).reset_index(drop=True)


def daily_types(transactions, leave_out=()):
    """Spending whose type is not its line item, per day: spend that sits under Line Item in daily_actuals and
    is of type (owners.py), so a view by type takes it off the one and adds it to the other. Lines whose type
    is their line item are left out, which is most of them."""
    columns = ["date", "line_item", "type", "spend", "one_off"]
    if "type" not in transactions or transactions.empty:
        return pd.DataFrame(columns=columns)
    df = transactions.copy()
    df["line_item"], df["type"] = df["line_item"].astype(str).str.strip(), df["type"].astype(str).str.strip()
    df = df[(df["type"] != "") & (df["type"] != df["line_item"]) & ~df["line_item"].isin(set(leave_out))]
    if df.empty:
        return pd.DataFrame(columns=columns)
    df["amount"] = pd.to_numeric(df["amount"])
    df["date"] = df["date"].astype(str).str[:10]
    marked = (
        df["one_off"].astype(str).str.strip().str.upper() == "TRUE"
        if "one_off" in df
        else pd.Series(False, index=df.index)
    )
    df["once"] = df["amount"].where(marked, 0.0)
    out = df.groupby(["date", "line_item", "type"], as_index=False).agg(
        spend=("amount", lambda s: round(-s.sum(), 2)), one_off=("once", lambda s: round(-s.sum(), 2))
    )
    return out[out["spend"] != 0].sort_values(columns[:3]).reset_index(drop=True)[columns]


TOTAL = "TOTAL"


def legacy_rows(transactions):
    """The ledger rows the legacy check compares, and the legacy rows it leaves out.

    The check asks whether ingest copied the old books faithfully, so it reads
    legacy rows as they were ingested: no corrections, no aliases, and nothing
    from a bank download (downloads reach past where the old books stopped).
    A legacy row the old books never categorized is in no Line Item row of the
    old rollup, so it is in none of its totals either; it is left out and
    returned separately, to be categorized in review like any other.
    """
    legacy = transactions[transactions["era"] == "legacy"]
    blank = legacy["line_item"].astype(str).str.strip() == ""
    return legacy[~blank], legacy[blank]


def compare_to_legacy(computed, legacy_rollup, tolerance=0.005):
    """Join computed monthly spend to the legacy rollup; returns rows with legacy, computed, diff.

    Monthly totals (all transactions, uncategorized included) are compared as Line Item TOTAL.
    """
    totals = (
        computed.groupby("month", as_index=False)["spend"]
        .sum()
        .assign(line_item=TOTAL, spend=lambda d: d["spend"].round(2))
    )
    left = legacy_rollup.rename(columns={"spend": "legacy"})
    right = pd.concat([computed[["month", "line_item", "spend"]], totals[["month", "line_item", "spend"]]]).rename(
        columns={"spend": "computed"}
    )
    joined = left.merge(right, on=["month", "line_item"], how="outer").fillna(0.0)
    joined["diff"] = (joined["computed"] - joined["legacy"]).round(2)
    joined["match"] = joined["diff"].abs() < tolerance
    return joined.sort_values(["month", "line_item"]).reset_index(drop=True)
