"""The year's tax figures as the books have them, beside what was budgeted, and what each does to the return.

booked() gathers what the books can say about a year: deductible giving (giving.py), the mortgage interest and
property tax paid and the bank interest received (the lines of the categories the tax_..._categories settings name, taxuse.py),
interest and dividends in taxable investment accounts, medical care paid, and dependent care (care.py). The
projection uses a booked figure in place of a typed estimate wherever the books have one (projection.BOOKED): a
figure the books have nothing for yet falls back to the estimate.

overview() is the Taxes page's first table: a row per figure with what the budget planned for its categories
(budgeted), what the books have (booked), what of it reaches the return (counts) and a sentence on why.
"""

import pandas as pd

from . import care, categorize, giving, medical, settings, taxdata, taxuse

COLUMNS = ["order", "key", "label", "budgeted", "booked", "counts", "note"]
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


def overview(year, had, inputs, federal, wisconsin, targets, params, categories):
    """COLUMNS for the year: had is booked(), inputs what the projection used, federal and wisconsin the
    returns' lines as things stand, targets the year's budget targets and categories the categories table."""
    household = settings.household(params)
    uses = taxuse.uses(household)
    p = taxdata.params(year)
    g = lambda k: float(inputs.get(k, 0) or 0)  # noqa: E731
    money = lambda v: f"{v:,.0f}"  # noqa: E731
    agi = federal["11a"]
    grouped = categories[categories["group"].astype(str) == giving.GROUP]["category"] if len(categories) else []
    used = lambda key: (  # noqa: E731
        "" if key in had else f" (a typed estimate of {money(g(key))}: the books have none yet)" if g(key) else ""
    )
    itemizing = federal["12e"] > p["standard_deduction_mfj"]
    floor = p["charity_floor_rate"] * agi
    rows = [
        (
            "charity",
            "Charitable giving",
            budgeted(targets, set(grouped), year),
            had.get("charity"),
            max(g("charity") - floor, 0) if itemizing else 0,
            (f"Counts above {money(floor)}, {p['charity_floor_rate']:.1%} of income." if floor else "All of it counts.")
            + used("charity"),
        ),
        (
            "state_income_tax",
            "State income tax withheld",
            None,
            g("state_income_tax"),
            None,
            "From the pay stubs, projected to the end of the year.",
        ),
        (
            "real_estate_tax",
            "Property tax paid",
            budgeted(targets, uses[taxuse.REAL_ESTATE_TAX], year),
            had.get("real_estate_tax"),
            None,
            "What was paid in the year, not the bill it belongs to." + used("real_estate_tax"),
        ),
        (
            "salt",
            "State and local taxes that count",
            None,
            g("state_income_tax") + g("real_estate_tax"),
            federal["schA_5e"] if itemizing else 0,
            "The two above together, up to the cap for this income.",
        ),
        (
            "mortgage_interest",
            "Mortgage interest",
            budgeted(targets, uses[taxuse.MORTGAGE_INTEREST], year),
            had.get("mortgage_interest"),
            g("mortgage_interest") if itemizing else 0,
            "All of it counts." + used("mortgage_interest"),
        ),
        (
            "deduction",
            "Deduction taken",
            None,
            None,
            federal["12e"],
            ("Itemized" if itemizing else "The standard deduction")
            + f": the standard deduction is {money(p['standard_deduction_mfj'])}.",
        ),
    ]
    if "care_paid" in had:
        c = inputs.get("care_credit") or {}
        waiting = f" {money(had['care_unmarked'])} is not marked tax eligible yet." if had.get("care_unmarked") else ""
        rows.append(
            (
                "care",
                "Childcare",
                budgeted(targets, uses[taxuse.CARE], year),
                had["care_paid"],
                c.get("federal", 0) + c.get("wi", 0),
                f"{money(had['care_expenses'])} counts as care for {had['care_persons']} under 13.{waiting} "
                f"The dependent care FSA covers {money(c.get('excluded', 0))} of it. Credit at {c.get('rate', 0):.0%}: "
                f"federal {money(c.get('federal', 0))}, Wisconsin {money(c.get('wi', 0))}.",
            )
        )
    medical_floor = 0.075 * agi
    rows.append(
        (
            "medical",
            "Medical care paid",
            budgeted(targets, medical.categories(params), year),
            had.get("medical"),
            0,
            f"Not modeled: it would count above {money(medical_floor)}, 7.5% of income.",
        )
    )
    short, long_ = g("capital_gain_short"), g("capital_gain_long")
    rows.append(
        (
            "capital_gains",
            "Capital gains",
            None,
            round(short + long_, 2),
            federal["7a"],
            f"Short term {money(short)}, long term {money(long_)}. A net loss counts up to 3,000 a year.",
        )
    )
    rows.append(
        (
            "investment_income",
            "Interest and dividends",
            None,
            round(had.get("taxable_interest", 0) + had.get("ordinary_dividends", 0), 2) or None,
            g("taxable_interest") + g("ordinary_dividends"),
            "Bank interest, and interest and dividends in taxable investment accounts. Added to income.",
        )
    )
    out = pd.DataFrame([(n, *r) for n, r in enumerate(rows)], columns=COLUMNS)
    return out.astype(object).where(out.notna(), "")
