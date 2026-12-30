"""The budget: effective-dated rules turned into a monthly target per line, set against actual spending.

Each budget line (budget_rules, one row per line per change) carries the old
budget's fields: the Line Item it pays for, the account that funds it, a
priority, and a rule:

  fixed         amount per `per` (monthly, biweekly, weekly, semi_monthly,
                quarterly, semi_annually, annually), normalized to a month
  seasonal      mean plus LOOKBACK_SIGMA standard deviations of the Line Item's
                spending in the three calendar months centered on the same
                month a year earlier (for October 2026: September to November
                2025), the old budget-reports formula; amount per `per` is the
                fallback while there is no year-earlier history
  lookback      the same formula over the twelve months before this one (for
                October 2026: October 2025 to September 2026), a year-round
                average; amount per `per` is the fallback while there is no
                history
  trailing      the same formula over the four months before this one (for
                October 2026: June to September 2026), for spending that
                follows recent habits more than the season; amount per `per`
                is the fallback while there is no recent history
  billed        amount per `per` (quarterly, semi_annually, annually) in the months a bill comes, nothing
                between, so a quarterly bill's month, quarter and year all compare with what was paid; the
                months follow the Line Item's own spending (the last month it spent in, and every period
                after), or `effective` until there is any
  sinking_fund  amount per `per` (usually annually) set aside each month, with a
                balance: what was set aside this year less what the Line Item
                spent this year; each year starts from zero
  scheduled     an explicit amount in the month of `effective`; a line can have
                any number of these rows (tuition installments), and a later
                row on the same date replaces the amount (0 cancels it)
  recurring     the recurring charges linked to the line, else those you track in its Line Item (recurring.py),
                each at its latest price on a monthly footing, plus an allowance
                for the rest of the Line Item's spending: amount per `per`
                (blank for none); a price change moves the target with it
  end           the line stops from the month of `effective` on

A line's state in a month is its latest non-scheduled row whose effective date
falls in that month or before, so a change takes effect for the whole month it
is dated in (an end dated 2026-05-15 leaves May without a target) and the
history of targets stays reproducible. Of two rows in one month, the later in
the sheet is in force, so a correction is a new row, never an edit. A missing or malformed amount is a
warning in the report's basis column, never an error.
"""

import numpy as np
import pandas as pd

PER_MONTH = {
    "monthly": 1.0,
    "biweekly": 26 / 12,
    "weekly": 52 / 12,
    "semi_monthly": 2.0,
    "quarterly": 1 / 3,
    "semi_annually": 1 / 6,
    "annually": 1 / 12,
    "": 1.0,
}
LOOKBACK_SIGMA = 0.25
SEASONAL_WINDOW = (-13, -12, -11)  # months from the budget month: the same month a year earlier, centered
TRAILING_WINDOW = (-4, -3, -2, -1)  # the four months before the budget month
LOOKBACK_WINDOW = tuple(range(-12, 0))  # the twelve months before the budget month
TARGET_COLUMNS = ["month", "line", "line_item", "account", "priority", "rule", "target", "basis"]
FLOATING = ("trailing", "lookback", "seasonal")  # the rules that average the Line Item's own months
WINDOWS = {"trailing": TRAILING_WINDOW, "lookback": LOOKBACK_WINDOW, "seasonal": SEASONAL_WINDOW}
# a floating target's working: per budget month and line, each month its average takes in
INPUT_COLUMNS = ["month", "line", "line_item", "rule", "input", "spend", "left_out", "mean", "spread", "sigma", "value"]
PRIORITY_ORDER = {"high": 0, "medium": 1, "low": 2, "": 3}


def _amount(row):
    try:
        return float(str(row.get("amount", "")).replace(",", "").replace("$", "").strip() or "nan")
    except ValueError:
        return float("nan")


def _months(first, last):
    return [p.strftime("%Y-%m") for p in pd.period_range(first, last, freq="M")]


def shift_month(month, n):
    """The month n months from month ("2026-01" and -1 is "2025-12")."""
    return (pd.Period(month, freq="M") + n).strftime("%Y-%m")


def _per_month(row):
    per = str(row.get("per", "")).strip().lower().replace("-", "_")
    amount = _amount(row)
    if per not in PER_MONTH or np.isnan(amount):
        return None, f"no usable amount/per ({row.get('amount', '')!r} per {row.get('per', '')!r})"
    return amount * PER_MONTH[per], f"{amount:.2f} {per or 'monthly'}"


def _spend_lookup(actuals):
    if actuals is None or actuals.empty:
        return {}
    a = actuals.copy()
    a["spend"] = pd.to_numeric(a["spend"])
    return a.groupby(["line_item", "month"])["spend"].sum().to_dict()


CARRIED = FLOATING[:2] + ("recurring",)  # rules whose month ahead is the month now's: nothing new to average


def targets(rules, actuals, through, recurring=None, by_line=None, loan=None, now=None):
    """One row per line per month, from each line's first effective month through `through` (YYYY-MM).
    With now (YYYY-MM) before through, the months after now are ahead: a trailing, lookback or recurring line
    keeps its target for now (its months to average, or its charges' prices, aren't known yet), while a
    fixed, billed, scheduled, annual, seasonal or loan line is worked out for the month as usual.
    recurring: {(line_item, month): (expected, charges)} from recurring.monthly_expected, for `recurring` lines;
    by_line: {line: {month: (expected, charges)}} from recurring.line_expected, for the lines charges are
    linked to, which count those charges alone; loan: {(line_item, month): (amount, part)} from loan_parts, for
    `loan` lines, whose target is their Line Item's part of that month's scheduled loan payment."""
    if rules is None or rules.empty:
        return pd.DataFrame(columns=TARGET_COLUMNS)
    r = rules.copy()
    r["day"] = r["effective"].astype(str).str[:10]
    r["effective"] = r["effective"].astype(str).str[:7]
    r["rule"] = r["rule"].astype(str).str.strip()
    r["line"] = r["line"].astype(str).str.strip()  # "Groceries " and "Groceries" are one line
    spend = _spend_lookup(actuals)
    out = []
    for line, rows in r.groupby("line"):
        rows = rows.sort_values("effective", kind="stable")  # within a month, the later row in the sheet wins
        kept = None  # (state's index, target, basis) of this line at now, for the months ahead
        states = rows[rows["rule"] != "scheduled"]
        scheduled = rows[rows["rule"] == "scheduled"].drop_duplicates("day", keep="last")
        for month in _months(rows["effective"].min(), through):
            current = states[states["effective"] <= month]
            state = current.iloc[-1] if len(current) else None
            active = state is not None and state["rule"] != "end"
            due = scheduled[scheduled["effective"] == month]
            if not active and not len(due):
                continue
            target, basis = 0.0, []
            if len(due):
                amounts = [_amount(x) for x in due.to_dict("records")]
                target += float(sum(a for a in amounts if not np.isnan(a)))
                basis.append("scheduled")
            if active:
                ahead = now is not None and month > now
                if ahead and state["rule"] in CARRIED and kept is not None and kept[0] == state.name:
                    value, why = kept[1], f"{kept[2]} (as {now}: the month ahead isn't known yet)"
                else:
                    value, why = _rule_target(state, month, spend, recurring or {}, by_line or {}, loan or {})
                if month == now:
                    kept = (state.name, value, why)
                target += value or 0.0
                basis.append(why)
            src = state if active else due.iloc[-1]
            out.append(
                {
                    "month": month,
                    "line": line,
                    "line_item": str(src["line_item"]).strip(),
                    "account": str(src.get("account", "")).strip(),
                    "priority": str(src.get("priority", "")).strip(),
                    "rule": state["rule"] if active else "scheduled",
                    "target": round(target, 2),
                    "basis": "; ".join(basis),
                }
            )
    return pd.DataFrame(out, columns=TARGET_COLUMNS).sort_values(["month", "line_item", "line"]).reset_index(drop=True)


BILL_MONTHS = {"monthly": 1, "quarterly": 3, "semi_annually": 6, "annually": 12}


BILLS_AVERAGED = 3  # a billed_average line's bills, when it names no number


def _billed_average(state, month, spend=None):
    """A bill whose amount is the average of its last N bills (amount is N, BILLS_AVERAGED when blank): the
    Line Item's months with spending before this one, the latest N. It comes in the months a billed line's
    would; with no bill yet it budgets nothing."""
    n = _amount(state)
    n = BILLS_AVERAGED if np.isnan(n) or n < 1 else int(n)
    line_item = str(state["line_item"]).strip()
    paid = sorted((m, v) for (c, m), v in (spend or {}).items() if c == line_item and m < month and (v or 0) > 0)
    last = [v for _, v in paid[-n:]]
    if not last:
        return 0.0, f"billed average: no bill before {month} to average"
    average = round(float(sum(last)) / len(last), 2)
    value, why = _billed(state, month, spend, average)
    first, final = paid[-len(last)][0], paid[-1][0]
    return value, f"{why}; the average of its last {len(last)} bills ({first} to {final})"


def _billed(state, month, spend=None, amount=None):
    """A billed line's target in month: the whole amount in a bill's month, else nothing. The bills' months
    follow the Line Item's own spending: the latest month on or before this one that the Line Item spent in is
    a bill's month, and so is every period after it. With no spending yet, `effective` is the first bill's.
    amount, when given, is the bill's amount instead of the line's own (a billed_average line's)."""
    per = str(state.get("per", "")).strip()
    amount = _amount(state) if amount is None else amount
    if np.isnan(amount):
        return None, "billed: no amount"
    if per not in BILL_MONTHS:
        value, why = _per_month(state)
        return value, f"billed: {why} (a {per or 'blank'} bill has no month of its own, so it is spread)"
    line_item = str(state["line_item"]).strip()
    paid = sorted(m for (c, m), v in (spend or {}).items() if c == line_item and m <= month and (v or 0) > 0)
    anchor, seen = (paid[-1], "the last bill") if paid else (str(state.get("effective", ""))[:7], "the line's start")
    gap = (pd.Period(month, freq="M") - pd.Period(anchor, freq="M")).n
    if gap % BILL_MONTHS[per] == 0:
        return amount, f"billed: {amount:.2f} {per}, due this month ({seen} {anchor})"
    return 0.0, f"billed: {amount:.2f} {per}, not due this month ({seen} {anchor})"


def in_force(rules):
    """{line: its Line Item} for the budgets in force in budget_rules: each line's latest row that is no dated
    amount, where that row doesn't end it. A Line Item has one budget; the ledger may hold several on one from
    before that was so, each still under the name it had."""
    if rules is None or rules.empty:
        return {}
    r = rules[rules["rule"].astype(str).str.strip() != "scheduled"]
    r = r.assign(line=r["line"].astype(str).str.strip(), month=r["effective"].astype(str).str[:7])
    last = r.sort_values("month", kind="stable").drop_duplicates("line", keep="last")
    last = last[last["rule"].astype(str).str.strip() != "end"]
    return dict(zip(last["line"], last["line_item"].astype(str).str.strip()))


def loan_parts(sched, splits, aliases=None):
    """{(line_item, month): (amount, part)}: each month's scheduled interest and principal (extra principal
    with it), under the Line Items a loan's parts name for them (mortgage.split_settings). One Line Item named
    for both holds the two together. aliases: {old name: the Line Item it counts as now}, so a part whose Line
    Item was since counted under another (the two parts made one, say) is read as that other."""
    out = {}
    if sched is None or sched.empty or not splits:
        return out
    for row in sched.to_dict("records"):
        for named, part in splits.get(str(row["loan_id"]), []):
            line_item = (aliases or {}).get(str(named).strip(), named)
            if part == "interest":
                amount = float(row["interest"])
            elif part == "principal":
                amount = float(row["principal"]) + float(row["extra_principal"] or 0)
            else:
                continue
            had, first = out.get((line_item, row["month"]), (0.0, part))
            both = part if first == part else "principal and interest"  # one Line Item for the two
            out[(line_item, row["month"])] = (round(had + amount, 2), both)
    return out


def _rule_target(state, month, spend, recurring=None, by_line=None, loan=None):
    rule = state["rule"]
    if rule == "loan":
        amount, part = (loan or {}).get((str(state["line_item"]).strip(), month), (None, ""))
        if amount is None:
            return 0.0, "loan: no scheduled part for this Line Item (set loan_split for the loan)"
        return amount, f"loan: scheduled {part} {amount:.2f}"
    if rule == "billed":
        return _billed(state, month, spend)
    if rule == "billed_average":
        return _billed_average(state, month, spend)
    if rule == "recurring":
        line = str(state.get("line", "")).strip()
        if line in (by_line or {}):
            expected, n = by_line[line].get(month, (0.0, 0))
            whose = "linked "
        else:
            expected, n = (recurring or {}).get((str(state["line_item"]).strip(), month), (0.0, 0))
            whose = ""
        allowance, _ = _per_month(state) if str(state.get("amount", "")).strip() else (0.0, "")
        allowance = allowance or 0.0
        return expected + allowance, (
            f"recurring: {n} {whose}charge{'' if n == 1 else 's'} {expected:.2f} + allowance {allowance:.2f}"
        )
    if rule in ("fixed", "sinking_fund"):
        value, why = _per_month(state)
        return (None, why) if value is None else (value, f"{rule}: {why}")
    if rule in FLOATING:
        return _from_history(state, month, spend, rule, window_months(rule, month))
    return None, f"unknown rule {rule!r}"


def window_months(rule, month):
    """The months a floating rule's target for `month` averages, oldest first."""
    return [shift_month(month, n) for n in WINDOWS[rule]]


def history(line_item, window, spend):
    """A floating target's working over the window's months: (values, mean, spread, value), each month's
    spending (a month with no spending counts as zero) and mean plus LOOKBACK_SIGMA standard deviations;
    None while none of the months has any spending. The one place the formula lives (targets, target_inputs)."""
    seen = [spend.get((line_item, m)) for m in window]
    if all(h is None for h in seen):
        return None
    values = np.array([h or 0.0 for h in seen])
    spread = float(values.std(ddof=1)) if len(values) > 1 else 0.0
    return values, float(values.mean()), spread, float(values.mean()) + LOOKBACK_SIGMA * spread


def _from_history(state, month, spend, rule, window):
    """The working's value, or the line's amount while none of the window's months has any spending."""
    line_item = str(state["line_item"]).strip()
    worked = history(line_item, window, spend)
    if worked is None:
        value, why = _per_month(state)
        if value is None:
            return None, f"{rule}: no history for {window[0]} to {window[-1]} and no fallback amount"
        return value, f"{rule}: no history for {window[0]} to {window[-1]}, fallback {why}"
    _, mean, _, value = worked
    return value, f"{rule} {window[0]} to {window[-1]}: mean {mean:.2f} + {LOOKBACK_SIGMA} sd"


def target_inputs(planned, usual, actuals, since):
    """How each floating target from `since` (YYYY-MM) on was worked out, for the views to show its work: per
    budget month and line, a row for each month its average takes in, with what the Line Item spent there
    (`usual`, the actuals the targets learn from), what lines marked one-off left out (`actuals` less `usual`),
    and the working's mean, spread, sigma and value. A target that fell back to the line's amount has none."""
    if planned is None or planned.empty:
        return pd.DataFrame(columns=INPUT_COLUMNS)
    spend, every = _spend_lookup(usual), _spend_lookup(actuals)
    out = []
    rows = planned[planned["rule"].isin(FLOATING) & (planned["month"] >= since)]
    for r in rows.to_dict("records"):
        line_item = str(r["line_item"]).strip()
        window = window_months(r["rule"], r["month"])
        worked = history(line_item, window, spend)
        if worked is None:
            continue
        values, mean, spread, value = worked
        for m, v in zip(window, values):
            out.append(
                {
                    "month": r["month"],
                    "line": r["line"],
                    "line_item": line_item,
                    "rule": r["rule"],
                    "input": m,
                    "spend": round(float(v), 2),
                    "left_out": round(float(every.get((line_item, m), v)) - float(v), 2),  # none known: none
                    "mean": round(mean, 2),
                    "spread": round(spread, 2),
                    "sigma": LOOKBACK_SIGMA,
                    "value": round(value, 2),
                }
            )
    return pd.DataFrame(out, columns=INPUT_COLUMNS)


def _not_spending(line_items):
    """Line Items that are not spending: transfers, uncategorized, and the income Group (pay, refunds...)."""
    out = {"", "transfer"}
    if line_items is not None and not line_items.empty:
        out |= set(line_items.loc[line_items["group"].astype(str).str.strip() == "income", "line_item"].astype(str))
    return out


def versus(targets_df, actuals, line_items=None):
    """Budget against actuals per month and Line Item: target, actual, remaining, and the highest priority.

    Transfers and income are not spending, so they are left out, and so is money coming in to a Line Item
    with no budget (a savings Line Item's shares sold, say).
    """
    t = targets_df.copy()
    if t.empty:
        return pd.DataFrame(columns=["month", "line_item", "group", "priority", "target", "actual", "remaining"])
    t["rank"] = t["priority"].map(lambda p: PRIORITY_ORDER.get(p, 3))
    by = t.groupby(["month", "line_item"], as_index=False).agg(target=("target", "sum"), rank=("rank", "min"))
    a = actuals.copy()
    a["spend"] = pd.to_numeric(a["spend"])
    a = a[~a["line_item"].astype(str).str.strip().isin(_not_spending(line_items))]
    a = a.groupby(["month", "line_item"], as_index=False)["spend"].sum().rename(columns={"spend": "actual"})
    months = set(by["month"])
    a = a[a["month"].isin(months)]
    out = by.merge(a, on=["month", "line_item"], how="outer").fillna({"target": 0.0, "actual": 0.0, "rank": 3})
    names = {v: k for k, v in PRIORITY_ORDER.items()}
    out["priority"] = out["rank"].astype(int).map(names)
    groups = {} if line_items is None or line_items.empty else dict(zip(line_items["line_item"], line_items["group"]))
    out["group"] = out["line_item"].map(lambda c: groups.get(c, ""))
    out["target"], out["actual"] = out["target"].round(2), out["actual"].round(2)
    out["remaining"] = (out["target"] - out["actual"]).round(2)
    out = out[~((out["target"] == 0) & (out["actual"] < 0))]  # money in to an unbudgeted Line Item (shares sold)
    return (
        out[["month", "line_item", "group", "priority", "target", "actual", "remaining"]]
        .sort_values(["month", "line_item"])
        .reset_index(drop=True)
    )


def sinking_funds(targets_df, actuals):
    """Each sinking-fund line's running balance within its year: set aside since January (or since the line
    began, that year), less what its Line Item spent. Each year starts from zero: nothing is carried over, so
    a year's fund is that year's budget against that year's spending.

    The Line Item's whole spending counts against the line, so a Line Item should have one sinking fund.
    """
    t = targets_df[targets_df["rule"] == "sinking_fund"]
    if t.empty:
        return pd.DataFrame(columns=["month", "line", "line_item", "set_aside", "spent", "balance"])
    spend = _spend_lookup(actuals)
    out = []
    for line, g in t.sort_values("month").groupby("line"):
        balance, year = 0.0, ""
        for row in g.to_dict("records"):
            if row["month"][:4] != year:  # a new year starts from zero
                balance, year = 0.0, row["month"][:4]
            spent = float(spend.get((row["line_item"], row["month"]), 0.0))
            balance += row["target"] - spent
            out.append(
                {
                    "month": row["month"],
                    "line": line,
                    "line_item": row["line_item"],
                    "set_aside": row["target"],
                    "spent": round(spent, 2),
                    "balance": round(balance, 2),
                }
            )
    return pd.DataFrame(out)
