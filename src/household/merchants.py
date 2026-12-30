"""Merchants: each merchant the books have seen, how its lines are decided, and what a person said about it.

A merchant is a merchant key (categorize.payee_key). A person can say three things about one, each an
answer in proposal_decisions that a later answer replaces:

  how its lines are decided   every line is one Line Item (a review answer, kind line_item), each line is
                              asked about on its own (merchant_ask), or nothing standing (the answer taken
                              back: the model decides or review asks)
  given over its lines        an every-line answer can replace the answers its lines already have
                              (merchant_sweep): a line answered before it follows the merchant, a line
                              answered after stands
  the same merchant as        its lines count under another key (merchant_merge), everywhere a merchant
                              is looked up: review, answers, who it was for, recurring charges

Going from one Line Item to line by line reopens every line the merchant's answer decided, from the day review
begins (categorize.REVIEW_FROM). Going back, with the answer given over its lines, files them all under the
one Line Item again. Either way the earlier answers stay in the ledger, and taking the change back restores
them.

table() is the list the views show: a row per merchant with lines since review began, and one per standing
answer that has none.
"""

import pandas as pd

from . import categorize, decisions, owners, taxuse

EVERY, ASK = "every", "ask"
ANSWERS = (EVERY, ASK, "none")
COLUMNS = [
    "key",
    "answer",
    "line_item",
    "filed",
    "owner",
    "lines",
    "total",
    "first",
    "last",
    "open",
    "by_hand",
    "by_answer",
    "decided",
    "merged",
    "example",
    "swept",
    "tax_use",
    "tax_eligible",
    "tax_waiting",
    "type",
]
OWN = ("you", "you, split")  # decided_by for a line with an answer of its own
STANDING = ("your decision", categorize.ASKS_EACH)  # and for one the merchant's standing answer decides or asks


def roots(decided):
    """A function from a line's key to the merchant it is counted under (itself, unless a standing answer or a
    merge names a merchant its key begins with), as table lists them."""
    index = categorize._by_first_word(
        sorted(set(categorize.payee_decisions(decided)) | categorize.merchant_asks(decided))
    )
    return lambda key: categorize._longest_prefix(str(key), index) or str(key)


def table(categorized, decided, review_from=categorize.REVIEW_FROM, tax_waiting=None):
    """The merchants, most lines first: COLUMNS for each. lines, total, first and last are its lines since
    review_from (transfers and the old books left out); open are those waiting in review, by_hand those with
    an answer of their own, by_answer those the merchant's standing answer decides or asks about (a rule or
    an order history may decide the rest); filed is what most of its lines are and decided how most were decided; merged the
    keys counted under it; swept the day its answer was given over its lines; tax_use the use its lines are
    asked about for taxes (care), and tax_eligible what was said of the merchant (taxuse.py); tax_waiting how many
    of the tax year's lines still wait to be marked (tax_waiting: those lines, care.waiting, each with its key);
    type what its lines are said to be (linetypes.py)."""
    answered = categorize.payee_decisions(decided)
    asking = categorize.merchant_asks(decided)
    swept = categorize.merchant_sweeps(decided)
    whose = owners.answers(decided)
    eligible = taxuse.answers(decided)
    kinds = {k: v.lower() for k, v in decisions.approved_notes(decided, "merchant_type", upper=True).items()}
    under = {}
    for key, root in categorize.merchant_merges(decided).items():
        under.setdefault(root, []).append(key)
    index = categorize._by_first_word(sorted(set(answered) | asking))
    waits: dict[str, int] = {}
    if tax_waiting is not None and len(tax_waiting):
        for k in tax_waiting["key"].astype(str):
            root = categorize._longest_prefix(k, index) or k
            waits[root] = waits.get(root, 0) + 1

    def row(key, lines=None):
        out = {
            "key": key,
            "answer": ASK if key in asking else EVERY if key in answered else "",
            "line_item": answered.get(key, ""),
            "owner": whose.get(key, ""),
            "merged": ", ".join(sorted(under.get(key, []))),
            "swept": swept.get(key, "")[:10],
            "tax_use": "",
            "tax_eligible": eligible.get(key, ""),
            "tax_waiting": waits.get(key, 0),
            "type": kinds.get(key, ""),
            "filed": "",
            "lines": 0,
            "total": 0.0,
            "first": "",
            "last": "",
            "open": 0,
            "by_hand": 0,
            "by_answer": 0,
            "decided": "",
            "example": "",
        }
        if lines is not None:
            what = lines["type"] if "type" in lines else lines["line_item"]
            out |= {
                "filed": str(what.mode().iloc[0]),
                "lines": len(lines),
                "total": round(float(pd.to_numeric(lines["amount"]).sum()), 2),
                "first": lines["date"].min(),
                "last": lines["date"].max(),
                "open": int((lines["status"] == "open").sum()),
                "by_hand": int(lines["decided_by"].isin(OWN).sum()),
                "by_answer": int(lines["decided_by"].isin(STANDING).sum()),
                "decided": str(lines["decided_by"].mode().iloc[0]),
                "example": " | ".join(lines["payee_raw"].astype(str).value_counts().index[:3]),
            }
            if "tax_use" in lines and (asked := lines["tax_use"][lines["tax_use"].isin(taxuse.ASKED)]).any():
                out["tax_use"] = str(asked.mode().iloc[0])  # some of its lines are asked whether they count
        return out

    rows = []
    if categorized is not None and len(categorized):
        seen = categorized[
            (categorized["era"] != "legacy")
            & (categorized["date"].astype(str) >= review_from)
            & (categorized["key"].astype(str) != "")
            & ~categorized["decided_by"].astype(str).str.startswith("transfer")
            & (categorized["line_item"] != "transfer")
        ]
        if len(seen):
            keys = {k: categorize._longest_prefix(k, index) or k for k in set(seen["key"].astype(str))}
            for key, lines in seen.groupby(seen["key"].astype(str).map(keys)):
                rows.append(row(key, lines))
    listed = {r["key"] for r in rows}
    rows += [row(key) for key in sorted((set(answered) | asking) - listed)]
    rows.sort(key=lambda r: (-r["lines"], -abs(r["total"]), r["key"]))
    return pd.DataFrame(rows, columns=COLUMNS)
