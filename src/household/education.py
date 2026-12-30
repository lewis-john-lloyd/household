"""Education for the tax return: what went into each education account in a year, what came out, the tuition
the household paid that year, what Wisconsin's Schedule CS makes of the savings, and what its Schedule PS
subtracts for each child's private school tuition (private_school, at the end).

An education account is an account of type "education" (a 529 plan). Its activity is in investment_activity:
a "contribution" is new money in, a "transfer_in" is a rollover from another plan (new to this account, but
not new savings), and a "withdrawal" is money out. Tuition paid is the year's Transactions in the Line Items
that count as tuition (taxuse.TUITION).

Wisconsin subtracts from income what a year puts into one of its own plans, up to a limit for each
beneficiary (Schedule CS; taxdata.WI_COLLEGE_SAVINGS). schedule_cs() works a beneficiary's years out in order,
as the schedule's parts do:

    deposits           the year's contributions, each on its day (line 2)
    within 365 days    a withdrawal is taken from the oldest money first; what it takes from a contribution made
                       less than 365 days before it (line 17a)
    added back         the part of that which an earlier return subtracted: no more than the year before's
                       subtraction (line 17b). It is added to Wisconsin income
    carryover          what the year before put in above its limit, less what was withdrawn within 365 days
                       and never subtracted (line 17c)
    subtraction        the year's deposits and the carryover, up to the limit

What it supposes, each said on the page: a rollover in from another plan is money already saved, so a
withdrawal takes it in its turn, oldest first, and it is neither a contribution toward the subtraction nor
money put in within 365 days (the schedule lets a rollover's principal be entered as a contribution, which
the ledger cannot tell from its earnings: a return that did so says its carryover); every earlier year's
subtraction was claimed in full (a part-year return prorates it); and earnings are left out of the balance a
withdrawal is taken from, which can only overstate what was withdrawn within 365 days. Two figures typed in return_facts
stand ahead of what it works out, each for a year and a beneficiary (person): wi_college_carryover, the
carryover into that year, and wi_college_savings, what that year's return subtracted. A rollover out to
another state's plan and a withdrawal that paid no education cost are not worked out.

The projection subtracts the year's subtraction and adds back its added-back amount (taxbook.booked,
projection.BOOKED).
"""

from datetime import date

import pandas as pd

from . import people, tax, taxdata

CS = ["carryover_in", "within_365", "added_back", "subtraction", "carryover_out"]  # Schedule CS, a beneficiary's year
TYPED = ["typed_carryover", "typed_subtraction"]  # the figures typed for the beneficiary's year, blank when none
COLUMNS = ["year", "account_id", "owner", "contributed", "rolled_in", "withdrawn", "limit", *CS, *TYPED, "tuition_paid"]
CONTRIBUTION, ROLLOVER = "contribution", "transfer_in"
CARRYOVER, CLAIMED = "wi_college_carryover", "wi_college_savings"  # the two typed figures, by year and person
KINDS = {"contribution": "contributed", "transfer_in": "rolled_in", "withdrawal": "withdrawn"}
ALL = ""  # the account_id of a year's row for every account together, which carries the tuition paid
WISCONSIN_PLANS = ("edvest", "tomorrow")  # the state's two plans, as an institution's name holds them
# private school tuition (Wisconsin's Schedule PS): a child's year, and the key its typed subtraction is kept under
SCHOOL = ["year", "person", "paid", "from_plan", "limit", "subtraction", "typed_subtraction"]
TUITION = "wi_private_tuition"
SECONDARY_AGE = 14  # a pupil is in grade 9 the school year that starts when they are 14 on September 1
NO_ONE = ""  # the person of tuition filed to a Line Item that is no child's own


def accounts_of(accounts):
    """{account_id: (owner, whether it is one of Wisconsin's own plans)} for the education accounts."""
    if accounts is None or accounts.empty:
        return {}
    out = {}
    for a in accounts.drop_duplicates("account_id", keep="last").to_dict("records"):
        if str(a.get("type", "")).strip() != "education":
            continue
        where = f"{a.get('institution', '')} {a['account_id']}".lower()
        out[str(a["account_id"])] = (str(a.get("owner", "")).strip(), any(p in where for p in WISCONSIN_PLANS))
    return out


def _typed(facts, key):
    """{(year, person): amount} for a figure typed in return_facts, its rows for a year and person added up."""
    if facts is None or facts.empty:
        return {}
    if "source_doc" in facts:  # one set from the views stands in for those before it
        facts = tax.estimates_in_force(facts)
    rows = facts[facts["key"].astype(str) == key]
    out: dict = {}
    for r in rows.to_dict("records"):
        at = (str(r["year"]), str(r.get("person", "") or "").strip())
        out[at] = round(out.get(at, 0.0) + float(pd.to_numeric(r["value"], errors="coerce") or 0.0), 2)
    return out


def _within_365(deposits, withdrawals):
    """{(year withdrawn, year contributed): amount}: what each withdrawal took from a contribution made less
    than 365 days before it, the oldest money taken first. deposits: [(day, amount, whether it is a
    contribution)], a rollover in being money that is taken in its turn and counts for nothing here;
    withdrawals: [(day, amount)]."""
    lots = [[pd.Timestamp(day), float(amount), counts] for day, amount, counts in sorted(deposits)]
    out: dict = {}
    for day, amount in sorted(withdrawals):
        at, left = pd.Timestamp(day), float(amount)
        for lot in lots:
            if left <= 0.005:
                break
            if lot[0] > at or lot[1] <= 0.005:
                continue
            took = min(lot[1], left)
            lot[1], left = lot[1] - took, left - took
            if lot[2] and (at - lot[0]).days < 365:
                key = (str(at.year), str(lot[0].year))
                out[key] = round(out.get(key, 0.0) + took, 2)
    return out


def schedule_cs(activity, accounts, facts=None):
    """{(year, beneficiary): {limit, deposited, carryover_in, within_365, added_back, subtraction,
    carryover_out, accounts, typed}} for Wisconsin's own plans, every year from a beneficiary's first deposit to
    its last movement that has a limit on file. deposited is the year's contributions (a rollover in is not
    one). A beneficiary is an account's owner, or the account itself when
    it names none; accounts: its accounts, in order. typed: which of the two typed figures stood in. A year
    before the first limit on file carries nothing into it."""
    held = {a: owner or a for a, (owner, wisconsin) in accounts_of(accounts).items() if wisconsin}
    if not held or activity is None or not len(activity):
        return {}
    moved = activity[activity["account_id"].astype(str).isin(set(held))]
    amounts = pd.to_numeric(moved["amount"], errors="coerce").fillna(0.0).abs()
    by_who: dict = {}
    rows = zip(moved["account_id"].astype(str), moved["date"].astype(str).str[:10], moved["kind"].astype(str), amounts)
    for account, day, kind, amount in rows:
        who = by_who.setdefault(held[account], {"in": [], "out": [], "accounts": set()})
        if kind in (CONTRIBUTION, ROLLOVER):
            who["in"].append((day, float(amount), kind == CONTRIBUTION))
            who["accounts"].add(account)
        elif kind == "withdrawal":
            who["out"].append((day, float(amount)))
            who["accounts"].add(account)
    carried, claimed = _typed(facts, CARRYOVER), _typed(facts, CLAIMED)
    out = {}
    for who, moves in sorted(by_who.items()):
        if not moves["in"]:
            continue
        early = _within_365(moves["in"], moves["out"])
        days = [m[0] for m in moves["in"] + moves["out"]]
        carry, before = 0.0, 0.0  # the carryover into the year, and what the year before subtracted
        for y in range(int(min(days)[:4]), int(max(days)[:4]) + 1):
            year, limit = str(y), taxdata.WI_COLLEGE_SAVINGS.get(y)
            if limit is None:
                carry, before = 0.0, 0.0
                continue
            typed = [k for k, known in ((CARRYOVER, carried), (CLAIMED, claimed)) if (year, who) in known]
            carry_in = carried.get((year, who), carry)
            deposited = round(sum(a for d, a, counts in moves["in"] if counts and d[:4] == year), 2)
            within = round(sum(a for (out_y, _), a in early.items() if out_y == year), 2)
            added_back = round(min(early.get((year, str(y - 1)), 0.0), before), 2)
            pool = max(carry_in + deposited - (within - added_back), 0.0)
            subtraction = claimed.get((year, who), round(min(limit, pool), 2))
            carry = round(max(pool - subtraction, 0.0), 2)
            before = subtraction
            out[(year, who)] = {
                "limit": limit,
                "deposited": deposited,
                "carryover_in": round(carry_in, 2),
                "within_365": within,
                "added_back": added_back,
                "subtraction": subtraction,
                "carryover_out": carry,
                "accounts": sorted(moves["accounts"]),
                "typed": typed,
                "typed_carryover": carried.get((year, who), ""),
                "typed_subtraction": claimed.get((year, who), ""),
            }
    return out


def for_return(year, activity, accounts, facts=None):
    """{subtraction, added_back, room, beneficiaries, said, back} for the year's Wisconsin return, every
    beneficiary together; None when no beneficiary has a Schedule CS year. room: what more could be subtracted
    this year under the limits; said and back say how the subtraction and the added-back amount came about, for
    the projection's working."""
    mine = {who: r for (y, who), r in schedule_cs(activity, accounts, facts).items() if y == str(year)}
    if not mine:
        return None
    said = "; ".join(
        f"{who}: {r['subtraction']:,.0f} of {r['deposited']:,.0f} put in"
        + (f" and {r['carryover_in']:,.0f} carried over" if r["carryover_in"] else "")
        + f", limit {r['limit']:,}"
        for who, r in sorted(mine.items())
    )
    back = "; ".join(
        f"{who}: {r['added_back']:,.0f} of {r['within_365']:,.0f} withdrawn within 365 days of its deposit"
        for who, r in sorted(mine.items())
        if r["added_back"]
    )
    return {
        "subtraction": round(sum(r["subtraction"] for r in mine.values()), 2),
        "added_back": round(sum(r["added_back"] for r in mine.values()), 2),
        "room": round(sum(max(r["limit"] - r["subtraction"], 0.0) for r in mine.values()), 2),
        "beneficiaries": len(mine),
        "said": "Schedule CS, from the education accounts' activity. " + said,
        "back": "Schedule CS, from the education accounts' activity. " + back,
    }


def by_year(activity, accounts, tuition, facts=None):
    """One row per education account per year it moved in (or has a Schedule CS year), and one for each year for
    all of them together (account_id ""), which also holds the tuition paid ({year: amount}). limit is the most
    Wisconsin subtracts for the account's beneficiary that year on a joint return, blank for a plan of another
    state or a year whose limit is not on file. The Schedule CS figures (CS) are a beneficiary's, written on
    the first of its accounts and blank on any other; the year's row adds them up."""
    held = accounts_of(accounts)
    cs = schedule_cs(activity, accounts, facts)
    first = {(year, r["accounts"][0]): r for (year, _), r in cs.items()}
    rows = {}
    if held and activity is not None and len(activity):
        moved = activity[
            activity["account_id"].astype(str).isin(set(held)) & activity["kind"].astype(str).isin(set(KINDS))
        ]
        amounts = pd.to_numeric(moved["amount"], errors="coerce").fillna(0.0).abs()
        keys = zip(moved["date"].astype(str).str[:4], moved["account_id"].astype(str), moved["kind"].astype(str))
        for (year, account, kind), amount in zip(keys, amounts):
            row = rows.setdefault((year, account), dict.fromkeys(KINDS.values(), 0.0))
            row[KINDS[kind]] = round(row[KINDS[kind]] + float(amount), 2)
    for at in first:  # a year a beneficiary only carried something over still has its row
        rows.setdefault(at, dict.fromkeys(KINDS.values(), 0.0))
    out = []
    years = sorted({y for y, _ in rows} | {str(y) for y, paid in (tuition or {}).items() if paid})
    for year in years:
        total = dict.fromkeys(KINDS.values(), 0.0)
        whole = dict.fromkeys(CS, 0.0)
        any_cs = False
        for (y, account), row in sorted(rows.items()):
            if y != year:
                continue
            owner, wisconsin = held[account]
            limit = taxdata.WI_COLLEGE_SAVINGS.get(int(year)) if wisconsin else None
            mine = first.get((year, account))
            figures = {k: mine[k] if mine else "" for k in CS + TYPED}
            if mine:
                whole, any_cs = {k: round(whole[k] + mine[k], 2) for k in CS}, True
            out.append(
                {"year": year, "account_id": account, "owner": owner, **row}
                | {"limit": "" if limit is None else limit, **figures, "tuition_paid": ""}
            )
            total = {k: round(total[k] + row[k], 2) for k in total}
        paid = round(float((tuition or {}).get(year, (tuition or {}).get(int(year), 0.0)) or 0.0), 2)
        out.append(
            {"year": year, "account_id": ALL, "owner": "", **total}
            | {
                "limit": "",
                **(whole if any_cs else dict.fromkeys(CS, "")),
                **dict.fromkeys(TYPED, ""),
                "tuition_paid": paid,
            }
        )
    return pd.DataFrame(out, columns=COLUMNS)


def _secondary(birth, day):
    """Whether a day falls in a school year (July to June) of the child's grades 9 to 12, going by their age on
    the September 1 it starts. No birth date: no, which is the lower limit."""
    age = people.age(birth, date(day.year if day.month >= 7 else day.year - 1, 9, 1))
    return age is not None and age >= SECONDARY_AGE


def private_school(paid, whose, births, activity, accounts, facts=None):
    """{(year, person): {paid, from_plan, limit, subtraction, typed_subtraction}}: Wisconsin's subtraction for
    private school tuition (Schedule PS), each child's year.

    paid: [(day, Line Item, amount)], the Transactions filed to the Line Items that count as tuition, money out
    negative, so a refund takes away from what was paid. whose: {Line Item: person} (people.whose), which says
    whose tuition a Transaction is; tuition in a Line Item that is no one's own is kept under NO_ONE and
    subtracts nothing. births: {person: birth date}.

    A child's year subtracts the tuition paid for them, less what was withdrawn that year from one of
    Wisconsin's own college savings plans they are the beneficiary of (tuition paid with it does not count),
    up to the limit: the elementary limit through grade 8 and the secondary one from grade 9. The year a pupil
    moves up, what was paid for the elementary part counts up to its limit and the whole up to the secondary
    one; the withdrawals are taken from the secondary part first. A subtraction typed for the child's year
    (the TUITION key in return_facts) stands ahead of what is worked out."""
    held = accounts_of(accounts)
    typed = _typed(facts, TUITION)
    parts: dict = {}  # (year, person) -> [elementary, secondary]
    for day, item, amount in paid:
        who = str(whose.get(str(item).strip().lower(), NO_ONE)).strip().lower()
        at = date.fromisoformat(str(day)[:10])
        part = parts.setdefault((str(at.year), who), [0.0, 0.0])
        part[1 if _secondary(births.get(who, ""), at) else 0] -= float(amount)
    drawn: dict = {}
    if activity is not None and len(activity):
        a = activity[activity["kind"].astype(str) == "withdrawal"]
        amounts = pd.to_numeric(a["amount"], errors="coerce").fillna(0.0).abs()
        for account, day, amount in zip(a["account_id"].astype(str), a["date"].astype(str), amounts):
            owner, wisconsin = held.get(account, ("", False))
            if wisconsin:
                at = (day[:4], owner.lower())
                drawn[at] = round(drawn.get(at, 0.0) + float(amount), 2)
    out = {}
    for (year, who), (elementary, secondary) in sorted(parts.items()):
        limits = taxdata.WI_PRIVATE_TUITION if int(year) >= taxdata.WI_PRIVATE_TUITION_FROM else None
        from_plan = drawn.get((year, who), 0.0) if who else 0.0
        left, older = from_plan, secondary > 0.005
        took = min(max(secondary, 0.0), left)
        secondary, left = secondary - took, left - took
        elementary = elementary - left
        mine = typed.get((year, who))
        if not who or limits is None:
            limit, worked = 0.0, 0.0
        else:
            limit = float(limits[1] if older else limits[0])
            worked = min(max(min(max(elementary, 0.0), limits[0]) + max(secondary, 0.0), 0.0), limit)
        out[(year, who)] = {
            "paid": round(sum(parts[(year, who)]), 2),
            "from_plan": round(from_plan, 2),
            "limit": limit,
            "subtraction": round(worked if mine is None else mine, 2),
            "typed_subtraction": "" if mine is None else mine,
        }
    return out


def tuition_paid(rows, names):
    """[(day, Line Item, amount)] for the Transactions (categorize.actual_rows) that count as tuition: those
    whose Line Item or type is one of names, as every tax use is matched (taxbook). For private_school, and for
    the year's tuition paid."""
    if rows is None or not len(rows) or not names:
        return []
    what = rows["type"] if "type" in rows else rows["line_item"]
    hit = rows[(what.isin(set(names)) | rows["line_item"].isin(set(names))) & (rows["era"] != "legacy")]
    amounts = pd.to_numeric(hit["amount"], errors="coerce").fillna(0.0)
    return list(zip(hit["date"].astype(str).str[:10], hit["line_item"].astype(str), amounts))


def school_years(figures):
    """private_school's figures as the Reports table's rows (SCHOOL)."""
    return pd.DataFrame([{"year": y, "person": who, **r} for (y, who), r in sorted(figures.items())], columns=SCHOOL)


def tuition_for_return(year, figures):
    """{subtraction, said} for the year's Wisconsin return from private_school's figures, every child together;
    None when no child's year subtracts anything."""
    mine = {who: r for (y, who), r in figures.items() if y == str(year) and r["subtraction"]}
    if not mine:
        return None
    said = "; ".join(
        f"{who}: {r['subtraction']:,.0f} of {r['paid']:,.0f} paid"
        + (f" less {r['from_plan']:,.0f} from a Wisconsin college savings plan" if r["from_plan"] else "")
        + (", your figure" if r["typed_subtraction"] != "" else f", limit {r['limit']:,.0f}")
        for who, r in sorted(mine.items())
    )
    return {
        "subtraction": round(sum(r["subtraction"] for r in mine.values()), 2),
        "said": "Schedule PS, from the tuition Line Items that are a child's own. " + said,
    }
