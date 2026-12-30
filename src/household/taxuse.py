"""What a line is for, to the tax return: which household Line Items feed which figure, and the lines a person
marked tax eligible.

The household's own Line Items are named in settings, one per use (names separated by commas):
tax_care_categories (else dcfsa_categories), tax_mortgage_interest_categories, tax_property_tax_categories and
tax_interest_categories. A line's use is the use its type belongs to.

For some uses the Line Item is not enough: care counts only when it let the adults work. So a line can be
marked tax eligible, yes or no, the first that answers:

  1. the person's answer for the line       txn_corrections field tax_eligible
  2. a standing answer for its merchant      proposal_decisions kind tax_eligible, the answer in its note

A line no one has answered for is not counted and is listed as waiting (care.py).
"""

from . import categorize, decisions

KIND = "tax_eligible"
CARE, MORTGAGE_INTEREST, REAL_ESTATE_TAX, INTEREST = "care", "mortgage_interest", "real_estate_tax", "interest"
TUITION = "tuition"  # what an education account's withdrawals are set beside (education.py)
USES = (CARE, MORTGAGE_INTEREST, REAL_ESTATE_TAX, INTEREST, TUITION)
SETTINGS = {
    CARE: "tax_care_categories",
    MORTGAGE_INTEREST: "tax_mortgage_interest_categories",
    REAL_ESTATE_TAX: "tax_property_tax_categories",
    INTEREST: "tax_interest_categories",
    TUITION: "tax_tuition_line_items",
}
ASKED = (CARE,)  # the uses whose lines are marked eligible or not
ANSWERS = ("yes", "no")
YOU, MERCHANT = "you", "merchant"


def _names(text):
    return {n.strip().lower() for n in str(text or "").split(",") if n.strip()}


def uses(household):
    """{use: its line_items} from the household's settings ({key: value})."""
    household = household or {}
    out = {use: _names(household.get(SETTINGS[use])) for use in USES}
    out[CARE] = out[CARE] or _names(household.get("dcfsa_categories"))
    return out


def answers(decided):
    """{merchant key: "yes" or "no"} from the standing answers in force."""
    said = decisions.approved_notes(decided, KIND)
    return {k: v.lower() for k, v in said.items() if v.lower() in ANSWERS}


def decision(key, eligible, at):
    """The proposal_decisions row for a merchant's answer; blank takes it back."""
    return {
        "proposal_key": f"{KIND}:{key}",
        "kind": KIND,
        "decided_at": at,
        "decision": "approve" if eligible in ANSWERS else "reject",
        "note": eligible if eligible in ANSWERS else "",
    }


def apply(categorized, decided, household):
    """The lines with tax_use (the use their type belongs to, or ""), tax_eligible (the answer in force for a
    line of a use that is asked about) and tax_eligible_by (you or merchant)."""
    out = categorized.copy()
    by_line_item = {c: use for use, names in uses(household).items() for c in names}
    what = out["type"] if "type" in out else out["line_item"]
    out["tax_use"] = [
        by_line_item.get(str(t), "") or by_line_item.get(str(c), "") for t, c in zip(what, out["line_item"])
    ]
    own = out["tax_eligible"].astype(str).str.strip().str.lower() if "tax_eligible" in out else ""
    out["tax_eligible"], out["tax_eligible_by"] = "", ""
    asked = out["tax_use"].isin(ASKED)
    if not asked.any():
        return out
    said = answers(decided)
    index = categorize._by_first_word(said)
    for i in out.index[asked]:
        mine = own[i] if not isinstance(own, str) else ""
        if mine in ANSWERS:
            out.at[i, "tax_eligible"], out.at[i, "tax_eligible_by"] = mine, YOU
            continue
        key = str(out.at[i, "key"])
        hit = categorize._longest_prefix(key, index) if key and said else None
        if hit is not None:
            out.at[i, "tax_eligible"], out.at[i, "tax_eligible_by"] = said[hit], MERCHANT
    return out
