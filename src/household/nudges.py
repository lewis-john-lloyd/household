"""The weekly emails' alerts, and the FSA balances they nag about.

Compute publishes nudges to Reports: each a thing to do, under the action it calls for, with the window of
dates in which it is worth an email (show_from to show_until). The weekly script (nudge/code.js) only
compares those dates with the day it runs, so a Reports table a few weeks old still gives the right email.
The script adds what only it can see live: files waiting in the inbox, and Reports behind the ledger.

Every alert that could ever be emailed is a line item with a key (download_<source>, tax_federal, review,
...), in one of five sections, listed even when nothing is wrong (its row then has no show_from), so the
views' Alerts part can say who gets it before it fires. Who gets it is the household setting alert_to:<key>:
names from alert_recipient:<name> settings, or none for an alert nobody is emailed about. route() puts each
row's addresses in `to`, and `routing` says sent, off, or unassigned (the weekly script sends an unassigned
alert to its owner and marks it so; Status says how many there are).

The rules, as the household set them: an email is for things that need doing. A thing that has gone stale
is worth one once it has been stale STALE_DAYS (a download, once a month its data doesn't finish is over); a
thing with a deadline, once the deadline is LEAD_DAYS away.
FSA money left from last year is worth one every week from January 1 until it is claimed or its deadline
passes.

FSA balances: what was elected (the plan year's deductions on the pay stubs) less what came back
(reimbursement deposits from the administrator, fsa_payee_pattern, in the Line Items each account pays,
lpfsa_categories and dcfsa_categories). A deposit between January 1 and last year's claim deadline pays
last year's money first, since last year's is the money with a deadline; a note "fsa 2026" on the
transaction puts it in that plan year instead.
"""

import re
from datetime import date, timedelta

import pandas as pd

from . import checks as coverage_checks
from . import hometests, medical, projection, recurring, settings

STALE_DAYS = 30
LEAD_DAYS = 30
NOTE_YEAR = re.compile(r"\bfsa\s*(20\d\d)\b", re.IGNORECASE)
COLUMNS = [
    "key",
    "section",
    "name",
    "group",
    "under",
    "under_note",
    "item",
    "detail",
    "show_from",
    "show_until",
    "link",
]
# what heads a download that has no institution: a history of orders, and an account whose institution the
# ledger doesn't say (the views' Status says the same: web/src/shape.ts)
HISTORIES = "Order histories"
NO_INSTITUTION = "Institution not set"
MISSED = "Emailed receipts that stopped coming"
ROUTED = COLUMNS + ["to", "routing"]
FSA_COLUMNS = ["year", "account", "elected", "reimbursed", "left", "claim_deadline", "line_items"]
# what a plan year's balance is made of: each reimbursement deposit under the year it was counted to (one that
# closes a year and opens the next is a row in each), and each Transaction in the account's Line Items
FSA_LINE_COLUMNS = ["year", "account", "kind", "txn_id", "date", "payee", "line_item", "amount"]
PAID_BACK, SPENT = "paid back", "spent"
ACCOUNTS = {  # account: (its name, the pay stub line matcher, its Line Items setting, its deadline setting, its
    # plan in the elections report)
    "lpfsa": (
        "Limited-purpose FSA",
        projection.HEALTH_FSA,
        "lpfsa_categories",
        "lpfsa_claim_deadline",
        projection.HEALTH_FSA_PLAN,
    ),
    "dcfsa": (
        "Dependent care FSA",
        projection.DEPENDENT_CARE,
        "dcfsa_categories",
        "dcfsa_claim_deadline",
        "dependent-care FSA",
    ),
}
GROUPS = {  # the email's sections, in order
    "settings": "Fix a setting",
    "fsa": "Claim FSA reimbursements",
    "tax": "Change before the year's last paychecks",
    "download": "Download into the inbox",
    "emailed": "Categorize Transactions no emailed receipt came for",
    "receipts": "Check emailed receipts",
    "review": "Answer in Review",
    "subscriptions": "Recurring charges that changed price",
    "budget": "Budgets to check",
    "medical": "Attach medical papers",
    "home_tests": "Home tests",
}
SECTIONS = {  # each Group's section of the email, the sections in order
    "tax": "Taxes and benefits",
    "fsa": "Taxes and benefits",
    "download": "Books upkeep",
    "emailed": "Books upkeep",
    "receipts": "Books upkeep",
    "review": "Books upkeep",
    "subscriptions": "Spending",
    "budget": "Spending",
    "medical": "Taxes and benefits",
    "home_tests": "Home",
    "settings": "System",
}
SECTION_ORDER = ["Taxes and benefits", "Books upkeep", "Spending", "Home", "System"]
# alerts the weekly script finds live: key, section, name, and what it checks
LIVE = [
    ("inbox", "Books upkeep", "Files waiting in the inbox", "files a month in the inbox, or refused by ingest"),
    ("compute", "Books upkeep", "Reports behind the ledger", "an ingest a month old that compute never followed"),
    ("exporter", "System", "The receipt exporter", "a receipt exporter that has not finished a run in three days"),
    ("email", "System", "The weekly email's own trouble", "Reports or the inbox it can't read"),
]
MIN_401K_GAP = 100  # dollars a 401(k) projection may miss its limit by before it is worth an email


def _iso(d):
    return d.isoformat() if d else ""


def _day(text):
    try:
        return date.fromisoformat(str(text)[:10])
    except ValueError:
        return None


def _rate(rate):
    """A rate as a percent to a hundredth of a point, as the plan works it out: 31.25%, 22%."""
    return f"{float(rate) * 100:.2f}".rstrip("0").rstrip(".") + "%"


def _lines(n):
    return f"{n} Transaction" if n == 1 else f"{n} Transactions"


def _money(x):
    return f"{abs(float(x)):,.0f}"


def _by_institution(coverage):
    """Coverage's rows, each with what heads it in the email (under): its institution, the accounts of one
    institution together and the institutions in order, then the histories of orders. A table
    with no institution column (an older one) keeps its order and has no headings."""
    rows = coverage.to_dict("records")
    if "institution" not in coverage.columns:
        return [r | {"under": ""} for r in rows]
    out = []
    for r in rows:
        kind = r.get("kind") or ("explanation" if r["source"] in coverage_checks.SERVICES else "account")
        named = str(r.get("institution") or "").strip()
        named = "" if named.lower() == "nan" else named
        out.append(r | {"under": (named or NO_INSTITUTION) if kind == "account" else HISTORIES})
    last = {NO_INSTITUTION: 1, HISTORIES: 2}
    return sorted(out, key=lambda r: (last.get(r["under"], 0), r["under"].casefold(), str(r["source"])))


def _said(value):
    """A cell's words, "" for an empty one (a table read back may hand an empty cell back as nan)."""
    text = str(value if value is not None else "").strip()
    return "" if text.lower() == "nan" else text


def alert_key(*parts):
    """A line item's key, as alert_to:<key> names it: lower case letters, digits and _."""
    return "_".join(settings.symbol_key(p) for p in parts if str(p).strip())


def _quoted(text):
    """Text as a value in a link: letters, digits and - _ . : as they are, every other byte as %XX."""
    return "".join(
        ch if ch.isascii() and (ch.isalnum() or ch in "-_.:") else "".join(f"%{b:02X}" for b in ch.encode())
        for ch in str(text)
    )


def _view(params, view, tab="", find=(), opened=""):
    """A link into the views: a page, a part of it, and within the part what the alert is about, so the link
    lands on the things it names and not on the whole list they are in. find is the part's fields and what each
    must be ((field, value) pairs: Search's status and decidedBy, Merchants' waiting); opened is the key of the
    one thing to open (a setting)."""
    base = settings.link(params, "views_url")
    if not base:
        return ""
    link = f"{base}{'&' if '?' in base else '?'}view={view}" + (f"&tab={tab}" if tab else "")
    if find:
        link += "&find=" + ",".join(f"{_quoted(field)}:{_quoted(value)}" for field, value in find)
    return link + (f"&open={_quoted(opened)}" if opened else "")


def _deadline(params, key, plan_year):
    """The claim deadline, and whether it was set (an unset one is taken as March 31 of the next year)."""
    set_ = settings.claim_deadline(params, key, plan_year)
    return (set_, True) if set_ else (date(plan_year + 1, 3, 31), False)


def elected(stubs, matcher, year, today):
    """A plan year's FSA deductions: the year-to-date on each person's last stub that year, and for the year in
    progress the latest deduction on each paycheck still to come (fsa_balances prefers the elections report's
    projection for this year, which knows the paychecks that carry no deductions)."""
    if stubs is None or stubs.empty:
        return 0.0
    rows = stubs[
        (stubs["kind"] == "pre_tax")
        & stubs["stub_line"].astype(str).map(matcher)
        & (stubs["pay_date"].astype(str).str[:4] == str(year))
    ].copy()
    if rows.empty:
        return 0.0
    rows["ytd"] = pd.to_numeric(rows["ytd_amount"], errors="coerce").fillna(0.0)
    rows["now"] = pd.to_numeric(rows["amount"], errors="coerce").fillna(0.0)
    total = 0.0
    for _, one in rows.sort_values("pay_date", kind="stable").groupby(["person", "employer"]):
        last = one.iloc[-1]
        total += float(last["ytd"])
        if year == today.year:
            total += float(last["now"]) * len(projection.remaining_pay_dates(str(last["pay_date"])[:10], year))
    return round(total, 2)


def fsa_balances(stubs, categorized, params, today, elections=None):
    """Each plan year's FSA money per account: elected, reimbursed, left, the claim deadline, and the Line Items
    marked as the account's (fsa_detail's first table). This year's election is the elections report's
    projection when it is given."""
    return fsa_detail(stubs, categorized, params, today, elections)[0]


def fsa_detail(stubs, categorized, params, today, elections=None):
    """(the balances, their lines): fsa_balances' table, and under each plan year the deposits that paid it back
    and the Transactions spent in the account's Line Items that year (FSA_LINE_COLUMNS). A Line Item is the
    account's when it is marked so (Books, Line Items), which is where a page sends the reader to change it."""
    years = sorted({int(y) for y in stubs["pay_date"].astype(str).str[:4]}) if stubs is not None and len(stubs) else []
    pattern = settings.value(params, "fsa_payee_pattern")
    out, lines = [], []
    for account, (_, matcher, line_items_key, deadline_key, plan) in ACCOUNTS.items():
        chosen = {y: elected(stubs, matcher, y, today) for y in years}
        if elections is not None and len(elections) and today.year in chosen:
            mine = elections[(elections["plan"] == plan) & (elections["year"].astype(str) == str(today.year))]
            if len(mine):
                chosen[today.year] = round(float(pd.to_numeric(mine["projected"], errors="coerce").sum()), 2)
        chosen = {y: v for y, v in chosen.items() if v}
        if not chosen:
            continue
        paid = {y: 0.0 for y in chosen}
        line_items = settings.names(params, line_items_key)

        def line(year, kind, d, amount, account=account):
            lines.append(
                {
                    "year": year,
                    "account": account,
                    "kind": kind,
                    "txn_id": str(d.get("txn_id", "")),
                    "date": str(d.get("date", ""))[:10],
                    "payee": str(d.get("payee_raw", "")),
                    "line_item": str(d.get("line_item", "")),
                    "amount": round(amount, 2),
                }
            )

        def count(year, d, amount, paid=paid):
            paid[year] += amount
            if amount:
                line(year, PAID_BACK, d, amount)

        if line_items and categorized is not None and len(categorized):
            c = categorized[categorized["line_item"].astype(str).str.lower().isin(line_items)]
            came = pd.to_numeric(c["amount"], errors="coerce") > 0
            back = (
                came & c["payee_raw"].astype(str).str.contains(pattern, case=False, regex=True)
                if pattern
                else came & False
            )
            for d in c[back].sort_values("date", kind="stable").to_dict("records"):
                amount, day = float(d["amount"]), _day(d["date"])
                said = NOTE_YEAR.search(str(d.get("note", "")))
                if said and int(said.group(1)) in paid:
                    count(int(said.group(1)), d, amount)
                    continue
                prior = day.year - 1 if day else None
                if prior in paid and day <= _deadline(params, deadline_key, prior)[0]:
                    room = max(chosen[prior] - paid[prior], 0.0)
                    count(prior, d, min(amount, room))
                    amount -= min(amount, room)
                if amount > 0 and day and day.year in paid:
                    count(day.year, d, amount)
                elif amount > 0 and prior in paid:  # past last year's deadline, with no plan this year
                    count(prior, d, amount)
            # what the account's Line Items spent in each plan year: money back that is no reimbursement (a
            # provider's refund) takes away from it
            for d in c[~back].sort_values("date", kind="stable").to_dict("records"):
                day = _day(d["date"])
                if day and day.year in chosen and str(d.get("era", "")) != "legacy":
                    line(day.year, SPENT, d, -float(pd.to_numeric(d["amount"], errors="coerce") or 0.0))
        for y in chosen:
            deadline, _ = _deadline(params, deadline_key, y)
            out.append(
                {
                    "year": y,
                    "account": account,
                    "elected": chosen[y],
                    "reimbursed": round(paid[y], 2),
                    "left": round(chosen[y] - paid[y], 2),
                    "claim_deadline": _iso(settings.claim_deadline(params, deadline_key, y)),
                    "line_items": ", ".join(sorted(line_items)),
                }
            )
    return pd.DataFrame(out, columns=FSA_COLUMNS), pd.DataFrame(lines, columns=FSA_LINE_COLUMNS)


def _last_paycheck(stubs, person, employer, year):
    """The year's last paycheck for a person at an employer, counted on from their latest paycheck. An
    off-cycle stub (a vest, a correction: its pay period one day) is not a paycheck to count on from."""
    mine = stubs[(stubs["person"].astype(str) == str(person)) & (stubs["employer"].astype(str) == str(employer))]
    if {"period_start", "period_end"} <= set(mine.columns):
        cycle = mine[mine["period_start"].astype(str) != mine["period_end"].astype(str)]
        mine = cycle if len(cycle) else mine
    if mine.empty:
        return None
    dates = projection.remaining_pay_dates(str(mine["pay_date"].astype(str).max())[:10], year)
    return dates[-1] if dates else None


def build(
    today,
    params,
    coverage=None,
    review=None,
    plan=None,
    elections=None,
    stubs=None,
    fsa=None,
    changed=None,
    checks=None,
    everything=False,
    tests=None,
    medical_lines=None,
    unpaired=None,
):
    """The nudges: one row per thing to do, with the dates between which it belongs in the weekly email. With
    everything, each line item that has nothing to do also gets a row saying so, with no dates.

    unpaired: the pay deposits and stubs that don't pair up (checks.paychecks). A person's deposits with no
    stub are a download to get, said once the month of the oldest is over, like any other."""
    rows = []
    quiet = {}  # key: (group, name, detail, link) of each line item, said when nothing is due for it

    def add(group, item, detail, show_from, show_until=None, link="", key=None, name=None, under="", under_note=""):
        rows.append(
            {
                "key": key or group,
                "section": SECTIONS[group],
                "name": name or item,
                "group": GROUPS[group],
                "under": under,
                "under_note": under_note,
                "item": item,
                "detail": detail,
                "show_from": _iso(show_from),
                "show_until": _iso(show_until),
                "link": link,
            }
        )

    def line(group, key, name, fine, link="", under=""):
        quiet.setdefault(key, (group, name, fine, link, under))

    line("settings", "settings", "Settings that can't be used", "every setting can be used")

    for key, v, problem in settings.check(params):
        add(
            "settings",
            key,
            f"{v!r} {problem}; the weekly email leaves it out until it is fixed",
            today,
            link=_view(params, "edit", "settings", opened=key),  # the setting itself
            name="Settings that can't be used",
        )

    if fsa is not None and len(fsa):
        for account in sorted(set(fsa["account"])):
            line("fsa", f"fsa_{account}", ACCOUNTS[account][0], "nothing of last year's left to claim")
        for r in fsa[(fsa["year"] < today.year) & (fsa["left"] > 0.005)].to_dict("records"):
            name, _, _, deadline_key, _ = ACCOUNTS[r["account"]]
            deadline, known = _deadline(params, deadline_key, int(r["year"]))
            if deadline < today:
                continue
            due = (
                f"claims due {deadline:%B} {deadline.day}"
                if known
                else f"set {deadline_key} for the real deadline; until then March 31 is assumed"
            )
            add(
                "fsa",
                f"{name} {r['year']}",
                f"{_money(r['left'])} of {_money(r['elected'])} not reimbursed yet; {due}",
                date(int(r["year"]) + 1, 1, 1),
                deadline,
                settings.link(params, "fsa_claims_url"),
                key=f"fsa_{r['account']}",
                name=name,
            )
        unset = [
            k for k in ("fsa_payee_pattern", "lpfsa_categories", "dcfsa_categories") if not settings.value(params, k)
        ]
        if unset and (fsa["year"] < today.year).any():
            add(
                "settings",
                ", ".join(unset),
                "not set, so no FSA reimbursement is counted and every balance looks unclaimed",
                date(today.year, 1, 1),
                link=_view(params, "edit", "settings", opened=unset[0]),  # the first of them, the rest beside it
                name="Settings that can't be used",
            )

    tolerance = settings.number(params, "withholding_tolerance", 500)
    target = settings.number(params, "target_refund", 2000)
    if plan is not None and len(plan) and stubs is not None:
        aimed = plan[(pd.to_numeric(plan["target"], errors="coerce") - target).abs() < 0.5]
        for r in aimed.to_dict("records"):
            federal = r["return"] == "federal"
            tax_key = "tax_federal" if federal else alert_key("tax", r["return"])
            tax_name = "Federal withholding" if federal else f"{str(r['return']).title()} withholding"
            line(
                "tax",
                tax_key,
                tax_name,
                f"projected {'a refund of ' if float(r['projected']) >= 0 else 'owing '}{_money(r['projected'])}, "
                f"within {_money(tolerance)} of the target refund or nothing left to change",
                settings.link(params, "payroll_url"),
            )
            if pd.isna(r.get("suggested_extra")) or abs(float(r["projected"]) - target) <= tolerance:
                continue
            last = _last_paycheck(stubs, r["person"], r["employer"], today.year)
            if not last:
                continue
            now, extra, lands = float(r["current_extra"]), float(r["suggested_extra"]), float(r["lands_at"])
            vest = float(r["vest_rate"]) if pd.notna(r.get("vest_rate")) else None
            # the supplemental rate is the other lever, and only for federal withholding on vests and bonuses
            # and only while a vest is still to come: the plan says how many are (none once the year's last
            # has been paid; a plan from before it said is taken to have some)
            none_left = pd.notna(r.get("vests_left")) and int(r["vests_left"]) == 0
            supplemental = federal and vest is not None and abs(lands - target) > tolerance and not none_left
            if abs(extra - now) < 0.01 and not supplemental:
                continue  # nothing the household can change gets closer
            verdict = (
                f"a refund of {_money(r['projected'])}"
                if float(r["projected"]) >= 0
                else f"owing {_money(r['projected'])}"
            )
            steps = []
            if abs(extra - now) >= 0.01:
                steps.append(
                    f"set the extra withholding to {extra:,.2f} a paycheck (now {now:,.2f}) for the last "
                    f"{int(r['paychecks_left'])} paychecks"
                    + (
                        ""
                        if abs(lands - target) <= 1
                        else f", which gets to {'a refund of ' if lands >= 0 else 'owing '}{_money(lands)}"
                    )
                )
            show_from, show_until = last - timedelta(days=LEAD_DAYS), last
            if supplemental and pd.notna(r.get("suggested_rate")) and _day(r.get("next_vest")):
                # the plan worked the rate out for the vests still to come (changed before the next one), and
                # the last vest from which it can still close the gap: that one is the deadline, so the email
                # says so while it can, not only before the last paychecks
                soon, by = _day(r["next_vest"]), _day(r.get("rate_by")) or _day(r["next_vest"])
                at, left = float(r["rate_lands_at"]), int(r["vests_left"])
                steps.append(
                    f"{'then ' if steps else ''}set the supplemental rate for vests and bonuses to "
                    f"{_rate(r['suggested_rate'])} (now {vest:.0%}) before the {soon:%B} {soon.day} vest: "
                    f"with the {left} vest{'' if left == 1 else 's'} left that "
                    + (
                        "lands on it"
                        if abs(at - target) <= 1
                        else f"gets to {'a refund of ' if at >= 0 else 'owing '}{_money(at)}, as near as the rate goes"
                    )
                )
                # the sentence names the next vest, so it is only true until that vest: the email goes out for
                # days after a run, and the run after the vest says the one after it
                show_from = min(show_from, by - timedelta(days=LEAD_DAYS))
                show_until = min(max(last, by), soon - timedelta(days=1))
            elif supplemental:
                steps.append(
                    f"{'then ' if steps else ''}{'lower' if lands > target else 'raise'} the supplemental "
                    f"rate for vests and bonuses (now {vest:.0%}) to close the rest"
                )
            which = "Federal (W-4 Step 4(c))" if federal else "Wisconsin (WT-4 additional amount)"
            add(
                "tax",
                f"{which} withholding",
                f"projected {verdict} against a target refund of {_money(target)}: " + "; ".join(steps),
                show_from,
                show_until,
                settings.link(params, "payroll_url"),
                key=tax_key,
                name=tax_name,
            )
    if elections is not None and len(elections) and stubs is not None:
        mine = elections[elections["plan"].isin(["401(k) elective deferral", projection.MEGA_BACKDOOR])]
        for r in mine.to_dict("records"):
            plan_key, plan_name = alert_key("plan", r["person"], r["plan"]), f"{r['person']} {r['plan']}"
            line(
                "tax",
                plan_key,
                plan_name,
                "on pace for its limit",
                settings.link(params, "benefits_url") or settings.link(params, "payroll_url"),
            )
            if r["status"] == "at limit" or pd.isna(r.get("gap")) or abs(float(r["gap"])) < MIN_401K_GAP:
                continue
            last = _last_paycheck(stubs, r["person"], r["employer"], today.year)
            if not last:
                continue
            off = f"{_money(r['gap'])} short of" if float(r["gap"]) > 0 else f"{_money(r['gap'])} over"
            add(
                "tax",
                f"{r['person']} {r['plan']}",
                f"on pace for {_money(r['projected'])}, {off} the "
                f"{_money(r['limit'])} limit; change the contribution before the last paycheck on {last:%B} {last.day}",
                last - timedelta(days=LEAD_DAYS),
                last,
                settings.link(params, "benefits_url") or settings.link(params, "payroll_url"),
                key=plan_key,
                name=plan_name,
            )

    if coverage is not None and len(coverage):
        for r in _by_institution(coverage):
            called = _said(r.get("name")) or str(r["source"])  # as a person knows it (coverage.name)
            if r.get("kind") == "email":
                # its receipts come by email, so nothing is downloaded: what can need a person is a line that
                # has waited a month for a receipt that may never come
                emailed_key = alert_key("emailed", r["source"])
                # Search on the lines that wait for this service's receipts, not on every line
                search = _view(
                    params, "edit", "search", find=(("status", "waiting"), ("decidedBy", f"waiting for {r['source']}"))
                )
                line("emailed", emailed_key, called, "no Transaction has waited long for its emails", search)
                count = int(float(r.get("waiting_lines") or 0))
                since = _day(r.get("waiting_since", ""))
                shown = since + timedelta(days=coverage_checks.WAITED) if since else None
                if count and shown and (everything or today >= shown):
                    add(
                        "emailed",
                        called,
                        f"{_lines(count)} {'has' if count == 1 else 'have'} waited since {since:%B} {since.day}, "
                        f"{since.year} for an emailed receipt, which the receipt exporter brings by itself; "
                        f"give {'it' if count == 1 else 'them'} a Line Item in Search if none is coming",
                        shown,
                        link=search,
                        key=emailed_key,
                    )
                # and receipts that should have come and didn't: enough of them says its emails go to another
                # mailbox, or its reader no longer reads them. One line item for them all.
                line(
                    "receipts",
                    "receipts",
                    MISSED,
                    "every history's emailed receipts are arriving",
                    _view(params, "status"),
                )
                missed = int(float(r.get("unexplained_lines") or 0))
                latest = _day(r.get("unexplained_latest", ""))
                if missed >= coverage_checks.UNEXPLAINED_MIN and latest:
                    add(
                        "receipts",
                        called,
                        f"{_lines(missed)} in the last {coverage_checks.UNEXPLAINED_DAYS} days had no emailed "
                        f"receipt, the newest on {latest:%B} {latest.day}, {latest.year}. If the receipts went to "
                        "another mailbox, forward them to this one; if they came here, the sender may have changed "
                        "its email and the reader no longer reads it",
                        latest,
                        latest + timedelta(days=coverage_checks.WAITED),
                        link=_view(params, "status"),
                        key="receipts",
                        name=MISSED,
                    )
                continue
            source_key = alert_key("download", r["source"])
            under = r["under"]
            line("download", source_key, called, "nothing waits for it", _view(params, "status"), under)
            newest = _day(r.get("newest", ""))
            waiting = int(float(r.get("waiting_lines") or 0))
            if r["status"] not in ("due", "never downloaded") and not (everything and newest):
                continue
            # the kind of file to get and how to name it: once under the institution when every account of it
            # takes the same, else on the line
            once = _said(r.get("institution_download"))
            how = "" if once or not _said(r.get("download")) else f". {_said(r.get('download'))}"
            if newest:
                # said from the day it falls due: once a month its data doesn't reach the end of is over
                gap = str(r.get("due_after_days") or "").strip()
                gap = "" if gap.lower() == "nan" else gap
                add(
                    "download",
                    called,
                    f"has everything through {newest:%B} {newest.day}, {newest.year}"
                    + (f"; {_lines(waiting)} {'waits' if waiting == 1 else 'wait'} for it" if waiting else "")
                    + how,
                    coverage_checks.falls_due(newest, int(float(gap)) if gap else None),
                    link=_view(params, "status"),
                    key=source_key,
                    under=under,
                    under_note=once,
                )
            elif waiting:
                add(
                    "download",
                    called,
                    f"never downloaded; {_lines(waiting)} {'waits' if waiting == 1 else 'wait'} for it{how}",
                    today,
                    link=_view(params, "status"),
                    key=source_key,
                    under=under,
                    under_note=once,
                )

    # pay stubs: no account holds them, so what says one is missing is its deposit (checks.paychecks)
    if stubs is not None and len(stubs):
        # a line item for each job with a stub in the last year: an employer long left has none to get
        lately = stubs[stubs["pay_date"].astype(str).str[:10] >= _iso(today - timedelta(days=365))]
        for person, employer in sorted(set(zip(lately["person"].astype(str), lately["employer"].astype(str)))):
            line(
                "download",
                alert_key("paystubs", person, employer),
                f"{person.title()}'s pay stubs",
                "every pay deposit has its stub",
                _view(params, "status"),
                employer,
            )
    forgot = (
        unpaired[unpaired["status"].astype(str).str.startswith("missing stub")]
        if unpaired is not None and len(unpaired)
        else None
    )
    if forgot is not None and len(forgot):
        for (person, employer), g in forgot.groupby([forgot["person"].astype(str), forgot["employer"].astype(str)]):
            days = sorted(d for d in (_day(x) for x in g["date"]) if d)
            if not days:
                continue
            first, last = days[0], days[-1]
            span = (
                f"on {first:%B} {first.day}"
                if first == last
                else f"from {first:%B} {first.day} to {last:%B} {last.day}"
            )
            add(
                "download",
                f"{person.title()}'s pay stubs",
                f"{len(days)} pay deposit{' has' if len(days) == 1 else 's have'} no pay stub, {span}, {last.year}. "
                "File: the pay stub PDFs, one a paycheck, under any name",
                # from the day after the oldest one's month ends: a stub can follow its deposit by weeks
                (pd.Timestamp(first).to_period("M") + 1).start_time.date(),
                link=_view(params, "status"),
                key=alert_key("paystubs", person, employer),
                under=employer,
            )

    line("review", "review", "Review questions", "no questions", _view(params, "edit", "review"))
    if review is not None and len(review):
        firsts = [d for d in (_day(x) for x in review["first"]) if d]
        if firsts:
            oldest = min(firsts)
            lines = int(pd.to_numeric(review["lines"], errors="coerce").fillna(0).sum())
            add(
                "review",
                f"{len(review)} question{'' if len(review) == 1 else 's'}",
                f"covering {_lines(lines)}, the oldest from {oldest:%B} {oldest.day}, {oldest.year}",
                oldest + timedelta(days=STALE_DAYS),
                link=_view(params, "edit", "review"),
                name="Review questions",
            )
    line(
        "subscriptions",
        "recurring",
        "Recurring charges that changed price",
        "no charge changed price lately",
        _view(params, "budget", "recurring"),
    )
    if changed is not None and len(changed):
        for r in changed.to_dict("records"):  # in the email for the weeks after the charge
            charged = _day(r["last"])
            add(
                "subscriptions",
                r["key"],
                f"{r['cadence']} charge now {r['change']}",
                charged,
                charged + timedelta(days=recurring.FRESH_DAYS),
                link=_view(params, "budget", "recurring"),
                key="recurring",
                name="Recurring charges that changed price",
            )
    line("budget", "budget_checks", "Budgets to check", "no budget well above usual", _view(params, "budget"))
    if checks is not None and len(checks):
        # a budget pushed up by one big line (budget_checks.py); price changes are their own Group above
        for r in checks[checks["kind"] == "target_high"].to_dict("records"):
            add(
                "budget",
                r["about"],
                r["label"],
                today,
                link=_view(params, "budget"),
                key="budget_checks",
                name="Budgets to check",
            )
    line(
        "medical",
        "medical_papers",
        "Medical Transactions missing papers",
        "every recent medical Transaction has its papers",
        _view(params, "taxes", "medical"),
    )
    missing = medical.missing_papers(medical_lines, today.isoformat())
    if missing:
        count, dollars, oldest = missing
        add(
            "medical",
            f"{_lines(count)} with no bill or explanation of benefits",
            f"{_money(dollars)} paid out of pocket since {oldest}; the HSA can pay it back only with its papers",
            _day(oldest) + timedelta(days=medical.PAPERS_AFTER_DAYS),
            link=_view(params, "taxes", "medical"),
            key="medical_papers",
            name="Medical Transactions missing papers",
        )
    line(
        "home_tests",
        "home_tests",
        "Home tests",
        "no test is over its level or due again",
        _view(params, "home", "tests"),
    )
    if tests is not None and len(tests):
        for r in tests[tests["latest"] == "yes"].to_dict("records"):
            if r["verdict"] == "act":  # until a newer reading replaces it
                add(
                    "home_tests",
                    hometests.said(r),
                    "over the level to act at; test again once it is dealt with",
                    _day(r["date"]),
                    link=_view(params, "home", "tests"),
                    key="home_tests",
                    name="Home tests",
                )
            elif r["next_due"]:
                add(
                    "home_tests",
                    hometests.said(r),
                    f"due again from {r['next_due']}",
                    _day(r["next_due"]),
                    link=_view(params, "home", "tests"),
                    key="home_tests",
                    name="Home tests",
                )
    if everything:
        have = {r["key"] for r in rows}
        for key, (group, name, fine, link, under) in quiet.items():
            if key not in have:
                add(group, name, fine, None, link=link, key=key, name=name, under=under)
        for key, section, name, fine in LIVE:
            rows.append(
                dict.fromkeys(COLUMNS, "")
                | {"key": key, "section": section, "name": name, "item": name, "detail": f"checked live: {fine}"}
            )
    order = list(GROUPS.values())
    return (
        pd.DataFrame(rows, columns=COLUMNS)
        .sort_values(
            "group", key=lambda g: g.map(lambda x: order.index(x) if x in order else len(order)), kind="stable"
        )
        .reset_index(drop=True)
    )


def recipients(params):
    """{name: address} for each alert_recipient:<name> set to a usable address."""
    out = {}
    for key, v in settings.household(params).items():
        base, _, who = key.partition(":")
        if base == "alert_recipient" and who and settings.ADDRESS.fullmatch(v):
            out[who] = v
    return out


def route(table, params):
    """The nudges with who gets each: `to`, the addresses alert_to:<key> names, and `routing`: sent, off (set to
    none) or unassigned (not set, or naming no one with a usable address)."""
    people = recipients(params)
    chosen = {key.partition(":")[2]: v for key, v in settings.household(params).items() if key.startswith("alert_to:")}
    to, routing = [], []
    for key in table["key"].astype(str) if len(table) else []:
        v = chosen.get(key, "").strip()
        names = settings.recipient_names(v)
        if v.lower() == "none":
            to.append(""), routing.append("off")
            continue
        found = [people[n] for n in names if n in people]
        to.append(", ".join(found))
        routing.append("sent" if found else "unassigned")
    return table.assign(to=to, routing=routing)[ROUTED]


def unassigned(table):
    """The line items no one gets and that are not set to none: [(key, name, section)], once each."""
    if not len(table):
        return []
    left = table[table["routing"] == "unassigned"].drop_duplicates("key")
    return list(zip(left["key"], left["name"], left["section"]))
