"""The year's tax figures as the books have them, and what the budget planned for them.

booked() gathers what the books can say about a year: deductible giving (giving.py), the mortgage interest and
property tax paid and the bank interest received (the lines of the Line Items the tax_..._categories settings name, taxuse.py),
interest and dividends in taxable investment accounts, medical care paid, and dependent care (care.py). The
projection uses a booked figure in place of a typed estimate wherever the books have one (projection.BOOKED): a
figure the books have nothing for yet falls back to the estimate.

budgeted() is the budget's side of one of them. The Taxes page's overview is taxlevers.py.

home() is what the homes' own records say ahead of both: the loan schedule's interest for the whole year, and the
tax bill. Neither waits on a Line Item setting or a typed estimate, and neither runs behind the year.
"""

import pandas as pd

from . import care, categorize, education, giving, house, medical, mortgage, people, settings, tax, taxuse

TAXABLE = "taxable"


def _spent(rows, names, year):
    """What the year's lines of these Line Items came to, as money out (a refund nets off)."""
    if rows is None or not len(rows) or not names:
        return None
    what = rows["type"] if "type" in rows else rows["line_item"]
    hit = rows[
        (what.isin(set(names)) | rows["line_item"].isin(set(names)))
        & (rows["date"].astype(str).str[:4] == str(year))
        & (rows["era"] != "legacy")
    ]
    return round(-float(pd.to_numeric(hit["amount"]).sum()), 2) if len(hit) else None


def _investment_income(activity, accounts, year):
    """(interest, dividends) paid in the year in accounts whose tax_treatment is taxable; a reinvested
    dividend is a dividend."""
    if activity is None or activity.empty or accounts is None or accounts.empty:
        return 0.0, 0.0
    taxed = set(accounts.loc[accounts["tax_treatment"].astype(str).str.strip() == TAXABLE, "account_id"].astype(str))
    a = activity[activity["account_id"].astype(str).isin(taxed) & (activity["date"].astype(str).str[:4] == str(year))]
    amount = pd.to_numeric(a["amount"], errors="coerce").fillna(0.0).abs()
    kind = a["kind"].astype(str)
    return round(float(amount[kind == "interest"].sum()), 2), round(
        float(amount[kind.isin(("dividend", "reinvest"))].sum()), 2
    )


BOOKS, LOAN, BILL, HOUSEHOLD = "books", "loan schedule", "tax bill", "household"  # where a figure comes from


def home(year, loans, events, properties, values, bills, params, today):
    """{key: (amount, part, detail)}: what the homes' own records say of the year, ahead of the books' lines and
    of any typed estimate. mortgage_interest is the loan schedule's interest for the year's payments on the
    loans a home names, within the debt limit (mortgage.interest_paid): the whole year's, known in January.
    real_estate_tax is the tax bill counted in the year (house.tax_paid), estimated from the assessment until
    it is billed, in the year it was paid when a day is recorded for it (property_tax_paid:<tax year>), else
    in its own year."""
    out = {}
    if properties is None or properties.empty:
        return out
    ids = {i for prop in properties.to_dict("records") for i in house.loan_ids(prop)}
    if ids and loans is not None and not loans.empty:
        sched, _ = mortgage.schedule(loans, events, None, f"{year}-12")
        known = mortgage.interest_paid(sched, loans, ids, year)
        if known and known[1]:
            counts, paid, payments, balance, limit = known
            detail = f"the loan's schedule: the interest in the year's {payments} payment{'' if payments == 1 else 's'}"
            if counts < paid:
                detail += (
                    f". {counts:,.0f} of {paid:,.0f} counts: the balance averages {balance:,.0f}, "
                    f"and interest counts on the first {limit:,}"
                )
            out["mortgage_interest"] = (counts, LOAN, detail)
    paid = house.paid_days(settings.household(params))
    known = house.tax_paid(house.taxes(properties, values, bills, today), year, paid)
    if known and known[0]:
        amount, bill, basis = known
        how = "as billed" if basis == "billed" else "estimated from the assessment until it is billed"
        out["real_estate_tax"] = (
            amount,
            BILL,
            f"the {bill} tax bill, {how}, less its special charges; it counts in {year}, "
            + ("the year it was paid" if any(y in paid for y in bill.split(", ")) else "the year it is billed"),
        )
    return out


def _count(n, word):
    """ "2 adults", "1 child"."""
    many = {"child": "children"}.get(word, word + "s")
    return f"{n} {word if n == 1 else many}"


def booked(year, categorized, params, decided, line_items, activity, accounts, folks, homes=None, facts=None):
    """{key: amount} for the year, only the keys the books have something for: charity, mortgage_interest,
    real_estate_tax, taxable_interest, ordinary_dividends, Wisconsin's college savings subtraction and what it
    adds back (wi_college_savings, wi_college_addback: education.for_return), its private school tuition
    subtraction (wi_private_tuition: education.private_school, every child together), its
    exemptions (wi_exemptions, one for each of the household's people) and medical, and for dependent care
    care_paid, care_expenses (what counts), care_unmarked and care_persons. Also "care_lines", the lines behind
    them, and "sources": {key: (part, detail)}, where each of the figures a return reads came from. homes:
    home(), whose figures stand ahead of the books' lines. facts: return_facts, for the figures typed there.
    folks: the people who stand (people.in_force)."""
    folks = folks if folks is not None else people.in_force(None)
    household = settings.household(params)
    uses = taxuse.uses(household)
    rows = categorize.actual_rows(categorized) if categorized is not None and len(categorized) else None
    out, sources = {}, {}
    given = giving.deductible_total(giving.by_recipient(categorized, line_items, decided), year)
    if given:
        out["charity"] = given
        sources["charity"] = (BOOKS, "gifts in the books to recipients marked deductible")
    for key, use in (("mortgage_interest", taxuse.MORTGAGE_INTEREST), ("real_estate_tax", taxuse.REAL_ESTATE_TAX)):
        known = (homes or {}).get(key)
        spent = None if known else _spent(rows, uses[use], year)
        if known:
            out[key], sources[key] = known[0], known[1:]
        elif spent:
            out[key] = spent
            sources[key] = (BOOKS, "the year's Transactions so far in " + ", ".join(sorted(uses[use])))
    interest, dividends = _investment_income(activity, accounts, year)
    interest = round(interest - (_spent(rows, uses[taxuse.INTEREST], year) or 0.0), 2)  # received, so money in
    if interest > 0:
        out["taxable_interest"] = interest
        sources["taxable_interest"] = (BOOKS, "bank interest in the books and interest in taxable investment accounts")
    if dividends > 0:
        out["ordinary_dividends"] = dividends
        sources["ordinary_dividends"] = (BOOKS, "dividends in taxable investment accounts")
    college = education.for_return(year, activity, accounts, facts)
    school = education.private_school(
        education.tuition_paid(rows, uses[taxuse.TUITION]),
        people.whose(folks),
        people.birth_dates_of(folks),
        activity,
        accounts,
        facts,
    )
    tuition = education.tuition_for_return(year, school)
    # an estimate of other Wisconsin subtractions typed before the books gave these may already hold them
    typed = tax.estimate_total(facts, year, "wi_subtractions") or 0.0
    beside = (
        f". It is counted beside your estimate of other subtractions, {typed:,.0f}: if that estimate holds "
        "college savings or tuition, take them out of it (Taxes, Return, Other subtractions)"
        if typed
        else ""
    )
    if college:
        out["wi_college_room"] = college["room"]
    if college and college["subtraction"]:
        out["wi_college_savings"] = college["subtraction"]
        sources["wi_college_savings"] = (BOOKS, college["said"] + beside)
    if college and college["added_back"]:
        out["wi_college_addback"] = college["added_back"]
        sources["wi_college_addback"] = (BOOKS, college["back"])
    if tuition:
        out["wi_private_tuition"] = tuition["subtraction"]
        sources["wi_private_tuition"] = (BOOKS, tuition["said"] + beside)
    if typed and ("wi_college_savings" in out or tuition):
        out["wi_subtractions_typed"] = float(typed)
    if folks is not None and len(folks):  # Wisconsin's exemptions: one for each of the household's people
        grown = int((folks["role"] == people.ADULT).sum())
        out["wi_exemptions"] = float(len(folks))
        sources["wi_exemptions"] = (HOUSEHOLD, _count(grown, "adult") + " and " + _count(len(folks) - grown, "child"))
    out["sources"] = sources
    paid = _spent(rows, medical.line_items(params), year)
    if paid:
        out["medical"] = paid
    lines = care.lines(categorized, folks, uses[taxuse.CARE], settings.value(params, "fsa_payee_pattern"))
    facts = care.year_facts(lines, folks, year)
    if facts["paid"] or facts["persons"]:
        out |= {f"care_{k}": v for k, v in facts.items()}
    out["care_lines"] = lines
    return out


def budgeted(targets, names, year):
    """What the budget planned for these Line Items over the year, or None when it planned nothing."""
    if targets is None or targets.empty or not names:
        return None
    hit = targets[targets["line_item"].isin(set(names)) & (targets["month"].astype(str).str[:4] == str(year))]
    return round(float(pd.to_numeric(hit["target"]).sum()), 2) if len(hit) else None
