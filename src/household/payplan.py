"""Next year's paychecks under two ways of reaching the 401(k) limit, side by side.

Front-loaded: each adult defers as much of every paycheck as the plan allows until the limit is reached, and
the household lives meanwhile on vested shares sold. Level: the same limit reached by the last paycheck, in
equal parts. For each: every paycheck's deferral and net pay, the day each limit is reached, the employer's
match (and what a plan that trues up pays the year after, or what one that doesn't gives up), month by month
what the paychecks leave against spending and the shares sold to cover the rest, with each sale's gain or loss
and the part of a loss the wash-sale rule disallows. The difference between the two is said as dollars
invested earlier and for how long, never as a forecast of returns.

A paycheck is the person's latest regular one, with only the deferral changed: its gross, its other
deductions, its W-4 and WT-4. Withholding is the payroll method the backtest already holds to the stubs
(withholding.py, wisconsin.py), under the latest law on file when next year's is not in yet (said in the
assumptions). Social Security stops at the wage base and Medicare adds its 0.9% above its threshold, across
the paychecks, the bonus and the vests in the order they come.

Everything the plan assumes is a row of its assumptions with the setting that changes it: the most of a
paycheck the plan lets be deferred (payplan_max_deferral:<person>), the match (match_rate, match_up_to,
match_true_up, each :<person>), next year's bonus (next_bonus, next_bonus_date, next_bonus_deferral), what the
household spends a month (payplan_monthly_spending, else the last 12 full months), and the cash on hand at the
start (payplan_start_cash).

The share sales are a model, not the lots' record: shares are sold in the middle of each month a paycheck
falls short, the dearest lot first (so losses come first), at the price the projection uses for vests. A loss
is disallowed for as many shares as were acquired within 30 days either side and not yet counted against
another sale, and moves into those shares' basis (lots.py has the rule in full, and is the record once sales
happen).
"""

from dataclasses import dataclass, field, replace
from datetime import date, timedelta

import pandas as pd

from . import jobs as jobs_, projection, settings, taxdata, wisconsin, withholding

SCENARIOS = ("front", "level")
SCENARIO_NAMES = {"front": "Front-loaded", "level": "Level"}
PAY_INTERVAL = timedelta(days=14)
MAX_SHARE = 1.0  # of a paycheck, unless payplan_max_deferral:<person> says the plan allows less
# What a payment must still pay when all of it is deferred: Social Security and Medicare, at the most they come to
# (6.2% and 1.45%, and Medicare's 0.9% more on high pay). The deductions come out of it too (Job.other).
FICA_MOST = 0.0855
STALE_DAYS = 45  # a job with no stub for this long has ended, unless its pay still arrives
WASH_DAYS = 30
SALE_DAY = 15  # shares are sold mid-month, between one vest and the next

PAYCHECK_COLUMNS = [
    "year",
    "scenario",
    "person",
    "employer",
    "date",
    "kind",  # paycheck or bonus
    "gross",
    "deferral",
    "match",
    "federal",
    "state",
    "fica",
    "other",  # every other deduction, before and after tax
    "net",
    "deferred_so_far",
]
MONTH_COLUMNS = [
    "year",
    "scenario",
    "month",
    "net_pay",
    "spending",
    "vest_shares",  # shares kept from the month's vests, after those withheld for tax
    "from_shares",  # dollars the paychecks and cash on hand did not cover
    "shares_sold",
    "realized",  # the sales' gain (a loss is negative), before the wash-sale rule
    "washed",  # the part of a loss the wash-sale rule disallows
    "shares_left",
    "value_left",
    "cash",
]
SUMMARY_COLUMNS = ["year", "scenario", "person", "key", "value", "detail"]
ASSUMPTION_COLUMNS = ["year", "key", "person", "employer", "value", "setting", "about"]


@dataclass(frozen=True)
class Job:
    """One adult's job as next year's paychecks repeat it: the latest regular paycheck, less its deferral."""

    person: str
    employer: str
    gross: float
    taxable: float  # the paycheck's federal taxable wages with no deferral at all
    imputed: float  # taxed but not paid (Group-term life): out of the withholding base, as payroll has it
    other: float  # every deduction but the deferral and the taxes, before and after tax
    fica_wages: float  # what Social Security and Medicare are figured on
    pay_dates: tuple[str, ...]
    periods: int = 26
    step4c: float = 0.0
    wi_settings: tuple | None = None
    state_fixed: float = 0.0  # the paycheck's state tax, when no Wisconsin settings were read from the stubs
    limit: float = 0.0
    max_share: float = MAX_SHARE
    match_rate: float = 0.0
    match_up_to: float | None = None  # the share of pay the match stops at; None: every dollar deferred
    true_up: bool = False
    bonus: tuple[str, float] | None = None  # its day and amount
    bonus_deferral: float = 0.0  # the share of the bonus deferred in the level plan
    supplemental_rate: float = 0.22
    vests: tuple[tuple[str, float], ...] = ()  # each vest's day and shares, when this job's


@dataclass
class Lot:
    acquired: str
    shares: float
    basis: float  # a share
    replaced: float = 0.0  # shares already counted as replacing shares sold at a loss


@dataclass
class Fica:
    """Social Security and Medicare over a year's pay in the order it comes."""

    year: int
    wages: float = 0.0
    p: dict = field(default_factory=dict)

    def on(self, wages):
        p = self.p or taxdata.params(self.year)
        ss = max(min(wages, p["ss_wage_base"] - self.wages), 0.0) * p["ss_rate"]
        below = max(min(wages, p["addl_medicare_withholding_threshold"] - self.wages), 0.0)
        medicare = wages * p["medicare_rate"] + (wages - below) * p["addl_medicare_rate"]
        self.wages += wages
        return round(ss + medicare, 2)


def pay_dates(last, year):
    """Next year's paydays: every two weeks on from the latest."""
    out, d = [], date.fromisoformat(str(last)[:10]) + PAY_INTERVAL
    while d.year <= year:
        if d.year == year:
            out.append(d.isoformat())
        d += PAY_INTERVAL
    return tuple(out)


def events(job):
    """A job's pay in the order it comes: (day, kind, gross), its bonus among the paychecks."""
    out = [(d, "paycheck", job.gross) for d in job.pay_dates]
    if job.bonus:
        out.append((job.bonus[0], "bonus", float(job.bonus[1])))
    return sorted(out, key=lambda e: (e[0], e[1] != "bonus"))


def most(job, kind, gross):
    """The most of a payment that can be deferred: the plan's share of it, and never more than the payment can
    spare once its deductions (the benefits), its payroll taxes and any extra withholding are paid from it. So a
    plan that allows all of a paycheck gets all of it but those."""
    spare = gross - FICA_MOST * (gross if kind == "bonus" else job.fica_wages)
    if kind != "bonus":
        spare -= job.other + job.step4c
    return round(max(min(job.max_share * gross, spare), 0.0), 2)


def deferrals(job, scenario):
    """[(day, kind, gross, deferral)] under a scenario. Front: the most that can be deferred of each payment
    (most) until the limit is reached. Level: the bonus's own share first, then what is left in equal parts over
    the paychecks (a part the cap cuts short is made up over the ones after it)."""
    left, out = job.limit, []
    pay = events(job)
    bonus = 0.0
    if scenario == "level" and job.bonus:
        bonus = min(job.bonus_deferral * float(job.bonus[1]), most(job, "bonus", float(job.bonus[1])), left)
    to_come = sum(1 for e in pay if e[1] == "paycheck")
    spread = left - bonus
    for day, kind, gross in pay:
        cap = most(job, kind, gross)
        if scenario == "front":
            d = min(cap, left)
        elif kind == "bonus":
            d = bonus
        else:
            d = round(min(cap, spread / to_come), 2) if to_come else 0.0
            spread -= d
            to_come -= 1
        d = round(max(d, 0.0), 2)
        left = round(left - d, 2)
        out.append((day, kind, gross, d))
    return out


def _match(job, gross, deferral):
    matched = deferral if job.match_up_to is None else min(deferral, job.match_up_to * gross)
    return round(job.match_rate * matched, 2)


def _pay_row(job, scenario, year, law_year, fica, day, kind, gross, deferral):
    """One payment's PAYCHECK_COLUMNS row (but deferred_so_far), its taxes worked out as payroll does."""
    if kind == "bonus":
        base = gross - deferral
        federal = round(base * job.supplemental_rate, 2)
        state = round(base * wisconsin.flat_rate(base, job.periods), 2) if job.wi_settings is not None else 0.0
        other, wages = 0.0, gross
    else:
        base = job.taxable - deferral - job.imputed
        federal = withholding.regular_withholding(base, job.periods, law_year, step4c=job.step4c)
        state = (
            wisconsin.regular_withholding(base, job.periods, law_year, *job.wi_settings)
            if job.wi_settings is not None
            else job.state_fixed
        )
        other, wages = job.other, job.fica_wages
    taxes = fica.on(wages)
    return {
        "year": year,
        "scenario": scenario,
        "person": job.person,
        "employer": job.employer,
        "date": day,
        "kind": kind,
        "gross": round(gross, 2),
        "deferral": deferral,
        "match": _match(job, gross, deferral),
        "federal": round(federal, 2),
        "state": round(state, 2),
        "fica": taxes,
        "other": round(other, 2),
        "net": round(gross - deferral - federal - state - taxes - other, 2),
    }


def paychecks(job, scenario, year, law_year, price=0.0):
    """(PAYCHECK_COLUMNS rows, the lots its vests add) for a job under a scenario. The vests take their place
    among the paychecks for Social Security's wage base; a vest's lot is the shares kept after those withheld
    for tax, at the price the projection uses."""
    fica, rows, lots, so_far = Fica(law_year), [], [], 0.0
    pay = [(day, 0, (kind, gross, deferral)) for day, kind, gross, deferral in deferrals(job, scenario)]
    vests = [(str(d)[:10], 1, float(n)) for d, n in job.vests if str(d)[:4] == str(year) and price > 0]
    for day, is_vest, x in sorted(pay + vests, key=lambda e: (e[0], e[1])):
        if is_vest:
            wages = x * price
            state = wisconsin.flat_rate(wages, job.periods) if job.wi_settings is not None else 0.0
            taxed = job.supplemental_rate + state + (fica.on(wages) / wages if wages else 0.0)
            lots.append(Lot(day, round(x * max(1 - taxed, 0.0), 4), price))
            continue
        row = _pay_row(job, scenario, year, law_year, fica, day, *x)
        so_far = round(so_far + row["deferral"], 2)
        rows.append(row | {"deferred_so_far": so_far})
    return rows, lots


def match_for_year(job, rows):
    """(matched as the paychecks came, what a true-up adds the year after, what is given up without one)."""
    paid = round(sum(r["match"] for r in rows), 2)
    gross, deferred = sum(r["gross"] for r in rows), sum(r["deferral"] for r in rows)
    whole = deferred if job.match_up_to is None else min(deferred, job.match_up_to * gross)
    short = round(max(job.match_rate * whole - paid, 0.0), 2)
    short = short if short >= 0.5 else 0.0  # the paychecks' rounding is no match missed
    return paid, (short if job.true_up else 0.0), (0.0 if job.true_up else short)


def sell(lots, day, need, price):
    """Sell shares worth need on day, the dearest lot first. Returns (shares, gain, loss the wash-sale rule
    disallows); the lots are changed: shares gone, and a disallowed loss moved into its replacements' basis."""
    if need <= 0 or price <= 0:
        return 0.0, 0.0, 0.0
    on = date.fromisoformat(day)
    want, sold, gain, washed = need / price, 0.0, 0.0, 0.0
    held = sorted((x for x in lots if x.acquired <= day and x.shares > 1e-9), key=lambda x: -x.basis)
    for lot in held:
        if want <= 1e-9:
            break
        n = min(lot.shares, want)
        lot.shares -= n
        want -= n
        sold += n
        each = price - lot.basis
        gain += n * each
        if each >= 0:
            continue
        # shares bought within 30 days either side replace the ones sold, each once: earliest first
        for other in sorted(lots, key=lambda x: x.acquired):
            if n <= 1e-9:
                break
            near = abs((date.fromisoformat(other.acquired) - on).days) <= WASH_DAYS
            room = other.shares - other.replaced
            if other is lot or not near or room <= 1e-9:
                continue
            k = min(n, room)
            other.replaced += k
            other.basis += -each * k / other.shares if other.shares else 0.0
            washed += -each * k
            n -= k
    return round(sold, 4), round(gain, 2), round(washed, 2)


def months(year, scenario, pay_rows, vest_lots, held, price, spending, start_cash=0.0):
    """MONTH_COLUMNS rows: each month's net pay against spending, the shares sold to cover what the paychecks
    and the cash on hand do not, and what is left. held: the lots held as the year opens; vest_lots: the lots
    the year's vests add, each on its day."""
    lots = [replace(x) for x in held] + [replace(x) for x in vest_lots]
    cash, out = float(start_cash), []
    for m in range(1, 13):
        month = f"{year:04d}-{m:02d}"
        net = sum(r["net"] for r in pay_rows if r["date"][:7] == month)
        cash += net - spending
        need = max(-cash, 0.0)
        day = f"{month}-{SALE_DAY:02d}"
        available = sum(x.shares for x in lots if x.acquired <= day) * price
        shares, gain, washed = sell(lots, day, min(need, available), price)
        cash += shares * price
        end = f"{month}-31"
        left = sum(x.shares for x in lots if x.acquired <= end)
        out.append(
            {
                "year": year,
                "scenario": scenario,
                "month": month,
                "net_pay": round(net, 2),
                "spending": round(spending, 2),
                "vest_shares": round(sum(x.shares for x in vest_lots if x.acquired[:7] == month), 4),
                "from_shares": round(shares * price, 2),
                "shares_sold": shares,
                "realized": gain,
                "washed": washed,
                "shares_left": round(left, 4),
                "value_left": round(left * price, 2),
                "cash": round(cash, 2) + 0.0,  # never -0.0
            }
        )
    return out


def _months_left(day):
    """Months from a day to its year's end, by the day: what a dollar put in then has over one put in last."""
    d = date.fromisoformat(day)
    return (date(d.year, 12, 31) - d).days / (365.25 / 12)


def summary(year, scenario, jobs, pay_rows, month_rows):
    """SUMMARY_COLUMNS rows for a scenario: per person the limit, the day it is reached, what was deferred and
    matched; for the household the lowest month, the shares sold and what they realized."""
    out = []

    def add(person, key, value, detail=""):
        out.append({"year": year, "scenario": scenario, "person": person, "key": key, "value": value, "detail": detail})

    for job in jobs:
        mine = [r for r in pay_rows if r["person"] == job.person and r["employer"] == job.employer]
        deferred = round(sum(r["deferral"] for r in mine), 2)
        reached = next((r["date"] for r in mine if r["deferred_so_far"] >= job.limit - 0.005), "")
        paid, later, lost = match_for_year(job, mine)
        checks = [r for r in mine if r["kind"] == "paycheck"]
        add(job.person, "limit", job.limit)
        add(
            job.person,
            "deferred",
            deferred,
            "" if reached else "the limit is not reached: the plan's cap is in the way",
        )
        add(job.person, "limit_reached", reached)
        add(job.person, "match", paid, "as the paychecks come")
        add(job.person, "match_true_up", later, "paid the year after, by a plan that trues up" if later else "")
        add(
            job.person,
            "match_lost",
            lost,
            "given up: the plan matches each paycheck and does not true up" if lost else "",
        )
        if checks:
            low = min(checks, key=lambda r: r["net"])
            add(job.person, "lowest_paycheck", low["net"], low["date"])
            add(job.person, "highest_paycheck", max(r["net"] for r in checks))
        weight = sum((r["deferral"] + r["match"]) * _months_left(r["date"]) for r in mine)
        add(job.person, "dollar_months", round(weight, 2), "each dollar put in, by the months left in the year")
    # the tax owed is the same either way, but payroll withholds by the paycheck, so the year's total is not
    add(
        "",
        "withheld",
        round(sum(r["federal"] + r["state"] for r in pay_rows), 2),
        "federal and state income tax withheld from the paychecks and the bonus",
    )
    sold = [m for m in month_rows if m["shares_sold"] > 0]
    add("", "months_from_shares", len(sold), ", ".join(m["month"] for m in sold))
    add("", "from_shares", round(sum(m["from_shares"] for m in month_rows), 2))
    add("", "shares_sold", round(sum(m["shares_sold"] for m in month_rows), 4))
    add("", "realized", round(sum(m["realized"] for m in month_rows), 2), "before the wash-sale rule")
    add("", "washed", round(sum(m["washed"] for m in month_rows), 2), "loss the rule moves into shares kept")
    short = [m for m in month_rows if m["cash"] < -0.005]
    add(
        "",
        "short",
        round(-min((m["cash"] for m in month_rows), default=0.0), 2) if short else 0.0,
        short[0]["month"] if short else "",
    )
    low = min(month_rows, key=lambda m: m["value_left"]) if month_rows else None
    add("", "shares_low", low["value_left"] if low else 0.0, low["month"] if low else "")
    return out


STATUTORY_VEST_RATE = 0.22  # the federal flat rate on supplemental pay up to a million, with no election


def plan(year, law_year, jobs, held, price, spending, start_cash=0.0):
    """(paychecks, months, summary) tables for both scenarios."""
    pay, by_month, said = [], [], []
    for scenario in SCENARIOS:
        rows, vest_lots = [], []
        for job in jobs:
            mine, lots = paychecks(job, scenario, year, law_year, price)
            rows += mine
            vest_lots += lots
        rows.sort(key=lambda r: (r["date"], r["person"]))
        m = months(year, scenario, rows, vest_lots, held, price, spending, start_cash)
        pay += rows
        by_month += m
        said += summary(year, scenario, jobs, rows, m)
    return (
        pd.DataFrame(pay, columns=PAYCHECK_COLUMNS),
        pd.DataFrame(by_month, columns=MONTH_COLUMNS),
        pd.DataFrame(said, columns=SUMMARY_COLUMNS),
    )


# ---- from the ledger ----


def held_lots(open_lots, symbols):
    """The lots of the stock plan's shares held now, each a Lot at its basis a share (a wash sale's part in it)."""
    if open_lots is None or open_lots.empty:
        return []
    mine = open_lots[open_lots["symbol"].astype(str).isin(set(symbols))]
    out = []
    for r in mine.to_dict("records"):
        shares = float(pd.to_numeric(r["shares"], errors="coerce") or 0.0)
        basis = float(pd.to_numeric(r["basis"], errors="coerce") or 0.0)
        if shares > 1e-9:
            out.append(Lot(str(r["acquired"])[:10], shares, basis / shares))
    return out


def _seen_match(rows, regular, cur):
    """(the employer's 401(k) match for each dollar deferred, the pay date that shows it): from the latest regular
    paycheck that deferred anything. (0.0, "") when none did."""
    for s in reversed(regular.to_dict("records")):
        stub = rows[rows["stub_id"].astype(str) == str(s["stub_id"])]
        elective = cur(stub, "pre_tax", contains=projection.ELECTIVE)
        if elective > 0:
            return round(cur(stub, "employer", contains=projection._is("401k")) / elective, 2), str(s["pay_date"])[:10]
    return 0.0, ""


def _share(text, default):
    """A setting that is a share: 0.75 or 75%."""
    t = str(text or "").strip()
    try:
        v = float(t[:-1]) / 100 if t.endswith("%") else float(t)
    except ValueError:
        return default
    return v if 0 <= v <= 1 else default


def _amount(text):
    """An amount kept as text (commas allowed), 0.0 for a blank or one that does not read."""
    try:
        return float(str(text or "").replace(",", "") or 0.0)
    except ValueError:
        return 0.0


def _age_at_year_end(born, year):
    try:
        return year - date.fromisoformat(str(born)[:10]).year
    except ValueError:
        return None


def jobs_from(
    paystubs,
    params,
    year,
    vests=None,
    comp_events=None,
    births=None,
    paid_after=None,
    job_rows=None,
    election_rows=None,
):
    """(jobs, assumption rows, notes) for next year (year), from each adult's latest regular paycheck. What no
    stub says of a job comes from its own record (job_rows, the ledger's jobs) and its elections (election_rows)."""
    notes, said = [], []
    limits, source = taxdata.plan_limits(year)
    if limits is None:
        return [], [], [f"pay plan: no retirement plan limits on file for {year}"]
    this = year - 1
    law_year = year if year in taxdata.PARAMS else max(y for y in taxdata.PARAMS if y <= year)
    stubs = paystubs[paystubs["pay_date"].astype(str).str[:4] == str(this)]
    if stubs.empty:
        return [], [], [f"pay plan: no pay stubs for {this} to plan {year} from"]
    backtest, wi_backtest = withholding.backtest(stubs), wisconsin.backtest(stubs)
    latest = str(stubs["pay_date"].astype(str).max())[:10]
    elections = jobs_.elections(election_rows)

    def assume(key, person, value, setting, about, employer=""):
        said.append(
            {
                "year": year,
                "key": key,
                "person": person,
                "employer": employer,
                "value": value,
                "setting": setting,
                "about": about,
            }
        )

    if law_year != year:
        assume(
            "law_year",
            "",
            law_year,
            "",
            f"Withholding, Social Security and Medicare are worked out under {law_year}'s law: {year}'s is not on "
            f"file until the January release. The {year} retirement limits are in.",
        )
    page = (source or {}).get("page", {}).get("elective_deferral_402g")
    cited = (
        f"{source['document']}"
        + (f", page {page}" if page else "")
        + (f" ({source['link']})" if source.get("link") else "")
        + (f", read {source['read']}" if source.get("read") else "")
    )
    jobs = []
    for (person, employer), rows in stubs.groupby(["person", "employer"]):
        mine = backtest[(backtest["person"] == person) & (backtest["employer"] == employer)]
        regular = mine[mine["kind"] == "regular"].sort_values("pay_date")
        if regular.empty:
            continue
        last = regular.iloc[-1]
        paid = rows["pay_date"].astype(str).str[:10]
        terms = jobs_.terms(job_rows, person, employer)
        ends = terms.get("ended") or projection.job_ends(
            comp_events, person, employer, date.fromisoformat(paid.min()), date.fromisoformat(paid.max())
        )

        named = jobs_.named(job_rows, person, employer)

        def term(key, value, field, about, person=person, employer=named):
            """One thing the plan takes as given of this job, with the field of its record that changes it."""
            assume(key, person, value, f"job:{field}" if field else "", about, employer)

        stale = (date.fromisoformat(latest) - date.fromisoformat(str(last["pay_date"])[:10])).days > STALE_DAYS
        # stubs that stopped do not end a job whose pay still arrives: the person's latest job, with a pay deposit
        # since its last stub that no stub explains, goes on, planned from the last stub there is
        still = (paid_after or {}).get(str(person), "")
        newest = stubs[stubs["person"] == person]["pay_date"].astype(str).str[:10].max()
        going = stale and paid.max() == newest and still > str(last["pay_date"])[:10]
        kept = bool(terms) and not ends  # the job has a record, and the record gives it no end
        if ends or (stale and not going and not kept):
            notes.append(f"pay plan: {person} at {employer} is left out (the job ended, or its paychecks stopped)")
            continue
        if stale and kept and not going:
            notes.append(
                f"pay plan: {person} at {employer} is planned from the stub of {str(last['pay_date'])[:10]}: the "
                "job's record gives it no end, so it goes on; its newer stubs are missing"
            )
        if going:
            notes.append(
                f"pay plan: {person} at {employer} is planned from the stub of {str(last['pay_date'])[:10]}: pay "
                f"has arrived since ({still}) with no stub, so the job goes on and its newer stubs are missing"
            )
        stub = rows[rows["stub_id"].astype(str) == str(last["stub_id"])]
        cur = projection._current
        gross = cur(stub, "memo", ["Gross"])
        elective = cur(stub, "pre_tax", contains=projection.ELECTIVE)
        pre_tax, post_tax = cur(stub, "pre_tax"), cur(stub, "post_tax")
        taxable = cur(stub, "memo", list(withholding.TAXABLE_MEMOS))
        imputed = cur(stub, "income", contains=withholding._is_group_term_life)
        if not taxable:
            taxable = gross - pre_tax + imputed
        medicare_ytd = projection._ytd(rows, "tax", contains=projection.MEDICARE)
        medicare_now = cur(stub, "tax", contains=projection.MEDICARE)
        fica_wages = medicare_now / projection._medicare_rate(projection.medicare_wages(medicare_ytd, this), this)
        wi = wi_backtest[(wi_backtest["person"] == person) & (wi_backtest["employer"] == employer)]
        wi = wi[(wi["kind"] == "regular") & wi["settings"].notna()].sort_values("pay_date")
        wi_settings = wi.iloc[-1]["settings"] if len(wi) else None
        state = cur(stub, "tax", contains=projection._is("state income", "wi"))
        limit = float(limits["elective_deferral_402g"])
        age = _age_at_year_end((births or {}).get(str(person).lower(), ""), year)
        extra = (
            "catch_up_60_63"
            if age is not None and 60 <= age <= 63
            else "catch_up_50"
            if age is not None and age >= 50
            else ""
        )
        if extra and limits.get(extra):
            limit += float(limits[extra])
        term(
            "limit",
            limit,
            "",
            f"The {year} limit on elective deferrals" + (", with the catch-up" if extra else "") + f": {cited}.",
        )
        max_share = _share(terms.get("max_deferral"), MAX_SHARE)
        term(
            "max_share",
            max_share,
            "max_deferral",
            "The most of a paycheck the plan lets be deferred"
            + ("" if terms.get("max_deferral") else ": all of it, unless the plan's own limit is set")
            + ". Whatever the share, a paycheck still pays its benefits and payroll taxes first",
        )
        # the match as the latest paycheck that deferred anything has it: once the year's limit is reached the
        # paychecks defer nothing, and say nothing of the match
        seen_rate, seen_on = _seen_match(rows, regular, cur)
        given = terms.get("match_rate", "")
        match_rate = _share(given, seen_rate) if given else seen_rate
        term(
            "match_rate",
            match_rate,
            "match_rate",
            "What the employer adds for each dollar deferred"
            + (
                ""
                if given
                else f": as the paycheck of {seen_on} has it"
                if seen_on
                else ": no paycheck with a deferral says"
            ),
        )
        up_to = terms.get("match_up_to", "")
        match_up_to = _share(up_to, None) if up_to else None
        term(
            "match_up_to",
            "" if match_up_to is None else match_up_to,
            "match_up_to",
            "The share of pay the match stops at"
            + ("" if up_to else ": none set, so every dollar deferred is matched"),
        )
        true_up = terms.get("match_true_up", "").lower() in ("yes", "true", "1")
        term(
            "match_true_up",
            "yes" if true_up else "no",
            "match_true_up",
            "Whether the plan makes up, the year after, the match a paycheck with too small a deferral missed",
        )
        bonus = None
        amount = _amount(terms.get("next_bonus"))
        target = _share(terms.get("bonus_target"), 0.0)
        from_target = amount <= 0 and target > 0
        if from_target:  # no amount said: the target share of a year's base pay
            amount = round(target * gross * 26, 2)
        if amount > 0:
            on = terms.get("next_bonus_date", "") or f"{year}-03-15"
            try:
                date.fromisoformat(on)
            except ValueError:
                on = f"{year}-03-15"
            if on[:4] == str(year):
                bonus = (on, amount)
        bonus_deferral = _share(terms.get("next_bonus_deferral"), 0.0)
        term(
            "bonus",
            amount if bonus else "",
            "next_bonus",
            (
                f"Paid {bonus[0]}, {bonus_deferral:.0%} of it deferred in the level plan; the front-loaded plan defers all the plan allows"
                + (f". {target:.0%} of a year's base pay, the job's target" if from_target else "")
                if bonus
                else "No bonus is planned for: set its amount, or the job's target as a share of base pay"
            ),
        )
        days = mine[(mine["kind"] == "supplemental")]
        vesting = jobs_.pays_vests(days, last["pay_date"])
        # the job's own election in force as the year opens; with none, what its latest stub was withheld at; with
        # no stub either, the law's flat rate
        rate, _ = projection.rate_in_force(
            projection.rates_over_time(projection.rate_history(days), jobs_.elections_of(elections, person, employer)),
            f"{year}-01-01",
            STATUTORY_VEST_RATE,
        )
        mine_vests = (
            tuple((str(d)[:10], float(n)) for d, n in (vests or {}).get("schedule", []) if str(d)[:4] == str(year))
            if vesting
            else ()
        )
        jobs.append(
            Job(
                person=str(person),
                employer=str(employer),
                gross=gross,
                taxable=taxable + elective,
                imputed=imputed,
                other=(pre_tax - elective) + post_tax,
                fica_wages=fica_wages or gross,
                pay_dates=pay_dates(last["pay_date"], year),
                step4c=0.0 if pd.isna(last["residual"]) else float(last["residual"]),
                wi_settings=wi_settings,
                state_fixed=state,
                limit=limit,
                max_share=max_share,
                match_rate=match_rate,
                match_up_to=match_up_to,
                true_up=true_up,
                bonus=bonus,
                bonus_deferral=bonus_deferral,
                supplemental_rate=rate,
                vests=mine_vests,
            )
        )
    return jobs, said, notes


def build(
    paystubs,
    params,
    vests=None,
    open_lots=None,
    symbols=(),
    spending_year=0.0,
    comp_events=None,
    births=None,
    budget_month=0.0,
    paid_after=None,
    job_rows=None,
    election_rows=None,
):
    """(paychecks, months, summary, assumptions, notes) for the year after the latest pay stub's, both
    scenarios. spending_year: what the household spent over the last 12 full months, when no setting says a
    month's."""
    empty = (
        pd.DataFrame(columns=PAYCHECK_COLUMNS),
        pd.DataFrame(columns=MONTH_COLUMNS),
        pd.DataFrame(columns=SUMMARY_COLUMNS),
        pd.DataFrame(columns=ASSUMPTION_COLUMNS),
    )
    if paystubs is None or paystubs.empty:
        return (*empty, [])
    year = int(str(paystubs["pay_date"].astype(str).max())[:4]) + 1
    jobs, said, notes = jobs_from(
        paystubs, params, year, vests, comp_events, births, paid_after, job_rows, election_rows
    )
    if not jobs:
        return (*empty, notes)
    law_year = year if year in taxdata.PARAMS else max(y for y in taxdata.PARAMS if y <= year)
    given = settings.number(params, "payplan_monthly_spending", 0.0)
    # what the household means to spend is its budget; with no budget, what it spent
    spending = given if given > 0 else budget_month if budget_month > 0 else spending_year / 12
    held = held_lots(open_lots, symbols)
    price = float((vests or {}).get("price") or 0.0)

    def assume(key, value, setting, about):
        said.append(
            {"year": year, "key": key, "person": "", "employer": "", "value": value, "setting": setting, "about": about}
        )

    assume(
        "spending",
        round(spending, 2),
        "payplan_monthly_spending",
        "What the household spends a month"
        + (
            ""
            if given > 0
            else f": the budget's targets, taxes and savings left out (the last 12 full months spent {spending_year / 12:,.0f} a month, one-off projects among it)"
            if budget_month > 0
            else ": the last 12 full months, taxes and savings left out"
        ),
    )
    start = settings.number(params, "payplan_start_cash", 0.0)
    assume("start_cash", start, "payplan_start_cash", "Cash on hand as the year opens, spent before any share is sold")
    assume(
        "price",
        price,
        "",
        "A share, for the vests and the sales: the 12-month average the projection uses"
        if price
        else "No share price: no vests or sales are planned",
    )
    assume("shares_held", round(sum(x.shares for x in held), 4), "", "The stock plan's shares held now, by their lots")
    assume(
        "sales",
        "",
        "",
        f"Shares are sold on the {SALE_DAY}th of a month the paychecks fall short, the dearest lot first. A loss is "
        f"disallowed for the shares acquired within {WASH_DAYS} days either side, and moves into their basis. This "
        "is a model: the lots are the record once sales happen.",
    )
    pay, by_month, summed = plan(year, law_year, jobs, held, price, spending, start)
    return pay, by_month, summed, pd.DataFrame(said, columns=ASSUMPTION_COLUMNS), notes
