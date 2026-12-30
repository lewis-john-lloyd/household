"""Medical care paid out of pocket, kept for a later HSA withdrawal.

An HSA may pay back a qualified medical expense in any later year: there is no time limit, if the expense
was incurred after the HSA was established, was not paid or reimbursed from another source and was not taken
as an itemized deduction, and the records can show all of that (IRS Notice 2004-50, Q&A 39). The books hold
the payments. This module holds what else it takes: each line's papers and where it stands.

A medical line is spending in one of the medical Line Items (the Line Items whose record counts as medical; a split's part
as its own line). Where it stands is a row of the ledger's medical_lines (the latest per transaction): open
(the start: kept for the HSA), fsa (claimed from an FSA), hsa (paid back from the HSA, on reimbursed_on) or
other (paid back or deducted some other way). Its papers are rows of medical_documents, each a link: the
itemized bill, the plan's explanation of benefits, a receipt. A paper is its transaction and its link; the
latest row for it stands, and one marked removed takes it out. The payment needs no paper: it is the line.

A line is documented with a bill or a receipt and, unless its insurance is "none" (care no plan was billed
for), an explanation of benefits. It can be paid back when it is open, documented, dated on or after the day
the HSA was established (hsa_established; its date of service when one is given) and from a year whose
return deducted no medical expenses (return_facts key medical_deduction).

What could be withdrawn is every such line, less money that came back and is not accounted for: refunds in
the medical Line Items, and FSA reimbursements (deposits from fsa_payee_pattern there) beyond the lines
marked fsa in their year. HSA withdrawals in the books (the HSA accounts' withdrawals) are set beside the
lines marked hsa, by year, so one no line accounts for shows.
"""

import re
from datetime import date, timedelta

import pandas as pd

from . import categorize, settings

SOURCE = "IRS Notice 2004-50, Q&A 39 (https://www.irs.gov/pub/irs-drop/n-04-50.pdf)"
LINE_ITEMS = "medical, dental, vision"  # medical_categories, unless set
STATUSES = ("open", "fsa", "hsa", "other")
DOCUMENTS = ("bill", "eob", "receipt", "other", "removed")
INSURANCE = ("", "billed", "none")
PAPERS_AFTER_DAYS = 60  # a line still without papers this long after it is worth an email
PAPERS_WINDOW_DAYS = 540  # while the papers can likely still be had; older lines are listed, not nagged
LINE_COLUMNS = [
    "txn_id",
    "date",
    "service_date",
    "year",
    "account_id",
    "payee",
    "line_item",
    "paid",
    "status",
    "stands",
    "person",
    "insurance",
    "papers",
    "documented",
    "reimbursed_on",
    "note",
    "split",
]
BACK_COLUMNS = ["txn_id", "date", "year", "payee", "amount", "kind"]  # kind: refund, or fsa (a reimbursement)
HISTORY_COLUMNS = ["txn_id", "recorded_at", "what"]
FACT_COLUMNS = ["key", "value"]
STATUS_WORDS = {
    "open": "kept for the HSA",
    "fsa": "claimed from the FSA",
    "hsa": "paid back from the HSA",
    "other": "paid back another way",
}
DOCUMENT_COLUMNS = ["txn_id", "kind", "link", "date", "note"]
YEAR_COLUMNS = [
    "year",
    "paid",
    "refunds",
    "fsa_reimbursed",
    "fsa_marked",
    "fsa_unmatched",
    "hsa_marked",
    "hsa_withdrawn",
    "other",
    "out",
    "needs_papers",
    "documented",
    "withdrawable",
    "oop_paid",
    "oop_max",
]
DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


def line_items(params):
    """The medical Line Items: the ones whose record counts as medical (read as medical_categories), else
    LINE_ITEMS."""
    return settings.names(params, "medical_categories") or {c.strip() for c in LINE_ITEMS.split(",")}


def documents(rows):
    """DOCUMENT_COLUMNS: the papers in force, the latest row per transaction and link, less those removed."""
    if rows is None or rows.empty:
        return pd.DataFrame(columns=DOCUMENT_COLUMNS)
    latest = {}
    for r in rows.to_dict("records"):
        latest[(str(r["txn_id"]).strip(), str(r["link"]).strip())] = r
    out = [
        {c: str(r.get(c, "") or "").strip() for c in DOCUMENT_COLUMNS}
        for r in latest.values()
        if str(r["kind"]).strip() != "removed"
    ]
    return pd.DataFrame(out, columns=DOCUMENT_COLUMNS)


def standing(rows):
    """{txn_id: its latest medical_lines row}."""
    if rows is None or rows.empty:
        return {}
    return {str(r["txn_id"]).strip(): r for r in rows.to_dict("records")}


def stand(status, when, documented, established, deducted):
    """Where a line stands, in words: its status when it is no longer open, else the first thing that rules
    it out, else whether its papers are there. when: its date of service, else the day it was paid. The views
    hold the same rule (afteredits.ts), checked against one fixture (tests/fixtures/medical_after_edits.json)."""
    if status in ("fsa", "hsa", "other"):
        return STATUS_WORDS[status]
    if established and when < established:
        return "before the HSA was established"
    if when[:4] in deducted:
        return "its year's return deducted medical expenses"
    return "documented" if documented else "needs papers"


def _medical_rows(categorized, params):
    """The books' rows in the medical Line Items, a split's part as its own row, amounts as numbers."""
    if categorized is None or categorized.empty:
        return None
    wanted = line_items(params)
    rows = categorize.actual_rows(categorized)
    rows = rows[rows["line_item"].astype(str).str.strip().str.lower().isin(wanted)].copy()
    if rows.empty:
        return None
    rows["amount"] = pd.to_numeric(rows["amount"], errors="coerce").fillna(0.0)
    return rows.sort_values(["date", "txn_id"], kind="stable")


def _from_fsa(r, pattern):
    return bool(pattern) and bool(re.search(pattern, str(r.get("payee_raw", "")), re.IGNORECASE))


def money_back(categorized, params):
    """BACK_COLUMNS: the money that came back in the medical Line Items, which what could be paid back is
    less: each refund, and each FSA reimbursement (a deposit from fsa_payee_pattern)."""
    rows = _medical_rows(categorized, params)
    if rows is None:
        return pd.DataFrame(columns=BACK_COLUMNS)
    pattern = settings.value(params, "fsa_payee_pattern")
    out = [
        {
            "txn_id": str(r["txn_id"]),
            "date": str(r["date"])[:10],
            "year": str(r["date"])[:4],
            "payee": r.get("payee_text", "") or r.get("payee_raw", ""),
            "amount": round(float(r["amount"]), 2),
            "kind": "fsa" if _from_fsa(r, pattern) else "refund",
        }
        for r in rows.to_dict("records")
        if float(r["amount"]) > 0
    ]
    return pd.DataFrame(out, columns=BACK_COLUMNS)


def history(line_rows, document_rows):
    """HISTORY_COLUMNS: what was said of each line and when, oldest first: every medical_lines row in words,
    and every paper attached or removed. The ledger keeps every row; this is how the views show them."""
    out = []
    if line_rows is not None and not line_rows.empty:
        for r in line_rows.to_dict("records"):
            status = str(r.get("status", "") or "open").strip() or "open"
            said = [STATUS_WORDS.get(status, status)]
            if status == "hsa" and str(r.get("reimbursed_on", "") or "").strip():
                said[0] += f" on {str(r['reimbursed_on']).strip()}"
            if str(r.get("person", "") or "").strip():
                said.append(f"for {str(r['person']).strip()}")
            if str(r.get("service_date", "") or "").strip():
                said.append(f"date of service {str(r['service_date']).strip()}")
            if str(r.get("insurance", "") or "").strip() == "none":
                said.append("no plan billed")
            note = str(r.get("note", "") or "").strip()
            if note and not note.startswith("from the views "):
                said.append(f"note: {note}")
            out.append((str(r["txn_id"]).strip(), str(r.get("recorded_at", "") or ""), "; ".join(said)))
    if document_rows is not None and not document_rows.empty:
        was = {}
        for r in document_rows.to_dict("records"):
            key = (str(r["txn_id"]).strip(), str(r["link"]).strip())
            kind = str(r["kind"]).strip()
            said = f"{was.get(key, 'paper')} removed" if kind == "removed" else f"{kind} attached"
            was[key] = kind if kind != "removed" else was.get(key, "paper")
            out.append((key[0], str(r.get("recorded_at", "") or ""), said))
    out.sort(key=lambda x: x[1])  # stable: rows recorded together keep the ledger's order
    return pd.DataFrame(out, columns=HISTORY_COLUMNS)


def page_facts(params, facts, today):
    """FACT_COLUMNS: what the views need to work a line's standing out again as it is changed (stand)."""
    established = settings.value(params, "hsa_established")
    rows = {
        "established": established if DAY.fullmatch(established) else "",
        "deducted_years": ", ".join(sorted(_deducted_years(facts))),
        "line_items": ", ".join(sorted(line_items(params))),
        "out_of_pocket_categories": ", ".join(
            sorted(settings.names(params, "out_of_pocket_categories") or {"medical"})
        ),
        "year": str(today)[:4],
    }
    return pd.DataFrame(list(rows.items()), columns=FACT_COLUMNS)


def _deducted_years(facts):
    """The years whose filed return deducted medical expenses (return_facts key medical_deduction over 0)."""
    if facts is None or facts.empty:
        return set()
    mine = facts[facts["key"].astype(str) == "medical_deduction"]
    took = pd.to_numeric(mine["value"], errors="coerce").fillna(0) > 0
    return {str(y) for y in mine[took]["year"].astype(str)}


def _hsa_withdrawals(activity, accounts):
    """{year: dollars} the HSA accounts paid out (their withdrawals in investment_activity)."""
    if activity is None or activity.empty or accounts is None or accounts.empty:
        return {}
    hsas = set(accounts[accounts["type"].astype(str).str.strip() == "hsa"]["account_id"].astype(str))
    mine = activity[activity["account_id"].astype(str).isin(hsas) & (activity["kind"].astype(str) == "withdrawal")]
    out = {}
    for d, a in zip(mine["date"].astype(str), pd.to_numeric(mine["amount"], errors="coerce").fillna(0)):
        out[d[:4]] = round(out.get(d[:4], 0.0) + abs(float(a)), 2)
    return out


def build(categorized, line_rows, document_rows, params, today, facts=None, activity=None, accounts=None):
    """(lines, papers, years): LINE_COLUMNS for every medical payment, DOCUMENT_COLUMNS for the papers in
    force, and YEAR_COLUMNS by year with a last row, year "all", whose withdrawable is what the HSA could pay
    back today. today is an ISO day."""
    papers = documents(document_rows)
    empty = pd.DataFrame(columns=LINE_COLUMNS), papers, pd.DataFrame(columns=YEAR_COLUMNS)
    rows = _medical_rows(categorized, params)
    if rows is None:
        return empty
    stands = standing(line_rows)
    kinds = {}
    for p in papers.to_dict("records"):
        kinds.setdefault(p["txn_id"], []).append(p["kind"])
    established = settings.value(params, "hsa_established")
    established = established if DAY.fullmatch(established) else ""
    deducted = _deducted_years(facts)
    pattern = settings.value(params, "fsa_payee_pattern")
    oop = settings.names(params, "out_of_pocket_categories") or {"medical"}
    this_year = str(today)[:4]
    sums = {}

    def year_of(y):
        return sums.setdefault(y, dict.fromkeys(YEAR_COLUMNS[1:], 0.0))

    out = {}
    for r in rows.to_dict("records"):
        txn, amount, day = str(r["txn_id"]), float(r["amount"]), str(r["date"])[:10]
        line_item = str(r["line_item"]).strip().lower()
        if amount > 0:  # money back: an FSA reimbursement, or a refund
            from_fsa = _from_fsa(r, pattern)
            year_of(day[:4])["fsa_reimbursed" if from_fsa else "refunds"] += amount
            if not from_fsa and line_item in oop and day[:4] == this_year:
                year_of(this_year)["oop_paid"] -= amount
            continue
        if amount == 0:
            continue
        paid = -amount
        mine = stands.get(txn, {})
        status = str(mine.get("status", "") or "open").strip() or "open"
        service = str(mine.get("service_date", "") or "").strip()
        when = service if DAY.fullmatch(service) else day
        year = year_of(when[:4])
        year["paid"] += paid
        if line_item in oop and day[:4] == this_year:
            year_of(this_year)["oop_paid"] += paid
        have = sorted(set(kinds.get(txn, [])))
        insurance = str(mine.get("insurance", "") or "").strip()
        documented = bool({"bill", "receipt"} & set(have)) and ("eob" in have or insurance == "none")
        reimbursed_on = str(mine.get("reimbursed_on", "") or "").strip()
        status = status if status in STATUSES else "open"
        said = stand(status, when, documented, established, deducted)
        if status == "hsa":
            year_of((reimbursed_on or when)[:4])["hsa_marked"] += paid
        else:
            sums_key = {"fsa": "fsa_marked", "other": "other"}.get(status) or {
                "documented": "documented",
                "needs papers": "needs_papers",
            }.get(said, "out")
            year[sums_key] += paid
        if txn in out:  # a split with two medical parts is one payment, with one set of papers
            out[txn]["paid"] = round(out[txn]["paid"] + paid, 2)
            if line_item not in out[txn]["line_item"].split(", "):
                out[txn]["line_item"] += ", " + line_item
            continue
        out[txn] = {
            "txn_id": txn,
            "date": day,
            "service_date": service,
            "year": when[:4],
            "account_id": r.get("account_id", ""),
            "payee": r.get("payee_text", "") or r.get("payee_raw", ""),
            "line_item": line_item,
            "paid": round(paid, 2),
            "status": status,
            "stands": said,
            "person": str(mine.get("person", "") or "").strip(),
            "insurance": insurance,
            "papers": ", ".join(have),
            "documented": "yes" if documented else "",
            "reimbursed_on": reimbursed_on,
            "note": str(mine.get("note", "") or "").strip(),
            "split": "yes" if str(r.get("splits", "") or "") else "",
        }
    for y, dollars in _hsa_withdrawals(activity, accounts).items():
        year_of(y)["hsa_withdrawn"] = dollars
    top = settings.number(params, "out_of_pocket_max", 0)
    table, total = [], dict.fromkeys(YEAR_COLUMNS[1:], 0.0)
    for y in sorted(sums):
        s = sums[y]
        s["fsa_unmatched"] = max(s["fsa_reimbursed"] - s["fsa_marked"], 0.0)
        if y == this_year:
            s["oop_max"] = top
        for k in total:
            total[k] += s[k]
        table.append({"year": y} | {k: round(v, 2) for k, v in s.items()})
    total["withdrawable"] = max(total["documented"] - total["refunds"] - total["fsa_unmatched"], 0.0)
    total["oop_paid"], total["oop_max"] = sums.get(this_year, {}).get("oop_paid", 0.0), top
    table.append({"year": "all"} | {k: round(v, 2) for k, v in total.items()})
    return pd.DataFrame(list(out.values()), columns=LINE_COLUMNS), papers, pd.DataFrame(table, columns=YEAR_COLUMNS)


def missing_papers(lines, today):
    """(count, dollars, oldest day) of the lines that need papers and are worth an email: dated in the last
    PAPERS_WINDOW_DAYS; None when there are none. The email is due PAPERS_AFTER_DAYS after the oldest."""
    if lines is None or lines.empty:
        return None
    day = date.fromisoformat(str(today)[:10])
    since = (day - timedelta(days=PAPERS_WINDOW_DAYS)).isoformat()
    mine = lines[(lines["stands"] == "needs papers") & (lines["date"].astype(str) >= since)]
    if mine.empty:
        return None
    return len(mine), round(float(mine["paid"].sum()), 2), str(mine["date"].min())
