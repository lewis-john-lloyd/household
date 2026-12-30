"""What a value may be: a day, a share, an amount, a name. One list, for the settings and for the fields of
the records the views edit, so a value is checked the same way wherever it is kept.

A cell in the ledger holds whatever was typed into it. A kind says what it has to be before the engine reads
it: problem(kind, text) is "" for a value that can be used and the reason otherwise. A blank value is always
usable: it is how a setting or a field is cleared. The views hold the same list (VALUE_KINDS in
web/src/edits.ts), and tests/test_edit_contract.py holds the two together.
"""

import re
from datetime import date

NAME = re.compile(r"[a-z][a-z0-9_]*")  # a Line Item, a type, a person's id
ID = re.compile(r"[a-z][a-z0-9_]{0,59}")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+")
TICKER = re.compile(r"[A-Z0-9.:^-]{1,20}")
SHARE = re.compile(r"(0(\.\d+)?|1(\.0+)?|\d{1,2}(\.\d+)?%|100%)")
MAX_TEXT = 200
YES_NO = ("yes", "no")


def _day(text):
    try:
        return date.fromisoformat(text).isoformat() == text
    except ValueError:
        return False


def _number(text):
    try:
        return float(text.replace(",", ""))
    except ValueError:
        return None


def _names(text):
    return [n.strip() for n in text.split(",")]


def _pattern(text):
    try:
        re.compile(text)
    except re.error as e:
        return f"is not a pattern ({e})"
    return ""


CHECKS = {
    "text": lambda v: "" if len(v) <= MAX_TEXT and "\n" not in v else f"is longer than {MAX_TEXT} characters",
    "day": lambda v: "" if _day(v) else "is not a date (YYYY-MM-DD)",
    "month": lambda v: "" if re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", v) else "is not a month (YYYY-MM)",
    "share": lambda v: "" if SHARE.fullmatch(v) else "is not a share (0.5, or 50%)",
    "amount": lambda v: "" if (_number(v) is not None and _number(v) >= 0) else "is not an amount",
    "number": lambda v: "" if _number(v) is not None else "is not a number",
    "year": lambda v: "" if re.fullmatch(r"(19|20)\d{2}", v) else "is not a year",
    "whole": lambda v: "" if v.isdigit() and 0 < int(v) <= 600 else "is not a whole number (1 to 600)",
    "true_false": lambda v: "" if v.upper() in ("TRUE", "FALSE") else "is not TRUE or FALSE",
    "yes_no": lambda v: "" if v.lower() in YES_NO else "is not yes or no",
    "name": lambda v: "" if NAME.fullmatch(v) else "is not a name (lower case letters, digits and _)",
    "names": lambda v: (
        "" if all(NAME.fullmatch(n) for n in _names(v)) else "is not names separated by commas (lower case, digits, _)"
    ),
    "id": lambda v: "" if ID.fullmatch(v) else "is not an id (lower case letters, digits and _)",
    "email": lambda v: "" if EMAIL.fullmatch(v) else "is not one email address",
    "ticker": lambda v: "" if TICKER.fullmatch(v) else "is not a ticker (VFIAX, NYSEARCA:BND)",
    "pattern": _pattern,
    "link": lambda v: "" if v.startswith("https://") else "is not an https link",
}
KINDS = tuple(CHECKS)


def problem(kind, text):
    """Why a value can't be used as this kind, or "". A blank value clears, and is always usable."""
    text = str(text).strip()
    if not text:
        return ""
    return CHECKS[kind](text)


def share(text, default=None):
    """A share as a fraction: 0.5 and 50% are both 0.5. default for a blank or an unusable one."""
    text = str(text or "").strip()
    if not text or problem("share", text):
        return default
    return float(text[:-1]) / 100 if text.endswith("%") else float(text)
