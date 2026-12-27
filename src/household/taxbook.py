"""The year's tax figures as the books have them, and what the budget planned for them.

booked() gathers what the books can say about a year: deductible giving (giving.py), the mortgage interest and
property tax paid and the bank interest received (the lines of the categories the tax_..._categories settings name, taxuse.py),
interest and dividends in taxable investment accounts, medical care paid, and dependent care (care.py). The
projection uses a booked figure in place of a typed estimate wherever the books have one (projection.BOOKED): a
figure the books have nothing for yet falls back to the estimate.

budgeted() is the budget's side of one of them. The Taxes page's overview is taxlevers.py.
"""

import pandas as pd

from . import care, categorize, giving, medical, settings, taxuse

TAXABLE = "taxable"


def _spent(rows, names, year):
    """What the year's lines of these categories came to, as money out (a refund nets off)."""
    if rows is None or not len(rows) or not names:
        return None
    what = rows["type"] if "type" in rows else rows["category"]
    hit = rows[
        (what.isin(set(names)) | rows["category"].isin(set(names)))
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


def booked(year, categorized, params, decided, categories, activity, accounts, folks):
    """{key: amount} for the year, only the keys the books have something for: charity, mortgage_interest,
    real_estate_tax, taxable_interest, ordinary_dividends and medical, and for dependent care care_paid,
    care_expenses (what counts), care_unmarked and care_persons. Also "care_lines", the lines behind them."""
    household = settings.household(params)
    uses = taxuse.uses(household)
    rows = categorize.actual_rows(categorized) if categorized is not None and len(categorized) else None
    out = {}
    given = giving.deductible_total(giving.by_recipient(categorized, categories, decided), year)
    if given:
        out["charity"] = given
    for key, use in (("mortgage_interest", taxuse.MORTGAGE_INTEREST), ("real_estate_tax", taxuse.REAL_ESTATE_TAX)):
        spent = _spent(rows, uses[use], year)
        if spent:
            out[key] = spent
    interest, dividends = _investment_income(activity, accounts, year)
    interest = round(interest - (_spent(rows, uses[taxuse.INTEREST], year) or 0.0), 2)  # received, so money in
    if interest > 0:
        out["taxable_interest"] = interest
    if dividends > 0:
        out["ordinary_dividends"] = dividends
    paid = _spent(rows, medical.categories(params), year)
    if paid:
        out["medical"] = paid
    lines = care.lines(categorized, folks, uses[taxuse.CARE], settings.value(params, "fsa_payee_pattern"))
    facts = care.year_facts(lines, folks, year)
    if facts["paid"] or facts["persons"]:
        out |= {f"care_{k}": v for k, v in facts.items()}
    out["care_lines"] = lines
    return out


def budgeted(targets, names, year):
    """What the budget planned for these categories over the year, or None when it planned nothing."""
    if targets is None or targets.empty or not names:
        return None
    hit = targets[targets["category"].isin(set(names)) & (targets["month"].astype(str).str[:4] == str(year))]
    return round(float(pd.to_numeric(hit["target"]).sum()), 2) if len(hit) else None
