"""Dependent care: which care lines count for taxes, and the federal and Wisconsin credits they earn.

A care line is a line whose type is one of the household's care Line Items (the Line Items whose record counts
as care, else the ones the dependent care FSA pays back). It counts when three things hold:

  1. it is marked tax eligible   a person's answer for its merchant or for the line (taxuse.py). Care counts
                                 only when it was paid so the adults could work, which the books can't see:
                                 a sitter for a work night counts, one for an evening out does not, and an
                                 overnight camp never does (IRS Publication 503)
  2. it was for a qualifying     the person whose own line item the line is filed under (people.whose) was
     person on its day           under 13 on the line's date; a line filed under no one's own line item
                                 counts while the household has any child under 13 on that date
  3. it is not money back        a deposit from the FSA administrator (fsa_payee_pattern) is a reimbursement,
                                 not an expense, and is left out; any other deposit is a refund and nets off

The credits, for a married couple filing jointly (Form 2441 and Wisconsin Schedule WI-2441):

  excluded        dependent care benefits kept out of wages (the dependent care FSA, from the pay stubs), up
                  to the expenses and the lower earner's pay
  federal         the rate for the income, times the smaller of the expenses and the limit (3,000 for one
                  qualifying person, 6,000 for two or more), each first reduced by the excluded benefits
  Wisconsin       the same rate, times the expenses less the excluded benefits, up to 10,000 for one
                  qualifying person and 20,000 for two or more (2023 Wisconsin Act 101, from 2024)

The rate by year (26 U.S.C. 21(a)(2); from 2026 as amended by Public Law 119-21): through 2025, 35% less a
point for each 2,000, or part of it, of income over 15,000, never below 20%. From 2026, 50% less a point for
each 2,000 over 15,000, never below 35%; then, on a joint return, less a point for each 4,000 over
150,000, never below 20%. Wisconsin's schedule uses the federal rate for the income.
"""

import re

import pandas as pd

from . import categorize, people

UNDER = 13
LIMITS = (3_000, 6_000)  # one qualifying person, two or more
WI_LIMITS = (10_000, 20_000)
LINE_COLUMNS = ["txn_id", "date", "payee", "key", "amount", "line_item", "person", "age", "eligible", "counts", "why"]


def rate(agi, year):
    """The credit's share of the expenses for a joint return's income."""
    over = lambda start, step: -(-max(agi - start, 0) // step) / 100  # noqa: E731  (each step or part of one)
    if year < 2026:
        return round(max(0.35 - over(15_000, 2_000), 0.20), 2)
    first = max(0.50 - over(15_000, 2_000), 0.35)
    return round(max(first - over(150_000, 4_000), 0.20), 2)


def lines(categorized, folks, care_line_items, fsa_pattern=""):
    """LINE_COLUMNS for every care line (see the module's text): amount is what was paid (a refund negative),
    person the one it was for when its line item is someone's own, age theirs that day, eligible the answer
    in force ("yes", "no" or ""), counts whether it counts, and why says why not."""
    rows = categorize.actual_rows(categorized) if categorized is not None and len(categorized) else None
    if rows is None or not care_line_items:
        return pd.DataFrame(columns=LINE_COLUMNS)
    what = rows["type"] if "type" in rows else rows["line_item"]
    care = set(care_line_items)
    rows = rows[(what.isin(care) | rows["line_item"].isin(care)) & (rows["era"] != "legacy")]
    fsa = re.compile(fsa_pattern, re.IGNORECASE) if fsa_pattern else None
    whose = people.whose(folks)
    names = dict(zip(folks["person_id"], folks["name"]))
    born = dict(zip(folks["person_id"], folks["birth_date"]))
    children = [b for b, role in zip(folks["birth_date"], folks["role"]) if role == people.CHILD]
    out = []
    for r in rows.to_dict("records"):
        amount, day = float(r["amount"]), pd.Timestamp(str(r["date"])[:10]).date()
        if amount > 0 and fsa is not None and fsa.search(str(r["payee_raw"])):
            continue  # the FSA paying back, not care bought or refunded
        person = whose.get(str(r["line_item"]), "")
        age = people.age(born.get(person, ""), day) if person else None
        if person:
            young = age is not None and age < UNDER
        else:
            young = any((a := people.age(b, day)) is not None and a < UNDER for b in children)
        eligible = str(r.get("tax_eligible", "") or "")
        why = (
            "not marked tax eligible yet"
            if eligible == ""
            else "marked not tax eligible"
            if eligible != "yes"
            else ""
            if young
            else f"{names.get(person, person)} was {age}"
            if person and age is not None
            else f"{names.get(person, person)} has no birth date"
            if person
            else "no child under 13 that day"
        )
        out.append(
            {
                "txn_id": r["txn_id"],
                "date": str(r["date"])[:10],
                "payee": r["payee_raw"],
                "key": str(r.get("key", "") or ""),  # its merchant, as Books, Merchants knows it
                "amount": round(-amount, 2),
                "line_item": r["line_item"],
                "person": person,
                "age": "" if age is None else age,
                "eligible": eligible,
                "counts": "yes" if why == "" else "no",
                "why": why,
            }
        )
    return pd.DataFrame(out, columns=LINE_COLUMNS)


def waiting(care_lines, year):
    """The year's care lines no one has marked tax eligible or not, money paid out (a refund asks nothing): each
    counts toward no credit until it is marked, itself or its merchant."""
    if care_lines is None or care_lines.empty:
        return pd.DataFrame(columns=LINE_COLUMNS)
    paid = pd.to_numeric(care_lines["amount"], errors="coerce").fillna(0.0)
    return care_lines[
        (care_lines["date"].astype(str).str[:4] == str(year)) & (care_lines["eligible"] == "") & (paid > 0)
    ]


def year_facts(care_lines, folks, year):
    """{paid, expenses, unmarked, persons} for a year: everything paid for care, what of it counts, what is
    waiting to be marked, and how many children were under 13 at some time in the year."""
    mine = care_lines[care_lines["date"].astype(str).str[:4] == str(year)] if len(care_lines) else care_lines
    total = lambda rows: round(float(pd.to_numeric(rows["amount"]).sum()), 2) if len(rows) else 0.0  # noqa: E731
    first = pd.Timestamp(f"{year}-01-01").date()
    young = [
        b
        for b, role in zip(folks["birth_date"], folks["role"])
        if role == people.CHILD and (day := people.born(b)) is not None and day.year <= year
        and (people.age(b, first) or 0) < UNDER
    ]  # fmt: skip
    return {
        "paid": total(mine),
        "expenses": max(total(mine[mine["counts"] == "yes"]), 0.0) if len(mine) else 0.0,
        "unmarked": total(mine[mine["eligible"] == ""]) if len(mine) else 0.0,
        "persons": len(young),
    }


def credit(expenses, persons, benefits, earned, agi, year):
    """{excluded, rate, federal_base, federal, wi_base, wi}, in whole dollars: see the module's text. earned
    is each adult's pay; benefits what the dependent care FSA took from pay."""
    lowest = min(earned) if earned else 0.0
    which = 0 if persons <= 1 else 1
    excluded = max(min(benefits, expenses, lowest), 0.0) if persons else 0.0
    share = rate(agi, year)
    left = max(expenses - excluded, 0.0)
    federal_base = min(left, max(LIMITS[which] - excluded, 0.0), lowest) if persons else 0.0
    wi_base = min(left, WI_LIMITS[which], lowest) if persons and year >= 2024 else 0.0
    return {
        "excluded": round(excluded),
        "rate": share,
        "federal_base": round(federal_base),
        "federal": round(federal_base * share),
        "wi_base": round(wi_base),
        "wi": round(wi_base * share),
    }
