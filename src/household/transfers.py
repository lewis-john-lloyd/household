"""Transfers between the household's own accounts.

Money moved from one account to another, a card payment included, shows up
twice: out of one account and into another, for the same amount, a few days
apart. Neither line is spending. This module pairs them.

Two lines pair when they are in different household accounts, their amounts
cancel exactly, they posted within WINDOW_DAYS of each other, and both read
like a transfer or payment (TRANSFER_WORDS). Candidates are taken closest in
date first, and each line pairs at most once, so a run of identical amounts
(a 500 every month) pairs month by month.

A payment that bounces shows up as the payment and its return in the same
account; those pair too, as a reversal.

A line that reads like a move between the household's own accounts but finds
no partner is reported: usually the other side lies
outside the downloaded dates, sometimes a download is missing. Banks let you
download different lengths of history, so for the months before an account's
history begins its side of a transfer is simply not there. A line with no partner
dated before the other account's first downloaded line is taken to be a transfer
with that account (ASSUMED) rather than reported: the other account is the one
whose transfer_payee:<account> parameter matches the line's payee, or else the
household's main account, named in the parameter transfer_account. Within an
account's history a transfer still has to pair, so a missing statement shows.
Payments to people and services (NOT_OWN: Venmo, PayPal, Zelle, a mortgage,
taxes) are not reported; categorization handles them.

A line with no partner whose other side may simply not be downloaded yet waits (waiting_for), as a line
waiting for a service's email does, instead of being asked about: the other account is the one its
transfer_payee pattern names, else a card whose institution its payee names (a CAPITAL ONE payment, a Capital
One card), else any account sent monthly statements; it waits while that account's data doesn't reach
WINDOW_DAYS past the line. Once the download covers the date and still has no partner, it is asked about.
"""

import re

import pandas as pd

WINDOW_DAYS = 6
TRANSFER_WORDS = re.compile(
    r"TRANSFER|TRNSFER|TRNSFR|\bTFR\b|XFER|PAYMENT THANK YOU|PAYMENT - THANK YOU|PYMT|\bPMT\b|EPAY|"
    r"ELECTRONIC PAYMENT|CREDIT CARD PAYMENT|WITHDRAWAL TO|WITHDRAWAL FROM|DEPOSIT FROM"
)
NOT_OWN = re.compile(r"PAYPAL|VENMO|ZELLE|CASH APP|WIRE|LOAN|MTG|MORTGAGE|\bIRS\b|TAX")
REVERSAL = re.compile(r"RETURN|REVERS")
COLUMNS = ["txn_a", "date_a", "account_a", "payee_a", "txn_b", "date_b", "account_b", "payee_b", "amount", "kind"]


def _prepare(transactions, accounts):
    df = transactions.copy()
    df = df[df["account_id"].isin(set(accounts["account_id"]))]
    df["amount"] = pd.to_numeric(df["amount"]).round(2)
    df["day"] = pd.to_datetime(df["date"].astype(str).str[:10])
    df["text"] = df["payee_raw"].astype(str).str.upper()
    df["transferish"] = df["text"].str.contains(TRANSFER_WORDS)
    kinds = dict(zip(accounts["account_id"], accounts["type"]))
    df["card"] = df["account_id"].map(kinds).eq("credit_card")
    return df


def pairs(transactions, accounts):
    """Matched transfer pairs: one row per pair, the outflow as side a."""
    df = _prepare(transactions, accounts)
    df = df[(df["transferish"] | df["text"].str.contains(REVERSAL)) & (df["amount"] != 0)]
    out, inn = df[df["amount"] < 0], df[df["amount"] > 0]
    if out.empty or inn.empty:
        return pd.DataFrame(columns=COLUMNS)
    cand = out.assign(key=-out["amount"]).merge(inn.assign(key=inn["amount"]), on="key", suffixes=("_a", "_b"))
    # different accounts, or one account where the second line returns the first (a bounced payment)
    same = cand["account_id_a"] == cand["account_id_b"]
    returned = cand["text_a"].str.contains(REVERSAL) | cand["text_b"].str.contains(REVERSAL)
    cand = cand[~same | returned]
    cand["gap"] = (cand["day_b"] - cand["day_a"]).dt.days.abs()
    cand = cand[cand["gap"] <= WINDOW_DAYS].sort_values(["gap", "day_a", "txn_id_a", "txn_id_b"])
    used, rows = set(), []
    for c in cand.itertuples(index=False):
        if c.txn_id_a in used or c.txn_id_b in used:
            continue
        used.update((c.txn_id_a, c.txn_id_b))
        rows.append(
            {
                "txn_a": c.txn_id_a,
                "date_a": str(c.date_a),
                "account_a": c.account_id_a,
                "payee_a": c.payee_raw_a,
                "txn_b": c.txn_id_b,
                "date_b": str(c.date_b),
                "account_b": c.account_id_b,
                "payee_b": c.payee_raw_b,
                "amount": c.key,
                "kind": (
                    "reversal"
                    if c.account_id_a == c.account_id_b
                    else "card_payment"
                    if c.card_a or c.card_b
                    else "transfer"
                ),
            }
        )
    return pd.DataFrame(rows, columns=COLUMNS).sort_values(["date_a", "txn_a"]).reset_index(drop=True)


def unmatched(transactions, accounts, paired):
    """Lines that read like a move between own accounts but found no partner."""
    df = _prepare(transactions, accounts)
    done = set(paired["txn_a"]) | set(paired["txn_b"])
    left = df[df["transferish"] & ~df["text"].str.contains(NOT_OWN) & ~df["txn_id"].isin(done)]
    return (
        left[["txn_id", "date", "account_id", "amount", "payee_raw"]]
        .sort_values(["date", "account_id"])
        .reset_index(drop=True)
    )


MAIN_ACCOUNT = "transfer_account"  # household parameter: the account a transfer from before its history was with
PAYEE_PREFIX = "transfer_payee:"  # transfer_payee:<account>, from the account's own record: payees that name it
ASSUMED = "assumed_before_history"


def history_starts(transactions):
    """{account_id: its first downloaded line's date}, the legacy era left out."""
    df = transactions if "era" not in transactions else transactions[transactions["era"] != "legacy"]
    if df.empty:
        return {}
    return df.assign(day=df["date"].astype(str).str[:10]).groupby("account_id")["day"].min().to_dict()


def assume_before_history(lonely, accounts, starts, main="", payees=None):
    """(assumed pairs, still unmatched): each line with no partner dated before the other account's
    history began, taken to be a transfer with that account. The other account is the one whose payee
    pattern (payees: {account_id: pattern}) matches the line, or else main. The pair's other side
    has no line of its own (blank txn id); the line's own account is side a when money leaves it."""
    payees = {a: re.compile(p, re.I) for a, p in (payees or {}).items() if p}
    known = set(accounts["account_id"])
    rows, took = [], []
    for r in lonely.itertuples(index=False):
        other = next((a for a, pattern in payees.items() if pattern.search(str(r.payee_raw))), main)
        if other not in known or other == r.account_id or not starts.get(other):
            continue
        if str(r.date)[:10] >= starts[other]:
            continue  # the other account's history covers this date: the pair should be there
        amount = round(abs(float(r.amount)), 2)
        mine = {"txn": r.txn_id, "date": str(r.date), "account": r.account_id, "payee": r.payee_raw}
        theirs = {"txn": "", "date": str(r.date), "account": other, "payee": "assumed: before this account's history"}
        a, b = (mine, theirs) if float(r.amount) < 0 else (theirs, mine)
        rows.append(
            {
                "txn_a": a["txn"],
                "date_a": a["date"],
                "account_a": a["account"],
                "payee_a": a["payee"],
                "txn_b": b["txn"],
                "date_b": b["date"],
                "account_b": b["account"],
                "payee_b": b["payee"],
                "amount": amount,
                "kind": ASSUMED,
            }
        )
        took.append(r.txn_id)
    return pd.DataFrame(rows, columns=COLUMNS), lonely[~lonely["txn_id"].isin(took)].reset_index(drop=True)


def waiting_for(lonely, transactions, accounts, payees=None):
    """{txn_id: the account whose download would hold its other side} for each line with no partner that
    the other account's data doesn't yet reach (WINDOW_DAYS past its date). See the module's doc."""
    if lonely is None or lonely.empty or accounts is None or accounts.empty:
        return {}
    df = transactions if "era" not in transactions else transactions[transactions["era"] != "legacy"]
    newest = df.assign(day=df["date"].astype(str).str[:10]).groupby("account_id")["day"].max().to_dict()
    live = accounts[
        (accounts["closed"].astype(str).str.strip() == "")
        & (accounts["expected_docs"].astype(str).str.strip() == "monthly_statement")
    ]
    payees = {a: re.compile(p, re.I) for a, p in (payees or {}).items() if p}
    cards = {
        a: str(name).strip().upper()
        for a, name, kind in zip(live["account_id"], live["institution"], live["type"])
        if kind == "credit_card" and len(str(name).strip()) >= 4
    }
    out = {}
    for r in lonely.itertuples(index=False):
        text = str(r.payee_raw).upper()
        named = [a for a, p in payees.items() if p.search(text)] or [a for a, name in cards.items() if name in text]
        others = [a for a in (named or list(live["account_id"])) if a != r.account_id]
        reach = (pd.Timestamp(str(r.date)[:10]) + pd.Timedelta(days=WINDOW_DAYS)).strftime("%Y-%m-%d")
        behind = [a for a in others if newest.get(a, "") < reach]
        if behind:
            out[r.txn_id] = behind[0]
    return out


def paired_ids(paired):
    return (set(paired["txn_a"]) | set(paired["txn_b"])) - {""}
