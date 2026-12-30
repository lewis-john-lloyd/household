"""The monthly checklist: what is due to download, and whether balances agree with the ledger.

coverage       one row per bank or card account that sends monthly statements
               (accounts.expected_docs = monthly_statement, not closed, of type
               checking, savings or credit_card): the newest date the ledger has
               for it, from a transaction, a balance or a download's covers_to,
               and "due" once a month it doesn't reach the end of is over (data
               through October 20 is due on November 1; through October 31, on
               December 1). An account with a slower max_gap_days (more than a
               month and a half, a quarterly statement's) is due once its newest date is
               that many days old instead.
               An account whose expected_docs is when_used (open but unused)
               is listed and never due.
               Then one row per explanation download (PayPal, Amazon, Venmo,
               Apple, Google): the last date its exports cover and how many
               lines are waiting for the next one; "due" when any are.
balance_check  one row per stored balance (an OFX download's ledger balance,
               or one typed in by hand): the balance less the sum of the
               account's transactions up to that date is the balance the
               ledger implies before its first transaction. Every snapshot of
               an account must imply the same opening; when one disagrees,
               transactions between them are missing or doubled.
paychecks      each pay stub's net pay against the pay deposit it should be
               (Line Item pay, naming the stub's employer, same amount, posted
               PAY_WINDOW days around the pay date), one to one. A deposit
               with no stub is "missing stub: did you forget it?"; a stub with
               no deposit is "no deposit". Stubs are checked from the first
               days the ledger has the account their deposits land in, and
               deposits from the employer's first stub, so history from
               before either began is not flagged.
"""

from datetime import date

import pandas as pd

SPENDING_TYPES = ("checking", "savings", "credit_card")
MONTHLY = 45  # a max_gap_days at most this (a statement month and its lag), or blank, is the month-end rule
WHEN_USED = "when_used"  # an open card kept unused: listed, never due
SERVICES = ("paypal", "amazon", "venmo", "apple", "google")
# What to download for an account, by the reader that took its last file (source_documents.parser): the kind
# of file and how to name it. The inbox knows a file by what is in it, so its name matters only where the
# file doesn't say whose it is: there the account's last four in the name says (ingest.resolve_account).
DOWNLOADS = {
    "ofx": "File: OFX or QFX (Quicken or Web Connect), under any name",
    "usaa_csv": "File: CSV, one account a file, named usaa_<last four>.csv",
    "boa_csv": "File: CSV, one statement a file, under the bank's own name (it ends in the card's last four)",
}
# and for an account whose last four the ledger doesn't have, which can't be named that way: {account} is its id
UNNUMBERED = {"usaa_csv": "File: CSV, with {account} in its name ({account}.csv)"}
# How each history is written for a person: a company's name as the company writes it
NAMES = {"paypal": "PayPal", "amazon": "Amazon", "venmo": "Venmo", "apple": "Apple", "google": "Google"}
# and for a history of orders that is downloaded: the export to ask for
SERVICE_DOWNLOADS = {
    "amazon": "File: the zip from Request your data, or its Order History.csv and Refund Details.csv, under any name"
}
# Histories the receipt exporter brings from email, a receipt at a time: there is nothing to download, so
# none is ever asked for (a download of one dropped in the inbox is still read). What can need a person is a
# line no receipt came for.
EMAILED = ("paypal", "venmo", "apple", "google")
WAITED = 30  # days a line may wait for an emailed receipt before it is worth saying
# A receipt that should have come and didn't: a line of the last UNEXPLAINED_DAYS that names one of these
# histories and nothing else, dated on or before the history's newest receipt (a later line still waits),
# that no receipt named. UNEXPLAINED_MIN of them is worth saying: receipts are going to another mailbox, or
# the sender changed its email and the reader skips it.
UNEXPLAINED_DAYS = 90
UNEXPLAINED_MIN = 3
TOLERANCE = 0.005
PAY_WINDOW = (-3, 5)  # days from a stub's pay date to its deposit's posting date
PAYCHECK_COLUMNS = ["date", "person", "employer", "amount", "txn_id", "account_id", "payee_raw", "status"]


def _gap(value):
    text = str(value).strip()
    return int(float(text)) if text else None


def _text(value):
    """A cell's text, nothing for an empty one."""
    return "" if value is None or (isinstance(value, float) and pd.isna(value)) else str(value).strip()


def _readers(accounts, documents):
    """Each account's reader: the one that took its latest file, else the latest one that took a file for
    another account at its institution (one bank's downloads are one kind), else none."""
    docs = documents[documents["parser"].astype(str).isin(DOWNLOADS)] if "parser" in documents.columns else None
    if docs is None or docs.empty:
        return {}
    docs = docs.assign(_at=docs["received_at"].astype(str), _to=docs["covers_to"].astype(str))
    latest = docs.sort_values(["_at", "_to"], kind="stable").groupby(docs["account_id"].astype(str)).tail(1)
    own = dict(zip(latest["account_id"].astype(str), zip(latest["_at"], latest["parser"].astype(str))))
    at = {}
    for a in accounts.to_dict("records"):
        institution = _text(a.get("institution", "")).casefold()
        found = own.get(str(a["account_id"]))
        if institution and found and found > at.get(institution, ("", "")):
            at[institution] = found
    readers = {}
    for a in accounts.to_dict("records"):
        found = own.get(str(a["account_id"])) or at.get(_text(a.get("institution", "")).casefold())
        if found:
            readers[str(a["account_id"])] = found[1]
    return readers


def _numbered(account):
    """An accounts row's last four digits as a file name carries them, "" when the ledger has none."""
    from .ingest import _last4

    digits = _last4(_text(account.get("last4", "")))
    return digits if digits.isdigit() else ""


def _shared(rows):
    """Each institution's one way to download, when every account of it there is downloaded the same way:
    {institution, case folded: the words}. An institution whose accounts differ, or with no words, has none,
    and so has an account whose institution the ledger doesn't say."""
    said = {}
    for r in rows:
        if r["institution"]:
            said.setdefault(r["institution"].casefold(), set()).add(r["download"])
    return {inst: next(iter(hows)) for inst, hows in said.items() if len(hows) == 1 and next(iter(hows))}


def _unexplained(categorized, service, span, today):
    """How many lines a receipt from this history should have named and none did, and the newest one's day."""
    if not span or not {"date", "payee_raw", "payee_text"} <= set(categorized.columns) or categorized.empty:
        return 0, ""
    from .categorize import needs_naming

    day = categorized["date"].astype(str).str[:10]
    since = (today - pd.Timedelta(days=UNEXPLAINED_DAYS)).date().isoformat()
    lines = categorized[(day >= max(since, span[0])) & (day <= span[1])]
    raw = lines["payee_raw"].astype(str)
    missed = lines[(raw == lines["payee_text"].astype(str)) & (raw.map(needs_naming) == service)]
    return len(missed), (missed["date"].astype(str).str[:10].max() if len(missed) else "")


def falls_due(newest, gap=None):
    """The first day a download whose data runs through newest is due: the day after the month it doesn't
    reach the end of ends, or, with a gap of more than a month, the day newest is more than gap days old."""
    newest = pd.Timestamp(newest)
    if gap is not None and gap > MONTHLY:
        return (newest + pd.Timedelta(days=gap + 1)).date()
    return ((newest + pd.Timedelta(days=1)).to_period("M") + 1).start_time.date()


def coverage(accounts, transactions, balances, documents, categorized, explained_coverage, today):
    today = pd.Timestamp(today or date.today())
    rows = []
    readers = _readers(accounts, documents)
    live = accounts[
        accounts["expected_docs"].isin(["monthly_statement", WHEN_USED])
        & accounts["type"].isin(SPENDING_TYPES)
        & (accounts["closed"].astype(str).str.strip() == "")
    ]
    for a in live.to_dict("records"):
        acct = a["account_id"]
        dates = [
            d
            for d in (
                transactions.loc[transactions["account_id"] == acct, "date"].astype(str).str[:10].max(),
                balances.loc[balances["account_id"] == acct, "as_of"].astype(str).str[:10].max(),
                documents.loc[documents["account_id"] == acct, "covers_to"].astype(str).str[:10].max(),
            )
            if isinstance(d, str) and d
        ]
        newest = max(dates) if dates else ""
        gap = _gap(a.get("max_gap_days", ""))
        age = (today - pd.Timestamp(newest)).days if newest else None
        status = "never downloaded" if not newest else "due" if today.date() >= falls_due(newest, gap) else "ok"
        if a["expected_docs"] == WHEN_USED and status != "ok":
            status = "download when used"
        digits = _numbered(a)
        how = DOWNLOADS.get(readers.get(str(acct), ""), "")
        if not digits:
            how = UNNUMBERED.get(readers.get(str(acct), ""), how)
        rows.append(
            {
                "source": acct,
                # as a person knows it: the account's own name, then the last four on the card or statement
                "name": f"{acct} (x{digits})" if digits else str(acct),
                "kind": "account",
                "institution": _text(a.get("institution", "")),
                "download": how.format(account=acct),
                "newest": newest,
                "age_days": "" if age is None else age,
                "due_after_days": "" if gap is None else gap,
                "waiting_lines": "",
                "status": status,
            }
        )
    shared = _shared(rows)
    for r in rows:
        r["institution_download"] = shared.get(r["institution"].casefold(), "")
    waits = categorized[categorized["status"] == "waiting"]
    waiting = waits["decided_by"].value_counts()
    for service in SERVICES:
        span = explained_coverage.get(service)
        count = int(waiting.get(f"waiting for {service}", 0))
        newest = span[1] if span else ""
        since = ""
        if count and "date" in waits.columns:  # the oldest line waiting for it
            since = waits[waits["decided_by"] == f"waiting for {service}"]["date"].astype(str).str[:10].min()
        unexplained, latest = (0, "")
        if service in EMAILED:  # its receipts come by email: never a download due
            status = "waiting on email" if count else ("ok" if span else "not used")
            unexplained, latest = _unexplained(categorized, service, span, today)
        else:
            status = ("due" if count else "ok") if span else ("never downloaded" if count else "not used")
        rows.append(
            {
                "source": service,
                "name": NAMES.get(service, service),
                "kind": "email" if service in EMAILED else "explanation",
                "institution": "",  # a history of orders or payments: no bank's
                "download": SERVICE_DOWNLOADS.get(service, ""),
                "institution_download": "",
                "newest": newest,
                "age_days": (today - pd.Timestamp(newest)).days if newest else "",
                "due_after_days": "",
                "waiting_lines": count,
                "waiting_since": since,
                "unexplained_lines": unexplained if service in EMAILED else "",
                "unexplained_latest": latest,
                "status": status,
            }
        )
    return pd.DataFrame(
        rows,
        columns=[
            "source",
            "name",
            "kind",
            "institution",
            "download",
            "institution_download",
            "newest",
            "age_days",
            "due_after_days",
            "waiting_lines",
            "waiting_since",
            "unexplained_lines",
            "unexplained_latest",
            "status",
        ],
    )


def balance_check(balances, transactions):
    """Each stored balance against the ledger's transactions for its account."""
    out = []
    txns = transactions[transactions["era"] != "legacy"].copy()
    txns["amount"] = pd.to_numeric(txns["amount"])
    txns["date"] = txns["date"].astype(str).str[:10]
    snaps = balances.copy()
    snaps["as_of"] = snaps["as_of"].astype(str).str[:10]
    snaps["balance"] = pd.to_numeric(snaps["balance"])
    for acct, g in snaps.sort_values(["account_id", "as_of"]).groupby("account_id"):
        mine = txns[txns["account_id"] == acct]
        first = None
        for s in g.to_dict("records"):
            through = round(float(mine.loc[mine["date"] <= s["as_of"], "amount"].sum()), 2)
            opening = round(s["balance"] - through, 2)
            if first is None:
                first, status = opening, "baseline"
            else:
                status = "ok" if abs(opening - first) < TOLERANCE else f"off by {opening - first:+.2f}"
            out.append(
                {
                    "account_id": acct,
                    "as_of": s["as_of"],
                    "balance": s["balance"],
                    "ledger_through": through,
                    "implied_opening": opening,
                    "first_transaction": mine["date"].min() if len(mine) else "",
                    "status": status,
                }
            )
    return pd.DataFrame(
        out,
        columns=["account_id", "as_of", "balance", "ledger_through", "implied_opening", "first_transaction", "status"],
    )


def net_pays(paystubs):
    """One row per stub with net pay: pay_date, person, employer, stub_id, net. The stub's own Net Pay line
    when it has one, else gross less taxes and deductions."""
    cols = ["pay_date", "person", "employer", "stub_id", "net"]
    if paystubs is None or paystubs.empty:
        return pd.DataFrame(columns=cols)
    s = paystubs.copy()
    s["amount"] = pd.to_numeric(s["amount"], errors="coerce").fillna(0.0)
    s["pay_date"] = s["pay_date"].astype(str).str[:10]
    sign = s["kind"].map({"income": 1.0, "tax": -1.0, "pre_tax": -1.0, "post_tax": -1.0}).fillna(0.0)
    s["computed"] = s["amount"] * sign
    s["stated"] = s["amount"].where((s["kind"] == "memo") & (s["stub_line"].str.strip().str.lower() == "net pay"))
    keys = ["pay_date", "person", "employer", "stub_id"]
    out = s.groupby(keys, as_index=False).agg(computed=("computed", "sum"), stated=("stated", "max"))
    out["net"] = out["stated"].fillna(out["computed"]).round(2)
    return out[out["net"] > 0][cols].reset_index(drop=True)


def paychecks(paystubs, categorized):
    """Stubs and pay deposits that don't pair up: a missing stub, or pay that never arrived."""
    from .flows import employer_word

    stubs = net_pays(paystubs)
    if stubs.empty or categorized is None or categorized.empty:
        return pd.DataFrame(columns=PAYCHECK_COLUMNS)
    txns = categorized[categorized["era"] != "legacy"].copy()
    txns["date"] = txns["date"].astype(str).str[:10]
    txns["amount"] = pd.to_numeric(txns["amount"], errors="coerce").round(2)
    first_day = txns.groupby("account_id")["date"].min().to_dict()
    pay = txns[(txns["line_item"].astype(str).str.strip() == "pay") & (txns["amount"] > 0)]
    upper = pay["payee_raw"].astype(str).str.upper()
    stubs["word"] = stubs["employer"].map(employer_word)
    out = []
    for (word, employer), g in stubs[stubs["word"] != ""].groupby(["word", "employer"]):
        person = g["person"].iloc[0]
        deposits = pay[upper.str.contains(rf"\b{word}\b", regex=True)]
        deposits = deposits[deposits["date"] >= g["pay_date"].min()]
        starts = [first_day[a] for a in set(deposits["account_id"]) if a in first_day]
        # a deposit can post before its pay date, so a stub paid in the account's first days may predate it
        start = (pd.Timestamp(min(starts)) - pd.Timedelta(days=PAY_WINDOW[0])).strftime("%Y-%m-%d") if starts else ""
        checked = g[g["pay_date"] >= start] if starts else g.iloc[0:0]
        pairs = g.merge(deposits, how="cross")
        pairs = pairs[(pairs["net"] - pairs["amount"]).abs() < TOLERANCE]
        gap = (pd.to_datetime(pairs["date"]) - pd.to_datetime(pairs["pay_date"])).dt.days
        pairs = pairs[gap.between(*PAY_WINDOW)].assign(_gap=gap.abs()).sort_values(["_gap", "pay_date"])
        used_stubs, used_txns = set(), set()
        for r in pairs.to_dict("records"):
            if r["stub_id"] not in used_stubs and r["txn_id"] not in used_txns:
                used_stubs.add(r["stub_id"])
                used_txns.add(r["txn_id"])
        for r in checked[~checked["stub_id"].isin(used_stubs)].to_dict("records"):
            out.append(
                {
                    "date": r["pay_date"],
                    "person": person,
                    "employer": employer,
                    "amount": r["net"],
                    "txn_id": "",
                    "account_id": "",
                    "payee_raw": "",
                    "status": "no deposit",
                }
            )
        for r in deposits[~deposits["txn_id"].isin(used_txns)].to_dict("records"):
            out.append(
                {
                    "date": r["date"],
                    "person": person,
                    "employer": employer,
                    "amount": r["amount"],
                    "txn_id": r["txn_id"],
                    "account_id": r["account_id"],
                    "payee_raw": r["payee_raw"],
                    "status": "missing stub: did you forget it?",
                }
            )
    return pd.DataFrame(out, columns=PAYCHECK_COLUMNS).sort_values(["date", "person"]).reset_index(drop=True)
