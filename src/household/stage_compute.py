"""The compute stage: Reports rebuilt from the ledger, every table every run."""

import time
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timezone
from typing import Any, Callable

import pandas as pd

from . import (
    __version__,
    allocation,
    budget,
    budget_checks,
    care,
    categorize,
    checks,
    compute,
    editor,
    education,
    equity,
    fingerprints,
    flows,
    giving,
    hometests,
    house,
    inbox,
    investments,
    legacy,
    logs,
    lots,
    linetypes,
    medical,
    merchants,
    mortgage,
    networth,
    nudges,
    owners,
    paycheck,
    jobs as jobs_,
    people,
    payplan,
    pennsylvania,
    projection,
    recurring,
    retirement,
    schema,
    settings,
    sheets,
    tax,
    taxbook,
    taxlevers,
    taxuse,
    taxhistory,
    taxsources,
    transfers,
    valuation,
    wisconsin,
    withholding,
)
from . import decisions as decisions_
from . import people as people_
from .books import read_and_categorize
from .clock import Clock
from .kinds import Log, Session, Spreadsheet, StageResult
from .ledgerio import LedgerReading, LedgerView, bootstrap, new_run_id, read_ledger, renamed, renamed_accounts, versions
from .runlog import record_stage, recording, say


INPUT_MONTHS = 24  # budget months whose floating targets show their working in the views


@dataclass
class Compute:
    """What every part of a compute run shares: where it reads and writes, which run and day it is, and its log."""

    session: Session
    ledger: LedgerView
    reports: Spreadsheet
    run_id: str
    computed_at: str
    log: Log
    clock: Clock = field(default_factory=Clock)  # how long each part took (timed)
    # what a check found, thing by thing, for the Status page's card: {the check's count in the result: [{"title",
    # "detail", "link"}, and "date" when it has a day]}; link is where the thing opens in the views ("txn:<id>" for
    # a line), or ""
    things: dict[str, list[dict[str, str]]] = field(default_factory=dict)
    # {person: the day of their latest pay deposit that has no stub}: pay that still arrives says a job goes on,
    # whatever its stubs' dates say (the paychecks check fills it; next year's pay plan reads it)
    pay_unstubbed: dict[str, str] = field(default_factory=dict)
    grants_unowned: int = 0  # grants no record and no stub says whose they are, for Status

    @property
    def today(self) -> str:
        return self.computed_at[:10]


def _joined(*frames: pd.DataFrame) -> pd.DataFrame:
    """The frames one under another, an empty one left out (pandas will stop ignoring it when it sets the
    columns' types); all empty, the first."""
    kept = [f for f in frames if len(f)]
    return pd.concat(kept, ignore_index=True) if kept else frames[0].reset_index(drop=True)


def timed(part: Callable[..., Any]) -> Callable[..., Any]:
    """A part of compute, with how long it took kept under its name on c.clock, for the run's log."""

    def run(c: Compute, *args: Any, **kwargs: Any) -> Any:
        with c.clock.part(part.__name__.strip("_").replace("_", " ")):
            return part(c, *args, **kwargs)

    run.__name__, run.__doc__ = part.__name__, part.__doc__
    return run


@timed
def _investments_and_homes(c: Compute, books, sched):
    """Investment values, the allocation and a rebalance, homes, and net worth (valuation.py, allocation.py,
    house.py, networth.py) into Reports. Returns figures for the run's result."""
    ledger, reports, run_id, today, log = c.ledger, c.reports, c.run_id, c.today, c.log
    drive = c.session.drive()
    accounts, params = books["accounts"], books["parameters"]
    holdings, activity = read_ledger(ledger, "holdings"), read_ledger(ledger, "investment_activity")
    securities = read_ledger(ledger, "securities")
    vals, notes = valuation.values(
        accounts,
        holdings,
        activity,
        read_ledger(ledger, "prices"),
        securities,
        today,
        partial=valuation.partial_docs(read_ledger(ledger, "source_documents")),
        proxies=valuation.proxies(params),
    )
    sheets.replace_table(reports, schema.table(schema.REPORTS, "investment_values"), vals.assign(run_id=run_id))
    # each fund as the ledger has it, for the views to change its asset class (a security edit carries `was`)
    funds = editor.securities(securities)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "editor_securities"), funds.assign(run_id=run_id))
    now = vals[vals["date"] == today] if len(vals) else vals
    say(
        log,
        f"investments: {len(now)} positions in {now['account_id'].nunique() if len(now) else 0} accounts worth "
        f"{pd.to_numeric(now['value'], errors='coerce').sum():,.0f} today; {vals['date'].nunique() if len(vals) else 0}"
        " dates valued",
    )
    for line in notes:
        say(log, line)
    blank = valuation.unclassified(vals)
    c.things["funds_unclassified"] = [
        {"title": f["symbol"], "detail": f"{logs.dollars(f['value'])} in {', '.join(f['accounts'])}", "link": ""}
        for f in blank
    ]
    if len(now):
        by = now.assign(v=pd.to_numeric(now["value"], errors="coerce")).groupby("bucket")["v"].sum()
        say(log, "  by tax bucket: " + ", ".join(f"{valuation.BUCKET_NAMES.get(b, b)} {v:,.0f}" for b, v in by.items()))
        stale = now[now["basis"] == "carried"]
        if len(stale):
            say(
                log,
                f"  {len(stale)} positions carried at a reading's value (no price since): "
                + ", ".join(sorted(set(stale["account_id"] + ":" + stale["symbol"].replace("", "(total)")))),
            )
    nodes = allocation.tree(read_ledger(ledger, "allocation_targets"), today)
    scope = allocation.in_scope(vals)
    current = allocation.by_class(scope) if scope is not None and len(scope) else {}
    since = (pd.Timestamp(today) - pd.DateOffset(years=2)).date().isoformat()
    people = valuation.adults(read_ledger(ledger, "people"), read_ledger(ledger, "paystubs"))
    trades, proposed, more = (
        allocation.rebalance(
            scope,
            nodes,
            allocation.ever_held(holdings, activity, since),
            classes=valuation.classes(securities),
            people=people,
        )
        if current
        else (pd.DataFrame(columns=allocation.TRADE_COLUMNS), {}, [])
    )
    allocated = allocation.report(nodes, current, proposed)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "allocation"), allocated.assign(run_id=run_id))
    sheets.replace_table(reports, schema.table(schema.REPORTS, "rebalance"), trades.assign(run_id=run_id))
    for line in more:
        say(log, line)
    tables = {
        n: read_ledger(ledger, n) for n in ("properties", "property_values", "improvements", "loans", "loan_balances")
    }
    props, pvals, improved, loans, balances = house.frames(tables)
    improved = house.improvements(improved)
    summary, more = house.summary(props, pvals, improved, loans, sched, balances, params, today)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "property_summary"), summary.assign(run_id=run_id))
    sheets.replace_table(
        reports, schema.table(schema.REPORTS, "home_values"), house.values_report(pvals).assign(run_id=run_id)
    )
    sheets.replace_table(reports, schema.table(schema.REPORTS, "home_improvements"), improved.assign(run_id=run_id))
    events = house.project_events(improved, house.documents(read_ledger(ledger, "project_documents")))
    planned = house.projects(events)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "home_project_events"), events.assign(run_id=run_id))
    sheets.replace_table(reports, schema.table(schema.REPORTS, "home_projects"), planned.assign(run_id=run_id))
    if len(planned):
        say(log, f"home projects: {len(planned)}, {int((planned['status'] != 'paid').sum())} not yet paid in full")
    taxed = house.taxes(props, pvals, read_ledger(ledger, "property_taxes"), today)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "home_taxes"), taxed.assign(run_id=run_id))
    for r in taxed[taxed["basis"] == "estimated"].to_dict("records"):
        say(
            log,
            f"house: {r['property_id']} {r['tax_year']} property tax estimated at {r['amount_due']:,.0f} due "
            f"({r['assessed']:,.0f} assessed at the {r['mill_rate']:.6f} mill rate of the last bill)",
        )
    homes = house.parcels(props, pvals, today)
    if homes and drive is not None:
        try:
            if not inbox.write_parcels(drive, homes):
                say(log, "house: the county check has no parcels file yet; run its check function once, then compute")
        except Exception as e:  # the county check keeps the parcels it was last given
            say(log, f"house: could not write the county check's parcels file: {e}", "WARN")
    for line in more:
        say(log, line)
    for r in summary[summary["key"].isin(["value_used", "equity"])].to_dict("records"):
        say(
            log,
            f"house: {r['property_id']} {r['label'].lower()} {float(r['value']):,.0f}"
            + (f" ({r['note']})" if r["note"] else ""),
        )
    rule = settings.value(params, "home_value_basis", "purchase_price").strip() or "purchase_price"
    net = networth.build(vals, people, props, pvals, loans, sched, balances, rule)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "net_worth"), net.assign(run_id=run_id))
    totals = networth.totals(net)
    if totals:
        first, last = min(totals), max(totals)
        say(
            log,
            f"net worth: {totals[last]:,.0f} on {last} ({len(totals)} dates from {first}); owners "
            + ", ".join(people or ("none set",)),
        )
    books["values_today"], books["allocated"] = now, allocated  # for the retirement plan
    books["investment_activity"] = activity  # for the backdoor Roth IRA on the elections card
    return {
        "investments_value": round(float(pd.to_numeric(now["value"], errors="coerce").sum()), 2) if len(now) else 0.0,
        "funds_unclassified": len(blank),
        "rebalance_trades": len(trades),
        "net_worth": totals.get(max(totals), 0.0) if totals else 0.0,
    }


@timed
def _lots(c: Compute, books):
    """Tax lots and wash sales (lots.py) into Reports: form_8949 and open_lots. Returns form_8949 and figures for
    the run's result."""
    ledger, reports, run_id, today, log = c.ledger, c.reports, c.run_id, c.today, c.log
    accounts, securities = books["accounts"], read_ledger(ledger, "securities")
    holdings, activity, schedule = (
        read_ledger(ledger, "holdings"),
        read_ledger(ledger, "investment_activity"),
        read_ledger(ledger, "vest_schedule"),
    )
    group_of = lots.groups(securities)
    plan = set(lots.grant_symbols(schedule).values())
    held = lots.holders(holdings, accounts, plan)
    eq_acq, eq_sold, notes = lots.equity_lots(
        read_ledger(ledger, "equity_vests"), read_ledger(ledger, "equity_sales"), schedule, held, group_of
    )
    act_acq, act_sold = lots.activity_lots(activity, accounts, group_of, leave_out=plan)
    named = [x.strip() for x in str(settings.value(books["parameters"], "wash_sale_symbols")).split(",") if x.strip()]
    watched = named or sorted(plan)
    form, still, more = lots.build(
        _joined(eq_acq, act_acq), _joined(eq_sold, act_sold), read_ledger(ledger, "stock_splits"), wash_symbols=watched
    )
    say(
        log,
        f"lots: wash sales checked for {', '.join(watched) or 'no symbol'}"
        + ("" if named else " (the stock plan's; the wash_sale_symbols setting names others)"),
    )
    still = lots.priced(still, valuation.Prices(read_ledger(ledger, "prices")), today)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "form_8949"), form.assign(run_id=run_id))
    sheets.replace_table(reports, schema.table(schema.REPORTS, "open_lots"), still.assign(run_id=run_id))
    books["open_lots"] = still
    _equity(c, books, schedule, still)
    facts = read_ledger(ledger, "return_facts")
    for line in notes + more + lots.year_lines(form, facts) + lots.holding_check(still, holdings, plan, form):
        say(log, line)
    off = lots.check_reported(form)
    if len(off):
        say(
            log,
            f"lots: {len(off)} sales whose basis before wash sales differs from the plan's: "
            + ", ".join(sorted(set(off["sale_date"] + " " + off["lot_id"])))[:400],
            "WARN",
        )
    say(
        log,
        f"lots: {len(form)} lot parts sold, {int((form['code'] == 'W').sum()) if len(form) else 0} of them wash "
        f"sales; {len(still)} lot parts open",
    )
    return form, {
        "lot_parts_sold": len(form),
        "wash_sales": int((form["code"] == "W").sum()) if len(form) else 0,
        "open_lot_parts": len(still),
    }


def _equity(c: Compute, books, schedule, held):
    """The Equity page's tables (equity.py): grants, their vesting month by month, and per symbol the price, the
    shares held and the shares still to vest."""
    ledger, reports, run_id, today, log = c.ledger, c.reports, c.run_id, c.today, c.log
    vested, prices = read_ledger(ledger, "equity_vests"), read_ledger(ledger, "prices")
    stubs = read_ledger(ledger, "paystubs")
    backtest = withholding.backtest(stubs)
    paying = [
        (str(person), str(employer))
        for (person, employer), g in (
            backtest[backtest["kind"] == "supplemental"].groupby(["person", "employer"]) if len(backtest) else ()
        )
        if jobs_.pays_vests(g)
    ]
    granted = equity.grants(
        schedule,
        books["parameters"],
        today,
        read_ledger(ledger, "grants"),
        # whose a share award is when its record does not say: the job whose stubs most lately show shares
        # vesting; with no stub that names stock, the one job that pays vest-sized days, if there is only one
        _share_vesting_job(stubs) or (paying[0] if len(paying) == 1 else None),
    )
    unowned = granted[granted["person"] == ""]["grant_id"].tolist() if len(granted) else []
    for grant in unowned:
        say(log, logs.warn(f"grants: {grant} is no one's yet: say whose it is on Pay, Equity"))
    c.grants_unowned = len(unowned)
    months = equity.vesting(schedule, granted, vested, prices, today)
    per_symbol = equity.summary(schedule, granted, held, vested, prices)
    for name, table in (("equity_grants", granted), ("equity_vesting", months), ("equity_summary", per_symbol)):
        sheets.replace_table(reports, schema.table(schema.REPORTS, name), table.assign(run_id=run_id))
    say(
        log,
        f"equity: {len(granted)} grants, {granted['unvested'].sum() if len(granted) else 0:g} shares still to vest"
        + _unpriced(per_symbol),
    )


def _spending_from(assumed):
    """Where the pay plan's monthly spending came from, in a few words, from its own assumption row."""
    row = assumed[assumed["key"] == "spending"] if len(assumed) else assumed
    about = str(row["about"].iloc[0]) if len(row) else ""
    return (
        "the budget's targets"
        if "budget's targets" in about
        else "the last 12 full months"
        if "last 12 full months" in about
        else "as set"
    )


def _unpriced(per_symbol):
    """What the equity line says of prices: nothing when every traded symbol has one."""
    traded = per_symbol[per_symbol["symbol"].astype(str).str.strip() != ""] if len(per_symbol) else per_symbol
    missing = traded[traded["price"].astype(str) == ""]["symbol"].astype(str).tolist() if len(traded) else []
    untraded = len(per_symbol) - len(traded)
    return (f"; no price yet for {', '.join(missing)}" if missing else "") + (
        f"; {untraded} with no ticker, so no price" if untraded else ""
    )


def _share_vesting_job(stubs):
    """(person, employer) of the latest pay stub with an income line that names stock vesting
    (projection.VEST_PAY), or None. A bonus is vest-sized too, and a job left behind has old vest stubs, so
    neither the size of a day nor having ever vested says which job the share awards vest at today."""
    if stubs is None or stubs.empty:
        return None
    vest = stubs[
        (stubs["kind"].astype(str) == "income")
        & stubs["stub_line"].astype(str).map(projection.VEST_PAY)
        & (pd.to_numeric(stubs["amount"], errors="coerce").fillna(0.0) > 0)
    ]
    if vest.empty:
        return None
    last = vest.sort_values("pay_date", kind="stable").iloc[-1]
    return str(last["person"]).strip(), str(last["employer"]).strip()


RETIREMENT_TABLES = (
    "retirement_years",
    "retirement_strategies",
    "retirement_plan",
    "retirement_social_security",
    "retirement_earnings",
    "retirement_assumptions",
    "retirement_budget",
)
SIMULATED = RETIREMENT_TABLES[:5]  # what the simulation makes: kept from the last run when it rests on the same


@timed
def _retirement(c: Compute, books, actuals, sched, targets=None):
    """The retirement plan (the retirement package) into Reports. A failure is logged and leaves the tables empty, so the
    rest of the run goes on. Returns figures for the run's result.

    The simulation is the slowest part of a run, so it is skipped when nothing it rests on has changed: the
    household it is given (all but the budget's breakdown, which only the Budget table reads), the strategy
    and year settings, the year and the package's version make a fingerprint (fingerprints.py), and a run that
    finds the same one, with the tables still as that run wrote them, leaves them and says what that run said."""
    ledger, reports, run_id, today, log = c.ledger, c.reports, c.run_id, c.today, c.log
    started = time.perf_counter()
    empty = {
        name: pd.DataFrame(columns=[c for c in schema.table(schema.REPORTS, name).columns if c != "run_id"])
        for name in RETIREMENT_TABLES
    }
    out = dict(empty)
    found = {}
    kept = None  # the run whose simulation stands, when this one skips it
    try:
        params = books["parameters"]
        folks = read_ledger(ledger, "people")
        people = valuation.adults(folks, read_ledger(ledger, "paystubs"))
        h, notes, assume = retirement.build(
            params,
            people,
            read_ledger(ledger, "ss_statements"),
            read_ledger(ledger, "ss_estimates"),
            read_ledger(ledger, "ss_earnings"),
            books["accounts"],
            books.get("values_today", pd.DataFrame()),
            read_ledger(ledger, "investment_activity"),
            books.get("open_lots"),
            actuals,
            books["line_items"],
            sched,
            read_ledger(ledger, "equity_vests"),
            retirement.allocation_stock_share(books.get("allocated")),
            today,
            births=people_.birth_dates(folks),
            targets=targets,
        )
        out["retirement_assumptions"] = assume.reindex(columns=empty["retirement_assumptions"].columns)
        if h is None:
            for line in notes:
                say(log, line, "WARN")
        else:
            for line in notes:
                say(log, line, "WARN")
            rests_on = fingerprints.of(
                "retirement",
                __version__,
                replace(h, budget={}),
                settings.value(params, "retirement_strategy"),
                settings.value(params, "retirement_year"),
                today[:4],
            )
            last = fingerprints.read(reports).get("retirement")
            if (
                last
                and last["fingerprint"] == rests_on
                and fingerprints.holds(reports, last["detail"].get("rows") or {}, last["run_id"])
            ):
                kept = last
                for line in kept["detail"].get("said") or []:
                    say(log, line)
                found = {"retirement_year": kept["detail"].get("retirement_year")}
            else:
                years, table, plan, ss, earned, more = retirement.run(h, params, today)
                out.update(
                    retirement_years=years,
                    retirement_strategies=table,
                    retirement_plan=plan,
                    retirement_social_security=ss,
                    retirement_earnings=earned,
                )
                for line in more:
                    say(log, line)
                chosen = years[years["chosen"] == "yes"]
                found = {"retirement_year": int(chosen["retire_year"].iloc[0]) if len(chosen) else None}
                fingerprints.write(
                    reports,
                    "retirement",
                    rests_on,
                    run_id,
                    c.computed_at,
                    {
                        "said": [str(line) for line in more],
                        "retirement_year": found["retirement_year"],
                        "rows": {name: len(out[name]) for name in SIMULATED},
                        "strategies": len(table) // 2,
                        "years": int(years["retire_year"].nunique()) if len(years) else 0,
                    },
                )
            out["retirement_budget"] = retirement.budget_table(h, found["retirement_year"] or h.start)
    except Exception as e:  # the rest of the run doesn't wait on the retirement plan
        kept = None
        say(log, f"retirement: failed: {type(e).__name__}: {e}", "ERROR")
    for name in RETIREMENT_TABLES:
        if kept is None or name not in SIMULATED:
            sheets.replace_table(reports, schema.table(schema.REPORTS, name), out[name].assign(run_id=run_id))
    if kept is not None:
        say(
            log,
            f"retirement: nothing the plan rests on has changed since run {kept['run_id']}: its "
            f"{kept['detail'].get('strategies', 0)} strategies and {kept['detail'].get('years', 0)} retirement "
            "years stand as modeled then",
        )
    else:
        say(
            log,
            f"retirement: {len(out['retirement_strategies']) // 2} strategies and "
            f"{out['retirement_years']['retire_year'].nunique() if len(out['retirement_years']) else 0} retirement "
            f"years modeled in {time.perf_counter() - started:.0f}s",
        )
    return found


@timed
def _transfers(c: Compute, books):
    """Transfer pairs between the household's accounts, and the lines with no partner, into Reports."""
    reports, run_id, log = c.reports, c.run_id, c.log
    effective, paired, lonely = books["effective"], books["paired"], books["lonely"]
    for name, df in (("transfers", paired), ("transfers_unmatched", lonely)):
        sheets.replace_table(reports, schema.table(schema.REPORTS, name), df.assign(run_id=run_id))
    assumed = int((paired["kind"] == transfers.ASSUMED).sum())
    answered = set(
        effective.loc[
            (effective["line_item"].astype(str).str.strip() != "") | (effective["split"].astype(str).str.strip() != ""),
            "txn_id",
        ]
    )
    waiting = lonely[~lonely["txn_id"].isin(answered)]  # a person's Line Item or split answers one
    c.things["transfers_unmatched"] = [  # each opens on its own page, where a Line Item or a split answers it
        {
            "title": str(r["payee_raw"]),
            "detail": f"{r['account_id']}, {logs.dollars(float(r['amount']), cents=True)}",
            "link": f"txn:{r['txn_id']}",
            "date": str(r["date"])[:10],
        }
        for r in waiting.to_dict("records")
    ]
    say(
        log,
        f"transfers: {len(paired) - assumed} pairs between your accounts, {len(lonely)} transfer Transactions "
        f"with no partner ({len(waiting)} not yet answered)"
        + (
            f", {assumed} more from before the other account's downloaded history, taken as transfers with it"
            if assumed
            else ""
        ),
    )
    return {"paired": paired, "lonely": lonely, "waiting": waiting}


@timed
def _line_items(c: Compute, books, categorized):
    """Every line as categorized, and the monthly and daily actuals, into Reports."""
    reports, run_id, computed_at, log = c.reports, c.run_id, c.computed_at, c.log
    recent = recurring.membership(categorized[categorized["era"] != "legacy"], books["decisions"])
    sheets.replace_table(reports, schema.table(schema.REPORTS, "categorized"), recent.assign(run_id=run_id))
    counts = categorize.summary(categorized)
    say(
        log,
        f"Line Items since {categorize.REVIEW_FROM}: decided {counts['decided']}; "
        f"{counts['open_lines']} Transactions open in review; waiting {counts['waiting']}",
    )
    actuals = compute.monthly_actuals(categorize.actual_rows(categorized))
    actuals["run_id"], actuals["computed_at"] = run_id, computed_at
    sheets.replace_table(reports, schema.table(schema.REPORTS, "monthly_actuals"), actuals)
    say(log, f"monthly_actuals: {len(actuals)} rows from {len(books['effective'])} Transactions")
    daily = compute.daily_actuals(categorize.actual_rows(categorized), budget._not_spending(books["line_items"]))
    sheets.replace_table(reports, schema.table(schema.REPORTS, "daily_actuals"), daily.assign(run_id=run_id))
    by_type = compute.daily_types(categorize.actual_rows(categorized), budget._not_spending(books["line_items"]))
    sheets.replace_table(reports, schema.table(schema.REPORTS, "daily_types"), by_type.assign(run_id=run_id))
    happened = owners.event_totals(categorize.actual_rows(recent), read_ledger(c.ledger, "events"))
    sheets.replace_table(reports, schema.table(schema.REPORTS, "events"), happened.assign(run_id=run_id))
    household = settings.household(books["parameters"])
    kinds = linetypes.table(categorized, books["decisions"], household)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "types"), kinds.assign(run_id=run_id))
    if len(kinds):
        typed = int((recent["type_by"] != "").sum()) if "type_by" in recent else 0
        say(
            log,
            f"types: {len(kinds)} kept, {int((kinds['asks'] == 'TRUE').sum())} of them asking; {typed} Transactions typed",
        )
    for problem in linetypes.problems(books["decisions"], household, books["line_items"]["line_item"]):
        say(log, logs.warn(f"types: {problem}"))
    folks = people.renamed(people.in_force(read_ledger(c.ledger, "people")), books["aliases"])
    known = merchants.table(
        categorized, books["decisions"], tax_waiting=_care_lines_waiting(c, books, categorized, folks)
    )
    sheets.replace_table(reports, schema.table(schema.REPORTS, "merchants"), known.assign(run_id=run_id))
    asked, same = int((known["answer"] == merchants.ASK).sum()), int((known["merged"] != "").sum())
    say(
        log,
        f"merchants: {len(known)} since {categorize.REVIEW_FROM}, {int((known['answer'] == merchants.EVERY).sum())} "
        f"with one answer for every Transaction, {asked} asked Transaction by Transaction, {same} with other keys counted under them",
    )
    sheets.replace_table(reports, schema.table(schema.REPORTS, "people"), folks.assign(run_id=run_id))
    if len(folks):
        grown = int((folks["role"] == people.ADULT).sum())
        say(log, f"people: {len(folks)} in the household, {grown} of them adults")
    for problem in people.problems(folks, books["line_items"]["line_item"], date.fromisoformat(c.today)):
        say(log, logs.warn(f"people: {problem}"))
    strangers = people.unknown(
        folks,
        books["accounts"],
        read_ledger(c.ledger, "properties"),
        read_ledger(c.ledger, "paystubs"),
        read_ledger(c.ledger, "ss_statements"),
    )
    for problem in strangers:
        say(log, logs.warn(f"people: {problem}"))
    counts["people_unknown"] = len(strangers)
    unowned = recent[recent["owner_by"] == owners.ASK]
    household = settings.household(books["parameters"])
    retired = owners.rules_into_retired(books["rules"], household, c.today)
    counts["unowned_lines"], counts["retired_rules"] = len(unowned), len(retired)
    defaulted = int((recent["owner_by"] == owners.DEFAULT).sum())
    if len(unowned) or len(happened) or defaulted:
        waiting = unowned.groupby("type")["txn_id"].count().sort_values(ascending=False, kind="stable")
        say(
            log,
            f"owners: {len(unowned)} Transactions of an owned type wait to be told who they were for"
            + (" (" + ", ".join(f"{n} {kind}" for kind, n in waiting.items()) + ")" if len(waiting) else "")
            + (f"; {defaulted} filed under the default owner" if defaulted else "")
            + f"; {len(happened)} events, {int((recent['event'] != '').sum())} Transactions tagged",
        )
    for problem in owners.problems(
        books["effective"],
        books["decisions"],
        household,
        books["line_items"]["line_item"],
        read_ledger(c.ledger, "events"),
    ):
        say(log, logs.warn(f"owners: {problem}"))
    for pattern, line_item in retired:
        say(
            log,
            logs.warn(
                f"owners: payee rule {pattern!r} still files Transactions under {line_item}, which is no longer used: "
                "its Transactions are asked about each time until the rule names what they are"
            ),
        )
    return {"categorized": categorized, "counts": counts, "actuals": actuals}


@timed
def _investment_flows(c: Compute):
    """Each investment account's money in and out by year and kind (investments.flows)."""
    ledger, reports, run_id, log = c.ledger, c.reports, c.run_id, c.log
    activity = read_ledger(ledger, "investment_activity")
    invested = investments.flows(activity)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "investment_flows"), invested.assign(run_id=run_id))
    if len(activity):
        say(log, f"investments: {len(activity)} activity rows in {activity['account_id'].nunique()} accounts")
        for r in (
            invested[invested["kind"].isin(["contribution", "conversion_in", "conversion_out", "withdrawal"])]
            .head(12)
            .to_dict("records")
        ):
            say(log, f"  {r['year']} {r['account_id']}: {r['kind']} {r['amount']:,.2f}")


def _say_links(log, rules, decisions):
    """A warning for each recurring charge linked to a budget line that is gone or doesn't take its target
    from its charges (a line's latest row decides)."""
    paid = recurring.links(decisions)
    if not paid:
        return
    latest = rules.assign(line=rules["line"].astype(str).str.strip()).drop_duplicates("line", keep="last")
    rule = dict(zip(latest["line"], latest["rule"].astype(str).str.strip()))
    for key, line in sorted(paid.items()):
        if line not in rule:
            say(log, logs.warn(f"recurring: {key} is linked to budget line {line}, which isn't in budget_rules"))
        elif rule[line] != "recurring":
            say(
                log,
                logs.warn(
                    f"recurring: {key} is linked to budget line {line}, whose rule is {rule[line]}: set it to "
                    f"recurring for its target to follow the charge"
                ),
            )
    say(log, f"recurring: {len(paid)} charges linked to budget lines")


@timed
def _budget(c: Compute, books, categorized, actuals):
    """Budget targets, budget against actual and the sinking funds (budget.py). Returns the rules and the targets."""
    ledger, reports, run_id, today, log = c.ledger, c.reports, c.run_id, c.today, c.log
    rules = decisions_.renamed_lines(read_ledger(ledger, "budget_rules"), books["decisions"])  # renames applied
    aliased: dict = {}
    if len(rules) and len(books["aliases"]):  # a budget line follows its Line Item when that is renamed or merged
        now = dict(zip(books["aliases"]["alias"].astype(str).str.strip(), books["aliases"]["line_item"].astype(str)))
        aliased = now
        rules = rules.assign(line_item=rules["line_item"].map(lambda c: now.get(str(c).strip(), c)))
    planned = pd.DataFrame(columns=budget.TARGET_COLUMNS)
    if not rules.empty:
        expected = recurring.monthly_expected(categorized, books["decisions"], today[:7], today)
        by_line = recurring.line_expected(categorized, books["decisions"], today[:7])
        loans, splits = books.get("loans"), mortgage.split_settings(books["parameters"])
        loan = {}
        # the targets run to December, so a year or quarter not over is budgeted whole (budget.targets)
        year_end = today[:4] + "-12"
        if splits and loans is not None and not loans.empty:
            sched, _ = mortgage.schedule(loans, books.get("loan_events"), None, year_end)
            loan = budget.loan_parts(sched, splits, aliased)
        # the averaging rules learn from the months without the lines marked one-off; actual spending keeps them
        usual = compute.monthly_actuals(categorize.actual_rows(categorized[~recurring.one_off(categorized)]))
        whole = budget.targets(rules, usual, year_end, expected, by_line, loan, now=today[:7])
        _say_links(log, rules, books["decisions"])
        sheets.replace_table(reports, schema.table(schema.REPORTS, "budget_targets"), whole.assign(run_id=run_id))
        # everything else (budget against actual, the funds, the checks, the editors) is through this month
        planned = whole[whole["month"] <= today[:7]].reset_index(drop=True)
        # the working behind the floating targets of the last two years, so the views can show it
        inputs = budget.target_inputs(planned, usual, actuals, budget.shift_month(today[:7], -INPUT_MONTHS + 1))
        sheets.replace_table(reports, schema.table(schema.REPORTS, "target_inputs"), inputs.assign(run_id=run_id))
        compared = budget.versus(planned, actuals, books["line_items"])
        sheets.replace_table(reports, schema.table(schema.REPORTS, "budget_vs_actual"), compared.assign(run_id=run_id))
        funds = budget.sinking_funds(planned, actuals)
        sheets.replace_table(reports, schema.table(schema.REPORTS, "sinking_funds"), funds.assign(run_id=run_id))
        now = compared[compared["month"] == today[:7]]
        over = now[now["remaining"] < 0]
        say(
            log,
            f"budget: {rules['line'].nunique()} lines; this month {now['target'].sum():,.0f} budgeted, "
            f"{now['actual'].sum():,.0f} spent, {len(over)} Line Items over",
        )
        warnings = planned[planned["basis"].str.contains("no usable|unknown|no fallback", regex=True)]
        for line in sorted(set(warnings["line"])):
            say(log, f"  budget line {line}: {warnings.loc[warnings['line'] == line, 'basis'].iloc[-1]}")
    else:
        say(log, "budget: no budget_rules yet")
    return {"rules": rules, "planned": planned, "targets": whole if not rules.empty else planned}


NEEDS_NAME = "needs_name"  # how a Line Item made without a name starts, until the household names it


def _line_item_notices(c: Compute, books, rules, folks=None):
    """What a Line Item still needs from the household: a name (one made without, as a split may), a Group (the
    whole tree is Groups of Line Items, so one outside every Group is counted nowhere a Group is), a name of
    its own (owners.shared_names: a Line Item and a Group may not share one), one budget
    where the ledger holds several from before a Line Item had one, and its child where it is the children's
    (people.needs_child: what is spent on a child is kept by child, and the rules about care and tuition turn
    on whose it was). folks: the ledger's people."""
    items = books["line_items"]
    ended = owners.ended(settings.household(books["parameters"]))
    rows = [] if items is None or items.empty else items.drop_duplicates("line_item", keep="last").to_dict("records")
    rows = [r for r in rows if str(r["line_item"]).strip() not in ended]
    # a Line Item renamed or merged into another is that other one now: it needs nothing of its own
    aliases = books.get("aliases")
    gone = set() if aliases is None or not len(aliases) else set(aliases["alias"].astype(str).str.strip())
    rows = [r for r in rows if str(r["line_item"]).strip() not in gone]
    unnamed = sorted(str(r["line_item"]) for r in rows if str(r["line_item"]).startswith(NEEDS_NAME))
    ungrouped = sorted(str(r["line_item"]) for r in rows if not str(r.get("group", "")).strip())
    shared = owners.shared_names({str(r["line_item"]).strip(): r.get("group", "") for r in rows})
    held: dict = {}
    for line, item in budget.in_force(rules).items():
        held.setdefault(item, []).append(line)
    several = {item: sorted(lines) for item, lines in held.items() if len(lines) > 1}
    uses = taxuse.uses(settings.household(books["parameters"]))
    childless = people.needs_child(
        [(r["line_item"], r.get("group", "")) for r in rows],
        people.renamed(people.in_force(folks), aliases),
        uses[taxuse.CARE] | uses[taxuse.TUITION],
    )
    result = {
        "line_items_unnamed": len(unnamed),
        "line_items_ungrouped": len(ungrouped),
        "line_items_shared_names": len(shared),
        "line_items_many_budgets": len(several),
        "line_items_no_child": len(childless),
    }
    c.things["line_items_no_child"] = [
        {"title": n, "detail": "Needs a child", "link": f"line_item:{n}"} for n in childless
    ]
    c.things["line_items_unnamed"] = [{"title": n, "detail": "Needs a name", "link": f"line_item:{n}"} for n in unnamed]
    c.things["line_items_ungrouped"] = [
        {"title": n, "detail": "Needs a Group", "link": f"line_item:{n}"} for n in ungrouped
    ]
    c.things["line_items_shared_names"] = [
        {"title": n, "detail": "Shares its name with a Group", "link": f"line_item:{n}"} for n in shared
    ]
    c.things["line_items_many_budgets"] = [
        {"title": item, "detail": f"{len(lines)} budgets: " + ", ".join(lines), "link": f"budget:{item}"}
        for item, lines in sorted(several.items())
    ]
    if unnamed:
        say(
            c.log,
            logs.warn(f"line items: {logs.counted(len(unnamed), 'Line Item')} without a name: " + ", ".join(unnamed)),
        )
    if ungrouped:
        say(
            c.log,
            logs.warn(f"line items: {logs.counted(len(ungrouped), 'Line Item')} in no Group: " + ", ".join(ungrouped)),
        )
    if shared:
        say(
            c.log,
            logs.warn(
                f"line items: {logs.counted(len(shared), 'Line Item')} sharing a name with a Group ("
                + ", ".join(shared)
                + "): a setting that names one cannot tell which is meant, so give the Group or the Line Item "
                "another name"
            ),
        )
    if childless:
        say(
            c.log,
            logs.warn(
                f"line items: {logs.counted(len(childless), 'Line Item')} of the children's with no child named: "
                + ", ".join(childless)
                + ". Say whose each is (Setup, Household), or split it into one for each child"
            ),
        )
    if several:
        say(
            c.log,
            logs.warn(
                f"line items: {logs.counted(len(several), 'Line Item')} with more than one budget ("
                + ", ".join(sorted(several))
                + "): a Line Item has one, so split it into Line Items or merge its budgets"
            ),
        )
    return result


@timed
def _giving(c: Compute, books, categorized):
    """Each month's gifts by recipient, and whether each recipient is deductible (giving.py)."""
    reports, run_id, today, log = c.reports, c.run_id, c.today, c.log
    gifts = giving.by_recipient(categorized, books["line_items"], books["decisions"])
    sheets.replace_table(reports, schema.table(schema.REPORTS, "giving"), gifts.assign(run_id=run_id))
    lines = giving.gift_lines(categorized, books["line_items"], books["decisions"])  # which lines are each recipient's
    sheets.replace_table(reports, schema.table(schema.REPORTS, "gift_lines"), lines.assign(run_id=run_id))
    if len(gifts):
        year = gifts[gifts["month"].str[:4] == today[:4]]
        unsaid = year.loc[year["deductible"] == "", "key"].nunique()
        say(
            log,
            f"giving: {year['key'].nunique()} recipients this year, "
            f"{giving.deductible_total(gifts, today[:4]):,.0f} deductible, {unsaid} not marked yet",
        )


@timed
def _editor(c: Compute, books, rules, planned, actuals):
    """What the views' editors show: each setting in force, budget lines in words, the review queue."""
    ledger, reports, run_id, today, log = c.ledger, c.reports, c.run_id, c.today, c.log
    published = editor.publish(books, read_ledger(ledger, "review"), rules, planned, actuals, today[:7])
    # the records a form on a page changes, as the ledger has them: an edit carries the row it replaces
    events = mortgage.events_in_force(read_ledger(ledger, "loan_events"))
    # an account renamed by a setting is shown under its new name; an edit names it as the ledger's rows do
    was_named = {new: old for old, new in renamed_accounts(books["parameters"])[0].items()}
    accounts = books["accounts"].assign(ledger_id=books["accounts"]["account_id"].map(lambda i: was_named.get(i, i)))
    published.update(
        editor_accounts=editor.records(accounts, "editor_accounts"),
        editor_loans=editor.records(read_ledger(ledger, "loans"), "editor_loans"),
        editor_loan_events=editor.records(events[events["kind"] != "payment"], "editor_loan_events"),
        editor_allocation=editor.allocation_targets(allocation.tree(read_ledger(ledger, "allocation_targets"), today)),
        editor_records=editor.record_fields(lambda table: read_ledger(ledger, table)),
        editor_record_history=editor.record_history(lambda table: read_ledger(ledger, table)),
    )
    for name, df in published.items():
        sheets.replace_table(reports, schema.table(schema.REPORTS, name), df.assign(run_id=run_id))
    say(
        log,
        "editor: "
        + ", ".join(f"{len(df)} {name[len('editor_') :].replace('_', ' ')}" for name, df in published.items())
        + " for the views",
    )
    return published


@timed
def _checks(c: Compute, books, effective, categorized):
    """The monthly checklist: downloads due, balances that disagree, paychecks with no deposit or no stub."""
    ledger, reports, run_id, today, log = c.ledger, c.reports, c.run_id, c.today, c.log
    due = checks.coverage(
        books["accounts"],
        effective,
        read_ledger(ledger, "balances"),
        read_ledger(ledger, "source_documents"),
        categorized,
        books["coverage"],
        today,
    )
    sheets.replace_table(reports, schema.table(schema.REPORTS, "coverage"), due.assign(run_id=run_id))
    to_get = due[due["status"].isin(["due", "never downloaded"])]
    say(log, f"coverage: {len(to_get)} downloads due" + (": " + ", ".join(to_get["source"]) if len(to_get) else ""))
    missed = due[pd.to_numeric(due["unexplained_lines"], errors="coerce").fillna(0) >= checks.UNEXPLAINED_MIN]
    for row in missed.to_dict("records"):
        say(
            log,
            f"receipts: {row['name']}: {int(row['unexplained_lines'])} Transactions in the last {checks.UNEXPLAINED_DAYS} "
            f"days had no emailed receipt, the newest on {row['unexplained_latest']}",
            "WARN",
        )
    c.things["receipts_missing"] = [
        {
            "title": str(row["name"]),
            "date": str(row["unexplained_latest"]),  # worded by the page
            "detail": f"{logs.counted(int(row['unexplained_lines']), 'Transaction')} in the last {checks.UNEXPLAINED_DAYS} "
            "days had no emailed receipt. Forward its receipts here if they go to another mailbox; if they came "
            "here, its email may have changed and the reader skips it",
            "link": "",
        }
        for row in missed.to_dict("records")
    ]
    balanced = checks.balance_check(read_ledger(ledger, "balances"), effective)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "balance_check"), balanced.assign(run_id=run_id))
    off = balanced[balanced["status"].str.startswith("off")]
    say(
        log,
        f"balance_check: {len(balanced)} balances, {len(off)} that disagree with the ledger",
        "WARN" if len(off) else "INFO",
    )
    for row in off.to_dict("records"):
        say(log, f"  {row['account_id']} {row['as_of']}: {row['status']}")
    unpaired = checks.paychecks(read_ledger(ledger, "paystubs"), categorized)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "paychecks"), unpaired.assign(run_id=run_id))
    forgot = unpaired[unpaired["status"].str.startswith("missing stub")]
    lost = unpaired[unpaired["status"] == "no deposit"]
    say(
        log,
        f"paychecks: {logs.counted(len(forgot), 'pay deposit')} with no stub, "
        f"{logs.counted(len(lost), 'stub')} with no deposit",
    )
    for who, g in forgot.groupby("person"):
        say(log, f"  did you forget {who}'s stubs? {len(g)} missing, the latest paid {g['date'].max()}", "WARN")
        c.pay_unstubbed[str(who)] = str(g["date"].max())[:10]
    c.things["stubs_missing"] = [
        {
            "title": ", ".join(str(row[k]) for k in ("person", "employer") if str(row[k]).strip()) or "Pay deposit",
            "date": str(row["date"]),  # worded by the page
            "detail": f"paid {logs.dollars(row['amount'], cents=True)} into {row['account_id']}",
            "link": f"txn:{row['txn_id']}" if str(row["txn_id"]).strip() else "",
        }
        for row in forgot.sort_values("date").to_dict("records")
    ]
    c.things["pay_not_deposited"] = [
        {
            "title": ", ".join(str(row[k]) for k in ("person", "employer") if str(row[k]).strip()) or "Pay stub",
            "date": str(row["date"]),
            "detail": f"net pay of {logs.dollars(row['amount'], cents=True)} never arrived in an account",
            "link": "",
        }
        for row in lost.sort_values("date").to_dict("records")
    ]
    for row in lost.to_dict("records"):
        say(
            log,
            f"  {row['date']} {row['person']} ({row['employer']}): net pay {row['amount']:,.2f} "
            "never arrived in an account",
        )
    return {"due": due, "to_get": to_get, "off": off, "forgot": forgot, "lost": lost, "missed": missed}


@timed
def _mortgage(c: Compute, categorized):
    """Each loan's schedule to the end of its term, and its details, for the Home page (mortgage.py)."""
    ledger, reports, run_id, today, log = c.ledger, c.reports, c.run_id, c.today, c.log
    loans = read_ledger(ledger, "loans")
    sched = pd.DataFrame(columns=mortgage.COLUMNS)
    if not loans.empty:
        # to the end of each loan's term: the months ahead are the schedule as it stands, for the Home page
        sched, notes = mortgage.schedule(loans, read_ledger(ledger, "loan_events"), categorized, "9999-12")
        sched["paid_from_ledger"] = sched["paid_from_ledger"].astype(object)  # a blank is not a number
        sched.loc[sched["month"] > today[:7], "paid_from_ledger"] = ""
        sheets.replace_table(reports, schema.table(schema.REPORTS, "mortgage"), sched.assign(run_id=run_id))
        for line in notes + mortgage.summary(sched[sched["month"] <= today[:7]]):
            say(log, line)
        facts, homes = read_ledger(ledger, "loan_facts"), read_ledger(ledger, "properties")
        ends = {}
        for loan in loans.to_dict("records"):
            if end := mortgage.insurance_end(loan, facts, homes):
                ends[str(loan["loan_id"]).strip()] = end
                say(log, f"mortgage: {loan['loan_id']} pays mortgage insurance through {end[1]} ({end[2]})")
        params = read_ledger(ledger, "parameters")
        parts = mortgage.payment_parts(
            sched, mortgage.split_settings(params), {k: v[:2] for k, v in ends.items()}, mortgage.split_steps(params)
        )
        sheets.replace_table(reports, schema.table(schema.REPORTS, "mortgage_parts"), parts.assign(run_id=run_id))
        detail = mortgage.details(loans, facts, sched, today[:7], ends)
        sheets.replace_table(reports, schema.table(schema.REPORTS, "loan_details"), detail.assign(run_id=run_id))
        ahead = sched[sched["month"] > today[:7]]
        for loan_id, g in ahead.groupby("loan_id"):
            say(
                log,
                f"mortgage: {loan_id} paid off {g['month'].iloc[-1]} as scheduled, "
                f"{g['interest'].sum():,.0f} interest still to pay",
            )
    return sched


@timed
def _recurring(c: Compute, books, categorized):
    """Recurring charges found and tracked, their months and their price changes (recurring.py)."""
    reports, run_id, today, log = c.reports, c.run_id, c.today, c.log
    subscriptions = recurring.discover(categorized, today)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "recurring"), subscriptions.assign(run_id=run_id))
    say(
        log,
        f"recurring: {len(subscriptions)} recurring charges, "
        f"{int((subscriptions['status'] == 'price changed').sum())} changed price, "
        f"{int((subscriptions['status'] == 'stopped').sum())} stopped",
    )
    subs = recurring.subscriptions(categorized, books["decisions"], today)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "subscriptions"), subs.assign(run_id=run_id))
    rows = recurring.editor_rows(subs, subscriptions, categorized, books["decisions"], today)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "editor_subscriptions"), rows.assign(run_id=run_id))
    history = recurring.charge_history(categorized, books["decisions"], rows["key"])
    sheets.replace_table(reports, schema.table(schema.REPORTS, "recurring_charges"), history.assign(run_id=run_id))
    said = history[history["counts"] == "no"]
    say(
        log, f"recurring_charges: {len(history)} Transactions for {rows['key'].nunique()} charges, {len(said)} left out"
    )
    sheets.replace_table(
        reports,
        schema.table(schema.REPORTS, "subscription_months"),
        recurring.subscription_months(categorized, books["decisions"], books["line_items"], today).assign(
            run_id=run_id
        ),
    )
    changed = recurring.fresh_changes(subs, today)
    yearly = pd.to_numeric(subs["yearly"], errors="coerce")[subs["status"] != "stopped"].sum()
    say(log, f"tracked recurring charges: {len(subs)}, {yearly:,.0f} a year, {len(changed)} changed price lately")
    for r in changed.to_dict("records"):
        say(log, f"recurring charge: {r['key']} now {r['change']}")
    return {"changed": changed, "subs": subs}


@timed
def _budget_checks(c: Compute, books, categorized, plan, subs):
    """What looks off in the budget, for the views to say Check where the number is (budget_checks.py)."""
    reports, run_id, today, log = c.reports, c.run_id, c.today, c.log
    found = budget_checks.build(subs, plan["planned"], categorized, books["decisions"], today[:7], plan["rules"])
    sheets.replace_table(reports, schema.table(schema.REPORTS, "budget_checks"), found.assign(run_id=run_id))
    kinds = found["kind"].value_counts().to_dict()
    say(
        log,
        f"budget_checks: {len(found)} to look at"
        + (" (" + ", ".join(f"{n} {k.replace('_', ' ')}" for k, n in sorted(kinds.items())) + ")" if kinds else ""),
    )
    for r in found.to_dict("records"):
        say(log, f"  check {r['line_item']}: {r['label']}")
    return found


@timed
def _flows(c: Compute, books, categorized):
    """The Sankey's flows by month and year (flows.py)."""
    ledger, reports, run_id, log = c.ledger, c.reports, c.run_id, c.log
    money = flows.build(
        read_ledger(ledger, "paystubs"),
        categorized,
        books["line_items"],
        read_ledger(ledger, "equity_sales"),
        flows.line_kinds(settings.household(books["parameters"])),
    )
    sheets.replace_table(reports, schema.table(schema.REPORTS, "flows"), money.assign(run_id=run_id))
    say(log, f"flows: {money['period'].nunique()} months and years for the Sankey view")


@timed
def _duplicates(c: Compute, books, effective):
    """Possible duplicate lines, less the pairs a person said are not."""
    reports, run_id, log = c.reports, c.run_id, c.log
    decisions = books["decisions"]
    dismissed = decisions.loc[(decisions["kind"] == "duplicate") & (decisions["decision"] == "reject"), "proposal_key"]
    dupes = compute.possible_duplicates(effective, dismissed=set(dismissed))
    dupes["run_id"] = run_id
    sheets.replace_table(reports, schema.table(schema.REPORTS, "possible_duplicates"), dupes)
    say(log, f"possible_duplicates: {len(dupes)}")
    return dupes


@timed
def _filed_taxes(c: Compute, result):
    """Each filed return checked line by line, its history and its lines as filed. Returns return_facts."""
    ledger, reports, run_id, log = c.ledger, c.reports, c.run_id, c.log
    facts = sheets.read_table(ledger, schema.table(schema.LEDGER, "return_facts"))
    if not facts.empty:
        check = tax.check_against_return(facts)
        check["run_id"] = run_id
        sheets.replace_table(reports, schema.table(schema.REPORTS, "tax_check"), check)
        result["tax_check_mismatches"] = int((~check["match"]).sum())
        say(log, f"tax_check: {len(check)} filed lines, {result['tax_check_mismatches']} off by more than 1 dollar")
        unchecked = sorted(set(facts.loc[facts["kind"] == "filed", "year"].astype(int)) - set(tax.taxdata.PARAMS))
        if unchecked:
            say(
                log,
                f"tax_check: {', '.join(map(str, unchecked))} shown as filed; their tax law is not on file, "
                "so their lines are not recomputed",
            )
        past = taxhistory.history(facts).assign(basis="filed")
        sheets.replace_table(reports, schema.table(schema.REPORTS, "tax_history"), past.assign(run_id=run_id))
        say(log, f"tax_history: {past['year'].nunique()} filed years")
        sheets.replace_table(
            reports, schema.table(schema.REPORTS, "filed_lines"), taxhistory.filed_lines(facts).assign(run_id=run_id)
        )
    return facts


@timed
def _tax_sources(c: Compute, result):
    """Every cited tax law value and whether its source PDF is in the record store."""
    ledger, reports, run_id, log = c.ledger, c.reports, c.run_id, c.log
    documents = read_ledger(ledger, "source_documents")
    sources = taxsources.report(documents)
    sources["run_id"] = run_id
    sheets.replace_table(reports, schema.table(schema.REPORTS, "tax_sources"), sources)
    unfiled = int((sources["record"] == "not in record store").sum())
    result["tax_sources_unfiled"] = unfiled
    say(log, f"tax_sources: {len(sources)} cited values, {unfiled} whose source PDF is not in the record store")


@timed
def _pay(c: Compute, result):
    """Paychecks beside the history of pay changes, and the Jobs editor's rows. Returns the stubs and jobs."""
    ledger, reports, run_id, log = c.ledger, c.reports, c.run_id, c.log
    stubs = sheets.read_table(ledger, schema.table(schema.LEDGER, "paystubs"))
    jobs = sheets.read_table(ledger, schema.table(schema.LEDGER, "comp_events"))
    pay = paycheck.check(stubs, jobs)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "pay_check"), pay.assign(run_id=run_id))
    sheets.replace_table(
        reports, schema.table(schema.REPORTS, "editor_jobs"), paycheck.jobs(jobs, pay).assign(run_id=run_id)
    )
    wrong_pay = pay[pay["status"] != "agrees"]
    result["pay_mismatches"] = len(wrong_pay)
    say(
        log,
        f"pay_check: {len(pay)} runs of paychecks beside comp_events, {len(wrong_pay)} disagree",
        "WARN" if len(wrong_pay) else "INFO",
    )
    for row in wrong_pay.to_dict("records"):
        say(log, f"  {row['person']} at {row['employer']}: {row['finding']}")
    return stubs, jobs


@timed
def _withholding_backtests(c: Compute, result, stubs, decisions):
    """Every stub's federal, Wisconsin and Pennsylvania withholding recomputed and explained."""
    reports, run_id, log = c.reports, c.run_id, c.log
    backtest = withholding.backtest(stubs, withholding.explained_by_people(decisions, "federal"))
    backtest["run_id"] = run_id
    sheets.replace_table(reports, schema.table(schema.REPORTS, "withholding_backtest"), backtest)
    unexplained = int(backtest["explanation"].str.startswith("unexplained").sum())
    by_you = int(backtest["explanation"].str.startswith("explained by you").sum())
    result["withholding_unexplained"] = unexplained
    say(log, f"withholding_backtest: {len(backtest)} stubs, {unexplained} unexplained, {by_you} explained by you")

    wi = wisconsin.backtest(stubs, withholding.explained_by_people(decisions, "wi"))
    wi["run_id"] = run_id
    sheets.replace_table(reports, schema.table(schema.REPORTS, "wi_withholding_backtest"), wi)
    wi_unexplained = wi[wi["explanation"].str.startswith("unexplained")]
    result["wi_withholding_unexplained"] = len(wi_unexplained)
    wi_by_you = int(wi["explanation"].str.startswith("explained by you").sum())
    say(
        log,
        f"wi_withholding_backtest: {len(wi)} stubs, {len(wi_unexplained)} unexplained, {wi_by_you} explained by you",
    )
    for row in wi_unexplained.to_dict("records"):
        say(log, f"  {row['pay_date']} {row['person']}: {row['explanation']}")

    pa = pennsylvania.backtest(stubs)
    pa["run_id"] = run_id
    sheets.replace_table(reports, schema.table(schema.REPORTS, "pa_withholding_backtest"), pa)
    pa_unexplained = int(pa["explanation"].str.startswith("unexplained").sum())
    result["pa_withholding_unexplained"] = pa_unexplained
    say(log, f"pa_withholding_backtest: {len(pa)} stubs, {pa_unexplained} unexplained")


@timed
def _booked(c: Compute, year, books, categorized, quiet=False):
    """The year's tax figures as the homes' records and the books have them (taxbook.home, taxbook.booked)."""
    tables = {n: read_ledger(c.ledger, n) for n in ("properties", "property_values", "loans")}
    props, pvals, _, loans, _ = house.frames(tables)
    bills = read_ledger(c.ledger, "property_taxes")
    homes = taxbook.home(year, loans, books.get("loan_events"), props, pvals, bills, books["parameters"], c.today)
    for key, (amount, part, detail) in homes.items():
        if not quiet:
            say(c.log, f"taxes {year}: {key} {amount:,.2f} from the {part} ({detail})")
    had = taxbook.booked(
        year,
        categorized,
        books["parameters"],
        books["decisions"],
        books["line_items"],
        read_ledger(c.ledger, "investment_activity"),
        books["accounts"],
        people.renamed(people.in_force(read_ledger(c.ledger, "people")), books["aliases"]),
        homes,
        facts=read_ledger(c.ledger, "return_facts"),
    )
    if quiet:  # the year before, read for what it gave beside this one: its return is not this run's to speak of
        return had
    if had.get("wi_college_savings"):
        back = had.get("wi_college_addback", 0.0)
        say(
            c.log,
            f"taxes {year}: Wisconsin college savings {had['wi_college_savings']:,.2f} subtracted"
            + (f", {back:,.2f} added back" if back else "")
            + " (Schedule CS, from the education accounts)",
        )
    if had.get("wi_private_tuition"):
        say(
            c.log,
            f"taxes {year}: Wisconsin private school tuition {had['wi_private_tuition']:,.2f} subtracted "
            "(Schedule PS, from the tuition Line Items that are a child's own)",
        )
    if had.get("wi_subtractions_typed"):
        say(
            c.log,
            logs.warn(
                f"taxes {year}: college savings and tuition are counted beside your estimate of other Wisconsin "
                f"subtractions ({had['wi_subtractions_typed']:,.2f}): if that estimate holds them, take them out "
                "of it (Taxes, Return, Other subtractions), or they count twice"
            ),
        )
    return had


def _vest_rates(c: Compute, year, books, stubs, vests):
    """Each job's elections of the rate supplemental pay is withheld at, a vest or a bonus alike (the ledger's
    supplemental_elections), the vesting job's put with the vesting schedule, so each vest to come is withheld
    at the one in force on its day; and the year's supplemental stubs that were withheld at another rate than
    their job's election in force, said and counted for Status. With no election recorded the rate is the
    latest stub's (projection.latest_rate)."""
    elected = jobs_.elections(read_ledger(c.ledger, "supplemental_elections"))
    backtest = withholding.backtest(stubs)
    # the rate over time, job by job, as the stubs show it, with the elections beside the job that pays the vests
    rows = []
    vesting = None  # (the day of its latest vest-sized pay, its elections): the job the vesting schedule belongs to
    supplemental = backtest[backtest["kind"] == "supplemental"] if len(backtest) else backtest
    for (person, employer), g in supplemental.groupby(["person", "employer"]) if len(supplemental) else ():
        history = projection.rate_history(g)
        mine = jobs_.elections_of(elected, person, employer)
        if jobs_.pays_vests(g):
            last = str(jobs_.big_days(g).index.max())
            if vesting is None or last > vesting[0]:
                vesting = (last, mine)
        said = [(d, r, "stub") for d, r in history] + [(d, r, "election") for d, r in mine]
        rows += [[person, employer, d, r, source] for d, r, source in said]
        if history:
            say(
                c.log,
                f"supplemental rate: {person} at {employer}, from the stubs: "
                + ", ".join(f"{projection.percent(r)} from {d}" for d, r in history),
            )
    table = pd.DataFrame(rows, columns=["person", "employer", "from", "rate", "source"])
    sheets.replace_table(c.reports, schema.table(schema.REPORTS, "supplemental_rates"), table.assign(run_id=c.run_id))
    for problem in jobs_.problems(
        read_ledger(c.ledger, "jobs"),
        read_ledger(c.ledger, "supplemental_elections"),
        stubs,
        read_ledger(c.ledger, "comp_events"),
    ):
        say(c.log, logs.warn(problem))
    if not elected:
        return 0
    if vests is not None and vesting is not None:
        vests["rates"] = vesting[1]
    for (person, employer), rates in sorted(elected.items()):
        now = projection.rate_on(rates, c.today)
        say(
            c.log,
            f"supplemental rate: {person} at {employer}: {len(rates)} election{'' if len(rates) == 1 else 's'} "
            "recorded ("
            + ", ".join(f"{projection.percent(rate)} from {day}" for day, rate in rates)
            + ")"
            + ("" if now is not None else "; none in force yet"),
        )
    off = projection.election_checks(year, stubs, backtest, elected)
    for day, person, at, elected, what in off:
        say(
            c.log,
            logs.warn(
                f"supplemental rate: {person}'s {what} paid {day} was withheld at {projection.percent(at)}, and the "
                f"election in force that day says {projection.percent(elected)}: payroll did not apply it, or the "
                "election recorded here is not the one made"
            ),
        )
    return len(off)


def _tax_year(c: Compute):
    """The year the taxes are worked for: the latest pay stub's, or this one before any stub."""
    stubs = read_ledger(c.ledger, "paystubs")
    paid = stubs["pay_date"].astype(str).max() if len(stubs) else ""
    return int(paid[:4]) if paid[:4].isdigit() else int(c.today[:4])


def _care_lines_waiting(c: Compute, books, categorized, folks):
    """The tax year's care lines that wait to be marked (care.waiting), for the merchants' report: the same
    lines the taxes count and Status asks about."""
    household = settings.household(books["parameters"])
    lines = care.lines(
        categorized,
        folks,
        taxuse.uses(household)[taxuse.CARE],
        settings.value(books["parameters"], "fsa_payee_pattern"),
    )
    return care.waiting(lines, _tax_year(c))


def _care_waiting(c: Compute, year, had, decided=None):
    """How many of the year's care lines no one has marked tax eligible or not: each counts toward nothing until
    it is, so Status asks (the count is in the run's summary) and lists the merchants they are at, each opening
    in Books, Merchants, where one answer marks all its lines; a line with no merchant opens on its own page."""
    waiting = care.waiting(had.get("care_lines"), year)
    if waiting.empty:
        return 0
    paid = pd.to_numeric(waiting["amount"], errors="coerce").fillna(0.0)
    root = merchants.roots(decided)
    keys = waiting["key"].astype(str) if "key" in waiting else pd.Series("", index=waiting.index)
    at = keys.map(lambda k: root(k) if k else "")
    by = paid.groupby(at).agg(["size", "sum"]).sort_values("sum", ascending=False, kind="stable")
    c.things["care_unmarked_lines"] = [
        {
            "title": key,
            "detail": f"{logs.counted(int(n), 'Transaction')}, {logs.dollars(total)}",
            "link": f"merchant:{key}",
        }
        for key, (n, total) in by.iterrows()
        if key
    ] + [
        {
            "title": str(r["payee"]),
            "detail": logs.dollars(float(r["amount"])),
            "link": f"txn:{r['txn_id']}",
            "date": str(r["date"]),
        }
        for r in waiting[at == ""].to_dict("records")
    ]
    named = int((by.index != "").sum())
    said = ", ".join(f"{key or 'no merchant'} ({int(n)}, {total:,.0f})" for key, (n, total) in by.head(8).iterrows())
    say(
        c.log,
        f"care: {len(waiting)} of {year}'s care Transactions are not marked tax eligible or not, {paid.sum():,.0f} "
        f"paid, at {logs.counted(named, 'merchant')}: {said}{', and more' if len(by) > 8 else ''}. "
        "Mark a merchant on Books, Merchants, or a Transaction on its own page",
    )
    return len(waiting)


def _tax_overview(c: Compute, year, books, had, stubs, sales, facts, jobs, vests, targets, plans):
    """The Taxes page's first table (taxlevers.table) and the care lines behind its dependent care row."""
    terms = read_ledger(c.ledger, "jobs")
    i, pos = projection.inputs_for(year, stubs, sales, facts, None, jobs, vests, had, terms)
    flat = up = None
    if any(v.get("vest_wages_left") for v in pos.values()):  # the year without the vests to come, and a step up
        flat, _ = projection.inputs_for(year, stubs, sales, facts, {"stock_price": 0.0}, jobs, vests, had, terms)
        if vests and vests.get("price"):
            step = (vests["price"] + taxlevers.PRICE_STEP) / vests["price"]
            up, _ = projection.inputs_for(year, stubs, sales, facts, {"stock_price": step}, jobs, vests, had, terms)
    paid = taxlevers.one_off(year, stubs, withholding.backtest(stubs))
    table = taxlevers.table(year, i, flat, up, pos, paid, had, targets, books["line_items"], plans, vests)
    sheets.replace_table(
        c.reports, schema.table(schema.REPORTS, "tax_overview"), table.assign(year=year, run_id=c.run_id)
    )
    sheets.replace_table(
        c.reports, schema.table(schema.REPORTS, "care_lines"), had["care_lines"].assign(run_id=c.run_id)
    )
    used = [k for k in projection.BOOKED if k in had]
    credit = i.get("care_credit")
    say(
        c.log,
        f"tax overview {year}: from the books: {', '.join(used) or 'nothing yet'}"
        + (
            f"; dependent care: {had.get('care_expenses', 0):,.0f} counts of {had.get('care_paid', 0):,.0f} paid, "
            f"{had.get('care_unmarked', 0):,.0f} not marked yet, credit {credit['federal']:,} federal and "
            f"{credit['wi']:,} Wisconsin"
            if credit
            else ""
        ),
    )
    by_key = table.set_index("key")
    moved = "; ".join(
        f"{k} {by_key.at[k, 'amount']:,.0f} moved the bottom line {by_key.at[k, 'effect']:+,.0f}"
        for k in (taxlevers.VESTS, taxlevers.BONUS, taxlevers.OTHER)
        if k in by_key.index
    )
    each = ", ".join(
        f"{k} {by_key.at[k, 'effect']:+,.0f}" for k in ("capital_gains", "charity", "pre_tax") if k in by_key.index
    )
    say(
        c.log,
        f"tax overview {year}: {paid[taxlevers.VESTS]['stubs']} vest, {paid[taxlevers.BONUS]['stubs']} bonus and "
        f"{paid[taxlevers.OTHER]['stubs']} other one-off "
        f"pay stubs; {moved or 'no one-off pay'}; each {taxlevers.STEP:,} more: {each}",
    )


def _projection(c: Compute, result, books, stubs, jobs, facts, form_8949, categorized, targets):
    """This year's return projected from the stubs, vests and sales (with last year beside it), the withholding
    plan and the elections. Returns the year's plan and elections for the weekly email (None for another year)."""
    ledger, log = c.ledger, c.log
    year = int(stubs["pay_date"].astype(str).max()[:4])
    sales = sheets.read_table(ledger, schema.table(schema.LEDGER, "equity_sales"))
    if len(form_8949):  # the gains as reported, wash sales worked out
        sales = lots.adjusted_sales(form_8949)
    if year not in tax.taxdata.PARAMS:
        return None, None
    vests = projection.scheduled_vests(
        *(
            sheets.read_table(ledger, schema.table(schema.LEDGER, t))
            for t in ("vest_schedule", "equity_vests", "prices")
        )
    )
    if vests:
        say(
            log,
            f"projection: vests from the vesting schedule at {vests['price']:,.2f} a share, the "
            f"{vests['months']}-month average (latest {vests['latest']:,.2f} on {vests['price_date']}; "
            "a month-old date means prices need fetching)",
        )
    result["vest_rate_mismatches"] = _vest_rates(c, year, books, stubs, vests)
    had = _booked(c, year, books, categorized)
    lines, notes = _tax_lines(
        c, year, stubs, sales, facts, jobs, vests, had, _booked(c, year - 1, books, categorized, quiet=True)
    )
    tax_plan = _withholding_plan(c, year, books, stubs, sales, facts, jobs, vests, had)
    _say_projection(c, result, year, lines, notes)
    plans = _elections(c, result, year, books, stubs, jobs)
    tax_elections = plans if year == int(c.today[:4]) else None
    _tax_overview(c, year, books, had, stubs, sales, facts, jobs, vests, targets, plans)
    result["care_unmarked_lines"] = _care_waiting(c, year, had, books["decisions"])
    result["projection"] = dict(zip(lines["scenario"], lines["owe_or_refund"]))
    result["projection_year"] = year
    return tax_plan, tax_elections


def _tax_lines(c: Compute, year, stubs, sales, facts, jobs, vests, had=None, had_last=None):
    """The year projected, joining the tax history until its return is in, and last year's lines: as filed when
    its return is in return_facts, else from its stubs. Returns the projection's scenarios and notes."""
    reports, run_id, log = c.reports, c.run_id, c.log
    terms = read_ledger(c.ledger, "jobs")
    lines, notes, detail, parts = projection.project(year, stubs, sales, facts, jobs, vests, had, terms)
    lines["year"], lines["run_id"] = year, run_id
    workings = [parts.assign(year=year)]
    sheets.replace_table(reports, schema.table(schema.REPORTS, "projection"), lines)
    # last year too: as filed once its return is in return_facts, until then the year its stubs show
    details = [detail.assign(year=year)]
    filed_years = set(facts.loc[facts["kind"] == "filed", "year"].astype(str)) if not facts.empty else set()
    if str(year) not in filed_years:  # this year joins the history as projected, until its return is in
        now = taxhistory.projected(year, detail[detail["scenario"] == "as is"]).assign(basis="projected")
        before = taxhistory.history(facts).assign(basis="filed") if not facts.empty else now.iloc[0:0]
        sheets.replace_table(
            reports,
            schema.table(schema.REPORTS, "tax_history"),
            pd.concat([before, now], ignore_index=True).assign(run_id=run_id),
        )
    last = year - 1
    if last in tax.taxdata.PARAMS and projection.has_return(facts, last):
        details.append(projection.as_filed(last, facts).assign(year=last))
        filed_lines = details[-1][details[-1]["filed"].notna()]
        off = filed_lines[(filed_lines["value"] - filed_lines["filed"]).abs() > 1]
        say(
            log,
            f"tax_lines: {last} as filed, {len(filed_lines)} lines beside the filed return, "
            f"{len(off)} off by more than 1",
        )
    elif last in tax.taxdata.PARAMS and (stubs["pay_date"].astype(str).str[:4] == str(last)).any():
        _, _, last_detail, last_parts = projection.project(last, stubs, sales, facts, jobs, vests, had_last, terms)
        details.append(last_detail.assign(year=last))
        workings.append(last_parts.assign(year=last))
        say(log, f"tax_lines: {last} from its pay stubs until its return's figures are in return_facts")
    every = _joined(*details)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "tax_lines"), every.assign(run_id=run_id))
    # what each projected line is made of, for the Taxes page to show beneath it
    made_of = pd.concat(workings, ignore_index=True)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "tax_inputs"), made_of.assign(run_id=run_id))
    say(log, f"tax_inputs: {len(made_of)} parts under {made_of[['year', 'key']].drop_duplicates().shape[0]} lines")
    return lines, notes


def _withholding_plan(c: Compute, year, books, stubs, sales, facts, jobs, vests, had=None):
    """For each return, the extra withholding a paycheck that lands the year on the target refund. Returns the
    plan when the year is this one, for the weekly email."""
    reports, run_id, today, log = c.reports, c.run_id, c.today, c.log
    params = books["parameters"]
    setting = lambda key, default: float(categorize.household_parameter(params, key, default) or default)  # noqa: E731
    target = setting("target_refund", 2000)
    # the elections say what each vest is withheld at, by its day; with none, the rate recent vests were held at
    rate = None
    # as of today: a paycheck or vest already paid can't be changed, whether or not its stub is in yet
    plan = projection.withholding_plan(
        year,
        stubs,
        sales,
        facts,
        target,
        rate,
        jobs,
        vests,
        today=today,
        booked=had,
        job_rows=read_ledger(c.ledger, "jobs"),
    )
    tax_plan = plan if year == int(today[:4]) else None
    sheets.replace_table(
        reports, schema.table(schema.REPORTS, "withholding_plan"), plan.assign(year=year, run_id=run_id)
    )
    for row in plan.to_dict("records"):
        if pd.isna(row["suggested_extra"]):
            say(log, f"withholding plan {year}, {row['return']}: {row['note']}")
            continue
        goal = (
            ("a refund of " if row["target"] > 0 else "owing ") + format(abs(row["target"]), ",.0f")
            if row["target"]
            else "no balance"
        )
        say(
            log,
            f"withholding plan {year}, {row['return']}: with vests at "
            f"{'the election in force on each' if rate is None else format(rate, '.0%')}, "
            f"{'refund' if row['projected'] >= 0 else 'owe'} {abs(row['projected']):,.0f}; for {goal}, "
            f"{row['person']} ({row['employer']}) withholds {row['suggested_extra']:,.2f} extra a "
            f"paycheck (now {row['current_extra']:,.2f}) for {row['paychecks_left']} paychecks"
            + ("" if abs(row["lands_at"] - row["target"]) <= 1 else f", which can only get to {row['lands_at']:,.0f}")
            + (" (an underpayment penalty is possible)" if row["penalty_free"] is False else "")
            + _by_rate(row),
        )
    return tax_plan


def _by_rate(row):
    """What the vest rate does for a plan row the extra can't land: "; vests at 31.25% from the next one
    (2030-06-14) land at 2,000"."""
    if pd.isna(row.get("suggested_rate")):
        return ""
    lands = float(row["rate_lands_at"])
    return (
        f"; vests at {nudges._rate(row['suggested_rate'])} from the next one ({row['next_vest']}) "
        f"{'land at' if abs(lands - row['target']) <= 1 else 'get to'} {lands:,.0f}"
        + ("" if row["rate_by"] == row["next_vest"] else f" (it can still be reached until the {row['rate_by']} vest)")
    )


def _say_projection(c: Compute, result, year, lines, notes):
    """The projection's notes and each scenario's refund or balance, federal and Wisconsin, into the run log."""
    log = c.log
    for note in notes:
        say(log, f"projection {year}: {note}")
    for row in lines.to_dict("records"):
        verdict = "refund" if row["owe_or_refund"] < 0 else "owe"
        even = row["extra_to_break_even"]
        say(
            log,
            f"projection {year}, {row['scenario']}: {verdict} "
            f"{abs(row['owe_or_refund']):,.0f} (tax {row['total_tax']:,.0f}, "
            f"paid {row['withheld']:,.0f})"
            + ("" if even is None or pd.isna(even) else f"; extra withholding to break even {even:,.0f} a paycheck"),
        )
    wi_row = lines.iloc[0]
    wi_verdict = "refund" if wi_row["wi_owe_or_refund"] < 0 else "owe"
    say(
        log,
        f"projection {year}, Wisconsin: {wi_verdict} "
        f"{abs(wi_row['wi_owe_or_refund']):,.0f} (tax {wi_row['wi_tax']:,.0f}, "
        f"paid {wi_row['wi_withheld']:,.0f})",
    )
    result["wi_projection"] = int(wi_row["wi_owe_or_refund"])


def _elections(c: Compute, result, year, books, stubs, jobs):
    """Each person's plan contributions against the year's limits. Returns them."""
    reports, run_id, log = c.reports, c.run_id, c.log
    # birth dates for the IRA catch-up at 50: the household's people, else the Social Security statement
    statements = read_ledger(c.ledger, "ss_statements")
    births = {str(r["person"]).lower(): str(r["birth_date"]) for r in statements.to_dict("records")}
    births |= people_.birth_dates(read_ledger(c.ledger, "people"))
    iras = {
        "activity": books.get("investment_activity"),
        "accounts": books["accounts"],
        "values_today": books.get("values_today"),
        "birth_dates": births,
    }
    plans = projection.elections(year, stubs, comp_events=jobs, iras=iras, job_rows=read_ledger(c.ledger, "jobs"))
    plans["run_id"] = run_id
    sheets.replace_table(reports, schema.table(schema.REPORTS, "elections"), plans)
    for row in plans[plans["status"] != "at limit"].to_dict("records"):
        say(log, f"elections {year}: {row['person']} {row['plan']}: {row['status']} ({row['gap']:+,.2f})")
    return plans


@timed
def _settings_and_receipts(c: Compute, params, result):
    """Settings that can't be used, the receipt exporter's searches (written to its file in Drive), and when the
    exporter last said it finished a run (read from its status file)."""
    reports, run_id, log, session = c.reports, c.run_id, c.log, c.session
    for key, v, problem in settings.check(params):
        say(log, f"settings: {key} {v!r} {problem}", "WARN")  # a setting that can't be used leaves its part off
    searches = settings.receipt_searches(params)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "receipt_searches"), searches.assign(run_id=run_id))
    say(
        log,
        f"receipt_searches: {len(searches)} for the receipt exporter"
        + (f" ({', '.join(searches['store'])})" if len(searches) else ""),
    )
    try:
        written = inbox.write_receipt_searches(session.drive(), searches)
        if not written:
            say(log, "receipt_searches: the exporter has no searches file yet; run exportReceipts once, then compute")
    except Exception as e:  # the rest of compute goes on: the exporter keeps the searches it was last given
        say(log, f"receipt_searches: could not write the exporter's searches file: {e}", "WARN")
        return
    if not written:
        return
    try:
        status = inbox.read_exporter_status(session.drive())
    except Exception as e:
        say(log, f"receipt exporter: could not read its status file: {e}", "WARN")
        return
    late = ""
    if status is None:
        late = "it has never said it finished a run: push its current code, or run exportReceipts once in its project"
    else:
        result["exporter"] = status
        days = (date.fromisoformat(c.today) - date.fromisoformat(status["ran_at"][:10])).days
        say(
            log,
            f"receipt exporter: last finished a run on {status['ran_at'][:10]}, "
            f"{logs.counted(status['receipts_7d'], 'receipt')} in the week before",
        )
        if days > inbox.EXPORTER_LATE:
            late = f"it last finished a run {days} days ago and runs every day: look at its executions in Apps Script"
    if late:
        say(log, f"receipt exporter: {late}", "WARN")
        result["exporter_late"] = 1
        c.things["exporter_late"] = [{"title": "Receipt exporter", "detail": late, "link": ""}]


@timed
def _home_tests(c: Compute, params):
    """A home's tests (hometests.py): each reading with its verdict and when it is due again, and the kinds."""
    tests, kinds = hometests.readings(read_ledger(c.ledger, "home_tests"), params, c.today)
    sheets.replace_table(c.reports, schema.table(schema.REPORTS, "home_tests"), tests.assign(run_id=c.run_id))
    sheets.replace_table(c.reports, schema.table(schema.REPORTS, "home_test_kinds"), kinds.assign(run_id=c.run_id))
    newest = tests[tests["latest"] == "yes"]
    if len(tests):
        over, due = int((newest["verdict"] == "act").sum()), int((newest["due"] == "yes").sum())
        say(
            c.log,
            f"home tests: {len(tests)} readings of {newest['test'].nunique()} tests, {over} over their level, {due} due again",
        )
    for r in newest[newest["verdict"] == "act"].to_dict("records"):
        say(c.log, f"home tests: {hometests.said(r)} is over the level to act at", "WARN")
    return tests


@timed
def _education(c: Compute, books, categorized):
    """Education for the return (education.py): what went into and came out of each education account each
    year, beside the tuition paid, and each child's year of private school tuition."""
    names = taxuse.uses(settings.household(books["parameters"]))[taxuse.TUITION]
    rows = categorize.actual_rows(categorized) if categorized is not None and len(categorized) else None
    paid = education.tuition_paid(rows, names)  # one reading of what tuition is, for the year and for each child
    tuition: dict = {}
    for day, _, amount in paid:
        tuition[day[:4]] = round(tuition.get(day[:4], 0.0) - float(amount), 2)
    activity, facts = read_ledger(c.ledger, "investment_activity"), read_ledger(c.ledger, "return_facts")
    years = education.by_year(activity, books["accounts"], tuition, facts)
    sheets.replace_table(c.reports, schema.table(schema.REPORTS, "education"), years.assign(run_id=c.run_id))
    folks = people.renamed(people.in_force(read_ledger(c.ledger, "people")), books["aliases"])
    school = education.school_years(
        education.private_school(
            paid, people.whose(folks), people.birth_dates_of(folks), activity, books["accounts"], facts
        )
    )
    sheets.replace_table(c.reports, schema.table(schema.REPORTS, "school_tuition"), school.assign(run_id=c.run_id))
    unowned = school[(school["person"] == education.NO_ONE) & (school["year"] == c.today[:4])]
    if len(unowned) and float(unowned.iloc[0]["paid"]):
        say(
            c.log,
            logs.warn(
                f"education: {float(unowned.iloc[0]['paid']):,.0f} of tuition this year is in a Line Item that is "
                "no child's own, so none of it is subtracted: say whose the Line Item is (Setup, Household)"
            ),
        )
    whole = years[years["account_id"] == education.ALL]
    now = whole[whole["year"] == c.today[:4]]
    if len(now):
        r = now.iloc[0]
        say(
            c.log,
            f"education: {c.today[:4]} so far {r['contributed']:,.0f} put into education accounts, "
            f"{r['withdrawn']:,.0f} taken out, {r['tuition_paid']:,.0f} tuition paid",
        )
    elif not education.accounts_of(books["accounts"]):
        say(c.log, "education: no education accounts")


@timed
def _medical(c: Compute, books, categorized, facts):
    """Medical care paid out of pocket (medical.py): each line and where it stands, its papers, and by year
    what the HSA could pay back."""
    ledger = c.ledger
    lines, papers, years = medical.build(
        categorized,
        read_ledger(ledger, "medical_lines"),
        read_ledger(ledger, "medical_documents"),
        books["parameters"],
        c.today,
        facts,
        read_ledger(ledger, "investment_activity"),
        books["accounts"],
    )
    tables = (
        ("medical_lines", lines),
        ("medical_documents", papers),
        ("medical_years", years),
        ("medical_money_back", medical.money_back(categorized, books["parameters"])),
        (
            "medical_history",
            medical.history(read_ledger(ledger, "medical_lines"), read_ledger(ledger, "medical_documents")),
        ),
        ("medical_facts", medical.page_facts(books["parameters"], facts, c.today)),
    )
    for name, table in tables:
        sheets.replace_table(c.reports, schema.table(schema.REPORTS, name), table.assign(run_id=c.run_id))
    if len(years):
        total = years.iloc[-1]
        say(
            c.log,
            f"medical: {len(lines)} Transactions paid out of pocket, {int((lines['stands'] == 'needs papers').sum())} "
            f"needing papers; the HSA could pay back {float(total['withdrawable']):,.2f}",
        )
        if not settings.value(books["parameters"], "hsa_established"):
            say(c.log, "medical: hsa_established is not set, so no Transaction is ruled out as before the HSA")
    return lines


def _budget_a_month(targets, line_items, year):
    """What the budget plans to spend in a month of a year: its targets, the money that is not spending left out
    (income, savings, transfers, taxes), averaged over the year's months. 0.0 with no budget for the year. The
    budget is where the household says what it means to spend, so a plan for next year starts from it and not
    from last year's lines, which hold whatever happened once (a big repair, a bill paid once a year)."""
    if targets is None or targets.empty:
        return 0.0
    groups = dict(zip(line_items["line_item"].astype(str), line_items["group"].astype(str))) if len(line_items) else {}
    t = targets[targets["month"].astype(str).str[:4] == str(year)]
    t = t[
        ~t["line_item"]
        .astype(str)
        .map(
            lambda k: (
                k in ("taxes", compute.TRANSFER) or groups.get(k, "") in ("income", "savings", "transfer", "taxes")
            )
        )
    ]
    by_month = pd.to_numeric(t["target"], errors="coerce").fillna(0.0).groupby(t["month"].astype(str)).sum()
    return round(float(by_month.mean()), 2) if len(by_month) else 0.0


@timed
def _pay_plan(c: Compute, books, stubs, jobs, actuals, targets=None):
    """Next year's paychecks under two ways of reaching the 401(k) limit (payplan.py): front-loaded, living on
    vested shares meanwhile, and level. A failure is logged and leaves the tables as they were, so the rest of
    the run goes on."""
    ledger, log = c.ledger, c.log
    try:
        schedule = read_ledger(ledger, "vest_schedule")
        vests = projection.scheduled_vests(schedule, read_ledger(ledger, "equity_vests"), read_ledger(ledger, "prices"))
        spent, _, months, _ = retirement.ledger.baseline(actuals, books["line_items"], c.today)
        pay, by_month, summed, assumed, notes = payplan.build(
            stubs,
            books["parameters"],
            vests,
            books.get("open_lots"),
            set(lots.grant_symbols(schedule).values()),
            sum(spent.values()),
            jobs,
            births=people_.birth_dates(read_ledger(ledger, "people")),
            budget_month=_budget_a_month(targets, books["line_items"], c.today[:4]),
            paid_after=c.pay_unstubbed,
            job_rows=read_ledger(ledger, "jobs"),
            election_rows=read_ledger(ledger, "supplemental_elections"),
        )
    except Exception as e:  # noqa: BLE001 (the plan must not stop the run)
        say(log, f"pay plan: failed and left as it was ({type(e).__name__}: {e})", "WARN")
        return
    tables = (
        ("payplan_paychecks", pay),
        ("payplan_months", by_month),
        ("payplan_summary", summed),
        ("payplan_assumptions", assumed),
    )
    for name, table in tables:
        sheets.replace_table(c.reports, schema.table(schema.REPORTS, name), table.assign(run_id=c.run_id))
    for line in notes:
        say(log, line)
    if summed.empty:
        return
    year = int(summed["year"].iloc[0])
    of = {(r["scenario"], r["person"], r["key"]): r for r in summed.to_dict("records")}
    for person in sorted({p for _, p, _ in of if p}):
        front, level = of[("front", person, "limit_reached")], of[("level", person, "limit_reached")]
        lost = float(of[("front", person, "match_lost")]["value"] or 0)
        say(
            log,
            f"pay plan {year}, {person}: front-loaded reaches the limit of "
            f"{float(of[('front', person, 'limit')]['value']):,.0f} on {front['value'] or 'no day'}, level on "
            f"{level['value'] or 'no day'}" + (f"; front-loading gives up {lost:,.0f} of match" if lost else ""),
        )
    sold = of[("front", "", "from_shares")]
    say(
        log,
        f"pay plan {year}: front-loaded, {float(sold['value']):,.0f} comes from shares sold "
        f"({of[('front', '', 'months_from_shares')]['detail'] or 'no month'}), spending "
        f"{float(by_month['spending'].iloc[0]):,.0f} a month ({_spending_from(assumed)})",
    )


@timed
def _nudges(
    c: Compute,
    result,
    params,
    stubs,
    categorized,
    due,
    editor_review,
    tax_plan,
    tax_elections,
    changed,
    found,
    tests=None,
    medical_lines=None,
    unpaired=None,
):
    """FSA balances and the weekly email's to-dos."""
    reports, run_id, today, log = c.reports, c.run_id, c.today, c.log
    day = date.fromisoformat(today)
    fsa, fsa_lines = nudges.fsa_detail(stubs, categorized, params, day, tax_elections)
    sheets.replace_table(reports, schema.table(schema.REPORTS, "fsa_balances"), fsa.assign(run_id=run_id))
    sheets.replace_table(reports, schema.table(schema.REPORTS, "fsa_lines"), fsa_lines.assign(run_id=run_id))
    for r in fsa.to_dict("records"):
        say(
            log,
            f"fsa_balances {r['year']} {r['account']}: {r['reimbursed']:,.2f} of {r['elected']:,.2f} "
            f"reimbursed, {r['left']:,.2f} left"
            + (f", claims due {r['claim_deadline']}" if r["claim_deadline"] else ""),
        )
    todo = nudges.route(
        nudges.build(
            day,
            params,
            due,
            editor_review,
            tax_plan,
            tax_elections,
            stubs,
            fsa,
            changed,
            found,
            everything=True,
            tests=tests,
            medical_lines=medical_lines,
            unpaired=unpaired,
        ),
        params,
    )
    sheets.replace_table(reports, schema.table(schema.REPORTS, "nudges"), todo.assign(run_id=run_id))
    dated = todo[todo["show_from"] != ""]
    showing = dated[(dated["show_from"] <= today) & ((dated["show_until"] == "") | (dated["show_until"] >= today))]
    left = nudges.unassigned(todo)
    say(
        log,
        f"nudges: {todo['key'].nunique()} alerts, {len(showing)} things due in the weekly emails as of today, "
        f"{len(nudges.recipients(params))} people to email",
    )
    result["alerts_unassigned"] = len(left)
    c.things["alerts_unassigned"] = [{"title": name, "detail": section, "link": ""} for _, name, section in left]
    if left:
        say(
            log, f"alerts: {logs.counted(len(left), 'alert')} with no one to email: " + ", ".join(n for _, n, _ in left)
        )


@timed
def _legacy_check(c: Compute, result, legacy_id, legacy_year, legacy_actuals, legacy_blank):
    """One legacy year's monthly actuals against the old rollup, and its lines with no Line Item."""
    reports, run_id, log, session = c.reports, c.run_id, c.log, c.session
    rows = (
        session.sheets.open_by_key(legacy_id)
        .worksheet(str(legacy_year))
        .get_values(value_render_option=sheets.UNFORMATTED)
    )
    year_actuals = legacy_actuals[legacy_actuals["month"].str.startswith(str(legacy_year))]
    check = compute.compare_to_legacy(year_actuals, legacy.parse_rollup_rows(rows))
    check["run_id"] = run_id
    sheets.replace_table(reports, schema.table(schema.REPORTS, "legacy_check"), check)
    result.update({"checked": len(check), "mismatches": int((~check["match"]).sum())})
    say(log, f"legacy check {legacy_year}: {result['mismatches']} mismatches of {len(check)}")
    blank = legacy_blank[legacy_blank["date"].astype(str).str.startswith(str(legacy_year))]
    result["legacy_uncategorized"] = len(blank)
    for row in blank.to_dict("records"):
        say(
            log, f"  not in the old rollup (no Line Item): {row['date']} {row['payee_raw']} {-float(row['amount']):.2f}"
        )


def compute_all(
    session: Session,
    folder_id: str,
    legacy_id: str | None = None,
    legacy_year: int | None = None,
    run_id: str | None = None,
    log: Log = print,
) -> StageResult:
    """Stage 2: read the ledger, rebuild Reports, and optionally check one year against the legacy rollup.

    Each part below writes its own Reports tables and says what it did; this function only orders them and
    hands each the results it needs from the parts before."""
    run_id = run_id or new_run_id()
    log, said = recording(log)
    say(log, f"run {run_id}: reading the ledger")
    say(log, f"versions: {versions()}")
    computed_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    clock = Clock()
    raw, reports, opened = bootstrap(session, folder_id)
    for line in renamed(opened):  # compute run by itself on a ledger from before the renaming
        say(log, f"ledger renamed: {line}")
    asked = sheets.calls(raw) + sheets.calls(reports)
    sheets.prefetch(raw)  # every ledger tab in one read (those this run's ingest read are already held)
    reading, problems = LedgerReading.of(raw)
    for line in problems:
        say(log, line, "WARN")
    for line in reading.notes():
        say(log, line)
    ledger = LedgerView(raw, reading)  # every read below sees accounts renamed, readings moved, activity corrected
    c = Compute(session, ledger, reports, run_id, computed_at, log, clock)
    clock.lap("read the ledger")
    with sheets.batched(reports):  # every table goes to Reports together at the end; on an error none does
        result = _compute(c, said, legacy_id, legacy_year)
    result["sheets_calls"] = sheets.calls(raw) + sheets.calls(reports) - asked
    return result


def _compute(c: Compute, said: list, legacy_id: str | None, legacy_year: int | None) -> StageResult:
    """compute_all's parts in order, each writing its Reports tables and saying what it did."""
    ledger, reports, run_id, computed_at, log = c.ledger, c.reports, c.run_id, c.computed_at, c.log
    with c.clock.part("books and Line Items"):
        books, categorized = read_and_categorize(ledger)  # this run's ingest may have worked them out already
    effective, decisions, params = books["effective"], books["decisions"], books["parameters"]
    moved = _transfers(c, books)
    legacy_checked, legacy_blank = compute.legacy_rows(books["txns"])
    legacy_actuals = compute.monthly_actuals(legacy_checked)  # as ingested, for the legacy check
    cat = _line_items(c, books, categorized)
    counts, actuals = cat["counts"], cat["actuals"]
    _investment_flows(c)
    plan = _budget(c, books, categorized, actuals)
    notices = _line_item_notices(c, books, plan["rules"], read_ledger(c.ledger, "people"))
    published = _editor(c, books, plan["rules"], plan["planned"], actuals)
    checked = _checks(c, books, effective, categorized)
    sched = _mortgage(c, categorized)
    worth = _investments_and_homes(c, books, sched)
    form_8949, lot_result = _lots(c, books)
    worth.update(lot_result)
    worth.update(_retirement(c, books, actuals, sched, plan["targets"]))
    found = _recurring(c, books, categorized)
    changed = found["changed"]
    looked = _budget_checks(c, books, categorized, plan, found["subs"])
    _flows(c, books, categorized)
    _giving(c, books, categorized)
    dupes = _duplicates(c, books, effective)

    paired, lonely, waiting = moved["paired"], moved["lonely"], moved["waiting"]
    result = notices | {
        "run_id": run_id,
        "version": __version__,
        "months": actuals["month"].nunique(),
        "rows": len(actuals),
        "subscription_price_changes": len(changed),
        "review_open_lines": counts["open_lines"],
        # lines of an owned type no one has said the owner of: they need review as much as a line with no Line Item
        "review_unowned_lines": counts.get("unowned_lines", 0),
        "people_unknown": counts.get("people_unknown", 0),
        "downloads_due": len(checked["to_get"]),
        "receipts_missing": len(checked["missed"]),
        "balances_off": len(checked["off"]),
        "stubs_missing": len(checked["forgot"]),
        "pay_not_deposited": len(checked["lost"]),
        "possible_duplicates": len(dupes),
        "transfer_pairs": len(paired),
        "transfers_unmatched": len(waiting),
        "transfers_unmatched_answered": len(lonely) - len(waiting),
        # how lines since REVIEW_FROM were categorized, for the status page's breakdown
        "line_items": {
            "since": categorize.REVIEW_FROM,
            "decided": counts["decided"],
            "waiting": counts["waiting"],
            "open_lines": counts["open_lines"],
        },
        **worth,
        "grants_unowned": c.grants_unowned,
    }

    facts = _filed_taxes(c, result)
    _tax_sources(c, result)
    stubs, jobs = _pay(c, result)
    tax_plan = tax_elections = None  # this year's, for the weekly email
    if not stubs.empty:
        _withholding_backtests(c, result, stubs, decisions)
        tax_plan, tax_elections = _projection(
            c, result, books, stubs, jobs, facts, form_8949, categorized, plan["targets"]
        )
        _pay_plan(c, books, stubs, jobs, actuals, plan["targets"])
    _settings_and_receipts(c, params, result)
    tests = _home_tests(c, params)
    medical_lines = _medical(c, books, categorized, facts)
    _education(c, books, categorized)
    _nudges(
        c,
        result,
        params,
        stubs,
        categorized,
        checked["due"],
        published["editor_review"],
        tax_plan,
        tax_elections,
        changed,
        looked,
        tests,
        medical_lines,
        checked["forgot"],
    )
    if legacy_id and legacy_year:
        _legacy_check(c, result, legacy_id, legacy_year, legacy_actuals, legacy_blank)

    say(log, "compute: where the time went: " + c.clock.said())
    result["seconds"] = dict(c.clock.seconds)
    result["things"] = {key: found for key, found in c.things.items() if found}
    record_stage(reports, "compute", run_id, computed_at, result | {"versions": versions()}, said)
    return result
