"""Household settings: the parameters table's jurisdiction "household" rows, kept in the ledger and edited in the
views' Settings tab like any other edit, so nothing about the household lives in the code or a script.

SETTINGS lists the settings the engine and the weekly email read, with what each is for; the views show them
even before they are set. check() says which values can't be used (a link that isn't https, a date that isn't
a date), so compute can say so rather than send a broken link.

A setting can be narrowed with one ":" part, as order_payee:books already is; a claim deadline for one plan
year is lpfsa_claim_deadline:2026.
"""

import re
from datetime import date

import pandas as pd

from . import categorize, mortgage

SETTINGS = {
    "target_refund": "The federal and Wisconsin refund to aim withholding at, in dollars (default 2000)",
    "vest_rate": "An election of the federal rate vests are withheld at, as vest_rate:<YYYY-MM-DD> = the rate from "
    "that day on (0.22, or 22): the latest on or before a vest's day is the one in force, and a vest withheld at "
    "another rate is flagged; kept on Taxes, in the withholding plan",
    "property_tax_paid": "The day a tax year's property tax bill was paid, as property_tax_paid:<tax year> = "
    "YYYY-MM-DD: the bill counts on the return of the year it was paid. A bill with no day counts in its own "
    "year, as when a loan's escrow pays it in December; kept on Home, with the bills",
    "bank_word": "What a bank's download calls a kind of spending, and the category that is a guess for "
    "(bank_word:<the bank's word> = category): a guess offered in Review, never a decision; kept on Books, "
    "Categories, with the category",
    "store_word": "A store's department for an item of an order, and the category the item is filed under "
    "(store_word:<department> = category); an item of no listed department is household; kept on Books, "
    "Categories, with the category",
    "order_payee": "A store whose order history itemizes its charges, added to the ones built in "
    "(order_payee:<store> = the pattern its card lines' payee matches)",
    "transfer_account": "The account a transfer from before an account's history is taken to have been with",
    "transfer_payee": "The payees that name an account as the other side of a transfer "
    "(transfer_payee:<account> = a pattern)",
    "unpaired_transfer_guess": "The category guessed for money sent out as a transfer whose other side never shows",
    "after_tax_401k_converts_to_roth": "TRUE when the 401(k) plan converts after-tax money to Roth on its own",
    "withholding_tolerance": "How far, in dollars, a projected refund may miss target_refund before the weekly "
    "email says so (default 500)",
    "views_url": "The views' web app link, for links in the weekly email",
    "payroll_url": "Where W-4, WT-4 and supplemental withholding are changed",
    "benefits_url": "Where 401(k) contributions are changed",
    "fsa_claims_url": "Where FSA claims are filed",
    "fsa_payee_pattern": "A pattern matching the FSA administrator on reimbursement deposits",
    "lpfsa_categories": "Categories whose reimbursements come from the limited-purpose FSA, separated by commas",
    "dcfsa_categories": "Categories whose reimbursements come from the dependent care FSA, separated by commas",
    "lpfsa_claim_deadline": "The last day to claim limited-purpose FSA money: MM-DD of the year after the plan "
    "year (lpfsa_claim_deadline:2026 with a full date for one plan year)",
    "dcfsa_claim_deadline": "The last day to claim dependent care FSA money: MM-DD of the year after the plan "
    "year (dcfsa_claim_deadline:2026 with a full date for one plan year)",
    "home_value_basis": "Which value of a home counts toward net worth: purchase_price (until sold), median, "
    "lowest, or a source in property_values such as zillow or county_fair_market "
    "(default purchase_price)",
    "home_sale_cost_rate": "What selling a home would cost, as a fraction of the price (commission and closing), "
    "for what a sale would net (default 0.06)",
    "wash_sale_symbols": "The symbols whose losses are checked for wash sales, separated by commas (default: the "
    "stock plan's, from the vesting schedule); a loss in any other is taken as it is",
    "loan_split": "What a loan's payment splits into on the budget (loan_split:<loan id>): category=interest and "
    "category=principal, from the amortization schedule, and each escrow part as category=its monthly amount, "
    "sharing what the payment leaves after principal and interest. When escrow changes, a step is "
    "added after a ; as from YYYY-MM: the escrow parts from that month on; kept on Home, with the loan",
    "types": "The types that only describe what a line was, separated by commas (the asking ones are owned_types); "
    "kept on Books, Categories, Types",
    "page_order": "The pages along the top of the views, in the order to show them, separated by commas; set by "
    "dragging a page's tab (default: as built)",
    "part_order": "A page's parts in the order to show them, separated by commas, as part_order:<page>; set by "
    "dragging a part's tab (default: as built)",
    "group_order": "The groups in the order the pages list them, separated by commas; set by dragging a group on "
    "Books, Categories, Groups (default: the largest budget first on Budget, by name elsewhere)",
    "tax_care_categories": "The categories that are care for a child, separated by commas: their lines marked tax "
    "eligible count toward the dependent care credit (default: dcfsa_categories)",
    "tax_mortgage_interest_categories": "The categories that are mortgage interest paid, separated by commas, for "
    "a home with no loan schedule: a loan in loans gives the year's interest itself",
    "tax_property_tax_categories": "The categories that are property tax paid, separated by commas, for a home "
    "with no tax bill in property_taxes: a bill gives the year's tax itself",
    "tax_interest_categories": "The categories that are bank interest received, separated by commas, for the "
    "year's tax figures as booked",
    "owned_types": "The types that ask which line item each line belongs to, separated by commas (hobby, gifts): a "
    "line of one is filed under the line item it is given, and keeps the type as what was bought",
    "owned_from": "The day the types that ask begin to ask, YYYY-MM-DD: lines before it stay under what they were "
    "called",
    "default_owner": "The line item a line of a type that asks goes to when no one has said which; left unset, Review "
    "asks",
    "owners": "The line items offered first when the views ask which line item a line belongs to, separated by commas",
    "retired_categories": "Categories no longer used, separated by commas, each with the day it ended as "
    "name@YYYY-MM-DD (owned_from when it gives none): a line filed under one since that day is asked about again",
    "pay_line": "Whether a deduction on a pay stub is a benefit or a saving, where its name doesn't say "
    "(pay_line:<the deduction's name, lower case, other characters as _> = benefit or saving): a retirement "
    "plan or an HSA is a saving by its name, and anything else a benefit",
    "account_renamed": "An account's new name (account_renamed:<its id> = the new id): the views and reports show "
    "the new one, and a file named with either one finds the account",
    "legacy_account": "The old investments workbook's readings kept under one account that belong to another "
    "(legacy_account:<the id they were read under> = the account they belong to), such as an old "
    "rollover IRA whose tab was read into the IRA that took its place",
    "price_proxy": "A public fund a plan's fund tracks (price_proxy:<the fund's symbol, lower case, other characters "
    "as _> = its ticker, such as VFIAX), so the fund's value between statements moves with it",
    "social_security_claim_age": "The age a person claims Social Security at, 62 to 70 "
    "(social_security_claim_age:<person>; default 67)",
    "social_security_monthly": "A person's monthly benefit at full retirement age in today's dollars, when there is no "
    "statement for them yet (social_security_monthly:<person>)",
    "social_security_cut": "A cut to every Social Security benefit to assume, as a fraction, from "
    "social_security_cut_from (default 0; the 2025 Trustees Report has benefits payable at "
    "about 0.81 once the reserves run out)",
    "social_security_cut_from": "The year social_security_cut starts (default 2034)",
    "retirement_year": "The year the household retires in the plan (default: the earliest whose Monte Carlo success "
    "reaches retirement_success_target)",
    "retirement_strategy": "The plan's strategy, as the Strategies tab names it, such as bracket/to22/constant "
    "(default: the one that ends with the most after-tax wealth among the most successful)",
    "retirement_success_target": "The share of Monte Carlo runs that must never run short for a year to be one the "
    "household can retire in (default 0.9)",
    "retirement_plan_to_age": "The age the plan runs to, for the younger adult (default 95)",
    "retirement_stock_share": "The share of the portfolio in stocks for the plan's returns (default: the allocation "
    "targets')",
    "retirement_cagrs": "The fixed nominal yearly returns to show, separated by commas (default 0.05, 0.07, 0.09)",
    "retirement_inflation": "Inflation for the fixed returns and for amounts the law doesn't index (default 0.03)",
    "retirement_taxable_yield": "The taxable accounts' yearly dividends as a share of their value (default 0.02)",
    "retirement_taxable_savings": "What the household adds to taxable accounts a year while working, in today's "
    "dollars (default: the last 12 months, as the Assumptions tab shows)",
    "retirement_pre_tax_contributions": "A person's pre-tax plan contributions a year while working, employer's "
    "included (retirement_pre_tax_contributions:<person>; default: the last 12 "
    "months' activity)",
    "retirement_roth_contributions": "A person's Roth and after-tax contributions a year while working "
    "(retirement_roth_contributions:<person>; default: the last 12 months' activity)",
    "retirement_spending": "A category or group's spending in retirement, a year in today's dollars, from a year on: "
    "retirement_spending:<category or group> = 0 from 2032, or 18000; 9000 from 2040. A name "
    "that isn't a category or group adds that spending",
    "retirement_leave_out": "Categories or groups that aren't spending in retirement, separated by commas (default "
    "taxes: the plan works out its own)",
    "retirement_health_pre65": "Health cover a year for the household before 65, once retired (default 24000)",
    "retirement_health_supplement": "Medigap and Part D premiums a year a person from 65 (default 3000)",
    "hsa_spending_categories": "Categories or groups the HSA pays for in retirement, separated by commas (default "
    "medical); it pays Medicare premiums too",
    "retirement_monte_carlo_runs": "How many Monte Carlo runs (default 1000)",
    "grant_price": "A grant's price per share, for Pay's Equity (grant_price:<grant id>, the id lower case with "
    "anything but letters and digits as _; default: the price on the award page)",
    "equity_price_steps": "The dollars a share Pay's Equity moves the price up and down by, separated by commas "
    "(default 5, 10, 20)",
    "alert_recipient": "An address the weekly emails go to, one setting per person (alert_recipient:<name>); "
    "added and changed on Status, Alerts",
    "home_test_level": "The level to act above for a home test, replacing its own or giving one of yours a level "
    "(home_test_level:<test> = 1000)",
    "home_test_every": "How many months until a home test is due again (home_test_every:<test> = 12)",
    "payplan_max_deferral": "The most of a paycheck a person's 401(k) plan lets be deferred, for next year's pay "
    "plan (payplan_max_deferral:<person> = 0.75)",
    "match_rate": "What a person's employer adds for each dollar deferred (match_rate:<person> = 0.5); unset, the "
    "latest paycheck's",
    "match_up_to": "The share of pay the employer's match stops at (match_up_to:<person> = 0.05); unset, every "
    "dollar deferred is matched",
    "match_true_up": "Whether a person's plan makes up, the year after, the match that paychecks with too small a "
    "deferral missed (match_true_up:<person> = yes)",
    "next_bonus": "Next year's bonus for a person, before tax (next_bonus:<person> = 20000), for the pay plan",
    "next_bonus_date": "The day next year's bonus is paid (next_bonus_date:<person> = 2027-03-15)",
    "next_bonus_deferral": "The share of next year's bonus deferred to the 401(k) in the level plan "
    "(next_bonus_deferral:<person> = 1)",
    "payplan_monthly_spending": "What the household spends a month, for next year's pay plan; unset, the last 12 "
    "full months",
    "payplan_start_cash": "Cash on hand as next year opens, for the pay plan: spent before any share is sold",
    "home_test_name": "The name of a home test of your own, as you wrote it (home_test_name:<test> = Bedroom CO2)",
    "medical_categories": "Categories that are medical care, separated by commas (default medical, dental, vision)",
    "hsa_established": "The day the HSA was established (YYYY-MM-DD): care before it can't be paid back from it",
    "out_of_pocket_max": "The health plan's out-of-pocket maximum for the year, in dollars",
    "out_of_pocket_categories": "Categories that count toward the out-of-pocket maximum (default medical)",
    "alert_to": "Who is emailed an alert: names from alert_recipient separated by commas, or none for no one "
    "(alert_to:<alert>); set on Status, Alerts",
    "receipt_sender": "The addresses a store's receipts come from, comma-separated, one setting per store "
    "(receipt_sender:<store>); the receipt exporter reads only mail from these",
    "receipt_subject": "Optional, with a store's receipt_sender: words its receipts' subjects contain, separated "
    "by | (receipt_subject:<store>); the exporter then reads only mail whose subject has one",
}

LINKS = ("views_url", "payroll_url", "benefits_url", "fsa_claims_url")
RENAME_PREFIX = "account_renamed:"
LEGACY_ACCOUNT_PREFIX = "legacy_account:"
ACCOUNT_ID = re.compile(r"[a-z][a-z0-9_]{0,40}")
PROXY_PREFIX = "price_proxy:"


def symbol_key(symbol):
    """A symbol as a setting can name it: lower case, every other character _ ("S&P 500 Index" is s_p_500_index)."""
    return re.sub(r"[^a-z0-9]+", "_", str(symbol).lower()).strip("_")


NUMBERS = (
    "target_refund",
    "withholding_tolerance",
    "social_security_claim_age",
    "social_security_monthly",
    "social_security_cut",
    "social_security_cut_from",
    "retirement_year",
    "retirement_success_target",
    "retirement_plan_to_age",
    "retirement_stock_share",
    "retirement_inflation",
    "retirement_taxable_yield",
    "retirement_taxable_savings",
    "retirement_health_pre65",
    "retirement_health_supplement",
    "retirement_monte_carlo_runs",
    "retirement_pre_tax_contributions",
    "retirement_roth_contributions",
    "grant_price",
    "home_test_level",
    "out_of_pocket_max",
    "next_bonus",
    "payplan_monthly_spending",
    "payplan_start_cash",
)
SHARES = ("payplan_max_deferral", "match_rate", "match_up_to", "next_bonus_deferral")  # 0.5, or 50%
DEADLINES = ("lpfsa_claim_deadline", "dcfsa_claim_deadline")
ADDRESS = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+")
PHRASE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 &'.,!#-]{0,59}")
MAX_PARTS = 10


def senders(v):
    return [a.strip() for a in str(v).split(",") if a.strip()]


def subjects(v):
    return [w.strip() for w in str(v).split("|") if w.strip()]


def sender_problem(v):
    """Why a receipt_sender value can't be used, or "": email addresses only, so each search is exactly
    those senders and a setting can never widen the exporter to the rest of the mailbox."""
    found = senders(v)
    if not found or len(found) > MAX_PARTS:
        return f"needs 1 to {MAX_PARTS} addresses"
    bad = [a for a in found if not ADDRESS.fullmatch(a)]
    return f"has {bad[0]!r}, which is not an email address" if bad else ""


def subject_problem(v):
    """Why a receipt_subject value can't be used, or "": plain words and phrases, no search syntax."""
    found = subjects(v)
    if not found or len(found) > MAX_PARTS:
        return f"needs 1 to {MAX_PARTS} phrases"
    bad = [w for w in found if not PHRASE.fullmatch(w)]
    return f"has {bad[0]!r}: letters, digits, spaces and & ' . , ! # - only" if bad else ""


def gmail_search(sender_list, subject_list):
    """The Gmail search for one store, as the exporter builds it: from those senders, and if there are
    subjects, with one of them. Every branch keeps the sender."""
    search = "from:(" + " OR ".join(sender_list) + ")"
    if subject_list:
        search += " subject:(" + " OR ".join(f'"{w}"' for w in subject_list) + ")"
    return search


def receipt_searches(params):
    """The receipt exporter's searches, one row per store (store, senders, subjects, search): each
    receipt_sender:<store> that is set and usable, with its receipt_subject:<store> if that is set and
    usable. A store whose subject setting can't be used is left out rather than read without it."""
    columns = ["store", "senders", "subjects", "search"]
    if params is None or params.empty:
        return pd.DataFrame(columns=columns)
    household = params[params["jurisdiction"].astype(str) == "household"]
    latest = household.drop_duplicates("key", keep="last")
    value = dict(zip(latest["key"].astype(str), latest["value"].astype(str).str.strip()))
    rows = []
    for key, v in value.items():
        base, _, store = key.partition(":")
        if base != "receipt_sender" or not store or not v or sender_problem(v):
            continue
        subject = value.get(f"receipt_subject:{store}", "")
        if subject and subject_problem(subject):
            continue
        rows.append(
            {
                "store": store,
                "senders": ", ".join(senders(v)),
                "subjects": " | ".join(subjects(subject)),
                "search": gmail_search(senders(v), subjects(subject)),
            }
        )
    return pd.DataFrame(rows, columns=columns).sort_values("store").reset_index(drop=True)


def household_values(latest):
    return dict(zip(latest["key"].astype(str), latest["value"].astype(str).str.strip()))


# the settings whose value is a list of categories, so a category counted under another is read as that other
CATEGORY_LISTS = (
    "owned_types",
    "owners",
    "default_owner",
    "retired_categories",
    "dcfsa_categories",
    "lpfsa_categories",
    "medical_categories",
    "tax_care_categories",
    "tax_mortgage_interest_categories",
    "tax_property_tax_categories",
    "tax_interest_categories",
)


def renamed(params, aliases):
    """The parameters with every category a list setting names read under the name it has now
    (category_aliases), so a category renamed or merged is followed by the settings that named it."""
    if params is None or params.empty or aliases is None or aliases.empty:
        return params
    names = dict(zip(aliases["alias"].astype(str).str.strip(), aliases["category"].astype(str).str.strip()))
    out = params.copy()
    key = out["key"].astype(str)
    lists = (key.isin(CATEGORY_LISTS) | key.str.startswith((BANK_WORD, STORE_WORD))) & (
        out["jurisdiction"].astype(str) == "household"
    )

    def now(value):
        seen, said = [], []
        for entry in (n.strip() for n in str(value).split(",")):
            name, at, day = entry.partition("@")  # a category's own day goes with it under its new name
            name = names.get(name.strip(), name.strip())
            if name and name not in seen:
                seen.append(name)
                said.append(name + at + day.strip())
        return ", ".join(said)

    out.loc[lists, "value"] = out.loc[lists, "value"].map(now)
    return out


# Settings the engine read once and no longer does, each with where its fact lives now: one still set is said so.
RETIRED = {
    "planned_supplemental_rate": "the rate vests are withheld at is an election with a day, kept on Pay and on Taxes",
    "property_tax_paid_next_year": "the day each bill was paid is kept on Home, Property tax",
    "birth_date": "birth dates are kept under Setup, Household",
    "household_adults": "the adults are the people listed as adults under Setup, Household",
}

BANK_WORD, STORE_WORD = "bank_word:", "store_word:"


def words(household, prefix):
    """{word: category} from the settings under a prefix (BANK_WORD, STORE_WORD), the word as symbol_key writes
    it, so "Food & Dining" in a download is looked up as food_dining."""
    return {k[len(prefix) :]: v for k, v in (household or {}).items() if k.startswith(prefix) and v}


# Where each setting is found in the views' Settings list: a setting belongs to one group, in this order.
GROUPS = {
    "Pay and withholding": (
        "target_refund",
        "vest_rate",
        "withholding_tolerance",
        "after_tax_401k_converts_to_roth",
        "match_rate",
        "match_up_to",
        "match_true_up",
        "next_bonus",
        "next_bonus_date",
        "next_bonus_deferral",
        "pay_line",
        "payplan_max_deferral",
        "payplan_monthly_spending",
        "payplan_start_cash",
        "payroll_url",
        "benefits_url",
    ),
    "Taxes and benefits": (
        "tax_care_categories",
        "tax_interest_categories",
        "tax_mortgage_interest_categories",
        "tax_property_tax_categories",
        "dcfsa_categories",
        "dcfsa_claim_deadline",
        "lpfsa_categories",
        "lpfsa_claim_deadline",
        "fsa_claims_url",
        "fsa_payee_pattern",
        "medical_categories",
        "hsa_spending_categories",
        "hsa_established",
        "out_of_pocket_categories",
        "out_of_pocket_max",
        "wash_sale_symbols",
    ),
    "Books": (
        "types",
        "owned_types",
        "owned_from",
        "owners",
        "default_owner",
        "retired_categories",
        "bank_word",
        "store_word",
        "order_payee",
        "transfer_account",
        "transfer_payee",
        "unpaired_transfer_guess",
        "account_renamed",
        "legacy_account",
    ),
    "Home": (
        "loan_split",
        "home_value_basis",
        "home_sale_cost_rate",
        "property_tax_paid",
        "home_test_every",
        "home_test_level",
        "home_test_name",
    ),
    "Investments and equity": ("price_proxy", "grant_price", "equity_price_steps"),
    "Retirement": (
        "retirement_year",
        "retirement_strategy",
        "retirement_spending",
        "retirement_leave_out",
        "retirement_success_target",
        "retirement_plan_to_age",
        "retirement_stock_share",
        "retirement_cagrs",
        "retirement_inflation",
        "retirement_taxable_yield",
        "retirement_taxable_savings",
        "retirement_health_pre65",
        "retirement_health_supplement",
        "retirement_monte_carlo_runs",
        "retirement_pre_tax_contributions",
        "retirement_roth_contributions",
        "social_security_claim_age",
        "social_security_monthly",
        "social_security_cut",
        "social_security_cut_from",
    ),
    "Email and alerts": ("alert_recipient", "alert_to", "receipt_sender", "receipt_subject", "views_url"),
    "The views": ("page_order", "part_order", "group_order"),
}
GROUP_OF = {name: group for group, names in GROUPS.items() for name in names}


DAY_SETTINGS = ("property_tax_paid", "hsa_established", "next_bonus_date", "owned_from")  # each value is a day


def days_read(params, as_day):
    """The parameters with each household setting that is a day read as one. A day typed into the Sheet is a
    date cell there, which reads back as a count of days (46023) or as 1/1/2026; as_day (sheets.iso_date) makes
    either YYYY-MM-DD, as the ledger's date columns are read. Before this such a setting was "not a date", and
    what it turned on stayed off."""
    if not len(params) or not {"jurisdiction", "key", "value"} <= set(params.columns):
        return params
    days = (params["jurisdiction"].astype(str) == "household") & params["key"].astype(str).str.split(":").str[0].isin(
        DAY_SETTINGS
    )
    if not days.any():
        return params
    out = params.copy()
    out["value"] = out["value"].astype(object)  # a column of numbers alone still takes a day's text
    out.loc[days, "value"] = out.loc[days, "value"].map(as_day)
    return out


def household(params):
    """{key: value} of each household setting in force (the latest row per key), values stripped."""
    if params is None or params.empty:
        return {}
    rows = params[params["jurisdiction"].astype(str) == "household"].drop_duplicates("key", keep="last")
    return dict(zip(rows["key"].astype(str), rows["value"].astype(str).str.strip()))


def recipient_names(v):
    """The names an alert_to value lists, lower case (none lists no one)."""
    return [n.strip().lower() for n in str(v).split(",") if n.strip() and n.strip().lower() != "none"]


def value(params, key, default=""):
    """A household setting's value, or default when it is not set."""
    return categorize.household_parameter(params, key, default) or default


def number(params, key, default):
    """A numeric setting, or default when it is unset or not a number."""
    try:
        return float(value(params, key, default))
    except ValueError:
        return float(default)


def link(params, key):
    """An https link from the settings, or "" when it is unset or not one."""
    url = value(params, key)
    return url if url.startswith("https://") else ""


def names(params, key):
    """A comma-separated setting as a set of lower-case names."""
    return {n.strip().lower() for n in value(params, key).split(",") if n.strip()}


def claim_deadline(params, key, plan_year):
    """The claim deadline for a plan year: key:plan_year as a full date, else key as MM-DD of the next year.
    None when neither is set or usable."""
    specific = value(params, f"{key}:{plan_year}")
    try:
        if specific:
            return date.fromisoformat(specific)
        every = value(params, key)
        if re.fullmatch(r"\d{2}-\d{2}", every):
            return date.fromisoformat(f"{plan_year + 1}-{every}")
    except ValueError:
        return None
    return None


def check(params):
    """[(key, value, problem)] for each setting that is set but can't be used."""
    if params is None or params.empty:
        return []
    household = params[params["jurisdiction"].astype(str) == "household"]
    latest = household.drop_duplicates("key", keep="last")
    people = {
        k.partition(":")[2]
        for k, v in household_values(latest).items()
        if k.startswith("alert_recipient:") and ADDRESS.fullmatch(v)
    }
    out = []
    for key, v in zip(latest["key"].astype(str), latest["value"].astype(str).str.strip()):
        base = key.split(":")[0]
        if not v:
            continue
        if base in RETIRED:
            out.append((key, v, f"is no longer read ({RETIRED[base]}): clear it"))
            continue
        if base not in SETTINGS:  # a name misspelled
            out.append((key, v, "is not a setting the engine reads"))
            continue
        if base in ("bank_word", "store_word") and not re.fullmatch(r"[a-z][a-z0-9_]*", v):
            out.append((key, v, "is not a category name"))
            continue
        if base == "alert_recipient" and not ADDRESS.fullmatch(v):
            out.append((key, v, "is not one email address"))
            continue
        if base == "alert_to":
            missing = [n for n in recipient_names(v) if n not in people]
            if missing:
                out.append((key, v, f"names {missing[0]}, who has no alert_recipient address"))
            continue
        if base in LINKS and not v.startswith("https://"):
            out.append((key, v, "is not an https link"))
        elif base in NUMBERS:
            try:
                float(v)
            except ValueError:
                out.append((key, v, "is not a number"))
        elif base == "fsa_payee_pattern":
            try:
                re.compile(v)
            except re.error as e:
                out.append((key, v, f"is not a pattern ({e})"))
        elif base == "receipt_sender" and sender_problem(v):
            out.append((key, v, sender_problem(v)))
        elif base == "receipt_subject" and subject_problem(v):
            out.append((key, v, subject_problem(v)))
        elif base in ("account_renamed", "legacy_account") and not ACCOUNT_ID.fullmatch(v):
            out.append((key, v, "is not an account id (lower case letters, digits and _)"))
        elif base == "price_proxy" and not re.fullmatch(r"[A-Z0-9.:^-]{1,20}", v):
            out.append((key, v, "is not a ticker (VFIAX, NYSEARCA:BND)"))
        elif base == "loan_split" and not mortgage.split_parts(v):
            out.append(
                (
                    key,
                    v,
                    "is not category=interest, category=principal and category=amount parts, with any later step as from YYYY-MM: category=amount",
                )
            )
        elif base == "home_test_every" and not (v.isdigit() and 0 < int(v) <= 600):
            out.append((key, v, "is not a number of months (1 to 600)"))
        elif base in SHARES and not re.fullmatch(r"(0(\.\d+)?|1(\.0+)?|\d{1,2}(\.\d+)?%|100%)", v):
            out.append((key, v, "is not a share (0.5, or 50%)"))
        elif base == "pay_line" and v.lower() not in ("benefit", "saving"):
            out.append((key, v, "is not benefit or saving"))
        elif base == "match_true_up" and v.lower() not in ("yes", "no"):
            out.append((key, v, "is not yes or no"))
        elif base in ("page_order", "part_order") and not re.fullmatch(r"[a-z0-9_:]+(\s*,\s*[a-z0-9_:]+)*", v.strip()):
            out.append((key, v, "is not page or part names separated by commas"))
        elif base == "retired_categories" and not re.fullmatch(
            r"\s*{0}(\s*,\s*{0})*\s*".format(r"[a-z][a-z0-9_]*(@\d{4}-\d{2}-\d{2})?"), v
        ):
            out.append((key, v, "is not category names separated by commas, each with or without @YYYY-MM-DD"))
        elif (base in ("owned_types", "owners", "group_order") or base.startswith("tax_")) and not re.fullmatch(
            r"\s*[a-z][a-z0-9_]*(\s*,\s*[a-z][a-z0-9_]*)*\s*", v
        ):
            out.append((key, v, "is not category names separated by commas"))
        elif base == "vest_rate":
            try:
                date.fromisoformat(key.partition(":")[2])
                if not 0 <= float(v) <= 100:
                    raise ValueError
            except ValueError:
                out.append((key, v, "is not a rate from a day (vest_rate:YYYY-MM-DD = 0.22)"))
        elif base == "default_owner" and not re.fullmatch(r"[a-z][a-z0-9_]*", v):
            out.append((key, v, "is not a category name"))
        elif base in DAY_SETTINGS:
            try:
                date.fromisoformat(v)
            except ValueError:
                out.append((key, v, "is not a date (YYYY-MM-DD)"))
        elif base == "retirement_spending" and not re.fullmatch(
            r"\s*-?[\d,]+(\.\d+)?(\s+from\s+\d{4})?\s*(;\s*-?[\d,]+(\.\d+)?(\s+from\s+\d{4})?\s*)*", v
        ):
            out.append((key, v, "is not an amount, or amounts from years (0 from 2032; 9000 from 2040)"))
        elif base == "retirement_cagrs" and not re.fullmatch(r"\s*-?\d*\.?\d+(\s*,\s*-?\d*\.?\d+)*\s*", v):
            out.append((key, v, "is not numbers separated by commas"))
        elif base in DEADLINES:
            full = ":" in key
            ok = re.fullmatch(r"\d{4}-\d{2}-\d{2}" if full else r"\d{2}-\d{2}", v)
            try:
                date.fromisoformat(v if full else f"2001-{v}")
            except ValueError:
                ok = False
            if not ok:
                out.append((key, v, "is not a date (YYYY-MM-DD)" if full else "is not a month and day (MM-DD)"))
    return out


def known(editor_rows):
    """The editor's settings plus every setting in SETTINGS that isn't set yet, each with what it is for."""
    rows = editor_rows.copy()
    have = set(rows["key"].astype(str))
    missing = [{"key": k, "value": "", "source": "not set"} for k in SETTINGS if k not in have]
    if missing:
        rows = pd.concat([rows, pd.DataFrame(missing)], ignore_index=True)
    base = rows["key"].astype(str).str.split(":").str[0]
    retired = base.map(lambda b: f"No longer read: {RETIRED[b]}. Clear it." if b in RETIRED else "")
    rows["about"] = base.map(SETTINGS).fillna("").where(retired == "", retired)
    rows["group"] = rows["key"].astype(str).str.split(":").str[0].map(GROUP_OF).fillna("")
    return rows.sort_values("key").reset_index(drop=True)
