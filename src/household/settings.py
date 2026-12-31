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

from . import categorize, valuekinds

RECORD_SOURCE = "record"  # a parameters row a record gave (facts.SOURCE): read as a setting, never kept as one

SETTINGS = {
    "target_refund": "The federal and Wisconsin refund to aim withholding at, in dollars (default 2000)",
    "order_payee": "A store whose order history itemizes its charges, added to the ones built in "
    "(order_payee:<store> = the pattern its card Transactions' payee matches)",
    "transfer_account": "The account a transfer from before an account's history is taken to have been with",
    "unpaired_transfer_guess": "The Line Item guessed for money sent out as a transfer whose other side never shows",
    "withholding_tolerance": "How far, in dollars, a projected refund may miss target_refund before the weekly "
    "email says so (default 500)",
    "views_url": "The views' web app link, for links in the weekly email",
    "payroll_url": "Where W-4, WT-4 and supplemental withholding are changed",
    "benefits_url": "Where 401(k) contributions are changed",
    "fsa_claims_url": "Where FSA claims are filed",
    "fsa_payee_pattern": "A pattern matching the FSA administrator on reimbursement deposits",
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
    "page_order": "The pages along the top of the views, in the order to show them, separated by commas; set by "
    "dragging a page's tab (default: as built)",
    "part_order": "A page's parts in the order to show them, separated by commas, as part_order:<page>; set by "
    "dragging a part's tab (default: as built)",
    "group_order": "The Groups in the order the pages list them, separated by commas; set by dragging a group on "
    "Books, Line Items, Groups (default: the largest budget first on Budget, by name elsewhere)",
    "owned_from": "The day the types that ask begin to ask, YYYY-MM-DD: Transactions before it stay under what they were "
    "called. Which types ask is kept with the types, on Books, Line Items",
    "default_owner": "The Line Item a Transaction of a type that asks goes to when no one has said which; left unset, Review "
    "asks",
    "pay_line": "Whether a deduction on a pay stub is a benefit or a saving, where its name doesn't say "
    "(pay_line:<the deduction's name, lower case, other characters as _> = benefit or saving): a retirement "
    "plan or an HSA is a saving by its name, and anything else a benefit",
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
    "retirement_spending": "A Line Item or Group's spending in retirement, a year in today's dollars, from a year on: "
    "retirement_spending:<Line Item or Group> = 0 from 2032, or 18000; 9000 from 2040. A name "
    "that isn't a Line Item or Group adds that spending",
    "retirement_leave_out": "Line Items or Groups that aren't spending in retirement, separated by commas (default "
    "taxes: the plan works out its own)",
    "retirement_health_pre65": "Health cover a year for the household before 65, once retired (default 24000)",
    "retirement_health_supplement": "Medigap and Part D premiums a year a person from 65 (default 3000)",
    "hsa_spending_line_items": "Line Items or Groups the HSA pays for in retirement, separated by commas (default "
    "medical); it pays Medicare premiums too",
    "retirement_monte_carlo_runs": "How many Monte Carlo runs (default 1000)",
    "equity_price_range": "How far Pay's Equity moves the last vest's price up and down, as a share of it "
    "(default 0.2, or 20%)",
    "payplan_monthly_spending": "What the household spends a month, for next year's pay plan; unset, the "
    "budget's targets (the last 12 full months when there is no budget)",
    "payplan_start_cash": "Cash on hand as next year opens, for the pay plan: spent before any share is sold",
    "hsa_established": "The day the HSA was established (YYYY-MM-DD): care before it can't be paid back from it",
    "out_of_pocket_max": "The health plan's out-of-pocket maximum for the year, in dollars",
    "alert_to": "Who is emailed an alert: people of the household who have an address, separated by commas, or "
    "none for no one (alert_to:<alert>); set on Status, Alerts",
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
    "out_of_pocket_max",
    "payplan_monthly_spending",
    "payplan_start_cash",
)
SHARES = (
    "home_sale_cost_rate",
    "retirement_success_target",
    "social_security_cut",
    "equity_price_range",
)  # 0.5, or 50%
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


# the settings whose value is a list of Line Items, so a Line Item counted under another is read as that other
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
    "tax_tuition_line_items",
    "out_of_pocket_categories",
    "hsa_spending_line_items",
    "retirement_leave_out",  # Line Items or Groups: a Group's name is no alias, so it stays as it is
)


NAMED_IN_KEY = ("retirement_spending:",)  # settings whose key ends in the Line Item (or Group) they are about


def renamed(params, aliases):
    """The parameters with every Line Item a setting names read under the name it has now (line_item_aliases),
    so a Line Item renamed or merged is followed by the settings that named it: in a list setting's value, and
    in the key of a setting that is about one Line Item (NAMED_IN_KEY). A setting already made under the new
    name stands, and the old name's is left out."""
    if params is None or params.empty or aliases is None or aliases.empty:
        return params
    names = dict(zip(aliases["alias"].astype(str).str.strip(), aliases["line_item"].astype(str).str.strip()))
    out = params.copy()
    key = out["key"].astype(str)
    lists = (key.isin(CATEGORY_LISTS) | key.str.startswith((BANK_WORD, STORE_WORD))) & (
        out["jurisdiction"].astype(str) == "household"
    )

    def now(value):
        seen, said = [], []
        for entry in (n.strip() for n in str(value).split(",")):
            name, at, day = entry.partition("@")  # a Line Item's own day goes with it under its new name
            name = names.get(name.strip(), name.strip())
            if name and name not in seen:
                seen.append(name)
                said.append(name + at + day.strip())
        return ", ".join(said)

    out.loc[lists, "value"] = out.loc[lists, "value"].map(now)
    about = key.str.startswith(NAMED_IN_KEY) & (out["jurisdiction"].astype(str) == "household")
    if about.any():
        head = key.str.partition(":")
        new = (head[0] + ":" + head[2].str.strip().map(lambda n: names.get(n, n))).where(about, key)
        said = set(key[about & (new == key)])  # already made under the name of now
        out["key"] = new
        out = out[~(about & (new != key) & new.isin(said))]
    return out


# Settings the engine read once and no longer does, each with where its fact lives now: one still set is said so.
RETIRED = {
    "planned_supplemental_rate": "the rate vests are withheld at is an election with a day, kept on Pay and on Taxes",
    "property_tax_paid_next_year": "the day each bill was paid is kept on Home, Property tax",
    "birth_date": "birth dates are kept under Setup, Household",
    "household_adults": "the adults are the people listed as adults under Setup, Household",
    "equity_price_steps": "Pay's Equity gives a range around the last vest's price, set by equity_price_range",
}
# Settings that were facts about a thing the ledger has a record of, each with where the fact is kept now. Ingest
# carries one still found here to its record and clears it (facts.move); one it cannot carry is said.
MOVED = {
    "vest_rate": "the job's elections, on Pay and on Taxes",
    "property_tax_paid": "the tax bill, on Home",
    "bank_word": "the Line Item's words, on Books, Line Items",
    "store_word": "the Line Item's words, on Books, Line Items",
    "loan_split": "the loan's parts, on Home",
    "types": "the types, on Books, Line Items",
    "owned_types": "the types, on Books, Line Items",
    "tax_care_categories": "the Line Item's own record, on Books, Line Items",
    "tax_mortgage_interest_categories": "the Line Item's own record, on Books, Line Items",
    "tax_property_tax_categories": "the Line Item's own record, on Books, Line Items",
    "tax_interest_categories": "the Line Item's own record, on Books, Line Items",
    "tax_tuition_line_items": "the Line Item's own record, on Books, Line Items",
    "dcfsa_categories": "the Line Item's own record, on Books, Line Items",
    "lpfsa_categories": "the Line Item's own record, on Books, Line Items",
    "medical_categories": "the Line Item's own record, on Books, Line Items",
    "out_of_pocket_categories": "the Line Item's own record, on Books, Line Items",
    "owners": "the Line Item's own record, on Books, Line Items",
    "retired_categories": "the Line Item's own record, on Books, Line Items",
    "account_renamed": "the account's record, under Setup",
    "legacy_account": "the account's record, under Setup",
    "transfer_payee": "the account's record, under Setup",
    "price_proxy": "the fund's record, on Investments",
    "grant_price": "the grant's record, on Pay, Equity",
    "alert_recipient": "the person's record, under Setup, Household",
    "home_test_level": "the kinds of test, on Home",
    "home_test_every": "the kinds of test, on Home",
    "home_test_name": "the kinds of test, on Home",
    "payplan_max_deferral": "the job's record, on Pay",
    "match_rate": "the job's record, on Pay",
    "match_up_to": "the job's record, on Pay",
    "match_true_up": "the job's record, on Pay",
    "after_tax_401k_converts_to_roth": "the job's record, on Pay, Jobs",
    "next_bonus": "the job's record, on Pay",
    "bonus_target": "the job's record, on Pay",
    "next_bonus_date": "the job's record, on Pay",
    "next_bonus_deferral": "the job's record, on Pay",
}

BANK_WORD, STORE_WORD = "bank_word:", "store_word:"


def words(household, prefix):
    """{word: line_item} from the settings under a prefix (BANK_WORD, STORE_WORD), the word as symbol_key writes
    it, so "Food & Dining" in a download is looked up as food_dining."""
    return {k[len(prefix) :]: v for k, v in (household or {}).items() if k.startswith(prefix) and v}


# Where each setting is found in the views' Settings list: a setting belongs to one Group, in this order.
GROUPS = {
    "Pay and withholding": (
        "target_refund",
        "withholding_tolerance",
        "pay_line",
        "payplan_monthly_spending",
        "payplan_start_cash",
        "payroll_url",
        "benefits_url",
    ),
    "Taxes and benefits": (
        "dcfsa_claim_deadline",
        "lpfsa_claim_deadline",
        "fsa_claims_url",
        "fsa_payee_pattern",
        "hsa_spending_line_items",
        "hsa_established",
        "out_of_pocket_max",
        "wash_sale_symbols",
    ),
    "Books": ("owned_from", "default_owner", "order_payee", "transfer_account", "unpaired_transfer_guess"),
    "Home": ("home_value_basis", "home_sale_cost_rate"),
    "Investments and equity": ("equity_price_range",),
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
    "Email and alerts": ("alert_to", "receipt_sender", "receipt_subject", "views_url"),
    "The views": ("page_order", "part_order", "group_order"),
}
GROUP_OF = {name: group for group, names in GROUPS.items() for name in names}


DAY_SETTINGS = ("hsa_established", "owned_from")  # each value is a day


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


# What each setting's value has to be (valuekinds), or one of the kinds only a setting has (CHECKS below). A
# value typed into the ledger is whatever the cell holds; this is what the engine holds it to before reading it.
KIND = {
    **{name: "number" for name in NUMBERS},
    **{name: "share" for name in SHARES},
    **{name: "day" for name in DAY_SETTINGS},
    **{name: "link" for name in LINKS},
    **{name: "deadline" for name in DEADLINES},
    "order_payee": "pattern",
    "fsa_payee_pattern": "pattern",
    "transfer_account": "id",
    "unpaired_transfer_guess": "name",
    "default_owner": "name",
    "group_order": "names",
    "hsa_spending_line_items": "names",
    "retirement_leave_out": "names",
    "home_value_basis": "name",
    "wash_sale_symbols": "text",
    "retirement_strategy": "text",
    "retirement_cagrs": "numbers",
    "retirement_spending": "spending",
    "page_order": "order",
    "part_order": "order",
    "pay_line": "pay_line",
    "alert_to": "people",
    "receipt_sender": "senders",
    "receipt_subject": "subjects",
}


def _deadline(key, v):
    full = ":" in key
    ok = re.fullmatch(r"\d{4}-\d{2}-\d{2}" if full else r"\d{2}-\d{2}", v)
    try:
        date.fromisoformat(v if full else f"2001-{v}")
    except ValueError:
        ok = None
    return "" if ok else "is not a date (YYYY-MM-DD)" if full else "is not a month and day (MM-DD)"


# the kinds only a setting has: each (key, value) -> why it can't be used, or ""
CHECKS = {
    "deadline": _deadline,
    "numbers": lambda key, v: (
        "" if re.fullmatch(r"\s*-?\d*\.?\d+(\s*,\s*-?\d*\.?\d+)*\s*", v) else "is not numbers separated by commas"
    ),
    "spending": lambda key, v: (
        ""
        if re.fullmatch(r"\s*-?[\d,]+(\.\d+)?(\s+from\s+\d{4})?\s*(;\s*-?[\d,]+(\.\d+)?(\s+from\s+\d{4})?\s*)*", v)
        else "is not an amount, or amounts from years (0 from 2032; 9000 from 2040)"
    ),
    "order": lambda key, v: (
        ""
        if re.fullmatch(r"[a-z0-9_:]+(\s*,\s*[a-z0-9_:]+)*", v.strip())
        else "is not page or part names separated by commas"
    ),
    "pay_line": lambda key, v: "" if v.lower() in ("benefit", "saving") else "is not benefit or saving",
    "senders": lambda key, v: sender_problem(v),
    "subjects": lambda key, v: subject_problem(v),
}


def check(params):
    """[(key, value, problem)] for each setting that is set but can't be used. A fact a record gave
    (facts.with_records) was checked when it was recorded and is not a setting: it is passed over."""
    if params is None or params.empty:
        return []
    household = params[params["jurisdiction"].astype(str) == "household"]
    if "source" in household.columns:
        household = household[household["source"].astype(str) != RECORD_SOURCE]
    latest = household.drop_duplicates("key", keep="last")
    everyone = params[params["jurisdiction"].astype(str) == "household"].drop_duplicates("key", keep="last")
    people = {
        k.partition(":")[2]
        for k, v in household_values(everyone).items()
        if k.startswith("alert_recipient:") and ADDRESS.fullmatch(v)
    }
    out = []
    for key, v in zip(latest["key"].astype(str), latest["value"].astype(str).str.strip()):
        base = key.split(":")[0]
        if not v:
            continue
        if base in RETIRED:
            out.append((key, v, f"is no longer read ({RETIRED[base]}): clear it"))
        elif base in MOVED:
            out.append((key, v, f"is kept on {MOVED[base]} now, and could not be carried there: set it there"))
        elif base not in SETTINGS:  # a name misspelled
            out.append((key, v, "is not a setting the engine reads"))
        elif KIND[base] == "people":
            missing = [n for n in recipient_names(v) if n not in people]
            if missing:
                out.append((key, v, f"names {missing[0]}, who has no address to email"))
        elif KIND[base] in CHECKS:
            if why := CHECKS[KIND[base]](key, v):
                out.append((key, v, why))
        elif why := valuekinds.problem(KIND[base], v):
            out.append((key, v, why))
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
    rows["kind"] = base.map(KIND).fillna("")
    rows["group"] = rows["key"].astype(str).str.split(":").str[0].map(GROUP_OF).fillna("")
    return rows.sort_values("key").reset_index(drop=True)
