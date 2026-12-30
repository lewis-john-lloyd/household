"""Subscription discovery: charges that come back at a regular interval for a similar amount.

A payee key with at least MIN_CHARGES outgoing charges is recurring when most of
the gaps between charges fall in one cadence (weekly to yearly) and most
amounts sit near the typical one. Each gets a status:

  active         charged within 1.5 cadences of today
  stopped        not charged for longer than that
  price changed  the latest charge differs from the typical amount by more
                 than PRICE_CHANGE (and at least a dollar)

Transfers, paper checks, the old books and purchases an order history itemizes (an audiobook bought
beside a membership, say) are left out; a line it itemizes as a membership stays. This is a report; a
recurring charge with no budget line becomes a proposal once budgets exist.
"""

import json
import re
from datetime import date

import numpy as np
import pandas as pd

from . import decisions as decisions_

MIN_CHARGES = 3
CADENCES = (("weekly", 7), ("biweekly", 14), ("monthly", 30.4), ("quarterly", 91.3), ("yearly", 365.25))
GAP_TOLERANCE = 0.2  # a gap within 20% of the cadence counts as on time
AMOUNT_TOLERANCE = 0.15
SHARE = 0.7  # of gaps on time, and of amounts near typical
PRICE_CHANGE = 0.05
COLUMNS = ["key", "line_item", "cadence", "typical", "latest", "charges", "first", "last", "next_expected", "status"]


def _cadence(gaps):
    for name, days in CADENCES:
        on_time = np.abs(gaps - days) <= GAP_TOLERANCE * days
        if on_time.mean() >= SHARE:
            return name, days
    return None, None


def cadence_of(dates):
    """The cadence a charge's dates fall in (a CADENCES name), or None with fewer than two or no steady one: the
    rule the views preview a charge's cadence with (chargeCadence), both checked against
    tests/fixtures/charge_cadences.json."""
    if len(dates) < 2:
        return None
    days = pd.to_datetime(pd.Series(sorted(str(d)[:10] for d in dates)))
    name, _ = _cadence(days.diff().dt.days.dropna().to_numpy())
    return name


def discover(categorized, today=None):
    today = pd.Timestamp(today or date.today())
    df = categorized[(categorized["era"] != "legacy") & (categorized["line_item"] != "transfer")].copy()
    df = df[~one_off(df)]  # a line marked one-off is never part of a recurring charge
    if df.empty:  # no transactions yet (a fresh ledger): nothing recurs
        return pd.DataFrame(columns=COLUMNS)
    df["amount"] = pd.to_numeric(df["amount"])
    df = df[(df["amount"] < 0) & (df["key"] != "") & ~df["key"].astype(str).str.startswith("CHECK")]
    if "items" in df:
        df = df[~df["items"].map(_purchase).astype(bool)]
    rows = []
    for key, g in df.groupby("key"):
        if len(g) < MIN_CHARGES:
            continue
        g = g.sort_values("date")
        days = pd.to_datetime(g["date"])
        name, cadence = _cadence(days.diff().dt.days.dropna().to_numpy())
        if name is None:
            continue
        spend = -g["amount"].to_numpy()
        typical = float(np.median(spend))
        if (np.abs(spend - typical) <= AMOUNT_TOLERANCE * typical).mean() < SHARE:
            continue
        last, latest = days.iloc[-1], float(spend[-1])
        earlier = float(np.median(spend[:-1]))
        if (today - last).days > 1.5 * cadence:
            status = "stopped"
        elif abs(latest - earlier) > max(PRICE_CHANGE * earlier, 1.0):
            status = "price changed"
        else:
            status = "active"
        rows.append(
            {
                "key": key,
                "line_item": g["line_item"].mode().iloc[0],
                "cadence": name,
                "typical": round(typical, 2),
                "latest": round(latest, 2),
                "charges": len(g),
                "first": g["date"].iloc[0],
                "last": g["date"].iloc[-1],
                "next_expected": (last + pd.Timedelta(days=round(cadence))).date().isoformat(),
                "status": status,
            }
        )
    out = pd.DataFrame(rows, columns=COLUMNS)
    order = {"price changed": 0, "active": 1, "stopped": 2}
    return out.sort_values(["status", "typical"], key=lambda c: c.map(order) if c.name == "status" else -c).reset_index(
        drop=True
    )


# --- subscriptions you marked ---------------------------------------------------------------------
# The Subscriptions editor marks a merchant key (a payee answer's key: APPLE ONE, ACME GROCER) yes or no
# (a "subscription" edit, kept in proposal_decisions). A marked key covers the lines whose key is it or
# starts with it and a space. Each subscription gets its cadence (or "irregular"), latest and previous
# charge, a yearly cost (the latest charge times the charges a year, or the last 365 days' charges when
# irregular), the next charge expected, and a status:
#
#   price changed  the latest charge differs from the one before by more than PRICE_STEP (and RAISE_MIN)
#   stopped        not charged for 1.5 cadences (400 days when irregular)
#   active         otherwise
#
# A key can be merged into another (a "subscription_merge" edit): a merchant whose name on the statement
# changed, or a loan that was sold, is then one charge with one history.
#
# A price change is news for FRESH_DAYS after the charge: compute counts those for the status page and
# the weekly email.

PRICE_STEP = 0.03
RAISE_MIN = 0.5
FRESH_DAYS = 45
PER_YEAR = {"weekly": 52, "biweekly": 26, "monthly": 12, "quarterly": 4, "yearly": 1}
SUB_COLUMNS = [
    "key",
    "line_item",
    "cadence",
    "charges",
    "first",
    "last",
    "latest",
    "previous",
    "yearly",
    "next_expected",
    "status",
    "change",
    "example",
    "note",
    "includes",
    "merged",
    "name",
]
EDITOR_COLUMNS = [
    "key",
    "marked",
    "status",
    "cadence",
    "charges",
    "last",
    "latest",
    "yearly",
    "line_item",
    "example",
    "note",
    "includes",
    "merged",
    "name",
    "line",
]
MAX_NAME = 60


def marks(decisions):
    """{key: (True or False, note)} from proposal_decisions: the latest subscription answer per key."""
    return decisions_.latest(decisions, "subscription")


MEMBERSHIP = re.compile(r"\bmembership\b|\bpremium plus\b|\bplus\b.*\bcredits?\b", re.I)


def _purchase(items):
    """Whether an order history itemized this line (the categorized items JSON) as goods, not a membership."""
    try:
        bought = json.loads(items) if str(items).strip() else []
    except ValueError:
        return False
    return bool(bought) and not any(MEMBERSHIP.search(str(i[1])) for i in bought)


def one_off(df):
    """Which lines a person marked one-off (a line edit): left out of recurring charges and budget averages."""
    if "one_off" not in df:
        return pd.Series(False, index=df.index)
    return df["one_off"].astype(str).str.strip().str.upper() == "TRUE"


def _spent(categorized):
    """The lines that could be a recurring charge: since the legacy books, money out, with a merchant key."""
    df = categorized[categorized["era"] != "legacy"].copy()
    df["amount"] = pd.to_numeric(df["amount"], errors="coerce").fillna(0.0)
    return df[(df["amount"] < 0) & (df["key"].astype(str) != "")]


def _bought(df):
    return df["items"].map(_purchase).astype(bool) if "items" in df else pd.Series(False, index=df.index)


def _charges(categorized):
    """The lines a recurring charge counts: not a purchase an order history itemized, not marked one-off."""
    df = _spent(categorized)
    return df[~_bought(df) & ~one_off(df)]


HISTORY_COLUMNS = ["key", "txn_id", "date", "spend", "payee", "counts", "why"]


def charge_history(categorized, decisions, keys):
    """Every line ascribed to each of keys (a key and the keys merged into it), newest first, and whether it
    counts toward the charge's price, cadence and status: a line marked one-off, or a purchase an order history
    itemized, is listed but doesn't count. The newest line that counts sets the latest price. This is what the
    Recurring editor shows, so a person can see why a charge looks the way it does and take a line out."""
    merged = merges(decisions)
    df = _spent(categorized)
    bought, marked = _bought(df), one_off(df)
    rows = []
    for key in dict.fromkeys(str(k) for k in keys if str(k)):
        g = group_lines(df, key, merged)
        newest = None
        for i in g.index[::-1]:
            if not (bought[i] or marked[i]):
                newest = i
                break
        for i, r in g.iloc[::-1].iterrows():
            why = (
                "marked one-off"
                if marked[i]
                else "an order history shows goods bought"
                if bought[i]
                else "sets the latest price"
                if i == newest
                else ""
            )
            rows.append(
                {
                    "key": key,
                    "txn_id": r["txn_id"],
                    "date": str(r["date"])[:10],
                    "spend": round(-float(r["amount"]), 2),
                    "payee": str(r.get("payee_text", "") or r.get("payee_raw", "")),
                    "counts": "no" if (marked[i] or bought[i]) else "yes",
                    "why": why,
                }
            )
    return pd.DataFrame(rows, columns=HISTORY_COLUMNS)


def _covers(key, line_key):
    return line_key == key or line_key.startswith(key + " ")


def _example(g):
    text = g["payee_text"] if "payee_text" in g else g["payee_raw"]
    return str(text.astype(str).value_counts().index[0]) if len(g) else ""


def names(decisions):
    """{key: the name to show it by} from proposal_decisions: the latest "subscription_name" answer per key
    (a "recurring_name" edit, the name in its note; a reject, or a blank name, goes back to the key)."""
    return {k: name[:MAX_NAME] for k, name in decisions_.approved_notes(decisions, "subscription_name").items()}


def named(df, decisions):
    """df with each row's name: the one you gave its key, else blank (the views show the key)."""
    given = names(decisions)
    return df.assign(name=[given.get(str(k), "") for k in df["key"]]) if len(df) else df.assign(name=[])


def links(decisions):
    """{key: the budget line it pays} from proposal_decisions: the latest "subscription_line" answer per key (a
    "recurring_line" edit, the line in its note; a reject, or a blank line, unlinks it). A key merged into
    another links its Group."""
    raw = decisions_.approved_notes(decisions, "subscription_line")
    merged, names = merges(decisions), decisions_.line_names(decisions)
    return {merged.get(k, k): names.get(line, line) for k, line in raw.items()}


def merges(decisions):
    """{key: the key it is part of} from proposal_decisions: the latest merge answer per key (a
    "subscription_merge" edit, the key it joins in its note; a reject separates it again), a chain followed
    to its end. A key in a cycle stays on its own."""
    raw = {
        k: into
        for k, into in decisions_.approved_notes(decisions, "subscription_merge", upper=True).items()
        if into != k
    }
    out = {}
    for key, into in raw.items():
        seen = [key]
        while into in raw and into not in seen:
            seen.append(into)
            into = raw[into]
        if into not in seen:
            out[key] = into
    return out


def members(key, merged):
    """The keys whose charges count as key's: itself and the keys merged into it."""
    return [key] + sorted(k for k, into in merged.items() if into == key)


def group_lines(df, key, merged):
    """The charges in df that count as key's, oldest first: their key is a member or starts with one and a space."""
    keys = members(key, merged)
    return df[df["key"].astype(str).map(lambda k: any(_covers(m, k) for m in keys))].sort_values("date", kind="stable")


def price_changed(latest, previous):
    """Whether a charge's latest price differs from the one before by more than PRICE_STEP and RAISE_MIN. The
    views preview it with the same rule (priceChanged), both checked against tests/fixtures/charge_prices.json."""
    return previous is not None and abs(latest - previous) > max(PRICE_STEP * previous, RAISE_MIN)


def _empty(key, note):
    return {
        "key": key,
        "line_item": "",
        "cadence": "",
        "charges": 0,
        "first": "",
        "last": "",
        "latest": None,
        "previous": None,
        "yearly": None,
        "next_expected": "",
        "status": "no charges",
        "change": "",
        "example": "",
        "note": note,
        "includes": "",
        "merged": "",
    }


def _row(key, g, today, note, merged):
    """A SUB_COLUMNS row from a Group's charges g (oldest first, at least one)."""
    days = pd.to_datetime(g["date"])
    spend = -g["amount"].to_numpy()
    name, cadence = _cadence(days.diff().dt.days.dropna().to_numpy()) if len(g) >= 2 else (None, None)
    last, latest = days.iloc[-1], float(spend[-1])
    previous = float(spend[-2]) if len(spend) >= 2 else None
    if name:
        yearly = latest * PER_YEAR[name]
        following = (last + pd.Timedelta(days=round(cadence))).date().isoformat()
    else:
        yearly = float(spend[(days > today - pd.Timedelta(days=365)).to_numpy()].sum())
        following = ""
    changed = price_changed(latest, previous)
    if (today - last).days > (1.5 * cadence if cadence else 400):
        status = "stopped"
    elif changed:
        status = "price changed"
    else:
        status = "active"
    change = (
        f"{latest:,.2f}, was {previous:,.2f} ({latest / previous - 1:+.0%}) from {g['date'].iloc[-1]}"
        if changed
        else ""
    )
    others = sorted(set(g["key"].astype(str)) - {key})
    return {
        "key": key,
        "line_item": g["line_item"].mode().iloc[0],
        "cadence": name or "irregular",
        "charges": len(g),
        "first": g["date"].iloc[0],
        "last": g["date"].iloc[-1],
        "latest": round(latest, 2),
        "previous": None if previous is None else round(previous, 2),
        "yearly": round(yearly, 2),
        "next_expected": following,
        "status": status,
        "change": change,
        "example": _example(g),
        "note": note,
        "includes": ", ".join(others),
        "merged": ", ".join(members(key, merged)[1:]),
    }


def tracked(decisions):
    """{key: note} for each Group you track: its own answer is yes, or it has none and a key merged into it
    does. A key merged into another is never a Group of its own."""
    marked, merged = marks(decisions), merges(decisions)
    out = {}
    for key in list(marked) + list(merged.values()):
        if key in merged or key in out:
            continue
        own = marked.get(key)
        yes = own[0] if own else any(marked.get(m, (False, ""))[0] for m in members(key, merged))
        if yes:
            out[key] = own[1] if own else ""
    return out


def membership(categorized, decisions):
    """categorized with each line's recurring charge: recurring, the key of the tracked charge it is ascribed
    to (its key is the charge's, a key merged into it, or starts with one and a space), "" when none;
    recurring_name, the name given that charge; and recurring_counts, whether it counts toward the charge's
    price and cadence ("no" for a line marked one-off or a purchase an order history itemized). The Search
    part of Where the money went shows and filters these."""
    df = categorized.copy()
    df["recurring"], df["recurring_name"], df["recurring_counts"] = "", "", ""
    if df.empty:
        return df
    merged, given = merges(decisions), names(decisions)
    spent = _spent(df)
    counts = ~(_bought(spent) | one_off(spent))
    for key in sorted(tracked(decisions), key=len):  # a line two charges cover goes to the longer key
        df.loc[group_lines(spent, key, merged).index, "recurring"] = key
    for i in df.index[df["recurring"] != ""]:
        key = df.at[i, "recurring"]
        df.at[i, "recurring_name"] = given.get(key, key)
        df.at[i, "recurring_counts"] = "yes" if bool(counts.get(i, False)) else "no"
    return df


def subscriptions(categorized, decisions, today=None):
    """One row per recurring charge you track (SUB_COLUMNS), newest price change first, then by yearly cost.
    A key merged into another adds its charges to that one's, so a merchant that changed its name on the
    statement (or a lender that sold the loan) is one charge with one history."""
    today = pd.Timestamp(today or date.today())
    merged = merges(decisions)
    df = _charges(categorized)
    rows = []
    for key, note in tracked(decisions).items():
        g = group_lines(df, key, merged)
        rows.append(
            {**_empty(key, note), "merged": ", ".join(members(key, merged)[1:])}
            if g.empty
            else _row(key, g, today, note, merged)
        )
    out = pd.DataFrame(rows, columns=SUB_COLUMNS)
    order = {"price changed": 0, "active": 1, "no charges": 2, "stopped": 3}
    out["_o"] = out["status"].map(order)
    out["_y"] = -pd.to_numeric(out["yearly"], errors="coerce").fillna(0)
    out = named(out, decisions)
    return out.sort_values(["_o", "_y", "key"], kind="stable").drop(columns=["_o", "_y"]).reset_index(drop=True)


def fresh_changes(subs, today=None):
    """The subscriptions whose price changed at a charge in the last FRESH_DAYS."""
    today = pd.Timestamp(today or date.today())
    if subs.empty:
        return subs
    recent = pd.to_datetime(subs["last"], errors="coerce") >= today - pd.Timedelta(days=FRESH_DAYS)
    return subs[(subs["status"] == "price changed") & recent]


def editor_rows(subs, found, categorized, decisions, today=None):
    """The Recurring editor's rows (EDITOR_COLUMNS): what you track, then the recurring charges discover found
    that you have not answered either way (ongoing ones before the ones that seem to have stopped), then the
    ones you said not to track. A found key merged into another, or whose charges a tracked one already
    covers, is listed only as part of that one; a merged Group is judged on all its charges."""
    today = pd.Timestamp(today or date.today())
    marked, merged = marks(decisions), merges(decisions)
    pick = [
        "key",
        "status",
        "cadence",
        "charges",
        "last",
        "latest",
        "yearly",
        "line_item",
        "example",
        "note",
        "includes",
        "merged",
    ]
    rows = [{**{c: r[c] for c in pick}, "marked": "yes"} for r in subs.to_dict("records")]
    df = _charges(categorized)
    covered = set()
    for r in subs.to_dict("records"):
        covered |= set(group_lines(df, r["key"], merged)["key"].astype(str))
    seen = {r["key"] for r in rows}
    found_rows = []
    for r in found.to_dict("records"):
        key = merged.get(r["key"], r["key"])
        if key in seen or r["key"] in covered:
            continue
        seen.add(key)
        on = marked.get(key)
        g = group_lines(df, key, merged)
        if key != r["key"] or len(members(key, merged)) > 1:  # a merged Group: judged on all its charges
            base = _row(key, g, today, on[1] if on else "", merged)
        else:
            base = {
                "key": key,
                "status": r["status"],
                "cadence": r["cadence"],
                "charges": r["charges"],
                "last": r["last"],
                "latest": r["latest"],
                "yearly": round(r["latest"] * PER_YEAR[r["cadence"]], 2),
                "line_item": r["line_item"],
                "example": _example(g),
                "note": on[1] if on else "",
                "includes": "",
                "merged": "",
            }
        found_rows.append({**{c: base[c] for c in pick}, "marked": "no" if on else ""})
    later = {"": 0, "no": 1}
    found_rows.sort(key=lambda r: (later[r["marked"]], r["status"] == "stopped"))
    rows += found_rows
    rows += [
        {**_empty(k, note), "marked": "no", "status": ""}
        for k, (on, note) in marked.items()
        if not on and k not in seen and k not in merged
    ]
    out = named(pd.DataFrame([{**r, "line": ""} for r in rows], columns=EDITOR_COLUMNS), decisions)
    paid = links(decisions)
    out["line"] = [paid.get(str(k), "") for k in out["key"]]
    return out[[c for c in EDITOR_COLUMNS]]


MONTH_COLUMNS = ["month", "key", "line_item", "group", "expected", "actual", "name"]


def subscription_months(categorized, decisions, line_items=None, today=None):
    """Each marked subscription's spending each month from its first charge to this month (MONTH_COLUMNS),
    for the budget view to show it as its own entry under its Line Item. expected is what its cadence says
    was due that month at the latest price before it: the last charge for a monthly one, that times the
    charges a month for a weekly or biweekly one, and for a quarterly or yearly one the last charge only in
    the month its next charge fell due. An irregular one expects nothing."""
    today = pd.Timestamp(today or date.today())
    subs = subscriptions(categorized, decisions, today)
    merged = merges(decisions)
    groups = {} if line_items is None or line_items.empty else dict(zip(line_items["line_item"], line_items["group"]))
    df = _charges(categorized)
    rows = []
    for sub in subs[subs["charges"] > 0].to_dict("records"):
        g = group_lines(df, sub["key"], merged)
        g = g.assign(month=g["date"].astype(str).str[:7], spend=-g["amount"])
        spent = g.groupby("month")["spend"].sum()
        cadence = dict(CADENCES).get(sub["cadence"])
        for month in pd.period_range(g["month"].iloc[0], today.strftime("%Y-%m"), freq="M").astype(str):
            before = g[g["month"] < month]
            expected = None
            if cadence and len(before):
                last = float(before["spend"].iloc[-1])
                if sub["cadence"] == "monthly":
                    expected = last
                elif cadence < 28:
                    expected = last * PER_YEAR[sub["cadence"]] / 12
                else:
                    due = pd.Timestamp(before["date"].iloc[-1]) + pd.Timedelta(days=round(cadence))
                    expected = last if due.strftime("%Y-%m") == month else 0.0
            rows.append(
                {
                    "month": month,
                    "key": sub["key"],
                    "line_item": sub["line_item"],
                    "group": groups.get(sub["line_item"], ""),
                    "expected": None if expected is None else round(expected, 2),
                    "actual": round(float(spent.get(month, 0.0)), 2),
                }
            )
    return named(pd.DataFrame(rows, columns=MONTH_COLUMNS), decisions)


def monthly_expected(categorized, decisions, through, today=None):
    """{(line_item, month): (expected, charges)}: what the recurring charges you track were expected to cost in
    each month from their first charge through `through` (YYYY-MM), on a monthly footing, for the budget's
    `recurring` rule. A charge counts at its latest price on or before the month's end times its charges a
    year over twelve (a yearly one is a twelfth of its price every month), and only from its first charge
    until it has missed 1.5 cadences; an irregular one counts the twelve months' spending to the month's end
    over twelve, until it has gone 400 days without a charge. Its Line Item is where its charges mostly go.
    A charge linked to a budget line counts toward that line instead (line_expected)."""
    merged, paid = merges(decisions), links(decisions)
    df = _charges(categorized)
    out = {}
    for key in tracked(decisions):
        if key in paid:
            continue
        for line_item, month, cost in _monthly_costs(df, key, merged, through):
            total, n = out.get((line_item, month), (0.0, 0))
            out[(line_item, month)] = (round(total + cost, 2), n + 1)
    return out


def line_expected(categorized, decisions, through):
    """{line: {month: (expected, charges)}}: what the recurring charges linked to each budget line (a
    "recurring_line" edit) were expected to cost each month, as monthly_expected counts them, tracked or not.
    A line here takes its `recurring` target from these charges alone."""
    merged, paid = merges(decisions), links(decisions)
    df = _charges(categorized)
    out = {}
    for key, line in paid.items():
        months = out.setdefault(line, {})
        for _, month, cost in _monthly_costs(df, key, merged, through):
            total, n = months.get(month, (0.0, 0))
            months[month] = (round(total + cost, 2), n + 1)
    return out


def _monthly_costs(df, key, merged, through):
    """(line_item, month, cost) for each month a charge is expected, on a monthly footing (monthly_expected)."""
    g = group_lines(df, key, merged)
    if g.empty:
        return
    days = pd.to_datetime(g["date"])
    spend = -g["amount"].to_numpy()
    name, cadence = _cadence(days.diff().dt.days.dropna().to_numpy()) if len(g) >= 2 else (None, None)
    line_item = str(g["line_item"].mode().iloc[0])
    for month in pd.period_range(days.iloc[0].strftime("%Y-%m"), through, freq="M"):
        start, end = month.start_time, month.end_time
        before = (days <= end).to_numpy()
        last = days[before].iloc[-1]
        if name:
            if (start - last).days > 1.5 * cadence:
                continue
            cost = float(spend[before][-1]) * PER_YEAR[name] / 12
        else:
            if (start - last).days > 400:
                continue
            cost = float(spend[before & (days > end - pd.Timedelta(days=365)).to_numpy()].sum()) / 12
        yield line_item, month.strftime("%Y-%m"), cost
