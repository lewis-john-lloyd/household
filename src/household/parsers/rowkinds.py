"""Edits that are one record of a ledger table, each kind a record of its own here.

changes.py checks, describes and writes most kinds in four long chains. The kinds below are looked up instead:
a kind is its fields, its checks of values, what it replaces, its words for the log and the rows it becomes.

  account      an account as the ledger should have it      -> accounts (the last row of an id stands)
  loan         a loan's terms                               -> loans (the last row of an id stands)
  loan_event   extra principal, a recast or a new rate on   -> loan_events (a blank amount takes it back)
               a day
  tax_bill     a year's property tax bill for a home        -> property_taxes (the last row of a year stands)
  home_value   what a home was worth on a day               -> property_values
  allocation   the allocation targets, every node's weight   -> allocation_targets (the whole tree, from the
                                                               day it is saved)
  grant        a share award and its vesting, or its        -> vest_schedule (one row a vest)
               removal
  loan_split   what a loan's payment splits into, from a    -> loan_parts (the rows of a step written last
               month on (the opening step has no month)       stand; a step with no parts is taken back)

and every record of records.py, each a whole record as it should stand with the one it replaces in `was`:

  job_terms    a job: when it started and ended, its plan's  -> jobs
               match, the most it lets be deferred, its bonus
  election     the rate a job withholds from supplemental    -> supplemental_elections
               pay, from a day on
  grant_about  whose a grant is, the company's name, a price -> grants
  type         a type, and whether it asks whose a line was   -> types
  line_item_word  a bank's or a store's word for a Line Item    -> line_item_words
  home_test_kind  a kind of home test, its level and interval -> home_test_kinds
  tax_paid     the day a year's property tax bill was paid    -> property_tax_payments

The views' copy of these is ROW_KINDS in web/src/edits.ts; tests/test_edit_contract.py holds the two together.
"""

import re
from dataclasses import dataclass
from datetime import date
from typing import Any, Callable, Optional

from .. import allocation, mortgage, records, schema, valuekinds

Edit = dict[str, Any]
Read = Callable[[str], Any]

ID = re.compile(r"^[a-z][a-z0-9_]{0,59}$")  # an account's, a loan's or a home's id
GRANT_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$")
SYMBOL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 .\-_/]{0,39}$")
AWARD = re.compile(r"^[A-Z]{2,5}$")
YEAR = re.compile(r"^(19|20)[0-9]{2}$")
LOAN_EVENTS = ("prepayment", "recast", "rate_change")
VALUE_SOURCES = ("appraisal", "hand")
VEST_EVERY = ("1", "3", "6", "12")  # months between vests
MAX_VESTS = 120
VIEWS = "views"  # the doc_id of a row an edit wrote begins with it


def _date(text: str) -> bool:
    try:
        return date.fromisoformat(text).isoformat() == text
    except ValueError:
        return False


def _num(text: str) -> Optional[float]:
    try:
        return float(str(text).replace(",", ""))
    except ValueError:
        return None


def _dates(e: Edit, fields: tuple[str, ...], blank: bool = False) -> list[str]:
    return [
        f"{f} {e.get(f, '')!r} is not a date (YYYY-MM-DD)"
        for f in fields
        if not (_date(e.get(f, "")) or (blank and not e.get(f, "")))
    ]


def _amounts(e: Edit, fields: tuple[str, ...], blank: bool = True, most: float = 1e9) -> list[str]:
    out = []
    for f in fields:
        text = e.get(f, "")
        n = _num(text) if text else None
        if (not text and not blank) or (text and (n is None or n < 0 or n > most)):
            out.append(f"{f} {text!r} is not an amount")
    return out


def _short(e: Edit, fields: tuple[str, ...], most: int) -> list[str]:
    return [
        f"{f} must be at most {most} characters on one line"
        for f in fields
        if len(e.get(f, "")) > most or "\n" in e.get(f, "")
    ]


def _in_force(df: Any, column: str, value: str) -> Optional[dict[str, Any]]:
    if df is None or len(df) == 0:
        return None
    hit = df[df[column].astype(str).str.strip() == value]
    return None if hit.empty else hit.iloc[-1].to_dict()


def _homes(read: Read) -> set[str]:
    homes = read("properties")
    return set(homes["property_id"].astype(str)) if len(homes) else set()


def _no_home(e: Edit, read: Read, edits: list[Edit]) -> list[str]:
    return [] if e["property_id"] in _homes(read) else [f"no home {e['property_id']}"]


def _nothing(e: Edit, read: Read, edits: list[Edit]) -> list[str]:
    return []


@dataclass(frozen=True)
class Kind:
    required: frozenset[str]
    optional: frozenset[str]
    values: Callable[[Edit], list[str]]
    target: Callable[[Edit], tuple[str, ...]]
    describe: Callable[[Edit], str]
    rows: Callable[[Edit, str], list[tuple[str, dict[str, str]]]]
    check: Callable[[Edit, Read, list[Edit]], list[str]] = _nothing
    was: tuple[str, ...] = ()  # the fields `was` gives, for a kind that replaces a row
    current: Optional[Callable[[Edit, Read], Optional[dict[str, str]]]] = None


# --- an account -----------------------------------------------------------------------------------------------

ACCOUNT_WAS = (
    "institution",
    "owner",
    "type",
    "tax_treatment",
    "opened",
    "closed",
    "last4",
    "expected_docs",
    "max_gap_days",
    "shown_as",
    "transfer_payee",
    "legacy_ids",
)
ACCOUNT_FACTS = ("shown_as", "transfer_payee", "legacy_ids")


def later(e: Edit, field: str) -> str:
    """A field that an edit kind gained after pages were already saving edits of it: what the edit gives, else
    what it says it replaces, else the mark that carries the ledger's own value (schema.CARRY). A change set
    saved by a page from before the field leaves it out of both, and must not blank it."""
    if field in e:
        return e[field]
    was = e.get("was") or {}
    return was[field] if field in was else schema.CARRY


_ACCOUNT_ENUMS = schema.table(schema.LEDGER, "accounts").enums


def _account_values(e: Edit) -> list[str]:
    out = [] if ID.match(e["account_id"]) else ["account_id must be lower case letters, digits and _, a letter first"]
    if e["type"] not in _ACCOUNT_ENUMS["type"]:
        out.append(f"type must be one of {', '.join(_ACCOUNT_ENUMS['type'])}")
    if e.get("tax_treatment", "") not in ("",) + tuple(_ACCOUNT_ENUMS["tax_treatment"]):
        out.append(f"tax_treatment must be one of {', '.join(_ACCOUNT_ENUMS['tax_treatment'])}")
    if e.get("last4", "") and not re.fullmatch(r"[0-9]{4}", e["last4"]):
        out.append("last4 must be four digits")
    out += _dates(e, ("opened", "closed"), blank=True)
    if e.get("shown_as", "") and not ID.match(e["shown_as"]):
        out.append("shown_as must be lower case letters, digits and _, a letter first")
    if why := valuekinds.problem("pattern", e.get("transfer_payee", "")):
        out.append(f"transfer_payee {why}")
    if why := valuekinds.problem("names", e.get("legacy_ids", "")):
        out.append(f"legacy_ids {why}")
    return out + _short(e, ("institution", "owner"), 60) + _short(e, ACCOUNT_FACTS, 200)


def _account_rows(e: Edit, at: str) -> list[tuple[str, dict[str, str]]]:
    was = e.get("was") or {}  # what the views do not change rides along from the row replaced
    row = {
        f: e.get(f, "")
        for f in ("account_id", "institution", "owner", "type", "tax_treatment", "opened", "closed", "last4")
    }
    row.update(expected_docs=was.get("expected_docs", ""), max_gap_days=was.get("max_gap_days", ""))
    row.update({f: later(e, f) for f in ACCOUNT_FACTS})
    return [("accounts", row)]


def _account_check(e: Edit, read: Read, edits: list[Edit]) -> list[str]:
    """A name an account is shown as is no other account's id or name."""
    shown = e.get("shown_as", "")
    if not shown:
        return []
    accounts = schema.standing("accounts", read("accounts"))
    taken = set()
    for a in accounts.astype(str).to_dict("records") if len(accounts) else ():
        if a["account_id"].strip() != e["account_id"]:
            taken |= {a["account_id"].strip(), a.get("shown_as", "").strip()}
    return [f"shown_as {shown} is already an account"] if shown in taken else []


def _account_now(e: Edit, read: Read) -> Optional[dict[str, str]]:
    row = _in_force(read("accounts"), "account_id", e["account_id"])
    return None if row is None else {f: str(row.get(f, "")) for f in ACCOUNT_WAS}


# --- a loan and what happens to it ----------------------------------------------------------------------------

LOAN_WAS = ("lender", "originated", "principal", "rate", "term_months", "escrow")


def _loan_values(e: Edit) -> list[str]:
    out = [] if ID.match(e["loan_id"]) else ["loan_id must be lower case letters, digits and _, a letter first"]
    out += _dates(e, ("originated",))
    principal, rate, term = _num(e["principal"]), _num(e["rate"]), _num(e["term_months"])
    if principal is None or principal <= 0:
        out.append("principal must be an amount above zero")
    if rate is None or not 0 <= rate <= 30:
        out.append("rate must be a yearly rate, as a percent (6.5) or a fraction (0.065)")
    if term is None or term != int(term) or not 1 <= term <= 600:
        out.append("term_months must be a whole number of months, 600 at most")
    return out + _amounts(e, ("escrow",)) + _short(e, ("lender",), 80)


def _loan_now(e: Edit, read: Read) -> Optional[dict[str, str]]:
    row = _in_force(read("loans"), "loan_id", e["loan_id"])
    return None if row is None else {f: str(row.get(f, "")) for f in LOAN_WAS}


def _event_values(e: Edit) -> list[str]:
    out = _dates(e, ("date",))
    if e["event"] not in LOAN_EVENTS:
        out.append(f"event must be one of {', '.join(LOAN_EVENTS)}")
    amount = _num(e["amount"]) if e["amount"] else None
    if e["amount"] and (amount is None or amount <= 0):
        out.append("amount must be above zero, or blank to take the event back")
    return out


def _event_check(e: Edit, read: Read, edits: list[Edit]) -> list[str]:
    loans = read("loans")
    known = set(loans["loan_id"].astype(str)) if len(loans) else set()
    known |= {x["loan_id"] for x in edits if x["kind"] == "loan"}
    return [] if e["loan_id"] in known else [f"no loan {e['loan_id']}"]


# --- a home's tax bill and its value --------------------------------------------------------------------------

BILL_AMOUNTS = ("assessed", "mill_rate", "total_taxes", "credits", "specials")


def _bill_values(e: Edit) -> list[str]:
    out = [] if YEAR.match(e["tax_year"]) else [f"tax_year {e['tax_year']!r} is not a year"]
    return out + _amounts(e, ("amount_due",), blank=False) + _amounts(e, BILL_AMOUNTS)


def _bill_rows(e: Edit, at: str) -> list[tuple[str, dict[str, str]]]:
    row = {c: "" for c in schema.table(schema.LEDGER, "property_taxes").columns}
    row.update(
        {f: e.get(f, "") for f in ("tax_year", "property_id", "assessed", "mill_rate", "total_taxes", "specials")}
    )
    # the credits as one figure: the bill's credits are only ever added up (house.taxes)
    row.update(lottery_credit=e.get("credits", ""), amount_due=e["amount_due"], doc_id=f"{VIEWS} {at}")
    return [("property_taxes", row)]


def _value_values(e: Edit) -> list[str]:
    out = _dates(e, ("as_of",))
    value = _num(e["value"])
    if value is None or value <= 0:
        out.append("value must be an amount above zero")
    if e.get("source", "") not in ("",) + VALUE_SOURCES:
        out.append(f"source must be one of {', '.join(VALUE_SOURCES)}")
    return out + _short(e, ("note",), 200)


# --- an allocation target --------------------------------------------------------------------------------------


def _tree_values(e: Edit) -> list[str]:
    try:
        allocation.from_text(e["weights"])
    except ValueError as err:
        return [f"weights: {err}"]
    return []


def _tree_now(e: Edit, read: Read) -> Optional[dict[str, str]]:
    return {"weights": allocation.as_text(allocation.tree(read("allocation_targets"), date.today().isoformat()))}


def _tree_check(e: Edit, read: Read, edits: list[Edit]) -> list[str]:
    """The views change weights: the nodes and what each is under stay as the tree in force has them."""
    now = {(n, p) for n, p, _ in allocation.tree(read("allocation_targets"), date.today().isoformat())}
    new = {(n, p) for n, p, _ in allocation.from_text(e["weights"])}
    return [] if now == new else ["names other nodes than the targets in force: the views change weights only"]


def _tree_rows(e: Edit, at: str) -> list[tuple[str, dict[str, str]]]:
    # the whole tree from the day it is saved: the targets in force are the latest day's rows (allocation.tree)
    return [
        ("allocation_targets", {"effective": at[:10], "node": n, "parent": p, "weight": f"{w:g}"})
        for n, p, w in allocation.from_text(e["weights"])
    ]


def _tree_words(e: Edit) -> str:
    top = ", ".join(f"{n} {w:g}" for n, p, w in allocation.from_text(e["weights"]) if not p)
    return f"allocation targets: {top}"


# --- a grant ---------------------------------------------------------------------------------------------------


GRANT_FIELDS = ("award_date", "symbol", "award_type", "shares", "first_vest", "vests", "every_months")


def _grant_values(e: Edit) -> list[str]:
    out = [] if GRANT_ID.match(e["grant_id"]) else ["grant_id must be letters, digits, - and _"]
    if e.get("remove", "") not in ("", "yes"):
        out.append("remove must be yes")
    if e.get("remove", "") == "yes":
        return out
    missing = [f"missing {f}" for f in GRANT_FIELDS if f not in e]
    if missing:
        return out + missing
    out += _dates(e, ("award_date", "first_vest")) + _dates(e, ("expires",), blank=True)
    if not SYMBOL.match(e["symbol"]):
        out.append("symbol is not a ticker")
    if not AWARD.match(e["award_type"]):
        out.append("award_type must be capital letters (RSU)")
    shares, vests = _num(e["shares"]), _num(e["vests"])
    if shares is None or shares <= 0:
        out.append("shares must be above zero")
    if vests is None or vests != int(vests) or not 1 <= vests <= MAX_VESTS:
        out.append(f"vests must be a whole number, {MAX_VESTS} at most")
    if e["every_months"] not in VEST_EVERY:
        out.append(f"every_months must be one of {', '.join(VEST_EVERY)}")
    return out + _amounts(e, ("grant_price",))


def vest_days(first: str, vests: int, every: int) -> list[str]:
    """The days a grant vests: the first, then every so many months on that day of the month (the month's last
    day when it is shorter)."""
    start, out = date.fromisoformat(first), []
    for n in range(vests):
        months = start.month - 1 + n * every
        year, month = start.year + months // 12, months % 12 + 1
        day = start.day
        while True:
            try:
                out.append(date(year, month, day).isoformat())
                break
            except ValueError:
                day -= 1
    return out


def vest_shares(shares: float, vests: int) -> list[float]:
    """A grant's shares over its vests: evenly to a thousandth of a share, the last taking what rounding left."""
    each = round(shares / vests, 3)
    return [each] * (vests - 1) + [round(shares - each * (vests - 1), 3)]


def _grant_rows(e: Edit, at: str) -> list[tuple[str, dict[str, str]]]:
    doc = f"{VIEWS} {at}"  # a grant's schedule is its latest document's rows (schwab_awards.in_force)
    blank = {c: "" for c in schema.table(schema.LEDGER, "vest_schedule").columns}
    if e.get("remove", "") == "yes":  # a row with no vest day: the grant is in force with nothing to vest
        return [("vest_schedule", {**blank, "grant_id": e["grant_id"], "doc_id": doc})]
    vests = int(float(e["vests"]))
    days = vest_days(e["first_vest"], vests, int(e["every_months"]))
    head = {f: e.get(f, "") for f in ("grant_id", "award_date", "symbol", "award_type", "grant_price", "expires")}
    return [
        ("vest_schedule", {**blank, **head, "vest_date": day, "shares": f"{n:g}", "doc_id": doc})
        for day, n in zip(days, vest_shares(float(e["shares"].replace(",", "")), vests))
    ]


def _grant_words(e: Edit) -> str:
    if e.get("remove", "") == "yes":
        return f"grant {e['grant_id']}: removed"
    every = {"1": "monthly", "3": "quarterly", "6": "every six months", "12": "yearly"}[e["every_months"]]
    return f"grant {e['grant_id']}: {e['shares']} {e['symbol']} {e['award_type']} in {e['vests']} vests, {every} from {e['first_vest']}"


# --- a loan's parts ----------------------------------------------------------------------------------------------


def _split_values(e: Edit) -> list[str]:
    out = [] if ID.match(e["loan_id"]) else ["loan_id must be lower case letters, digits and _, a letter first"]
    if why := valuekinds.problem("month", e["from_month"]):
        out.append(f"from_month {e['from_month']!r} {why}")
    if not e["parts"]:
        return out + ([] if e["from_month"] else ["the opening split can be changed, not taken back"])
    parts = mortgage.pieces(e["parts"])
    if parts is None:
        return out + ["parts must be line_item=interest, line_item=principal or line_item=amount, separated by commas"]
    roles = sorted(p for _, p in parts if isinstance(p, str))
    if not e["from_month"] and roles != ["interest", "principal"]:
        out.append("the opening split names interest and principal once each")
    if e["from_month"] and roles:
        out.append("a later step gives the escrow parts alone")
    return out


def _split_rows(e: Edit, at: str) -> list[tuple[str, dict[str, str]]]:
    head = {"loan_id": e["loan_id"], "from_month": e["from_month"], "recorded_at": at}
    if not e["parts"]:  # the step taken back: a row that says so stands for it
        return [("loan_parts", {**head, "line_item": "", "kind": "removed", "amount": ""})]
    return [
        (
            "loan_parts",
            {
                **head,
                "line_item": line_item,
                "kind": part if isinstance(part, str) else "escrow",
                "amount": "" if isinstance(part, str) else f"{part:g}",
            },
        )
        for line_item, part in mortgage.pieces(e["parts"]) or []
    ]


def _split_check(e: Edit, read: Read, edits: list[Edit]) -> list[str]:
    loans = read("loans")
    known = set(loans["loan_id"].astype(str).str.strip()) if len(loans) else set()
    known |= {x["loan_id"] for x in edits if x["kind"] == "loan"}
    return [] if e["loan_id"] in known else [f"no loan {e['loan_id']}"]


# --- the records of records.py -----------------------------------------------------------------------------------


def _record_kind(record: records.Record) -> Kind:
    fields = tuple(record.fields)
    return Kind(
        required=frozenset(record.key),
        optional=frozenset(fields) | {"remove", "was"},
        values=lambda e: records.problems(record, e),
        target=lambda e: (record.kind, *(e[k] for k in record.key)),
        describe=lambda e: records.words(record, e),
        rows=lambda e, at: [(record.table, records.row(record, e, at))],
        was=fields,
        current=lambda e, read: records.current(record, e, read(record.table)),
    )


KINDS: dict[str, Kind] = {
    **{name: _record_kind(record) for name, record in records.RECORDS.items()},
    "loan_split": Kind(
        required=frozenset({"loan_id", "from_month", "parts"}),
        optional=frozenset(),
        values=_split_values,
        target=lambda e: ("loan_split", e["loan_id"], e["from_month"]),
        describe=lambda e: (
            f"loan {e['loan_id']} split{' from ' + e['from_month'] if e['from_month'] else ''}: "
            + (e["parts"] or "taken back")
        ),
        rows=_split_rows,
        check=_split_check,
    ),
    "account": Kind(
        required=frozenset({"account_id", "type"}),
        optional=frozenset({"institution", "owner", "tax_treatment", "opened", "closed", "last4", "was"})
        | frozenset(ACCOUNT_FACTS),
        values=_account_values,
        check=_account_check,
        target=lambda e: ("account", e["account_id"]),
        describe=lambda e: (
            f"account {e['account_id']}: {e['type']}" + (f", closed {e['closed']}" if e.get("closed") else "")
        ),
        rows=_account_rows,
        was=ACCOUNT_WAS,
        current=_account_now,
    ),
    "loan": Kind(
        required=frozenset({"loan_id", "originated", "principal", "rate", "term_months"}),
        optional=frozenset({"lender", "escrow", "was"}),
        values=_loan_values,
        target=lambda e: ("loan", e["loan_id"]),
        describe=lambda e: (
            f"loan {e['loan_id']}: {e['principal']} at {e['rate']} from {e['originated']}, {e['term_months']} months"
        ),
        rows=lambda e, at: [("loans", {f: e.get(f, "") for f in ("loan_id",) + LOAN_WAS})],
        was=LOAN_WAS,
        current=_loan_now,
    ),
    "loan_event": Kind(
        required=frozenset({"loan_id", "date", "event", "amount"}),
        optional=frozenset(),
        values=_event_values,
        target=lambda e: ("loan_event", e["loan_id"], e["date"], e["event"]),
        describe=lambda e: f"loan {e['loan_id']} {e['event']} of {e['date']}: {e['amount'] or 'taken back'}",
        rows=lambda e, at: [
            (
                "loan_events",
                {
                    "date": e["date"],
                    "loan_id": e["loan_id"],
                    "kind": e["event"],
                    "amount": e["amount"],
                    "doc_id": f"{VIEWS} {at}",
                },
            )
        ],
        check=_event_check,
    ),
    "tax_bill": Kind(
        required=frozenset({"property_id", "tax_year", "amount_due"}),
        optional=frozenset(BILL_AMOUNTS),
        values=_bill_values,
        target=lambda e: ("tax_bill", e["property_id"], e["tax_year"]),
        describe=lambda e: f"property tax bill {e['property_id']} {e['tax_year']}: {e['amount_due']} due",
        rows=_bill_rows,
        check=_no_home,
    ),
    "home_value": Kind(
        required=frozenset({"property_id", "as_of", "value"}),
        optional=frozenset({"source", "note"}),
        values=_value_values,
        target=lambda e: ("home_value", e["property_id"], e["as_of"], e.get("source", "") or "hand"),
        describe=lambda e: (
            f"home value {e['property_id']} {e['as_of']}: {e['value']} ({e.get('source', '') or 'hand'})"
        ),
        rows=lambda e, at: [
            (
                "property_values",
                {
                    "as_of": e["as_of"],
                    "property_id": e["property_id"],
                    "source": e.get("source", "") or "hand",
                    "value": e["value"],
                    "note": e.get("note", "") or f"from the views {at[:10]}",
                    "doc_id": f"{VIEWS} {at}",
                },
            )
        ],
        check=_no_home,
    ),
    "allocation": Kind(
        required=frozenset({"weights"}),
        optional=frozenset({"was"}),
        values=_tree_values,
        target=lambda e: ("allocation",),
        describe=_tree_words,
        rows=_tree_rows,
        check=_tree_check,
        was=("weights",),
        current=_tree_now,
    ),
    "grant": Kind(
        required=frozenset({"grant_id"}),
        optional=frozenset(GRANT_FIELDS) | {"grant_price", "expires", "remove"},
        values=_grant_values,
        target=lambda e: ("grant", e["grant_id"]),
        describe=_grant_words,
        rows=_grant_rows,
    ),
}
