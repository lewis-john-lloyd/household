"""The Taxes page's overview: what moved the year's bottom line, and what is still the household's to decide.

Three kinds of figure reach a return, and only two of them belong on a page that is watched through the year.

  fixed or capped     mortgage interest (the loan's schedule says it in January), property tax and state tax
                      (pinned by the cap), the deduction they add up to. They are lines of the return, and the
                      Return part shows them. Nothing here.
  happens to you      pay that is no regular paycheck: a vest, a bonus, a reimbursement. Its amount is not the household's to
                      choose, it is withheld at a flat rate that is seldom the rate it is taxed at, and so it is
                      most of why a year ends owing or owed. Section MOVED.
  yours to decide     what is sold (capital gains), what is given, what is put away before tax. Each says
                      where it stands and what another 1,000 of it does to the bottom line. Section DECIDE. How
                      much is withheld is decided too: the withholding plan (projection.withholding_plan), which
                      the page draws with these.

What a thing does to the bottom line is never a rate looked up: both returns are worked again without it, or
with 1,000 more of it, and the difference in what is owed is the answer (owed). So a cap, a floor, a phase-out
or a credit that turns on income is counted as the returns count it.

one_off() finds the year's pay that is no regular paycheck on the stubs, and the stub says which it is: a stub
the withholding backtest calls supplemental is a vest when it carries an income line named for stock
(projection.VEST_PAY), a bonus when it carries one named a bonus (projection.BONUS_PAY), and other one-off pay
(a taxable reimbursement, a gross-up, a prize) when it carries neither.
"""

import pandas as pd

from . import giving, projection, tax, taxbook, taxdata, wisconsin

COLUMNS = ["order", "section", "key", "label", "amount_label", "amount", "effect_label", "effect", "note"]
MOVED, DECIDE, ALSO = "moved", "decide", "also"
VESTS, BONUS, OTHER = "vests", "bonus", "other_pay"
STEP = 1000  # what "another" of a thing is
PRICE_STEP = 10  # dollars a share, for what the share price does to the vests to come
PRE_TAX_PLANS = (
    projection.ELECTIVE_PLAN,
    projection.HSA_PLAN,
    projection.HEALTH_FSA_PLAN,
    projection.DEPENDENT_CARE_PLAN,
)
CHOSEN_ONCE = (projection.HEALTH_FSA_PLAN, projection.DEPENDENT_CARE_PLAN)  # elected at enrollment, for the year
STATE_TAX = projection._is("state income", "wi")


def _blank():
    return {
        "pay": 0.0,
        "wages": 0.0,
        "federal": 0.0,
        "wi": 0.0,
        "state": 0.0,
        "medicare": 0.0,
        "medicare_wages": 0.0,
        "stubs": 0,
        "days": set(),
        "by_person": {},
    }


def one_off(year, paystubs, backtest):
    """{VESTS: sums, BONUS: sums, OTHER: sums} of the year's pay that is no regular paycheck, each stub by the
    income lines it carries. Each: pay (its income lines), wages (what of it is taxed), the federal, Wisconsin,
    state and Medicare tax withheld on it, its Medicare wages, the stubs and pay days it came on, and its wages
    by person."""
    out = {VESTS: _blank(), BONUS: _blank(), OTHER: _blank()}
    if backtest is None or backtest.empty or paystubs is None or paystubs.empty:
        return out
    bt = backtest[(backtest["pay_date"].astype(str).str[:4] == str(year)) & (backtest["kind"] == "supplemental")]
    if bt.empty:
        return out
    ids = paystubs["stub_id"].astype(str)
    by_stub = {k: g for k, g in paystubs[ids.isin(set(bt["stub_id"].astype(str)))].groupby(ids)}
    for s in bt.to_dict("records"):
        stub = by_stub.get(str(s["stub_id"]))
        if stub is None:
            continue
        stock = projection._current(stub, "income", contains=projection.VEST_PAY)
        bonus = projection._current(stub, "income", contains=projection.BONUS_PAY)
        part = out[VESTS if stock > 0 else BONUS if bonus > 0 else OTHER]
        part["pay"] += projection._current(stub, "income") or float(s["base"])
        part["wages"] += float(s["base"])
        part["federal"] += float(s["withheld"])
        part["wi"] += projection._current(stub, "tax", list(wisconsin.WI_LINES))
        part["state"] += projection._current(stub, "tax", contains=STATE_TAX)
        part["medicare"] += projection._current(stub, "tax", contains=projection.MEDICARE)
        part["medicare_wages"] += projection._current(stub, "memo", ["Gross"]) or float(s["base"])
        part["stubs"] += 1
        part["days"].add(str(s["pay_date"])[:10])
        who = str(s["person"])
        part["by_person"][who] = part["by_person"].get(who, 0.0) + float(s["base"])
    return out


def without(i, part):
    """The return's inputs with this pay, and what was withheld on it, taken out."""
    out = dict(i)
    for key, name in (
        ("wages", "wages"),
        ("federal_withheld", "federal"),
        ("wi_withheld", "wi"),
        ("medicare_withheld", "medicare"),
        ("medicare_wages", "medicare_wages"),
    ):
        out[key] = float(out.get(key, 0) or 0) - part[name]
    if out.get("state_income_tax"):
        out["state_income_tax"] = max(float(out["state_income_tax"]) - part["state"], 0.0)
    earned = dict(out.get("wi_earned_income_by_person") or [])
    for person, wages in part["by_person"].items():
        if person in earned:
            earned[person] -= wages
    out["wi_earned_income_by_person"] = sorted(earned.items())
    return out


def owed(i, year):
    """(what both returns leave owed together, a refund negative; the federal return; Wisconsin's)."""
    r = tax.federal_return(i, year)
    w = wisconsin.wisconsin_return({**i, "federal_agi": r["11a"]}, year)
    return r["37"] + w["wi_owe_or_refund"], r, w


def _more(i, **changes):
    return {**i, **{k: float(i.get(k, 0) or 0) + v for k, v in changes.items()}}


def _money(v):
    return f"{v:,.0f}"


def _does(effect, zero="changes nothing"):
    """What a change in what is owed is, in words."""
    return f"adds {_money(effect)}" if effect > 0 else f"saves {_money(-effect)}" if effect < 0 else zero


def _moved_note(effect, withheld):
    taxed = effect + withheld
    return f"It adds about {_money(taxed)} of tax, and {_money(withheld)} was withheld on it."


def table(year, i, flat, up, pos, paid, had, targets, line_items, plans, vests=None):
    """COLUMNS for the year. i: the projection's inputs (projection.inputs_for) and pos its positions; flat:
    the inputs with the vests to come left out, and up with their share price PRICE_STEP higher (each None with
    no vest to come); paid: one_off(); had: taxbook.booked(); targets: the year's budget targets; plans:
    projection.elections(); vests: projection.scheduled_vests()."""
    base, r, _ = owed(i, year)
    p = taxdata.params(year)
    rows = []

    def add(section, key, label, amount_label, amount, effect_label, effect, note):
        rows.append(
            {
                "order": len(rows),
                "section": section,
                "key": key,
                "label": label,
                "amount_label": amount_label,
                "amount": None if amount is None else round(float(amount)),
                "effect_label": effect_label,
                "effect": None if effect is None else round(float(effect)),
                "note": note,
            }
        )

    # what happened: vests, a bonus, and other one-off pay
    done = paid[VESTS]
    to_come = sum(v.get("vest_wages_left", 0.0) for v in pos.values())
    left = sum(v.get("vests_left", 0) for v in pos.values())
    if done["wages"] or to_come:
        start = flat if flat is not None else i
        effect = base - owed(without(start, done), year)[0]
        held = done["federal"] + done["wi"]
        if flat is not None:
            held += float(i.get("federal_withheld", 0)) - float(flat.get("federal_withheld", 0))
            held += float(i.get("wi_withheld", 0)) - float(flat.get("wi_withheld", 0))
        note = f"{_money(done['pay'])} on {len(done['days'])} vest day{'' if len(done['days']) == 1 else 's'} so far"
        if to_come:
            note += f", and {_money(to_come)} to come in {left} more"
            if vests and vests.get("price"):
                note += f" at {vests['price']:,.2f} a share"
        note += ". " + _moved_note(effect, held)
        if up is not None:
            note += f" Each {PRICE_STEP} a share on the vests to come {_does(owed(up, year)[0] - base)}."
        add(MOVED, VESTS, "Vests", "Pay this year", done["pay"] + to_come, "Moved the bottom line", effect, note)
    for key, label in ((BONUS, "Bonus"), (OTHER, "Other one-off pay")):
        extra = paid[key]
        if not extra["wages"]:
            continue
        effect = base - owed(without(i, extra), year)[0]
        note = f"On {extra['stubs']} pay stub{'' if extra['stubs'] == 1 else 's'}. " + _moved_note(
            effect, extra["federal"] + extra["wi"]
        )
        add(MOVED, key, label, "Pay this year", extra["pay"], "Moved the bottom line", effect, note)

    # what is still decided: sales, giving, what is put away before tax
    short = float(i.get("capital_gain_short", 0) or 0)
    long_ = float(i.get("capital_gain_long", 0) or 0)
    gain = owed(_more(i, capital_gain_long=STEP), year)[0] - base
    quick = owed(_more(i, capital_gain_short=STEP), year)[0] - base
    loss = owed(_more(i, capital_gain_short=-STEP), year)[0] - base
    note = (
        f"Short term {_money(short)}, long term {_money(long_)}. Another {_money(STEP)} of gain held a year or "
        f"less {_does(quick)}. A {_money(STEP)} loss "
        + (
            _does(loss)
            if loss
            else "saves nothing this year: the net loss is past the 3,000 that counts, and the rest carries to next year"
        )
        + "."
    )
    add(
        DECIDE,
        "capital_gains",
        "Capital gains",
        "Sold so far, net",
        short + long_,
        f"Each {_money(STEP)} of long-term gain",
        gain,
        note,
    )

    given = float(i.get("charity", 0) or 0)
    grouped = line_items[line_items["group"].astype(str) == giving.GROUP]["line_item"] if len(line_items) else []
    planned = taxbook.budgeted(targets, set(grouped), year)
    itemizing = r["12e"] > p["standard_deduction_mfj"]
    floor = p["charity_floor_rate"] * r["11a"]
    note = (f"The budget planned {_money(planned)}. " if planned else "") + (
        (f"It counts above {_money(floor)}, {p['charity_floor_rate']:.1%} of income." if floor else "All of it counts.")
        if itemizing
        else f"Nothing counts while the standard deduction, {_money(p['standard_deduction_mfj'])}, is the larger."
    )
    if "charity" not in had and given:
        note += " A typed estimate: the books have none yet."
    add(
        DECIDE,
        "charity",
        "Giving",
        "Given so far",
        given,
        f"Each {_money(STEP)} more",
        owed(_more(i, charity=STEP), year)[0] - base,
        note,
    )

    if "wi_college_room" in had:
        # Wisconsin's subtraction for its own college savings plans (education.py): what the year subtracts, and
        # what more would while a beneficiary is under the limit
        room = float(had["wi_college_room"])
        back = float(had.get("wi_college_addback", 0) or 0)
        note = (
            f"Room left under this year's limits: {_money(room)}. A contribution made by April 15 can be counted "
            "for this year."
            if room >= 1
            else "Every beneficiary is at this year's limit: more put in carries over to a later year."
        )
        if back:
            note += (
                f" {_money(back)} is added back: it was withdrawn within 365 days of its deposit, and an earlier "
                "return subtracted it."
            )
        add(
            DECIDE,
            "college_savings",
            "College savings",
            "Subtracted in Wisconsin",
            float(i.get("wi_college_savings", 0) or 0),
            f"Each {_money(STEP)} more" if room >= STEP else f"The {_money(room)} left" if room >= 1 else "More put in",
            (owed(_more(i, wi_college_savings=min(STEP, room)), year)[0] - base) if room >= 1 else 0.0,
            note,
        )

    mine = plans[plans["plan"].isin(PRE_TAX_PLANS)] if plans is not None and len(plans) else None
    if mine is not None and len(mine):
        open_ = mine[~mine["plan"].isin(CHOSEN_ONCE)]
        room = float(pd.to_numeric(open_["gap"], errors="coerce").fillna(0).clip(lower=0).sum())
        said = "; ".join(
            f"{'' if str(m['person']) in ('', 'household') else str(m['person']) + ', '}{m['plan']}: "
            f"{_money(float(m['projected']))} of {_money(float(m['limit']))}"
            for m in mine.to_dict("records")
        )
        paychecks = sum(v.get("paychecks_left", 0) for v in pos.values())
        note = said + "."
        if room >= 1:
            note += f" Room left this year: {_money(room)}" + (
                "." if paychecks else ", with no paycheck left this year to use it."
            )
        if len(mine) > len(open_):
            note += " An FSA is chosen once, at enrollment."
        add(
            DECIDE,
            "pre_tax",
            "Put away before tax",
            "On course for",
            float(pd.to_numeric(mine["projected"], errors="coerce").fillna(0).sum()),
            f"Each {_money(STEP)} more",
            owed(_more(i, wages=-STEP), year)[0] - base,
            note,
        )

    # dependent care: nothing to decide, but its credit waits on lines being marked
    if "care_paid" in had:
        c = i.get("care_credit") or {}
        waiting = had.get("care_unmarked", 0)
        add(
            ALSO,
            "care",
            "Dependent care",
            "Credit",
            c.get("federal", 0) + c.get("wi", 0),
            "",
            None,
            f"{_money(had.get('care_expenses', 0))} of {_money(had['care_paid'])} paid counts as care for "
            f"{had.get('care_persons', 0)} under 13"
            + (f"; {_money(waiting)} is not marked tax eligible yet" if waiting else "")
            + f". Credit: federal {_money(c.get('federal', 0))}, Wisconsin {_money(c.get('wi', 0))}.",
        )
    out = pd.DataFrame(rows, columns=COLUMNS)
    return out.astype(object).where(out.notna(), "")
