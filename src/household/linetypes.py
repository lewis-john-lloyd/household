"""Types: what a line was, apart from the budget line it is filed under.

A Line Item is a budget line and a Group is a set of them. A type describes the thing bought, and a line has at
most one. The types are a short flat list the household keeps:

  the asking types    owned_types: a line of one is asked which budget line it belongs to (owners.py). Each is
                      also a Line Item, since that is how a merchant comes to be of that type
  the other types     the rest of the ledger's types records: they only describe

A line of an asking type has its type from how it was categorized (type_by "asked"). Any other line gets one
from the first of these that names a type on the list:

  1. the line          txn_corrections field type (type_by "you")
  2. its merchant      proposal_decisions kind merchant_type, the type in its note ("merchant")
  3. its Line Item      proposal_decisions kind line_item_type: a Line Item whose lines are all one kind of
                       thing says so once; and a Line Item that is itself named on the list ("line_item")

Nothing else gives a line a type: it is untyped, no one is asked, and a view by type shows it as untyped. The
type column still holds its Line Item then, as it always has, so what reads type as "what this line is" goes on
working; type_by "" is what says it is untyped.

A type counted under another (kind type_merge) is read as that other wherever it is named, so a type can be
renamed or folded into another without touching what was said under the old name.
"""

import pandas as pd

from . import categorize, decisions, owners

TYPES = "types"
LINE_ITEM_KIND, MERCHANT_KIND, MERGE_KIND = "line_item_type", "merchant_type", "type_merge"
YOU, MERCHANT, LINE_ITEM, ASKED = "you", "merchant", "line_item", "asked"
UNTYPED = "untyped"
COLUMNS = ["type", "asks", "lines", "total", "line_items", "merchants"]


def merges(decided):
    """{type: the type it counts as}, followed to the end; a circle is left as it is."""
    into = {k.lower(): v.lower() for k, v in decisions.approved_notes(decided, MERGE_KIND).items()}
    out = {}
    for key in into:
        seen, at = {key}, into[key]
        while at in into and at not in seen:
            seen.add(at)
            at = into[at]
        if at not in seen:
            out[key] = at
    return out


def names(household):
    """(every type, the asking ones), each a set of names, from the household's settings."""
    asking = set(owners.names((household or {}).get(owners.OWNED_TYPES)))
    return asking | set(owners.names((household or {}).get(TYPES))), asking


def said(decided, kind, known, same, upper=False):
    """{key: type} from the answers of a kind in force, each read through the merges and kept only when it
    names a type on the list."""
    out = {}
    for key, value in decisions.approved_notes(decided, kind, upper=upper).items():
        name = same.get(value.lower(), value.lower())
        if name in known:
            out[key if upper else key.lower()] = name
    return out


def apply(categorized, decided, household):
    """The lines with type and type_by settled (see the module's text); a split's parts take their own
    Line Item's type, in type_splits."""
    out = categorized.copy()
    known, _ = names(household)
    same = merges(decided)
    by_line_item = said(decided, LINE_ITEM_KIND, known, same)
    by_merchant = said(decided, MERCHANT_KIND, known, same, upper=True)
    index = categorize._by_first_word(by_merchant)
    own = out["own_type"].astype(str).str.strip().str.lower() if "own_type" in out else None
    kinds, how = [], []
    for i, r in enumerate(out.to_dict("records")):
        line_item, kind = str(r["line_item"]), str(r.get("type", "") or r["line_item"])
        if str(r.get("owner_by", "") or ""):
            kinds.append(kind)
            how.append(ASKED)
            continue
        mine = same.get(own.iloc[i], own.iloc[i]) if own is not None else ""
        hit = categorize._longest_prefix(str(r.get("key", "")), index) if by_merchant and r.get("key") else None
        if mine in known:
            kinds.append(mine)
            how.append(YOU)
        elif hit is not None:
            kinds.append(by_merchant[hit])
            how.append(MERCHANT)
        elif line_item in by_line_item or line_item in known:
            kinds.append(by_line_item.get(line_item, line_item))
            how.append(LINE_ITEM)
        else:
            kinds.append(kind)
            how.append("")
    out["type"], out["type_by"] = kinds, how
    if "type_splits" in out and "splits" in out:

        def parts(r):
            if not r["splits"]:
                return r["type_splits"]
            return "; ".join(
                f"{by_line_item.get(piece.split()[0], kind.split()[0])} {kind.split()[-1]}"
                if kind.split()[0] == piece.split()[0]
                else kind
                for piece, kind in zip(str(r["splits"]).split("; "), str(r["type_splits"]).split("; "))
            )

        out["type_splits"] = [parts(r) for r in out[["splits", "type_splits"]].to_dict("records")]
    return out.drop(columns=["own_type"], errors="ignore")


def problems(decided, household, line_items):
    """What was said that can't be used, as sentences for the log: a type named for a Line Item or a merchant
    that is not on the list, and an asking type that is no Line Item."""
    known, asking = names(household)
    same = merges(decided)
    listed = {str(c).strip().lower() for c in line_items}
    out = [f"the asking type {t} is not a Line Item" for t in sorted(asking - listed)]
    for kind, what in ((LINE_ITEM_KIND, "Line Item"), (MERCHANT_KIND, "merchant")):
        for key, value in sorted(decisions.approved_notes(decided, kind).items()):
            name = same.get(value.lower(), value.lower())
            if name not in known:
                out.append(f"the {what} {key} is said to be {value}, which is not a type")
    return out


def table(categorized, decided, household):
    """COLUMNS for each type on the list, most spent first: whether it asks, its lines and their total since
    review began (the old books left out), and how many Line Items and merchants are said to be of it."""
    known, asking = names(household)
    same = merges(decided)
    of_line_item = said(decided, LINE_ITEM_KIND, known, same)
    of_merchant = said(decided, MERCHANT_KIND, known, same, upper=True)
    rows = categorize.actual_rows(categorized) if categorized is not None and len(categorized) else None
    spent = {}
    if rows is not None and "type_by" in rows:
        seen = rows[(rows["era"] != "legacy") & (rows["date"].astype(str) >= categorize.REVIEW_FROM)]
        seen = seen[(seen["type_by"] != "") | seen["type"].isin(known)]
        for kind, lines in seen.groupby("type"):
            spent[kind] = (len(lines), round(float(pd.to_numeric(lines["amount"]).sum()), 2))
    out = [
        {
            "type": t,
            "asks": "TRUE" if t in asking else "",
            "lines": spent.get(t, (0, 0.0))[0],
            "total": spent.get(t, (0, 0.0))[1],
            "line_items": sum(1 for v in of_line_item.values() if v == t),
            "merchants": sum(1 for v in of_merchant.values() if v == t),
        }
        for t in known
    ]
    out.sort(key=lambda r: (r["total"], r["type"]))
    return pd.DataFrame(out, columns=COLUMNS)


def decision(kind, key, value, at):
    """The proposal_decisions row saying a Line Item or a merchant is of a type, or a type counts as another;
    blank takes it back."""
    return {
        "proposal_key": f"{kind}:{key}",
        "kind": kind,
        "decided_at": at,
        "decision": "approve" if value else "reject",
        "note": value,
    }
