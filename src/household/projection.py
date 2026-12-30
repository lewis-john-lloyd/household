"""This year's federal and Wisconsin tax, projected from pay stubs, equity sales and estimates.

Year to date comes from the latest stub of each employer. The rest of the year
is projected from what the stubs show is recurring:

  - regular paychecks every 14 days after the last one, through December 31 (a
    paycheck due January 1 is paid December 31). Paychecks beyond the 26th carry
    no benefit deductions, so their taxable wages are the full gross;
  - withholding on each by the Pub 15-T method plus the W-4 adjustment the latest
    stub shows (see withholding.py), unless a scenario replaces it;
  - recurring supplemental pay (monthly RSU vests: supplemental days in the last
    90 days worth over 1,000): each vest left in the grants' vesting schedule
    (vest_schedule) at the 12-month average share price, or without a schedule one a month at
    its recent average, scaled by the scenario's stock price change, withheld at
    the latest supplemental rate;
  - Wisconsin withholding on each regular paycheck under the WT-4 settings the
    Wisconsin backtest decoded from the latest one, and on each vest at its flat
    percentage (wisconsin.py).

Wisconsin tax uses Form 1 with the year's Wisconsin estimates (subtractions,
exemptions); itemized deduction and property tax inputs fall back to the federal
estimates.

Each scenario also reports the extra withholding per remaining paycheck (W-4
Step 4(c)) that would bring the federal balance to zero, on the paychecks of the
person and employer with the most paychecks left.

Elections (401(k), HSA, limited-purpose or health FSA, dependent-care FSA) are projected the same way and
compared with the year's limits, with what the stubs show so far: the after-tax
401(k) room under 415(c) is the mega backdoor Roth's.

return_lines lays both returns out line by line (Form 1040 and Wisconsin Form 1),
so the tax page shows the whole return. A year whose return is filed is laid out
by as_filed instead, from the return's own inputs, beside the filed lines.

A job is projected to December 31 until comp_events records the person's next job
(job_ends), and nothing is projected in a year that is over.

withholding_plan says what withholding lands the year on a refund of the target,
on no balance, and on owing the target: future vests withheld at a planned
supplemental rate, and the extra per paycheck (W-4 Step 4(c), and WT-4's
additional amount for Wisconsin) on the paychecks of the person and employer with
the most left.
"""

from datetime import date, timedelta

import pandas as pd

from . import care, jobs, tax, taxdata, valuation, wisconsin, withholding

PAY_INTERVAL = timedelta(days=14)
FULL_YEAR_PAYCHECKS = 26


def _num(series):
    return pd.to_numeric(series, errors="coerce").fillna(0.0)


def remaining_pay_dates(last, year):
    out, d = [], date.fromisoformat(last) + PAY_INTERVAL
    while d.year == year or (d == date(year + 1, 1, 1)):
        out.append(min(d, date(year, 12, 31)))
        d += PAY_INTERVAL
    return out


def _select(rows, kind, names=None, contains=None):
    sel = rows[rows["kind"] == kind]
    if names is not None:
        sel = sel[sel["stub_line"].isin(names)]
    if contains is not None and len(sel):
        sel = sel[sel["stub_line"].map(contains).astype(bool)]
    return sel


def _ytd(rows, kind, names=None, contains=None):
    """Largest year-to-date figure per matching line item, summed (YTD only grows)."""
    sel = _select(rows, kind, names, contains)
    return float(_num(sel["ytd_amount"]).groupby(sel["stub_line"]).max().sum()) if len(sel) else 0.0


def _current(rows, kind, names=None, contains=None):
    sel = _select(rows, kind, names, contains)
    return float(_num(sel["amount"]).sum()) if len(sel) else 0.0


def _is(*words, unless=()):
    def match(name):
        n = name.lower()
        return any(w in n for w in words) and not any(u in n for u in unless)

    return match


ELECTIVE = _is("401k", unless=("after", " at", "match"))
AFTER_TAX = _is("after-tax", "401k at")
HSA_EMPLOYEE = _is("hsa employee")
MEDICARE = _is("medicare", "med")
HSA_EMPLOYER = _is("hsa er update")
DEPENDENT_CARE = _is("fsa dependent", "dependent care")
HEALTH_FSA = _is("purpose fsa", "limited purpose", "lpfsa", "health fsa", "healthcare fsa", "medical fsa")
# pay that is no regular paycheck, by what its income line is called (taxlevers.one_off)
VEST_PAY = _is("stock unit", "rsu", "restricted stock", "stock award")
BONUS_PAY = _is("bonus")


def _medicare_rate(wages_so_far, year):
    p = taxdata.params(year)
    over = wages_so_far >= p["addl_medicare_withholding_threshold"]
    return p["medicare_rate"] + (p["addl_medicare_rate"] if over else 0.0)


def medicare_wages(withheld, year):
    """Medicare wages implied by Medicare tax withheld (employers add 0.9% above 200,000)."""
    p = taxdata.params(year)
    threshold = p["addl_medicare_withholding_threshold"]
    if withheld <= threshold * p["medicare_rate"]:
        return withheld / p["medicare_rate"]
    return (withheld + threshold * p["addl_medicare_rate"]) / (p["medicare_rate"] + p["addl_medicare_rate"])


def _add_medicare(out, wages, year):
    p = taxdata.params(year)
    threshold = p["addl_medicare_withholding_threshold"]
    below = max(min(wages, threshold - out["medicare_wages"]), 0)
    out["medicare_withheld"] += wages * p["medicare_rate"] + (wages - below) * p["addl_medicare_rate"]
    out["medicare_wages"] += wages


def employer_position(rows, backtest, year, overrides, wi_backtest=None, ended=False, ends=None):
    """Year to date and the rest of the year for one person at one employer. ended: the employer pays no
    more this year (the year is over), so the year is its year to date; ends: the date the job ends
    (job_ends), so no paycheck or vest on or after it is projected."""
    rows = rows[rows["pay_date"].astype(str).str[:4] == str(year)]
    bt = backtest[backtest["pay_date"].str[:4] == str(year)]
    wi_bt = wi_backtest if wi_backtest is not None else wisconsin.backtest(rows)
    wi_bt = wi_bt[wi_bt["pay_date"].str[:4] == str(year)]
    wi_regular = wi_bt[(wi_bt["kind"] == "regular") & wi_bt["settings"].notna()].sort_values("pay_date")
    wi_settings = wi_regular.iloc[-1]["settings"] if len(wi_regular) else None
    regular = bt[bt["kind"] == "regular"].sort_values("pay_date")
    # Taxable wages to date = gross to date less pre-tax deductions to date (not every stub
    # prints a year-to-date taxable figure).
    out = {
        "wages": _ytd(rows, "memo", ["Gross"]) - _ytd(rows, "pre_tax"),
        "federal_withheld": _ytd(rows, "tax", list(withholding.FIT_LINES)),
        "medicare_withheld": _ytd(rows, "tax", contains=MEDICARE),
        "state_withheld": _ytd(rows, "tax", contains=_is("state income", "wi")),
        "wi_withheld": _ytd(rows, "tax", list(wisconsin.WI_LINES)),
        "elective": _ytd(rows, "pre_tax", contains=ELECTIVE),
        "after_tax": _ytd(rows, "post_tax", contains=AFTER_TAX),
        "employer_401k": _ytd(rows, "employer", contains=_is("401k")),
        "hsa": _ytd(rows, "pre_tax", contains=HSA_EMPLOYEE) + _ytd(rows, "pre_tax", contains=HSA_EMPLOYER),
        "dependent_care": _ytd(rows, "pre_tax", contains=DEPENDENT_CARE),
        "health_fsa": _ytd(rows, "pre_tax", contains=HEALTH_FSA),
        "paychecks_left": 0,
        "vests_left": 0,
        "vest_wages_left": 0.0,
        "vests": [],  # (date, wages) of each vest still to come this year, soonest first
        "extra_withholding": 0.0,
        "notes": [],
    }
    out["ytd"] = {k: out[k] for k in ("elective", "after_tax", "employer_401k", "hsa", "dependent_care", "health_fsa")}
    out["wi_settings"] = wi_settings
    out["medicare_wages"] = medicare_wages(out["medicare_withheld"], year)
    # what the year's wages and withholding are made of, for the views to show under each line (WORKING_LINES)
    stubs_seen = rows["stub_id"].astype(str).nunique()
    through = rows["pay_date"].astype(str).max()[:10] if len(rows) else ""
    out["parts"] = []
    _parts(out, "so far", f"{stubs_seen} pay stub{'' if stubs_seen == 1 else 's'} through {through}", None)
    if regular.empty or ended:
        return out

    last = regular.iloc[-1]
    stub = rows[rows["stub_id"].astype(str) == str(last["stub_id"])]
    gross = _current(stub, "memo", ["Gross"])
    taxable = _current(stub, "memo", list(withholding.TAXABLE_MEMOS))
    gtl = _current(stub, "income", contains=withholding._is_group_term_life)
    adjustment = overrides.get("step4c", last["residual"])
    out["extra_withholding"] = float(adjustment)
    medicare_base = _current(stub, "tax", contains=MEDICARE) / _medicare_rate(out["medicare_wages"], year)
    dates = [d for d in remaining_pay_dates(last["pay_date"], year) if ends is None or d < ends]
    done = len(regular["pay_date"].unique())
    before = _so_far(out)
    for n, _ in enumerate(dates, start=done + 1):
        full = n > FULL_YEAR_PAYCHECKS
        wages = gross if full else taxable
        out["wages"] += wages
        out["federal_withheld"] += withholding.regular_withholding(wages - gtl, 26, year) + adjustment
        _add_medicare(out, gross if full else medicare_base, year)
        if not full:
            out["elective"] += _current(stub, "pre_tax", contains=ELECTIVE)
            out["after_tax"] += _current(stub, "post_tax", contains=AFTER_TAX)
            out["employer_401k"] += _current(stub, "employer", contains=_is("401k"))
            out["hsa"] += _current(stub, "pre_tax", contains=HSA_EMPLOYEE)
            out["dependent_care"] += _current(stub, "pre_tax", contains=DEPENDENT_CARE)
            out["health_fsa"] += _current(stub, "pre_tax", contains=HEALTH_FSA)
        state = _current(stub, "tax", contains=_is("state income", "wi"))
        if wi_settings is not None:
            wi = wisconsin.regular_withholding(wages - gtl, 26, year, *wi_settings)
            out["wi_withheld"] += wi
            state += wi - _current(stub, "tax", list(wisconsin.WI_LINES))
        out["state_withheld"] += state
    out["paychecks_left"] = len(dates)
    out["pay_dates"] = [d.isoformat() for d in dates]
    if len(dates) + done > FULL_YEAR_PAYCHECKS:
        out["notes"].append(f"{len(dates) + done} paychecks this year; the 27th carries no deductions")
    if dates:
        _parts(
            out,
            "paychecks",
            f"{len(dates)} more paycheck{'' if len(dates) == 1 else 's'} like the latest, of {str(last['pay_date'])[:10]}"
            + (f", each with {adjustment:,.2f} extra withheld" if adjustment else "")
            + ("; the 27th carries no deductions" if len(dates) + done > FULL_YEAR_PAYCHECKS else ""),
            before,
        )
    before = _so_far(out)

    supplemental = bt[(bt["kind"] == "supplemental")].copy()
    recent = supplemental[
        pd.to_datetime(supplemental["pay_date"]) > pd.Timestamp(last["pay_date"]) - pd.Timedelta(days=90)
    ]
    by_day = recent.groupby("pay_date")["base"].sum()
    vest_days = by_day[by_day > jobs.VEST_SIZED]
    latest = latest_rate(supplemental)
    history = rate_history(supplemental)
    if latest:
        out["stub_rate"] = latest  # (rate, day): what the latest stub was withheld at
        out["rate_history"] = history  # the rate over time, as this job's stubs show it
    stub_rate = latest[0] if latest else None
    scheduled = overrides.get("vests") or {}
    if len(vest_days) >= 1 and scheduled.get("schedule") and scheduled.get("price"):
        # the grants' vesting schedule: each vest after the latest paid, this year, before the job ends
        latest_vest = date.fromisoformat(vest_days.index.max()[:10])
        price = float(scheduled["price"]) * overrides.get("stock_price", 1.0)
        by_date = {}
        for day, shares in scheduled["schedule"]:
            d = date.fromisoformat(str(day)[:10])
            if d > latest_vest and d.year == year and (ends is None or d < ends):
                by_date[d] = by_date.get(d, 0.0) + float(shares)
        rate = overrides.get("supplemental_rate", stub_rate)
        # each vest at the rate in force on its day (the stubs' history and the elections, rates_over_time),
        # unless the question asks for one rate
        elected = None if "supplemental_rate" in overrides else rates_over_time(history, scheduled.get("rates"))
        held = 0.0
        for _day, shares in sorted(by_date.items()):
            amount = shares * price
            out["wages"] += amount
            held += amount * rate_on(elected, _day.isoformat(), rate)
            if wi_settings is not None:
                wi = amount * wisconsin.flat_rate(amount, 26)
                out["wi_withheld"] += wi
                out["state_withheld"] += wi
            _add_medicare(out, amount, year)
        out["federal_withheld"] += held
        out["vests_left"] = len(by_date)
        out["vest_wages_left"] = sum(by_date.values()) * price
        out["vests"] = [(d.isoformat(), shares * price) for d, shares in sorted(by_date.items())]
        if elected and out["vest_wages_left"]:
            rate = round(held / out["vest_wages_left"], 4)  # what they come to together, for the plan's arithmetic
        out["vest_rate"] = rate
        out["notes"].append(
            f"{len(by_date)} more scheduled vests, {sum(by_date.values()):,.0f} shares at about "
            f"{price:,.2f}, withheld at {percent(rate)}"
        )
        _parts(out, "vests", out["notes"][-1] + ", from the vesting schedule", before)
    elif len(vest_days) >= 2:
        latest_vest = date.fromisoformat(vest_days.index.max()[:10])
        # a vest on the same day of each month after the latest, before the job ends
        days = [date(year, m, min(latest_vest.day, 28)) for m in range(latest_vest.month + 1, 13)]
        days = [d for d in days if ends is None or d < ends]
        months_left = len(days)
        amount = float(vest_days.mean()) * overrides.get("stock_price", 1.0)
        rate = overrides.get("supplemental_rate", stub_rate)
        out["wages"] += amount * months_left
        out["federal_withheld"] += amount * months_left * rate
        if wi_settings is not None:
            wi = amount * months_left * wisconsin.flat_rate(amount, 26)
            out["wi_withheld"] += wi
            out["state_withheld"] += wi
        for _ in range(months_left):
            _add_medicare(out, amount, year)
        out["vests_left"] = months_left
        out["vest_wages_left"] = amount * months_left
        out["vests"] = [(d.isoformat(), amount) for d in days]
        out["vest_rate"] = rate
        out["notes"].append(f"{months_left} more monthly vests of about {amount:,.0f} at {percent(rate)}")
        _parts(out, "vests", out["notes"][-1] + ", from the recent vests (no schedule on file)", before)
    return out


# the lines a person's year adds up to, and the figure of theirs each one is: the Taxes page shows each
# line's parts beneath it (tax_inputs in Reports)
WORKING_LINES = {"1z": "wages", "25a": "federal_withheld", "wi_withheld": "wi_withheld"}
WORKING_COLUMNS = ["key", "person", "employer", "part", "amount", "detail"]


def _so_far(out):
    return {k: out[k] for k in WORKING_LINES.values()}


def _parts(out, part, detail, before):
    """Record what `part` added to each working line since `before` (None: the whole of it so far)."""
    for key, name in WORKING_LINES.items():
        amount = out[name] - (before[name] if before else 0.0)
        if abs(amount) >= 0.005:
            out["parts"].append({"key": key, "part": part, "amount": round(float(amount), 2), "detail": detail})


def working(year, pos, sales, facts, booked=None):
    """Each projected line's parts (WORKING_COLUMNS): every person's and employer's wages and withholding so far
    and still to come (employer_position), the year's capital gains by term, each figure the books or a home's
    records gave (booked: taxbook.booked, its "sources"), what is taken from last year's return (carried), and
    the estimates the return uses from return_facts, each with where it comes from. An estimate a booked figure
    stands in for is not a part: it is not used."""
    out = []
    used = {k: v for k, v in ((booked or {}).get("sources") or {}).items() if k in BOOKED and k in booked}
    for key, (part, detail) in used.items():
        amount = float(booked[key])
        if key == "wi_exemptions" and int(year) in taxdata.PARAMS:  # a count: its line is that many exemptions
            amount *= taxdata.params(int(year))["wi_exemption"]
        row = {"key": key, "person": "", "employer": "", "part": part, "amount": round(amount, 2)}
        out.append({**row, "detail": detail})
    for key, amount in carried(year, facts, booked).items():
        row = {"key": key, "person": "", "employer": "", "part": LAST_YEAR, "amount": round(amount, 2)}
        out.append({**row, "detail": f"the same as {int(year) - 1}'s return, until you change it"})
    for (person, employer), p in pos.items():
        for part in p.get("parts", []):
            out.append({"person": person, "employer": employer, **part})
    if sales is not None and not sales.empty:
        sold = sales[sales["sale_date"].astype(str).str[:4] == str(year)]
        long_term = sold["term"] == "long_term"
        for label, rows in (("short-term", sold[~long_term]), ("long-term", sold[long_term])):
            if len(rows):
                out.append(
                    {
                        "key": "7a",
                        "person": "",
                        "employer": "",
                        "part": label,
                        "amount": round(float(_num(rows["gain"]).sum()), 2),
                        "detail": f"{len(rows)} sale{'' if len(rows) == 1 else 's'} on Form 8949",
                    }
                )
    if facts is not None and not facts.empty:
        settled = tax.estimates_in_force(facts)
        est = settled[(settled["year"].astype(str) == str(year)) & (settled["kind"] == "estimate")]
        for r in est.to_dict("records"):
            if str(r["key"]) in used:
                continue
            doc, note = str(r.get("source_doc", "") or "").strip(), str(r.get("note", "") or "").strip()
            where = note if doc in ("", tax.FROM_VIEWS) else doc
            out.append(
                {
                    "key": str(r["key"]),
                    "person": str(r.get("person", "") or ""),
                    "employer": "",
                    "part": "estimate",
                    "amount": round(float(_num(pd.Series([r["value"]])).iloc[0]), 2),
                    # one set from the views says so (its note carries the day); one in return_facts names its doc
                    "detail": (note or "set from the views")
                    if doc == tax.FROM_VIEWS
                    else "your estimate in return_facts" + (f": {where}" if where else ""),
                }
            )
    return pd.DataFrame(out, columns=WORKING_COLUMNS)


SCENARIOS = {
    "as is": {},
    "no extra withholding": {"step4c": 0.0},
    "no extra, 22% on vests": {"step4c": 0.0, "supplemental_rate": 0.22},
    "stock 20% lower": {"stock_price": 0.8},
    "stock 20% higher": {"stock_price": 1.2},
}


def break_even_extra(pos, owe):
    """Per-paycheck extra withholding that brings the federal balance to zero, or None.

    The change goes on the paychecks of the person and employer with the most left;
    it cannot go below zero.
    """
    left = [v for v in pos.values() if v["paychecks_left"]]
    if not left:
        return None
    v = max(left, key=lambda p: p["paychecks_left"])
    return round(max(v["extra_withholding"] + owe / v["paychecks_left"], 0.0), 2)


_same_employer = jobs.same_employer


def job_ends(comp_events, person, employer, first, last):
    """The date a person's job at an employer ends, from comp_events, or None while it goes on.

    A job goes on until the person's next job change: its stint starts at the latest comp_events row for
    this employer on or before its last stub (or at its first stub this year, when no row names it), and
    ends at the first row after that start for another employer. A raise at the same employer ends nothing.
    """
    if comp_events is None or comp_events.empty:
        return None
    mine = comp_events[comp_events["person"].astype(str) == str(person)].copy()
    mine["effective"] = mine["effective"].astype(str).str[:10]
    mine = mine[mine["effective"].str.match(r"\d{4}-\d{2}-\d{2}$")].sort_values("effective")
    here = mine["employer"].map(lambda e: _same_employer(e, employer))
    starts = mine[here & (mine["effective"] <= last.isoformat())]["effective"]
    start = starts.iloc[-1] if len(starts) else first.isoformat()
    after = mine[~here & (mine["effective"] > start)]
    return date.fromisoformat(after["effective"].iloc[0]) if len(after) else None


def positions(paystubs, year, overrides=None, comp_events=None, job_rows=None):
    """employer_position for every person and employer with stubs this year.

    A job is projected to December 31 until its own record says it ended (job_rows, the ledger's jobs) or,
    with no record of an end, comp_events says the person changed jobs (job_ends); and none in a year before
    the latest stub's (that year is over).
    """
    backtest = withholding.backtest(paystubs)
    wi_backtest = wisconsin.backtest(paystubs)
    latest = date.fromisoformat(str(paystubs["pay_date"].astype(str).max())[:10])
    year_rows = paystubs[paystubs["pay_date"].astype(str).str[:4] == str(year)]
    out = {}
    for (person, employer), rows in year_rows.groupby(["person", "employer"]):
        mine = lambda b, person=person, employer=employer: b[(b["person"] == person) & (b["employer"] == employer)]  # noqa: E731
        paid = rows["pay_date"].astype(str).str[:10]
        first, last = date.fromisoformat(paid.min()), date.fromisoformat(paid.max())
        # the job's own record says when it ended; with none, a later job in comp_events does
        recorded = jobs.terms(job_rows, person, employer).get("ended", "")
        ends = date.fromisoformat(recorded[:10]) if recorded else job_ends(comp_events, person, employer, first, last)
        out[(person, employer)] = employer_position(
            rows, mine(backtest), year, overrides or {}, mine(wi_backtest), ended=year < latest.year, ends=ends
        )
        if ends is not None and year == latest.year:
            why = "the job's record" if recorded else "a new job in comp_events"
            out[(person, employer)]["notes"].append(f"ends {ends.isoformat()} ({why}): nothing projected from then")
    return out


def scheduled_vests(schedule, vested=None, prices=None):
    """The projection's vests: each share award's schedule in force (parsers/schwab_awards.in_force; an option's
    vesting is no income, so options are left out) and a share price: the 12-month moving average of the
    vests' fair market values (equity_vests) and the closes of the grants' symbol (prices), the last of each
    month in the year to the latest price averaged, so a month's swing doesn't move the projection; None with
    no schedule or no price."""
    from .parsers import schwab_awards

    s = schwab_awards.in_force(schedule)
    s = s[s["award_type"].astype(str).str.upper().isin(schwab_awards.SHARE_AWARDS)]  # an option's vest is not pay
    if s.empty:
        return None
    seen = []
    if vested is not None and len(vested):
        v = vested.assign(fmv=_num(vested["fmv"]))
        v = v[v["fmv"] > 0]
        seen += list(zip(v["vest_date"].astype(str), v["fmv"]))
    if prices is not None and len(prices):
        p = prices[prices["symbol"].isin(set(s["symbol"]))].assign(
            close=lambda d: pd.to_numeric(d["close"], errors="coerce")
        )
        p = p.dropna(subset=["close"])  # a date GOOGLEFINANCE had no close for is no price
        seen += list(zip(p["date"].astype(str), p["close"]))
    if not seen:
        return None
    latest_day, latest = max(seen)
    # the 12-month moving average: the last price of each of the twelve months to the latest one's, averaged
    last = date.fromisoformat(str(latest_day)[:10])
    start = f"{last.year - 1:04d}-{last.month:02d}"  # the month a year before, left out: twelve months in all
    by_month = {}
    for day, price in sorted(seen):
        if str(day)[:7] > start:
            by_month[str(day)[:7]] = float(price)
    return {
        "schedule": list(zip(s["vest_date"].astype(str), _num(s["shares"]))),
        "price": round(sum(by_month.values()) / len(by_month), 2),
        "months": len(by_month),
        "latest": float(latest),
        "price_date": str(latest_day),
    }


# the federal_return inputs a household estimate feeds: the ones it reads that no stub, vest or sale gives the
# projection (inputs_for sets wages, withholding, Medicare and capital gains itself). The views offer these to
# add an estimate for (TAX_ESTIMATES in web/src/page/taxes.ts, held to this by tests/test_tax_estimates.py).
ESTIMABLE = (
    "taxable_interest",
    "ordinary_dividends",
    "qualified_dividends",
    "ira_taxable",
    "pension_taxable",
    "other_income",
    "adjustments",
    "mortgage_interest",
    "real_estate_tax",
    "state_income_tax",
    "charity",
    "nonrefundable_credits",
    "estimated_payments",
    "additional_tax_5329",
    # Wisconsin's own additions and subtractions, apart from those worked out from the books (Schedule CS and PS)
    "wi_additions",
    "wi_subtractions",
)


BOOKED = (
    "charity",
    "mortgage_interest",
    "real_estate_tax",
    "taxable_interest",
    "ordinary_dividends",
    # Wisconsin's Schedule CS, worked out from the education accounts (education.py). Each is its own input to
    # the Wisconsin return, beside any wi_subtractions or wi_additions typed as an estimate: a typed
    # wi_subtractions that already holds college savings counts them twice, and inputs_for's notes say so
    "wi_college_savings",
    "wi_college_addback",
    "wi_private_tuition",  # Schedule PS, from the tuition Line Items that are a child's own (education.py)
    "wi_exemptions",  # one for each of the household's people
)

# What a year takes from last year's return when neither the books nor an estimate gives it: the figures that
# tend to stand from one year to the next. Each is shown as such on its line and changed there, which makes
# it an estimate. Left out on purpose: what the stubs, vests and sales give; credits, which the care credit is
# worked into; payments; one year's penalty; and Wisconsin's exemptions, which the household's people give.
CARRIED = (
    "taxable_interest",
    "ordinary_dividends",
    "qualified_dividends",
    "ira_taxable",
    "pension_taxable",
    "other_income",
    "adjustments",
    "mortgage_interest",
    "real_estate_tax",
    "charity",
    "wi_additions",
    "wi_subtractions",
)
LAST_YEAR = "last year"  # the part of a line that is last year's figure
OTHER = ("wi_additions", "wi_subtractions")  # Wisconsin's, typed or carried: shown even when nothing


def carried(year, facts, booked=None):
    """{key: amount}: last year's return figure for each of CARRIED that this year has neither a booked figure
    nor an estimate for. Nothing until last year's return is in return_facts."""
    if facts is None or facts.empty or not has_return(facts, int(year) - 1):
        return {}
    settled = tax.estimates_in_force(facts)
    mine = settled[(settled["year"].astype(str) == str(year)) & (settled["kind"] == "estimate")]
    have = set(mine["key"].astype(str)) | {k for k in BOOKED if k in (booked or {})}
    last = tax.inputs_from_facts(facts, int(year) - 1)
    return {k: float(last[k]) for k in CARRIED if k not in have and float(last.get(k, 0) or 0)}


def inputs_for(year, paystubs, sales, facts, overrides=None, comp_events=None, vests=None, booked=None, job_rows=None):
    """federal_return inputs for the year: stubs plus projection, equity sales, estimates. vests: the grants'
    schedule and the share price ({"schedule": [(vest_date, shares)], "price": p}), for the vests left.
    booked: the year's figures as the books have them (taxbook.booked): each of BOOKED it holds stands in for
    the typed estimate, and its care figures earn the dependent care credits (care.credit), federal into
    nonrefundable_credits and Wisconsin's as wi_care_credit, with the working in care_credit."""
    overrides = {**(overrides or {}), **({"vests": vests} if vests else {})}
    pos = positions(paystubs, year, overrides, comp_events, job_rows)
    sales = sales[sales["sale_date"].astype(str).str[:4] == str(year)] if not sales.empty else sales
    gain = _num(sales["gain"]) if not sales.empty else pd.Series(dtype=float)
    term = sales["term"] if not sales.empty else pd.Series(dtype=str)
    i = tax.inputs_from_facts(tax.estimates_in_force(facts), year, kinds=("estimate",)) if not facts.empty else {}
    i.pop("ss_withheld_by_person", None)
    earned = {}
    for (person, _), p in pos.items():
        earned[person] = earned.get(person, 0.0) + p["wages"]
    i["wi_earned_income_by_person"] = sorted(earned.items())
    i["wi_withheld"] = sum(p["wi_withheld"] for p in pos.values())
    i.update(
        {
            "wages": sum(p["wages"] for p in pos.values()),
            "federal_withheld": sum(p["federal_withheld"] for p in pos.values()),
            "medicare_wages": sum(p["medicare_wages"] for p in pos.values()),
            "medicare_withheld": sum(p["medicare_withheld"] for p in pos.values()),
            "capital_gain_short": float(gain[term != "long_term"].sum()),
            "capital_gain_long": float(gain[term == "long_term"].sum()),
        }
    )
    i["state_income_tax"] = i.get("state_income_tax", 0) or sum(p["state_withheld"] for p in pos.values())
    booked = booked or {}
    i.update({k: float(booked[k]) for k in BOOKED if k in booked})
    i.update(carried(year, facts, booked))
    if booked.get("care_persons"):
        agi = tax.federal_return(i, year)["11a"]  # the credit's rate turns on income, which no credit changes
        benefits = sum(p.get("dependent_care", 0.0) for p in pos.values())
        i["care_credit"] = care.credit(
            booked.get("care_expenses", 0.0), booked["care_persons"], benefits, list(earned.values()), agi, year
        )
        i["nonrefundable_credits"] = float(i.get("nonrefundable_credits", 0) or 0) + i["care_credit"]["federal"]
        i["wi_care_credit"] = i["care_credit"]["wi"]
    return i, pos


def project(year, paystubs, sales, facts, comp_events=None, vests=None, booked=None, job_rows=None):
    """Projected lines per scenario, plus the safe-harbor target from last year's return.

    Returns (summary, notes, detail, parts): one summary row per scenario, the notes, every line of both
    returns as things stand (return_lines), each beside the filed value once the year's return is in
    return_facts, and the parts the lines as things stand are made of (working).
    """
    rows, detail = [], []
    filed = facts[(facts["year"].astype(str) == str(year)) & (facts["kind"] == "filed")] if not facts.empty else facts
    filed = dict(zip(filed["key"], _num(filed["value"]))) if len(filed) else {}
    prior = (
        facts[(facts["year"].astype(str) == str(year - 1)) & (facts["kind"] == "filed")] if not facts.empty else facts
    )
    prior_lines = dict(zip(prior["key"], _num(prior["value"]))) if len(prior) else {}
    harbor = tax.safe_harbor(prior_lines["24"], prior_lines.get("11a", 0)) if "24" in prior_lines else None
    notes, parts = [], pd.DataFrame(columns=WORKING_COLUMNS)
    for name, overrides in SCENARIOS.items():
        i, pos = inputs_for(year, paystubs, sales, facts, overrides, comp_events, vests, booked, job_rows)
        r = tax.federal_return(i, year)
        w = wisconsin.wisconsin_return({**i, "federal_agi": r["11a"]}, year)
        if name == "as is":
            notes = [f"{p}/{e}: {n}" for (p, e), v in pos.items() for n in v["notes"]]
            notes += _wisconsin_notes(year)
            parts = working(year, pos, sales, facts, booked)
        if name == "as is":  # the forms show the year as it stands; scenarios differ only in their totals
            for order, row in enumerate(return_lines(i, r, w, year)):
                detail.append({"scenario": name, "order": order, **row, "filed": filed.get(row["key"])})
        rows.append(
            {
                "scenario": name,
                "agi": r["11a"],
                "deduction": r["12e"],
                "taxable": r["15"],
                "total_tax": r["24"],
                "withheld": r["33"],
                "owe_or_refund": r["37"],
                "safe_harbor": harbor,
                "safe_harbor_met": None if harbor is None else r["25a"] + r["25c"] >= harbor,
                "extra_to_break_even": break_even_extra(pos, r["37"]),
                "wi_taxable": w["wi_taxable"],
                "wi_tax": w["wi_net_tax"],
                "wi_withheld": w["wi_withheld"],
                "wi_owe_or_refund": w["wi_owe_or_refund"],
            }
        )
    return pd.DataFrame(rows), notes, pd.DataFrame(detail, columns=DETAIL_COLUMNS), parts


FEDERAL = "Form 1040"


def percent(rate):
    """A rate in words, to the hundredth of a point an election is made to: 35%, 31.25%."""
    return f"{round(float(rate) * 100, 2):g}%"


def latest_rate(supplemental):
    """(rate, day) of the latest supplemental pay in a backtest's supplemental rows: what was withheld of it
    that day, as a share. A day with a vest or a bonus on it (jobs.big_days) is taken before a later
    day with only a small payment, which payroll does not always withhold at the elected rate. None with no
    supplemental pay. This is the rate in force when no election is recorded for a day: the one rate, not an
    average over stubs withheld at different elections."""
    days = jobs.big_days(supplemental)
    if days.empty:
        return None
    day = days.index.max()
    return round(float(days.at[day, "withheld"] / days.at[day, "base"]), 4), day


def rate_history(supplemental, tolerance=0.005):
    """[(day, rate)]: the rate supplemental pay was withheld at over time, read from the stubs themselves (a
    backtest's supplemental rows for one job): the first day at each rate, in date order. A stub is the record of
    what payroll did, so the history needs no one to write it down, and an election kept in the settings is only
    for a change no stub shows yet. Days with a vest or a bonus on them make the series when there are any
    (jobs.big_days): a small payment is not always withheld at the elected rate."""
    out = []
    for day, row in jobs.big_days(supplemental).iterrows():
        rate = round(float(row["withheld"] / row["base"]), 4)
        if not out or abs(rate - out[-1][1]) > tolerance:
            out.append((str(day), rate))
    return out


def rates_over_time(history, elections):
    """[(day, rate, "stub" or "election")] in date order: what the stubs show (rate_history) with the elections
    recorded for the job (jobs.elections). The latest on or before a day is the rate in force on it, so an election stands from
    its day until a later stub says otherwise, and a stub's rate from its day until an election or a stub after."""
    both = [(d, r, "stub") for d, r in history or []] + [(d, r, "election") for d, r in elections or []]
    return sorted(both, key=lambda e: (e[0], e[2] == "election"))


def rate_in_force(over_time, day, floor=None):
    """(rate, where it comes from) for supplemental pay on a day, from rates_over_time: "election <its day>" or
    "stub <the day the stubs first showed it>", or the rate with nothing to go on and "none"."""
    hit = [e for e in over_time or [] if e[0] <= str(day)[:10]]
    if not hit:
        return floor, "none"
    return hit[-1][1], f"{hit[-1][2]} {hit[-1][0]}"


def rate_on(rates, day, default=None):
    """The rate in force on a day: the latest dated on or before it ((day, rate, ...) in date order), default
    when there is none."""
    hit = [e[1] for e in rates or [] if e[0] <= str(day)[:10]]
    return hit[-1] if hit else default


def election_checks(year, paystubs, backtest, elections, tolerance=0.005):
    """[(pay_date, person, withheld at, elected, what it was)] for each supplemental stub of the year, a vest's
    or a bonus's, that was withheld at another rate than its own job's election in force that day says
    (elections: jobs.elections, by job): the election was not applied at payroll, or the record of it here is
    not what was elected. A stub from before a job's first election, or of a job with none, is held to nothing."""
    if not elections or backtest is None or backtest.empty:
        return []
    bt = backtest[(backtest["pay_date"].astype(str).str[:4] == str(year)) & (backtest["kind"] == "supplemental")]
    ids = paystubs["stub_id"].astype(str)
    out = []
    for s in bt.sort_values("pay_date", kind="stable").to_dict("records"):
        elected = rate_on(jobs.elections_of(elections, s["person"], s["employer"]), s["pay_date"])
        if elected is None or not float(s["base"]):
            continue
        at = float(s["withheld"]) / float(s["base"])
        if abs(at - elected) > tolerance:
            vest = _current(paystubs[ids == str(s["stub_id"])], "income", contains=VEST_PAY) > 0
            out.append(
                (
                    str(s["pay_date"])[:10],
                    str(s["person"]),
                    round(at, 4),
                    elected,
                    "vest" if vest else "supplemental pay",
                )
            )
    return out


WISCONSIN = "Wisconsin Form 1"
DETAIL_COLUMNS = ["scenario", "order", "form", "line", "key", "label", "value", "filed"]


def _adder(out):
    def add(form, line, key, label, value, always=True):
        if always or value:
            out.append(
                {
                    "form": form,
                    "line": line,
                    "key": key,
                    "label": label,
                    "value": round(float(value), 4 if key in RATIO_KEYS else 2),
                }
            )

    return add


def federal_lines(i, r, year):
    """Form 1040 line by line, as a person reads it: form, line number, key (the return_facts key a filed
    value is stored under), label and value. Inputs a return only shows when they are not zero (interest,
    dividends, IRA distributions) are left out when they are."""
    g = lambda k: float(i.get(k, 0) or 0)  # noqa: E731
    itemized = r["12e"] > taxdata.params(year)["standard_deduction_mfj"]
    out = []
    add = _adder(out)
    add(FEDERAL, "1z", "1z", "Wages (W-2 box 1)", r["1z"])
    add(FEDERAL, "2b", "taxable_interest", "Taxable interest", g("taxable_interest"), always=False)
    add(FEDERAL, "3a", "qualified_dividends", "Qualified dividends", g("qualified_dividends"), always=False)
    add(FEDERAL, "3b", "ordinary_dividends", "Ordinary dividends", g("ordinary_dividends"), always=False)
    add(FEDERAL, "4b", "ira_taxable", "IRA distributions, taxable", g("ira_taxable"), always=False)
    add(FEDERAL, "7", "7a", "Capital gain or loss", r["7a"])
    add(FEDERAL, "Sch D 7", "capital_gain_short", "of which short-term", g("capital_gain_short"), always=False)
    add(FEDERAL, "Sch D 15", "capital_gain_long", "of which long-term", g("capital_gain_long"), always=False)
    add(FEDERAL, "8", "other_income", "Other income", g("other_income"), always=False)
    add(FEDERAL, "9", "9", "Total income", r["9"])
    add(FEDERAL, "10", "adjustments", "Adjustments to income", g("adjustments"), always=False)
    add(FEDERAL, "11", "11a", "Adjusted gross income", r["11a"])
    add(FEDERAL, "12", "12e", "Itemized deductions" if itemized else "Standard deduction", r["12e"])
    if itemized:
        add(FEDERAL, "Sch A 5e", "schA_5e", "state and local taxes, capped", r["schA_5e"])
        add(FEDERAL, "Sch A 8a", "mortgage_interest", "mortgage interest", g("mortgage_interest"), always=False)
        add(FEDERAL, "Sch A 11", "charity", "gifts to charity", g("charity"), always=False)
    add(FEDERAL, "15", "15", "Taxable income", r["15"])
    add(FEDERAL, "16", "16", "Tax", r["16"])
    add(FEDERAL, "20", "20", "Credits", r["20"], always=False)
    add(FEDERAL, "22", "22", "Tax after credits", r["22"])
    add(FEDERAL, "Sch 2 11", "s2_11", "Additional Medicare Tax", r["s2_11"])
    add(FEDERAL, "Sch 2 12", "s2_12", "Net investment income tax", r["s2_12"])
    add(FEDERAL, "23", "23", "Other taxes", r["23"])
    add(FEDERAL, "24", "24", "Total tax", r["24"])
    add(FEDERAL, "25a", "25a", "Withheld, W-2s", r["25a"])
    add(FEDERAL, "25c", "25c", "Withheld, Additional Medicare Tax", r["25c"])
    add(FEDERAL, "26", "estimated_payments", "Estimated payments", g("estimated_payments"), always=False)
    add(FEDERAL, "31", "31", "Excess Social Security withheld", r["31"], always=False)
    add(FEDERAL, "33", "33", "Total payments", r["33"])
    add(FEDERAL, "34 or 37", "37", "Refund" if r["37"] < 0 else "Amount owed", abs(r["37"]))
    return out


def wisconsin_lines(w, year):
    """Wisconsin Form 1 (a full-year resident's) line by line."""
    out = []
    add = _adder(out)
    for key, label in (
        ("wi_additions", "Other additions"),
        ("wi_college_addback", "College savings added back (Schedule CS)"),
        ("wi_subtractions", "Other subtractions"),
        ("wi_college_savings", "College savings subtracted (Schedule CS)"),
        ("wi_private_tuition", "Private school tuition subtracted (Schedule PS)"),
    ):
        # one typed as nothing still shows, so there is a line to change it on
        add(WISCONSIN, "", key, label, w.get(key, 0), always=key in OTHER and key in w)
    for key, label in (
        ("wi_income", "Wisconsin income"),
        ("wi_standard_deduction", "Standard deduction"),
        ("wi_exemptions", "Exemptions"),
        ("wi_taxable", "Taxable income"),
        ("wi_tax", "Tax"),
        ("wi_itemized_credit", "Itemized deduction credit"),
        ("wi_school_property_credit", "School property tax credit"),
        ("wi_married_couple_credit", "Married couple credit"),
        ("wi_net_tax", "Net tax"),
        ("wi_withheld", "Wisconsin tax withheld"),
    ):
        add(WISCONSIN, taxdata.form_line(year, key)[0], key, label, w.get(key, 0))
    refund = w["wi_owe_or_refund"] < 0
    add(
        WISCONSIN,
        taxdata.form_line(year, "wi_overpaid" if refund else "wi_owe")[0],
        "wi_owe_or_refund",
        "Refund" if refund else "Amount owed",
        abs(w["wi_owe_or_refund"]),
    )
    return out


# Form 1NPR (a part-year resident's) and PA-40: the keys are the line numbers, as in return_facts
WISCONSIN_NPR = "Wisconsin Form 1NPR"
NPR_LINES = (
    ("32", "Wisconsin share of income"),
    ("34c", "Standard deduction"),
    ("36c", "Exemptions"),
    ("37", "Taxable income"),
    ("38", "Tax on all income"),
    ("39", "Tax on the Wisconsin share"),
    ("40", "Itemized deduction credit"),
    ("43c", "School property tax credit"),
    ("45", "Tax after those credits"),
    ("48", "Married couple credit"),
    ("52", "Net tax"),
    ("58", "Wisconsin tax withheld"),
)
PENNSYLVANIA = "Pennsylvania PA-40"
PA_LINES = (
    ("9", "Total PA taxable income"),
    ("11", "Adjusted PA taxable income"),
    ("12", "Tax"),
    ("13", "PA tax withheld"),
    ("22", "Resident credit"),
    ("24", "Total payments and credits"),
)
RATIO_KEYS = ("wi1npr_32",)  # a share, not dollars


def wisconsin_npr_lines(w):
    out = []
    add = _adder(out)
    for line, label in NPR_LINES:
        add(WISCONSIN_NPR, line, f"wi1npr_{line}", label, w[f"wi1npr_{line}"])
    if w["wi1npr_73"]:
        add(WISCONSIN_NPR, "73", "wi1npr_73", "Amount owed", w["wi1npr_73"])
    else:
        add(WISCONSIN_NPR, "70", "wi1npr_70", "Refund", w["wi1npr_70"])
    return out


def pennsylvania_lines(pa):
    out = []
    add = _adder(out)
    for line, label in PA_LINES:
        add(PENNSYLVANIA, line, f"pa40_{line}", label, pa[f"pa40_{line}"])
    if pa["pa40_26"]:
        add(PENNSYLVANIA, "26", "pa40_26", "Amount owed", pa["pa40_26"])
    else:
        add(PENNSYLVANIA, "29", "pa40_29", "Refund", pa["pa40_29"])
    return out


def return_lines(i, r, w, year):
    """Form 1040 and Wisconsin Form 1 line by line, for a year projected from stubs."""
    return federal_lines(i, r, year) + wisconsin_lines(w, year)


def has_return(facts, year):
    """Whether return_facts holds the year's return inputs (the figures the filed return was made from)."""
    return not facts.empty and ((facts["year"].astype(str) == str(year)) & (facts["kind"] == "input")).any()


def as_filed(year, facts):
    """A filed year's returns line by line, computed from the return's own inputs in return_facts (the
    W-2s and the other figures on it), each beside the filed line: Form 1040, then Wisconsin Form 1 or
    Form 1NPR and PA-40 when the inputs have them. The same computation tax_check compares."""
    from . import pennsylvania

    i = tax.inputs_from_facts(facts, year)
    r = tax.federal_return(i, year)
    lines = federal_lines(i, r, year)
    if tax.has_wisconsin(i):
        w = wisconsin.wisconsin_return({**i, "federal_agi": r["11a"]}, year)
        lines += wisconsin_npr_lines(w) if "wi_income" in i else wisconsin_lines(w, year)
    if pennsylvania.has_pennsylvania(i):
        lines += pennsylvania_lines(pennsylvania.pa_return(i, year))
    filed = facts[(facts["year"].astype(str) == str(year)) & (facts["kind"] == "filed")]
    filed = dict(zip(filed["key"], _num(filed["value"])))
    return pd.DataFrame(
        [{"scenario": "as is", "order": n, **row, "filed": filed.get(row["key"])} for n, row in enumerate(lines)],
        columns=DETAIL_COLUMNS,
    )


PLAN_COLUMNS = [
    "return",
    "person",
    "employer",
    "paychecks_left",
    "vest_rate",
    "projected",
    "target",
    "current_extra",
    "suggested_extra",
    "lands_at",
    "penalty_free",
    "vest_wages_left",
    "marginal_rate",
    "withheld",
    "total_tax",
    "safe_harbor",
    "suggested_rate",
    "rate_lands_at",
    "vests_left",
    "next_vest",
    "rate_by",
    "supplemental_rate",
    "supplemental_from",
    "note",
]


def plan_preview(row, rate, extra):
    """Where a plan row's return lands with future vests withheld at rate and extra withheld a paycheck, and
    whether a federal balance owed then escapes the penalty (None for Wisconsin). Both knobs only move
    withholding, never the tax, so the row's projection shifts in a straight line; the page's planPreview
    (budgetview.ts) is the same rule, checked against tests/fixtures/withholding_preview.json."""
    federal = row["return"] == "federal"
    vest_rate = row["vest_rate"] if row["vest_rate"] is not None and not pd.isna(row["vest_rate"]) else rate
    shift = (rate - vest_rate) * row["vest_wages_left"] if federal else 0.0
    shift += (extra - row["current_extra"]) * row["paychecks_left"]
    lands = round(row["projected"] + shift, 2)
    harbor = row["safe_harbor"] if row["safe_harbor"] is not None and not pd.isna(row["safe_harbor"]) else None
    free = tax.penalty_free(-lands, row["withheld"] + shift, row["total_tax"], harbor) if federal else None
    return lands, free


def plan_extra(row, rate, goal):
    """The extra a paycheck that lands a plan row's return on goal with future vests withheld at rate."""
    federal = row["return"] == "federal"
    vest_rate = row["vest_rate"] if row["vest_rate"] is not None and not pd.isna(row["vest_rate"]) else rate
    projected = row["projected"] + ((rate - vest_rate) * row["vest_wages_left"] if federal else 0.0)
    return round(max(row["current_extra"] + (goal - projected) / row["paychecks_left"], 0.0), 2)


def plan_rate(row, extra, goal, floor, ceiling):
    """The rate future vests are withheld at that lands a federal plan row's return on goal with extra withheld
    a paycheck: the other knob, for when the extra can't get there (it can't go below nothing). Held between
    the flat rate on supplemental pay (floor) and the top rate (ceiling); None for Wisconsin, or with no vest
    left to change. The page's planRate (budgetview.ts) is the same rule, checked against
    tests/fixtures/withholding_preview.json."""
    vest_rate = row["vest_rate"] if row["vest_rate"] is not None and not pd.isna(row["vest_rate"]) else None
    if row["return"] != "federal" or vest_rate is None or not row["vest_wages_left"]:
        return None
    lands, _ = plan_preview(row, vest_rate, extra)
    return round(min(max(vest_rate + (goal - lands) / row["vest_wages_left"], floor), ceiling), 4)


def rate_by(vests, gap, reach):
    """The vest the rate has to change before: the latest one from which the vests still to come can move the
    return by gap, each moving it by reach of its wages (how far the rate can go). The next vest, when even
    all of them can't. vests: [(date, wages)], soonest first."""
    moved = 0.0
    for day, wages in reversed(vests):
        moved += wages * reach
        if moved + 0.005 >= gap:
            return day
    return vests[0][0]


def _harbor(year, facts):
    """The prior-year safe harbor from last year's filed return, or None when it isn't in return_facts."""
    prior = (
        facts[(facts["year"].astype(str) == str(year - 1)) & (facts["kind"] == "filed")] if not facts.empty else facts
    )
    lines = dict(zip(prior["key"], _num(prior["value"]))) if len(prior) else {}
    return tax.safe_harbor(lines["24"], lines.get("11a", 0)) if "24" in lines else None


def withholding_plan(
    year,
    paystubs,
    sales,
    facts,
    target=2000.0,
    supplemental_rate=0.35,
    comp_events=None,
    vests=None,
    today=None,
    booked=None,
    job_rows=None,
):
    """For each return, the extra per paycheck that lands the year on a refund of target, on no balance, and
    on owing target, from the year so far plus the projection with future vests withheld at
    supplemental_rate. projected and lands_at: refund positive, owed negative. The change goes on the
    paychecks of the person and employer with the most left (W-4 Step 4(c); WT-4's additional amount). A
    federal balance owed says whether it escapes the underpayment penalty (tax.penalty_free).

    The page previews both knobs from the same rows: vest_wages_left is the vest income still to come this
    year, so a vest rate of q moves the federal refund by (q - vest_rate) * vest_wages_left, and an extra of
    x moves it by (x - current_extra) * paychecks_left. marginal_rate is the tax on the next dollar of wages
    (federal; Wisconsin on its rows), what a vest costs beside what it withholds.

    today: the day the plan is made. A paycheck or a vest dated on or before it has been paid, whether or not
    its stub is in the ledger yet: it stays in the projection, and it is not something a change can reach.
    So paychecks_left, vest_wages_left, vests_left and next_vest count only what comes after today, and with
    nothing after it the plan asks for nothing. Without today, everything after the latest stub counts."""
    i, pos = inputs_for(
        year,
        paystubs,
        sales,
        facts,
        {} if supplemental_rate is None else {"supplemental_rate": supplemental_rate},
        comp_events,
        vests,
        booked,
        job_rows,
    )
    r = tax.federal_return(i, year)
    w = wisconsin.wisconsin_return({**i, "federal_agi": r["11a"]}, year)
    more = {**i, "wages": i["wages"] + 100, "medicare_wages": i.get("medicare_wages", 0) + 100}
    r_more = tax.federal_return(more, year)
    w_more = wisconsin.wisconsin_return({**more, "federal_agi": r_more["11a"]}, year)
    marginal = {
        "federal": round((r_more["24"] - r["24"]) / 100, 4),
        "wisconsin": round((w_more["wi_net_tax"] - w["wi_net_tax"]) / 100, 4),
    }
    day = str(today)[:10] if today else ""
    vests_given = vests
    vests = sorted(day_wages for v in pos.values() for day_wages in v.get("vests", []))
    vests = [(d, wages) for d, wages in vests if str(d)[:10] > day]
    vest_wages = round(sum(wages for _, wages in vests), 2)
    harbor = _harbor(year, facts)
    federal = {"withheld": round(r["25a"] + r["25c"], 2), "total_tax": round(r["24"], 2), "safe_harbor": harbor}
    if day:  # only the paychecks still to be cut
        pos = {k: {**v, "paychecks_left": sum(d > day for d in v.get("pay_dates", []))} for k, v in pos.items()}
    left = [(k, v) for k, v in pos.items() if v["paychecks_left"]]
    vest = next((v.get("vest_rate") for v in pos.values() if v.get("vest_rate") is not None), None)
    p = taxdata.params(year)
    floor, ceiling = p["supplemental_flat_rate"], p["supplemental_mandatory_rate"]
    # the one rate supplemental pay, a vest or a bonus, is withheld at as of the day of the plan, and what says so
    paying = max((v for v in pos.values() if v.get("stub_rate")), key=lambda v: v["stub_rate"][1], default={})
    over_time = rates_over_time(paying.get("rate_history"), (vests_given or {}).get("rates"))
    in_force = dict(zip(("supplemental_rate", "supplemental_from"), rate_in_force(over_time, day or "9999", floor)))

    def by_rate(row, extra, lands, goal):
        """The vest rate that closes what the extra leaves of a federal row's goal, where that lands, and the
        vest it has to change before (the row's last columns)."""
        out = {"vests_left": len(vests), "next_vest": vests[0][0] if vests else ""}
        rate = plan_rate(row, extra, goal, floor, ceiling) if vests and abs(lands - goal) > 1 else None
        if rate is None or abs(rate - vest) < 0.00005:
            return out
        reach = vest - floor if lands > goal else ceiling - vest
        return {
            **out,
            "suggested_rate": rate,
            "rate_lands_at": plan_preview(row, rate, extra)[0],
            "rate_by": rate_by(vests, abs(lands - goal), reach),
        }

    if not left:
        row = {
            "return": "federal",
            "projected": -r["37"],
            "target": target,
            "vest_rate": vest,
            "current_extra": 0.0,
            "paychecks_left": 0,
            "vest_wages_left": vest_wages,
            "marginal_rate": marginal["federal"],
            **federal,
            **in_force,
            "note": "no paychecks left this year to change",
        }
        row.update(by_rate(row, 0.0, -r["37"], target))
        row.update(current_extra=None, paychecks_left=None)  # as before: there is no paycheck to say them of
        return pd.DataFrame([row], columns=PLAN_COLUMNS)
    (person, employer), v = max(left, key=lambda kv: kv[1]["paychecks_left"])
    n = v["paychecks_left"]
    returns = (
        ("federal", -r["37"], v["extra_withholding"], "W-4 Step 4(c): extra withholding per paycheck"),
        (
            "wisconsin",
            -w["wi_owe_or_refund"],
            float(v["wi_settings"][2]) if v.get("wi_settings") else 0.0,
            "WT-4: additional amount per paycheck"
            if v.get("wi_settings")
            else "no Wisconsin settings decoded from the stubs; additional amount assumed zero",
        ),
    )
    rows = []
    for name, projected, now, note in returns:
        for goal in (target, 0.0, -target):  # a refund of target, no balance, owing target
            extra = round(max(now + (goal - projected) / n, 0.0), 2)  # withholding can't go below none
            lands = round(projected + (extra - now) * n, 2)
            row = {
                "return": name,
                "person": person,
                "employer": employer,
                "paychecks_left": n,
                "vest_rate": vest,
                "projected": projected,
                "target": goal,
                "current_extra": round(now, 2),
                "suggested_extra": extra,
                "lands_at": lands,
                "penalty_free": None,
                "vest_wages_left": vest_wages,
                "marginal_rate": marginal[name],
                **(federal if name == "federal" else {}),
                **in_force,
                "note": note,
            }
            if name == "federal":
                row["penalty_free"] = tax.penalty_free(-lands, r["25a"] + r["25c"] + (extra - now) * n, r["24"], harbor)
                row.update(by_rate(row, extra, lands, goal))
            rows.append(row)
    return pd.DataFrame(rows, columns=PLAN_COLUMNS)


def _wisconsin_notes(year):
    stale = sorted(
        key[1] for key in taxdata.UNCITED if isinstance(key, tuple) and key[0] == year and key[1].startswith("wi_")
    )
    out = [f"Wisconsin {year}: {len(stale)} amounts are the prior year's until {year}'s are published"] if stale else []
    _, form_year = taxdata.form_line(year, "wi_net_tax")
    if form_year is not None and form_year != year:
        out.append(f"Wisconsin {year}: Form 1 line numbers are the {form_year} form's until the {year} form is on file")
    return out


# detail: what a row is made of when it isn't the pay stubs (a backdoor Roth IRA's contributions and conversions)
ELECTION_COLUMNS = ["year", "person", "employer", "plan", "ytd", "projected", "limit", "gap", "status", "detail"]
ELECTIVE_PLAN = "401(k) elective deferral"
HSA_PLAN = "HSA, family (employee + employer)"
DEPENDENT_CARE_PLAN = "dependent-care FSA"
MEGA_BACKDOOR = "Mega backdoor Roth (after-tax 401(k))"
HEALTH_FSA_PLAN = "Limited-purpose FSA"
BACKDOOR_ROTH = "Backdoor Roth IRA"


def elections(year, paystubs, comp_events=None, iras=None, job_rows=None):
    """401(k), HSA and dependent-care FSA so far and projected to year end against the year's limits.

    The mega backdoor Roth row is the after-tax 401(k): its limit is what 415(c) leaves after elective
    deferrals and the employer's contributions, projected. Its status says whether the plan converts
    after-tax money to Roth on its own (the job's own record says, after_tax_to_roth: a plan is one employer's),
    since the stubs can't show a conversion. A backdoor Roth IRA is not
    on a pay stub: with the IRA histories (backdoor_roth's inputs) each person gets its row from them, else a
    row saying it is not tracked yet.
    """
    p = taxdata.params(year)
    pos = positions(paystubs, year, comp_events=comp_events, job_rows=job_rows)
    out, people = [], []
    for (person, employer), v in pos.items():
        people.append(person)
        y = v["ytd"]
        if v["elective"]:
            out.append(
                _election(
                    year, person, employer, ELECTIVE_PLAN, y["elective"], v["elective"], p["elective_deferral_402g"]
                )
            )
        if v["health_fsa"]:  # the limit is per employee, per employer's plan
            out.append(
                _election(year, person, employer, HEALTH_FSA_PLAN, y["health_fsa"], v["health_fsa"], p["health_fsa"])
            )
        if v["after_tax"]:
            room = p["annual_additions_415c"] - v["elective"] - v["employer_401k"]
            mega = _election(year, person, employer, MEGA_BACKDOOR, y["after_tax"], v["after_tax"], room)
            mega["status"] += (
                "; the plan converts it to Roth automatically"
                if jobs.terms(job_rows, person, employer).get("after_tax_to_roth", "").lower() == "yes"
                else "; Roth conversion not tracked (if the plan converts it, say so on the job, on Pay, Jobs)"
            )
            out.append(mega)
            out.append(
                _election(
                    year,
                    person,
                    employer,
                    "401(k) total additions (415(c))",
                    y["elective"] + y["after_tax"] + y["employer_401k"],
                    v["elective"] + v["after_tax"] + v["employer_401k"],
                    p["annual_additions_415c"],
                )
            )
    household = {
        HSA_PLAN: ("hsa", p["hsa_family"]),
        DEPENDENT_CARE_PLAN: ("dependent_care", p["dependent_care_fsa_mfj"]),
    }
    for plan, (key, limit) in household.items():
        projected = sum(v[key] for v in pos.values())
        if projected:
            out.append(
                _election(year, "household", "", plan, sum(v["ytd"][key] for v in pos.values()), projected, limit)
            )
    tracked = {} if iras is None else {r["person"].lower(): r for r in backdoor_roth(year, **iras)}
    for person in sorted(set(people) | {p for p in tracked if p not in {q.lower() for q in people}}):
        row = tracked.get(person.lower())
        out.append(
            {**row, "person": person}
            if row
            else {
                "year": year,
                "person": person,
                "employer": "",
                "plan": BACKDOOR_ROTH,
                "ytd": None,
                "projected": None,
                "limit": None,
                "gap": None,
                "status": "not tracked: no IRA accounts in the ledger",
            }
        )
    return pd.DataFrame(out, columns=ELECTION_COLUMNS)


def backdoor_roth(year, activity, accounts, values_today=None, birth_dates=None):
    """Each IRA owner's year in a backdoor Roth IRA, as election rows: what went into their IRAs this year
    (contributions to a traditional or a Roth IRA share one limit, section 219(b)(5), more from the year they
    turn 50) and what was converted to Roth. The status says what is left to do, and warns when the owner's
    pre-tax IRA balance today would make part of a conversion taxable: Form 8606 takes the untaxed share of
    every traditional IRA at December 31 (the pro-rata rule), so a rollover IRA spoils a backdoor unless it
    moves into a 401(k) first. Contributions are counted by date; one made by April 15 may be for last year."""
    p = taxdata.params(year)
    birth_dates = {str(k).lower(): str(v) for k, v in (birth_dates or {}).items()}
    iras = [a for a in accounts.to_dict("records") if valuation.wrapper(a) == "ira"] if len(accounts) else []
    owner = {str(a["account_id"]): str(a.get("owner", "")).strip().lower() for a in iras}
    roth = {str(a["account_id"]) for a in iras if str(a.get("tax_treatment", "")).strip() == "roth"}
    act = (
        activity
        if activity is not None and len(activity)
        else pd.DataFrame(columns=["account_id", "date", "kind", "amount"])
    )
    act = act[act["account_id"].astype(str).isin(owner) & act["date"].astype(str).str.startswith(str(year))].copy()
    act["amount"] = pd.to_numeric(act["amount"], errors="coerce").fillna(0.0) if "amount" in act else 0.0
    act["owner"] = act["account_id"].astype(str).map(owner)
    pretax = {}
    if values_today is not None and len(values_today):
        v = values_today[values_today["bucket"] == "ira_pretax"]
        for o, value in zip(v["owner"].astype(str).str.lower(), pd.to_numeric(v["value"], errors="coerce").fillna(0)):
            pretax[o] = pretax.get(o, 0.0) + float(value)
    out = []
    for person in sorted({o for o in owner.values() if o and o not in ("joint", "kids")}):
        mine = act[act["owner"] == person]
        given = mine[(mine["kind"] == "contribution") & (mine["amount"] > 0)]
        put_in = round(float(given["amount"].sum()), 2)
        converted = round(
            float(mine[(mine["kind"] == "conversion_in") & mine["account_id"].astype(str).isin(roth)]["amount"].sum()),
            2,
        )
        born = birth_dates.get(person, "")
        catch_up = born[:4].isdigit() and year - int(born[:4]) >= 50
        limit = p["ira_contribution_219b"] + (p["ira_catch_up_50"] if catch_up else 0)
        row = _election(year, person, "", BACKDOOR_ROTH, put_in, put_in, limit)
        notes = [row["status"]]
        if not put_in and not converted:
            notes.append("nothing in yet this year")
        elif put_in and not converted:
            notes.append("not converted to Roth yet")
        else:
            notes.append(f"{converted:,.0f} converted to Roth")
        balance = round(pretax.get(person, 0.0), 2)
        if balance >= 1:
            notes.append(
                f"a pre-tax IRA balance of {balance:,.0f} makes part of a conversion taxable (the pro-rata rule, "
                "Form 8606) unless it moves into a 401(k) by December 31"
            )
        if len(given) and (given["date"].astype(str).str[5:] <= "04-15").any():
            notes.append("a contribution made by April 15 may be for last year")
        if not born[:4].isdigit():
            notes.append("no birth date (Setup, Household), so no age-50 catch-up")
        row["status"] = "; ".join(notes)
        # each contribution and conversion behind the row, oldest first, so the figures can be checked
        moves = mine[mine["kind"].isin(["contribution", "conversion_in"]) & (mine["amount"] > 0)].sort_values("date")
        row["detail"] = "; ".join(
            f"{str(d)[:10]} {'converted' if k == 'conversion_in' else 'contribution'} {a:,.2f} ({acct})"
            for d, k, a, acct in zip(moves["date"], moves["kind"], moves["amount"], moves["account_id"])
        )
        out.append(row)
    return out


def _election(year, person, employer, plan, ytd, projected, limit):
    gap = round(limit - projected, 2)
    status = "at limit" if abs(gap) < 1 else ("room left" if gap > 0 else "over limit")
    return {
        "year": year,
        "person": person,
        "employer": employer,
        "plan": plan,
        "ytd": round(ytd, 2),
        "projected": round(projected, 2),
        "limit": limit,
        "gap": gap,
        "status": status,
        "detail": "",
    }
