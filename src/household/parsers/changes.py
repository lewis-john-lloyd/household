"""Change sets: the edits a person made in the views, saved as one JSON file the inbox reads.

The views never write the ledger. Save writes a change set into the views' own Drive folder (moved into
the inbox once, like the receipt exporter's), and ingest turns each edit into one ledger row, the same
row a person would otherwise have typed:

  payee            a review answer for a merchant      -> proposal_decisions (kind line_item)
  line             one line's Line Item, split, note,   -> txn_corrections
                   one_off or void
  budget_line      a budget line's new state, a        -> budget_rules
                   scheduled amount, or its end
  payee_rule       a payee rule's new state; no        -> payee_rules
                   Line Item (and no ask) stops it
  Line Item         a Line Item's Group and priority     -> Line Items
  alias            an old name and what it counts as   -> line_item_aliases
  parameter        a household setting                 -> parameters (jurisdiction household)
  owner            who a merchant's lines of an owned  -> proposal_decisions (kind owner)
                   type are for, until a line says
                   otherwise; blank takes it back
  line_item_type    what a Line Item's lines usually     -> proposal_decisions (kind
                   are (a type), or blank for none        line_item_type)
  merchant_type    what a merchant's lines are (a      -> proposal_decisions (kind
                   type), or blank to take it back        merchant_type)
  type_merge       a type counted as another           -> proposal_decisions (kind
                   (same_as), or on its own again         type_merge)
  merchant         how a merchant's lines are          -> proposal_decisions (kinds Line Item
                   decided: every line one Line Item,      and merchant_ask; with sweep TRUE,
                   each line asked about, or none;        merchant_sweep)
                   sweep TRUE gives an every-line
                   answer over its lines' own
  tax_eligible     whether a merchant's lines count    -> proposal_decisions (kind
                   for taxes (yes or no), where that      tax_eligible)
                   is asked (care); blank takes it
                   back
  merchant_merge   a merchant key whose lines count    -> proposal_decisions (kind
                   under another's (same_as), or          merchant_merge)
                   blank same_as to separate it
  event            a named happening and its day, to   -> events (the latest row for the
                   tag lines with; remove TRUE takes      event_id stands)
                   it out
  person           one of the household's people: a    -> people (the latest row for the
                   name, adult or child, a birth          person_id stands)
                   date and their own line items;
                   remove TRUE takes them out
  explanation      why a stub's withholding is off     -> proposal_decisions (kind withholding)
  not_duplicate    two lines that are both real        -> proposal_decisions (kind duplicate)
  item             one item's Line Item, from an order  -> item_categories
                   history or receipt (the line it
                   explains splits by it)
  subscription     whether to track a merchant's       -> proposal_decisions
                   charges as recurring (yes or no),
                   from the Recurring editor
  recurring_merge  a merchant key whose charges count  -> proposal_decisions (kind
                   as another's (same_as), or blank       subscription_merge)
                   same_as to separate it again
  recurring_name   the name to show a merchant key's   -> proposal_decisions (kind
                   recurring charge by, or blank to       subscription_name)
                   go back to the key
  recipient_merge  a merchant key whose gifts count    -> proposal_decisions (kind
                   as another recipient's (same_as),      recipient_merge)
                   or blank same_as to separate it
  recipient        whether gifts to a merchant key     -> proposal_decisions (kind
                   count toward the deduction (yes       deductible)
                   or no), from the Budget page
  looks_right      a budget check (budget_checks.py)    -> proposal_decisions (kind
                   looked at and right (yes), or back      looks_right)
                   to a check (no), by its fingerprint
  recurring_line   the budget line a merchant key's    -> proposal_decisions (kind
                   recurring charge pays, or blank to     subscription_line)
                   unlink it
  budget_line_name a budget line's new name: its rows,  -> proposal_decisions (kind
                   scheduled amounts and charges are      budget_line_name)
                   read under it from then on
  security         a fund's asset class: one code or   -> securities (its other fields
                   a blend ("SDT 60, BT 40"), each        carried from the row it
                   code a node of the allocation          replaces)
                   targets
  estimate         a tax estimate for a year in        -> return_facts (kind estimate,
                   progress (key, person if it is         source_doc "views": it stands
                   per person), as the whole figure       in for the estimates before
                                                          it, tax.estimates_in_force)
  improvement      work on a home (work: capital,      -> improvements (the latest row
                   repair, energy_credit) with its        for a home, date and
                   cost, or removed; receipt a            description stands)
                   transaction id or an https link;
                   project, the project it is part of
  project_document a home project's paper (document:   -> project_documents (the latest
                   quote, contract, invoice, receipt,     row for a home and link
                   permit, other) by its https link,      stands)
                   with its vendor and amount, or
                   removed
  home_test        a home's test reading (test: radon, -> home_tests (the latest row for
                   water_nitrate, or a kind of the        a home, test, date and
                   household's own), its result and       location stands)
                   where, with the lab report's link,
                   or remove: yes
  medical_line     where a medical line stands (status: -> medical_lines (the latest row
                   open, fsa, hsa with reimbursed_on,     per transaction stands)
                   other), its date of service, whose
                   care, insurance: none when no plan
                   was billed
  medical_document a medical line's paper (document:   -> medical_documents (the latest
                   bill, eob, receipt, other) by its      row for a transaction and
                   https link, or removed                 link stands)
  job              a pay change: a raise, a new job,   -> comp_events
                   a change of hours (FTE); a row for
                   the same date, person and employer
                   corrects the earlier one

A change set fails closed: parse checks its shape and every value it can check alone (strict JSON,
no unknown fields, sizes, enums, dates, regexes), and check then holds each edit against the ledger
(Line Items that exist, lines and stubs that exist, splits that add up to the line). One bad edit
refuses the whole file, which stays in the inbox with every reason, so nothing is half applied.

An edit that replaces a setting (a budget line, a scheduled amount on its date, a payee rule, a
Line Item, an alias, a parameter, a security, an estimate) says in `was` what it replaced: every field of the row in force that the edit can change (WAS_FIELDS), as
it was when the person edited it, or null for a new one; a `was` missing any of them is refused. If the ledger no longer agrees (another change set or a seed got there first), the file is
refused rather than written over what the person never saw.

Rows are recorded at the change set's created_at, so a later edit supersedes an earlier one by the
ledger's usual rule, and a change set read twice adds nothing.
"""

import json
import re
from datetime import date, datetime, timedelta, timezone

import pandas as pd

from . import rowkinds
from .common import ParseError, Result
from .. import allocation, budget, budget_checks, categorize, compute, giving, hometests, medical, schema, settings, tax
from .. import decisions, facts, linetypes, merchants, owners, people, taxuse, valuekinds

NAME = "changes"
FORMAT = "household_changes"
VERSION = 1
MAX_BYTES = 1024 * 1024
MAX_EDITS = 1000
MAX_TEXT = 500  # any one value
MAX_PATTERN = 200  # a payee pattern or a parameter used as one
MAX_ERRORS = 25  # reasons listed when a change set is refused
SOURCE = "web"

NAME_RE = re.compile(r"^[a-z][a-z0-9_]*$")  # a Line Item, the shape a split can name
SYMBOL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 .\-_/]{0,39}$")  # a ticker, or a plan fund's name
# SDT, or SDT 60, BT 40 (or SDT: 60); a class and its weight part at a colon or spaces, never both ways at once, so
# a long run of spaces can't make the match try every split of it (CodeQL's inefficient regular expression)
CLASS_RE = re.compile(r"^[A-Za-z_]+(?:(?:\s*:\s*|\s+)[0-9.]+)?(?:\s*,\s*[A-Za-z_]+(?:\s*:\s*|\s+)[0-9.]+)*$")
YEAR_RE = re.compile(r"^(19|20)[0-9]{2}$")
PARAMETER_RE = re.compile(r"^[a-z][a-z0-9_]*(:[a-z0-9_]+)?$")
PATTERN_PARAMETERS = ("order_payee:", "transfer_payee:")  # parameters whose value is a payee pattern
TOP = {"format", "version", "created_at", "base_run", "edits"}
BOOL = ("TRUE", "FALSE")

# kind -> (required fields, optional fields); every field is a string, `was` an object or null
KINDS = {
    "payee": ({"key", "line_item"}, set()),
    "line": ({"txn_id", "field", "value"}, set()),
    "budget_line": (
        {"line", "effective", "rule"},
        {"line_item", "account", "priority", "amount", "per", "note", "was"},
    ),
    "payee_rule": ({"pattern", "line_item", "effective"}, {"precedence", "ask", "was"}),
    "line_item": ({"line_item"}, {"group", "priority", "counts_as", "offered", "retired", "was"}),
    "alias": ({"alias", "line_item"}, {"note", "was"}),
    "parameter": ({"key", "value"}, {"was"}),
    "explanation": ({"jurisdiction", "stub_id", "note"}, set()),
    "not_duplicate": ({"txn_a", "txn_b"}, set()),
    "item": ({"item_id", "line_item"}, set()),
    "job": ({"effective", "person", "employer"}, {"salary", "band", "rating", "fte", "note"}),
    "subscription": ({"key", "subscription"}, {"note"}),
    "recurring_merge": ({"key", "same_as"}, set()),
    "recurring_name": ({"key", "name"}, set()),
    "recurring_line": ({"key", "line"}, set()),
    "budget_line_name": ({"line", "name"}, set()),
    "recipient": ({"key", "deductible"}, set()),
    "owner": ({"key", "owner"}, set()),
    "merchant": ({"key", "answer"}, {"line_item", "sweep"}),
    "merchant_merge": ({"key", "same_as"}, set()),
    "tax_eligible": ({"key", "eligible"}, set()),
    "line_item_type": ({"line_item", "type"}, set()),
    "merchant_type": ({"key", "type"}, set()),
    "type_merge": ({"type", "same_as"}, set()),
    "event": ({"event_id", "name", "date"}, {"ends", "note", "remove", "was"}),
    "person": ({"person_id", "name", "role"}, {"birth_date", "line_items", "email", "note", "remove", "was"}),
    "recipient_merge": ({"key", "same_as"}, set()),
    "looks_right": ({"check", "looks_right"}, set()),
    "security": ({"symbol", "asset_class"}, {"proxy", "was"}),
    "estimate": ({"year", "key", "value"}, {"person", "note", "was"}),
    "improvement": ({"property_id", "date", "description", "work"}, {"cost", "credit", "receipt", "note", "project"}),
    "project_document": ({"property_id", "project", "date", "document", "link"}, {"vendor", "amount", "note"}),
    "home_test": ({"property_id", "test", "date", "result"}, {"location", "unit", "by", "link", "note", "remove"}),
    "medical_line": ({"txn_id", "status"}, {"service_date", "person", "insurance", "reimbursed_on", "note"}),
    "medical_document": ({"txn_id", "document", "link"}, {"date", "note"}),
}
# the kinds that are one record of a ledger table, each a record of its own (rowkinds.py)
KINDS.update({name: (set(k.required), set(k.optional)) for name, k in rowkinds.KINDS.items()})
IMPROVEMENT_KINDS = ("capital", "repair", "energy_credit", "removed")
DOCUMENT_KINDS = ("quote", "contract", "invoice", "receipt", "permit", "other", "removed")
PROJECT_NAME = 80  # a project's name, at most
MERCHANT_KINDS = (
    "payee",
    "subscription",
    "recurring_merge",
    "recurring_name",
    "recurring_line",
    "recipient",
    "recipient_merge",
    "owner",
    "merchant",
    "merchant_merge",
    "tax_eligible",
    "merchant_type",
)
LINE_FIELDS = ("line_item", "split", "note", "one_off", "void", "owner", "event", "tax_eligible", "type")
EVENT_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,59}$")
EVENT_NAME = 80  # an event's name, at most
PERSON_ID = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
PERSON_NAME = 60  # a person's name, at most
JURISDICTIONS = ("federal", "wi")
FUTURE_SLACK = timedelta(days=1)  # clocks disagree a little; a change set from further ahead is refused
REPLACES = {"budget_line", "payee_rule", "line_item", "alias", "parameter", "security", "estimate"}  # carry `was`
# a record two people can change: checked like the above when its edit carries `was` (null for a new record). One
# saved by views from before they sent it carries none, and is applied as it always was.
RECORDS = {"event", "person"}
# every field such an edit can change: `was` gives them all, so a change made since to any of them is seen
WAS_FIELDS = {
    "budget_line": ("effective", "line_item", "account", "priority", "rule", "amount", "per", "note"),
    "payee_rule": ("line_item", "precedence", "effective", "ask"),
    "line_item": ("group", "priority", "counts_as", "offered", "retired"),
    "alias": ("line_item", "note"),
    "security": ("name", "asset_class", "expense_ratio", "quote", "wash_group", "proxy"),
    "parameter": ("value",),
    "estimate": ("value",),
    "event": ("name", "date", "ends"),
    "person": ("name", "role", "birth_date", "line_items", "email"),
}

# fields an edit kind gained after pages were already saving edits of it: a `was` may leave one out, and then
# says nothing of it (it is not held against the ledger, and the row keeps the ledger's value: rowkinds.later)
LATER_FIELDS = {
    "line_item": ("counts_as", "offered", "retired"),
    "security": ("proxy",),
    "person": ("email",),
    "event": ("ends",),
    "account": rowkinds.ACCOUNT_FACTS,
}

REPLACES |= {name for name, k in rowkinds.KINDS.items() if k.was}
WAS_FIELDS.update({name: k.was for name, k in rowkinds.KINDS.items() if k.was})
BUDGET = schema.table(schema.LEDGER, "budget_rules")
RULES = schema.table(schema.LEDGER, "payee_rules")
AMOUNT_RULES = (
    "fixed",
    "billed",
    "sinking_fund",
    "scheduled",
)  # rules that need an amount (the others fall back to one)


def sniff(text: str) -> bool:
    head = text.lstrip("﻿").lstrip()[:200]
    return head.startswith("{") and re.search(r'"format"\s*:\s*"' + FORMAT + '"', head) is not None


def _unique_keys(pairs):
    seen = {}
    for k, v in pairs:
        if k in seen:
            raise ValueError(f"field {k!r} given twice")
        seen[k] = v
    return seen


def _date(text):
    try:
        return date.fromisoformat(text).isoformat() == text
    except ValueError:
        return False


def _number(text):
    try:
        float(text.replace(",", ""))
        return True
    except ValueError:
        return False


def _instant(text):
    """created_at as UTC to the millisecond ("2026-11-04T19:41:00.123+00:00"), or None. Milliseconds keep two
    saves in one second in order, as the rows they become are superseded by recorded time."""
    try:
        when = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if when.tzinfo is None:
        return None
    return when.astimezone(timezone.utc).isoformat(timespec="milliseconds")


def _label(n, edit):
    kind = edit.get("kind", "?") if isinstance(edit, dict) else "?"
    name = ""
    if isinstance(edit, dict):
        name = next(
            (
                str(edit[f])
                for f in (
                    "line",
                    "pattern",
                    "alias",
                    "key",
                    "txn_id",
                    "stub_id",
                    "txn_a",
                    "item_id",
                    "event_id",
                    "person_id",
                    "line_item",
                )
                if isinstance(edit.get(f), str)
            ),
            "",
        )
    said = "Transaction" if kind == "line" else kind  # an answer on one Transaction is the kind `line` in the file
    return f"edit {n} ({said}{' ' + name if name else ''})"


def _shape(edit):
    """What is wrong with one edit's shape and values, judged alone ([] when nothing)."""
    if not isinstance(edit, dict):
        return ["not an object"]
    kind = edit.get("kind")
    if kind not in KINDS:
        return [f"unknown kind {kind!r}"]
    required, optional = KINDS[kind]
    fields = set(edit) - {"kind"}
    problems = [f"missing {f}" for f in sorted(required - fields)]
    problems += [f"unknown field {f}" for f in sorted(fields - required - optional)]
    for f in sorted(fields & (required | optional)):
        value = edit[f]
        if f == "was":
            if value is not None and not (isinstance(value, dict) and all(isinstance(v, str) for v in value.values())):
                problems.append("was must be null or an object of strings")
            continue
        if not isinstance(value, str):
            problems.append(f"{f} must be a string")
        elif len(value) > MAX_TEXT:
            problems.append(f"{f} is longer than {MAX_TEXT} characters")
        elif value != value.strip():
            problems.append(f"{f} has spaces at its ends")
    if problems:
        return problems
    return problems + _values(kind, edit)


def _pattern(text, what):
    if not text:
        return [f"{what} is empty"]
    if len(text) > MAX_PATTERN:
        return [f"{what} is longer than {MAX_PATTERN} characters"]
    try:
        re.compile(text)
    except re.error as e:
        return [f"{what} {text!r}: {e}"]
    return []


def _merge_key(text):
    """A merchant key as review names it."""
    return categorize.payee_key(text) or text.strip().upper()


def _values(kind, e):
    """Per-kind checks of values that need no ledger."""
    if kind in rowkinds.KINDS:
        return rowkinds.KINDS[kind].values(e)
    out = []
    if kind in MERCHANT_KINDS and not e["key"]:
        out.append("key is empty")
    if kind == "recipient" and e["deductible"] not in ("yes", "no"):
        out.append(f"deductible {e['deductible']!r} is not yes or no")
    if kind == "security":
        if not SYMBOL_RE.match(e["symbol"]):
            out.append(f"symbol {e['symbol']!r} is not a ticker")
        if not allocation.blend(e["asset_class"]) or not CLASS_RE.match(e["asset_class"].strip()):
            out.append(f"asset_class {e['asset_class']!r} is not a code or a blend of codes (SDT 60, BT 40)")
        if why := valuekinds.problem("ticker", e.get("proxy", "")):
            out.append(f"proxy {e['proxy']!r} {why}")
    if kind == "estimate":
        if not YEAR_RE.match(e["year"]):
            out.append(f"year {e['year']!r} is not a year")
        if not NAME_RE.match(e["key"]):
            out.append(f"key {e['key']!r} is not a return_facts key")
        if not _number(e["value"]):
            out.append(f"value {e['value']!r} is not a number")
    if kind == "looks_right":
        if not e["check"].strip():
            out.append("check is empty")
        if e["looks_right"] not in ("yes", "no"):
            out.append(f"looks_right {e['looks_right']!r} is not yes or no")
    if kind == "subscription" and e["subscription"] not in ("yes", "no"):
        out.append("subscription must be yes or no")
    if kind in ("line_item_type", "merchant_type", "type_merge"):
        named = [e["type"]] + ([e["same_as"]] if kind == "type_merge" else [])
        for name in named:
            if name and not NAME_RE.match(name):
                out.append(f"type {name!r}: use lower case letters, digits and _")
        if kind == "type_merge" and (not e["type"] or e["type"] == e["same_as"]):
            out.append("a type is counted as another type, or as none")
        if kind == "line_item_type" and not NAME_RE.match(e["line_item"]):
            out.append(f"Line Item {e['line_item']!r}: use lower case letters, digits and _")
    if kind == "tax_eligible" and e["eligible"] not in ("", *taxuse.ANSWERS):
        out.append("eligible must be yes, no or blank")
    if kind == "merchant":
        line_item, sweep = e.get("line_item", ""), e.get("sweep", "")
        if e["answer"] not in merchants.ANSWERS:
            out.append(f"answer {e['answer']!r} is not every, ask or none")
        elif e["answer"] == merchants.EVERY and not line_item:
            out.append("an answer for every Transaction needs a Line Item")
        elif e["answer"] == "none" and line_item:
            out.append("no standing answer has no Line Item")
        if sweep not in ("", "TRUE") or (sweep and e["answer"] != merchants.EVERY):
            out.append("sweep is TRUE with an answer for every Transaction, or left out")
    if kind in ("recurring_merge", "recipient_merge", "merchant_merge") and _merge_key(e["same_as"]) == _merge_key(
        e["key"]
    ):
        out.append("same_as must be another key")
    if kind == "recurring_name" and (len(e["name"]) > 60 or any(ord(c) < 32 for c in e["name"])):
        out.append("name must be at most 60 characters on one line")
    if kind == "budget_line_name":
        name = e["name"].strip()
        if not name or len(name) > 60 or any(ord(c) < 32 for c in name):
            out.append("name must be 1 to 60 characters on one line")
        elif name == e["line"].strip():
            out.append("name must be a new one")
    if kind == "line":
        if e["field"] not in LINE_FIELDS:
            out.append(f"field must be one of {', '.join(LINE_FIELDS)}")
        elif e["field"] in ("one_off", "void") and e["value"] not in BOOL:
            out.append(f"{e['field']} must be TRUE or FALSE")
        elif e["field"] == "split" and e["value"]:
            try:
                categorize.parse_split(e["value"])
            except ValueError as err:
                out.append(f"split: {err}")
        elif e["field"] == "tax_eligible" and e["value"] not in ("", *taxuse.ANSWERS):
            out.append("tax_eligible must be yes, no or blank")
        elif e["field"] == "event" and e["value"] and not EVENT_ID.match(e["value"]):
            out.append(f"event {e['value']!r} is not an event's id")
    if kind == "event":
        name = e["name"].strip()
        if not EVENT_ID.match(e["event_id"]):
            out.append(f"event_id {e['event_id']!r} must be lower case letters, digits, - and _")
        if not name or len(name) > EVENT_NAME or any(ord(c) < 32 for c in name):
            out.append(f"name must be 1 to {EVENT_NAME} characters on one line")
        if not _date(e["date"]):
            out.append(f"date {e['date']!r} is not a date (YYYY-MM-DD)")
        ends = e.get("ends", "")
        if ends and not _date(ends):
            out.append(f"ends {ends!r} is not a date (YYYY-MM-DD)")
        elif ends and _date(e["date"]) and ends < e["date"]:
            out.append(f"ends {ends} is before the day it starts, {e['date']}")
        if e.get("remove", "") not in ("", "TRUE"):
            out.append("remove must be TRUE or left out")
    if kind == "person":
        name = e["name"].strip()
        if not PERSON_ID.match(e["person_id"]):
            out.append(f"person_id {e['person_id']!r} must be lower case letters, digits and _, a letter first")
        if not name or len(name) > PERSON_NAME or any(ord(c) < 32 for c in name):
            out.append(f"name must be 1 to {PERSON_NAME} characters on one line")
        if e["role"] not in people.ROLES:
            out.append(f"role {e['role']!r} is not adult or child")
        born = e.get("birth_date", "")
        if born and not _date(born):
            out.append(f"birth_date {born!r} is not a date (YYYY-MM-DD)")
        elif not born and e["role"] == people.CHILD and e.get("remove", "") != "TRUE":
            out.append("a child needs a birth_date")
        if why := valuekinds.problem("email", e.get("email", "")):
            out.append(f"email {e['email']!r} {why}")
        if e.get("remove", "") not in ("", "TRUE"):
            out.append("remove must be TRUE or left out")
    if kind == "budget_line":
        if not e["line"]:
            out.append("line is empty")
        if not _date(e["effective"]):
            out.append(f"effective {e['effective']!r} is not a date (YYYY-MM-DD)")
        for f in ("rule", "priority", "per"):
            allowed = BUDGET.enums[f]
            if e.get(f, "") and e[f] not in allowed:
                out.append(f"{f} {e[f]!r} is not one of {', '.join(allowed)}")
        if e["rule"] != "end" and not e.get("line_item", ""):
            out.append("a budget line needs a Line Item")
        amount = e.get("amount", "")
        if amount and not _number(amount):
            out.append(f"amount {amount!r} is not a number")
        if e["rule"] in AMOUNT_RULES and not amount:
            out.append(f"a {e['rule']} line needs an amount")
    if kind == "payee_rule":
        out += _pattern(e["pattern"], "pattern")
        if not _date(e["effective"]):
            out.append(f"effective {e['effective']!r} is not a date (YYYY-MM-DD)")
        if e.get("precedence", "") and not _number(e["precedence"]):
            out.append(f"precedence {e['precedence']!r} is not a number")
        if e.get("ask", "") not in BOOL + ("",):
            out.append("ask must be TRUE, FALSE or empty")
    if kind == "line_item":
        if not NAME_RE.match(e["line_item"]):
            out.append(f"Line Item {e['line_item']!r}: use lower case letters, digits and _")
        if e.get("priority", "") not in schema.table(schema.LEDGER, "line_items").enums["priority"] + ("",):
            out.append(f"priority {e['priority']!r} is not high, medium or low")
        unknown = [t for t in facts.names(e.get("counts_as", "")) if t not in facts.COUNTS]
        if unknown:
            out.append(f"counts_as {unknown[0]!r} is not one of {', '.join(facts.COUNTS)}")
        if e.get("offered", "") not in ("", "yes", "no"):
            out.append("offered must be yes, no or empty")
        if why := valuekinds.problem("day", e.get("retired", "")):
            out.append(f"retired {e['retired']!r} {why}")
    if kind == "alias" and not e["alias"]:
        out.append("alias is empty")
    if kind == "parameter":
        if not PARAMETER_RE.match(e["key"]):
            out.append(f"key {e['key']!r}: use lower case letters, digits, _ and one ':'")
        elif e["key"].startswith(PATTERN_PARAMETERS) and e["value"]:
            out += _pattern(e["value"], "value")
        elif e["key"].startswith("alert_recipient:") and e["value"] and not settings.ADDRESS.fullmatch(e["value"]):
            out.append(f"value {e['value']!r}: an alert recipient is one email address")
    if kind == "explanation":
        if e["jurisdiction"] not in JURISDICTIONS:
            out.append(f"jurisdiction must be one of {', '.join(JURISDICTIONS)}")
        if not e["note"]:
            out.append("an explanation needs a note")
    if kind == "item" and not e["item_id"]:
        out.append("item_id is empty")
    if kind == "improvement":
        if not _date(e["date"]):
            out.append(f"date {e['date']!r} is not a date (YYYY-MM-DD)")
        if not e["description"].strip() or len(e["description"]) > 120:
            out.append("description must be 1 to 120 characters")
        if e["work"] not in IMPROVEMENT_KINDS:
            out.append(f"work must be one of {', '.join(IMPROVEMENT_KINDS)}")
        elif e["work"] != "removed" and not _number(e.get("cost", "")):
            out.append(f"cost {e.get('cost', '')!r} is not a number")
        if e.get("credit", "") and not _number(e["credit"]):
            out.append(f"credit {e['credit']!r} is not a number")
        receipt = e.get("receipt", "").strip()
        if receipt.startswith("http") and not receipt.startswith("https://"):
            out.append("receipt link must be https")
        if len(e.get("project", "")) > PROJECT_NAME or "\n" in e.get("project", ""):
            out.append(f"project must be at most {PROJECT_NAME} characters on one line")
    if kind == "project_document":
        if not _date(e["date"]):
            out.append(f"date {e['date']!r} is not a date (YYYY-MM-DD)")
        if not e["project"].strip() or len(e["project"]) > PROJECT_NAME or "\n" in e["project"]:
            out.append(f"project must be 1 to {PROJECT_NAME} characters on one line")
        if e["document"] not in DOCUMENT_KINDS:
            out.append(f"document must be one of {', '.join(DOCUMENT_KINDS)}")
        if not re.fullmatch(r"https://\S{1,500}", e["link"].strip()):
            out.append("link must be an https link")
        if e.get("amount", "") and not _number(e["amount"]):
            out.append(f"amount {e['amount']!r} is not a number")
        if len(e.get("vendor", "")) > 120 or "\n" in e.get("vendor", ""):
            out.append("vendor must be at most 120 characters on one line")
    if kind == "home_test":
        test = e["test"].strip().lower()
        if not _date(e["date"]):
            out.append(f"date {e['date']!r} is not a date (YYYY-MM-DD)")
        if not hometests.TEST.fullmatch(test):
            out.append("test must be a name in lower case letters, digits and _ (radon, water_nitrate)")
        if e.get("remove", "") not in ("", "yes"):
            out.append("remove must be yes")
        found = test in hometests.KINDS and hometests.KINDS[test].found
        if e.get("remove", "") != "yes" and hometests.result_problem(e["result"], found):
            out.append("result " + hometests.result_problem(e["result"], found))
        link = e.get("link", "").strip()
        if link and not re.fullmatch(r"https://\S{1,500}", link):
            out.append("link must be an https link")
        for field, most in (("location", 60), ("unit", 20), ("by", 120)):
            if len(e.get(field, "")) > most or "\n" in e.get(field, ""):
                out.append(f"{field} must be at most {most} characters on one line")
    if kind == "medical_line":
        if e["status"] not in medical.STATUSES:
            out.append(f"status must be one of {', '.join(medical.STATUSES)}")
        for field in ("service_date", "reimbursed_on"):
            if e.get(field, "") and not _date(e[field]):
                out.append(f"{field} {e[field]!r} is not a date (YYYY-MM-DD)")
        if e["status"] == "hsa" and not e.get("reimbursed_on", ""):
            out.append("a Transaction paid back from the HSA needs reimbursed_on, the day of the withdrawal")
        if e.get("insurance", "") not in medical.INSURANCE:
            out.append("insurance must be billed or none")
        if len(e.get("person", "")) > 60 or "\n" in e.get("person", ""):
            out.append("person must be at most 60 characters on one line")
    if kind == "medical_document":
        if e["document"] not in medical.DOCUMENTS:
            out.append(f"document must be one of {', '.join(medical.DOCUMENTS)}")
        if not re.fullmatch(r"https://\S{1,500}", e["link"].strip()):
            out.append("link must be an https link")
        if e.get("date", "") and not _date(e["date"]):
            out.append(f"date {e['date']!r} is not a date (YYYY-MM-DD)")
    if kind == "job":
        if not _date(e["effective"]):
            out.append(f"effective {e['effective']!r} is not a date (YYYY-MM-DD)")
        if not NAME_RE.match(e["person"]):
            out.append(f"person {e['person']!r}: use the lower case name the pay stubs use")
        if not e["employer"]:
            out.append("employer is empty")
        if e.get("salary", "") and not _number(e["salary"]):
            out.append(f"salary {e['salary']!r} is not a number")
        fte = e.get("fte", "")
        if fte and (not _number(fte) or not 0 < float(fte) <= 1.5):
            out.append(f"fte {fte!r} is not a share of full time (0.6 for 60%)")
    if kind == "not_duplicate" and e["txn_a"] == e["txn_b"]:
        out.append("a Transaction is not a duplicate of itself")
    if kind in WAS_FIELDS and isinstance(e.get("was"), dict):
        missing = [f for f in WAS_FIELDS[kind] if f not in e["was"] and f not in LATER_FIELDS.get(kind, ())]
        extra = sorted(set(e["was"]) - set(WAS_FIELDS[kind]))
        if missing:
            out.append(f"was must give every field the edit replaces; missing {', '.join(missing)}")
        if extra:
            out.append(f"was has fields this edit does not replace: {', '.join(extra)}")
    return out


def _target(e):
    """The setting an edit replaces, so one change set cannot edit it twice: the same rule as editTarget in
    the views (web/src/edits.ts), which keeps one staged edit per target."""
    kind = e["kind"]
    if kind in rowkinds.KINDS:
        return rowkinds.KINDS[kind].target(e)
    if kind == "budget_line":  # a scheduled amount belongs to its line and date; any other rule, to the line
        return (
            ("budget_line", e["line"], "scheduled", e["effective"])
            if e["rule"] == "scheduled"
            else ("budget_line", e["line"])
        )
    if kind == "not_duplicate":  # a pair is the same pair either way round
        return ("not_duplicate",) + tuple(sorted((e["txn_a"], e["txn_b"])))
    if kind == "line":
        field = "line_item" if e["field"] == "split" else e["field"]  # a Line Item and a split replace each other
        return ("line", e["txn_id"], field)
    if kind in MERCHANT_KINDS:
        return (kind, _merge_key(e["key"]))
    if kind == "job":
        return ("job", e["person"], e["effective"], e["employer"])
    if kind == "estimate":
        return ("estimate", e["year"], e["key"], e.get("person", ""))
    if kind == "improvement":  # one piece of work: its home, date and description (house.improvements)
        return ("improvement", e["property_id"], e["date"], e["description"].strip().lower())
    if kind == "project_document":  # one paper: its home and its link (house.documents)
        return ("project_document", e["property_id"], e["link"].strip())
    if kind == "home_test":  # one reading: its home, test, day and place (hometests.in_force)
        place = " ".join(e.get("location", "").split()).lower()
        return ("home_test", e["property_id"], e["test"].strip().lower(), e["date"], place)
    if kind == "event":
        return ("event", e["event_id"])
    if kind == "person":
        return ("person", e["person_id"])
    if kind == "medical_line":
        return ("medical_line", e["txn_id"])
    if kind == "medical_document":  # one paper: its transaction and its link (medical.documents)
        return ("medical_document", e["txn_id"], e["link"].strip())
    key = {
        "payee_rule": "pattern",
        "line_item": "line_item",
        "alias": "alias",
        "parameter": "key",
        "explanation": "stub_id",
        "item": "item_id",
        "looks_right": "check",
        "security": "symbol",
        "budget_line_name": "line",
        "line_item_type": "line_item",
        "type_merge": "type",
    }[kind]
    extra = (e["jurisdiction"],) if kind == "explanation" else ()
    return (kind, e[key]) + extra


# What a page from before 0.82.0 called things, when a Line Item was a category: the kinds of edit, the name of
# the field, and the two values that carried the word. A change set saved by such a page (one left open, or a
# file saved before the release and read after it) is read as if it had used the names of now.
OLD_KINDS = {"category": "line_item", "category_type": "line_item_type", "category_word": "line_item_word"}
OLD_FIELDS = {"category": "line_item"}
OLD_PARAMETERS = {"hsa_spending_categories": "hsa_spending_line_items"}


def _as_now(edit):
    """An edit in the names of now, whichever names it was written in (OLD_KINDS, OLD_FIELDS)."""
    if not isinstance(edit, dict):
        return edit  # not an edit at all: _shape says so

    def fields(value):
        if isinstance(value, dict):
            return {OLD_FIELDS.get(k, k): fields(v) for k, v in value.items()}
        return value

    out = fields(edit)
    kind = out.get("kind")
    if isinstance(kind, str):
        out["kind"] = OLD_KINDS.get(kind, kind)
    if out.get("kind") == "line" and isinstance(out.get("field"), str):
        out["field"] = OLD_FIELDS.get(out["field"], out["field"])
    if out.get("kind") == "parameter" and isinstance(out.get("key"), str):
        out["key"] = OLD_PARAMETERS.get(out["key"], out["key"])
    return out


def parse(text: str) -> Result:
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise ParseError(f"{NAME}: the change set is over {MAX_BYTES} bytes")
    try:
        doc = json.loads(text.lstrip("﻿"), object_pairs_hook=_unique_keys)
    except ValueError as e:
        raise ParseError(f"{NAME}: not valid JSON: {e}") from e
    if not isinstance(doc, dict) or doc.get("format") != FORMAT:
        raise ParseError(f"{NAME}: not a change set (format must be {FORMAT!r})")
    problems = [f"unknown field {f}" for f in sorted(set(doc) - TOP)]
    problems += [f"missing {f}" for f in sorted(TOP - set(doc))]
    if doc.get("version") != VERSION:
        problems.append(f"version {doc.get('version')!r}: this engine reads version {VERSION}")
    at = _instant(doc["created_at"]) if isinstance(doc.get("created_at"), str) else None
    if at is None:
        problems.append("created_at must be a date and time with its zone (2026-01-31T12:00:00Z)")
    elif datetime.fromisoformat(at) > datetime.now(timezone.utc) + FUTURE_SLACK:
        # its rows are recorded at created_at, and the latest row wins: one from the future would outrank every
        # real edit of the same settings until then
        problems.append(f"created_at {doc['created_at']} is in the future: save it again from the views")
        at = None
    if not isinstance(doc.get("base_run", ""), str):
        problems.append("base_run must be a string")
    edits = doc.get("edits")
    if not isinstance(edits, list) or not edits:
        problems.append("edits must be a list with at least one edit")
        edits = []
    elif len(edits) > MAX_EDITS:
        problems.append(f"{len(edits)} edits, more than {MAX_EDITS}")
        edits = []
    edits = [_as_now(edit) for edit in edits]
    seen: dict[tuple, int] = {}
    for n, edit in enumerate(edits, start=1):
        wrong = _shape(edit)
        problems += [f"{_label(n, edit)}: {w}" for w in wrong]
        if wrong:
            continue
        target = _target(edit)
        if target in seen:
            problems.append(f"{_label(n, edit)}: edits the same thing as edit {seen[target]}")
        else:
            seen[target] = n
    _refuse(problems)
    assert at is not None  # _refuse raised otherwise

    tables, notes = _rows(edits, at)
    keys = {name: list(schema.table(schema.LEDGER, name).columns) for name in tables}  # an exact repeat adds nothing
    stamp = at[:23].replace(":", "")  # "2026-01-31T120000.123": the dot keeps the digits apart
    notes.insert(0, f"change set from {at}, {len(edits)} edits, based on run {doc.get('base_run') or '(none)'}")
    return Result(
        kind="changes",
        parser=NAME,
        label=f"changes_{stamp}",
        covers_from=at[:10],
        covers_to=at[:10],
        tables=tables,
        keys=keys,
        notes=notes,
        check=lambda read: check(edits, read),
    )


def _refuse(problems):
    if problems:
        more = len(problems) - MAX_ERRORS
        raise ParseError(
            f"{NAME}: refused, nothing written: "
            + "; ".join(problems[:MAX_ERRORS])
            + (f"; and {more} more" if more > 0 else "")
        )


def _describe(e):
    kind = e["kind"]
    if kind in rowkinds.KINDS:
        return rowkinds.KINDS[kind].describe(e)
    if kind == "payee":
        return f"payee {e['key']}: {e['line_item']}"
    if kind == "subscription":
        return f"subscription {e['key']}: {e['subscription']}"
    if kind == "recurring_merge":
        return f"recurring {e['key']}: " + (f"part of {e['same_as']}" if e["same_as"] else "on its own")
    if kind == "recurring_name":
        return f"recurring {e['key']}: " + (f"shown as {e['name']}" if e["name"].strip() else "shown by its key")
    if kind == "recipient":
        return f"recipient {e['key']}: " + ("deductible" if e["deductible"] == "yes" else "not deductible")
    if kind == "owner":
        return f"owner {e['key']}: " + (f"for {e['owner'].strip()}" if e["owner"].strip() else "asked again")
    if kind == "merchant":
        if e["answer"] == merchants.EVERY:
            over = ", its Transactions' own answers too" if e.get("sweep") == "TRUE" else ""
            return f"merchant {e['key']}: every Transaction {e['line_item']}{over}"
        return f"merchant {e['key']}: " + (
            "asked Transaction by Transaction" if e["answer"] == merchants.ASK else "no standing answer"
        )
    if kind == "line_item_type":
        return f"Line Item {e['line_item']}: " + (
            f"its Transactions are usually {e['type']}" if e["type"] else "no usual type"
        )
    if kind == "merchant_type":
        return f"merchant {e['key']}: " + (f"its Transactions are {e['type']}" if e["type"] else "no type of its own")
    if kind == "type_merge":
        return f"type {e['type']}: " + (f"counted as {e['same_as']}" if e["same_as"] else "on its own")
    if kind == "tax_eligible":
        said = {"yes": "tax eligible", "no": "not tax eligible"}.get(e["eligible"], "tax eligibility asked again")
        return f"merchant {e['key']}: {said}"
    if kind == "merchant_merge":
        return f"merchant {e['key']}: " + (f"the same as {e['same_as']}" if e["same_as"].strip() else "on its own")
    if kind == "event":
        return f"event {e['event_id']}: " + (
            "removed"
            if e.get("remove") == "TRUE"
            else f"{e['name'].strip()} "
            + (f"from {e['date']} to {e['ends']}" if e.get("ends", "") > e["date"] else f"on {e['date']}")
        )
    if kind == "person":
        if e.get("remove") == "TRUE":
            return f"person {e['person_id']}: removed"
        born = f", born {e['birth_date']}" if e.get("birth_date") else ""
        return f"person {e['person_id']}: {e['name'].strip()}, {e['role']}{born}"
    if kind == "recipient_merge":
        return f"recipient {e['key']}: " + (f"the same as {e['same_as']}" if e["same_as"].strip() else "on its own")
    if kind == "recurring_line":
        return f"recurring {e['key']}: " + (f"pays budget line {e['line']}" if e["line"].strip() else "pays no line")
    if kind == "budget_line_name":
        return f"budget line {e['line']}: renamed {e['name'].strip()}"
    if kind == "looks_right":
        return f"check {e['check']}: " + ("looks right" if e["looks_right"] == "yes" else "check again")
    if kind == "security":
        return f"security {e['symbol']}: asset class {e['asset_class'].strip()}"
    if kind == "estimate":
        who = f" for {e['person']}" if e.get("person") else ""
        return f"estimate {e['year']} {e['key']}{who}: {e['value']}"
    if kind == "line":
        return f"Transaction {e['txn_id']}: {e['field']} {e['value'] or '(cleared)'}"
    if kind == "budget_line":
        if e["rule"] == "end":
            return f"budget line {e['line']}: ends {e['effective']}"
        if e["rule"] == "scheduled":
            was = e.get("was")
            replacing = f", replacing {was.get('amount')}" if isinstance(was, dict) else ""
            return (
                f"budget line {e['line']}: {e.get('amount')} scheduled for {e['effective']} "
                f"({e.get('line_item')}){replacing}"
            )
        amount = f" {e.get('amount')} {e.get('per') or 'monthly'}" if e.get("amount") else ""
        return f"budget line {e['line']}: {e['rule']}{amount} for {e.get('line_item')} from {e['effective']}"
    if kind == "payee_rule":
        asks = e.get("ask") == "TRUE"
        what = (f"-> {e['line_item']}" if e["line_item"] else "") + (" (asks each Transaction)" if asks else "")
        what = what.strip() or "stopped"
        return f"payee rule {e['pattern']!r} {what} from {e['effective']}"
    if kind == "line_item":
        more = "".join(
            f", {word} {e[f]}"
            for f, word in (("counts_as", "counts as"), ("offered", "offered first"), ("retired", "retired"))
            if e.get(f, "")
        )
        return f"Line Item {e['line_item']}: Group {e.get('group', '') or '(none)'}, priority {e.get('priority', '') or '(none)'}{more}"
    if kind == "alias":
        return f"alias {e['alias']} counts as {e['line_item']}"
    if kind == "parameter":
        return f"parameter {e['key']} = {e['value']!r}"
    if kind == "explanation":
        return f"{e['jurisdiction']} withholding on stub {e['stub_id']} explained"
    if kind == "item":
        return f"item {e['item_id']}: {e['line_item']}"
    if kind == "improvement":
        what = "removed" if e["work"] == "removed" else f"{e['work']} {e.get('cost', '')}"
        return f"improvement {e['property_id']} {e['date']} {e['description'].strip()}: {what}"
    if kind == "project_document":
        what = "removed" if e["document"] == "removed" else f"{e['document']} {e.get('amount', '')}".strip()
        return f"project {e['property_id']} {' '.join(e['project'].split())}: {what} of {e['date']}"
    if kind == "home_test":
        where = f", {' '.join(e['location'].split())}" if e.get("location", "").strip() else ""
        what = "removed" if e.get("remove", "") == "yes" else e["result"].strip()
        return f"home test {e['property_id']} {e['test'].strip().lower()}{where} {e['date']}: {what}"
    if kind == "medical_line":
        on = f" on {e['reimbursed_on']}" if e.get("reimbursed_on", "") else ""
        return f"medical Transaction {e['txn_id']}: {e['status']}{on}"
    if kind == "medical_document":
        what = "a paper removed" if e["document"] == "removed" else f"{e['document']} attached"
        return f"medical Transaction {e['txn_id']}: {what}"
    if kind == "job":
        pay = f" at {e['salary']}" if e.get("salary") else ""
        fte = f", {e['fte']} FTE" if e.get("fte") else ""
        return f"job: {e['person']} at {e['employer']}{pay}{fte} from {e['effective']}"
    return f"{e['txn_a']} and {e['txn_b']} are not duplicates"


def _rows(edits, at):
    """The ledger rows the edits become, and one note per edit."""
    rows, notes = {}, []

    def add(table, row):
        rows.setdefault(table, []).append(row)

    for e in edits:
        kind = e["kind"]
        if kind in rowkinds.KINDS:
            for table, row in rowkinds.KINDS[kind].rows(e, at):
                add(table, row)
            notes.append(_describe(e))
            continue
        if kind == "payee":
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"payee:{categorize.payee_key(e['key']) or e['key'].upper()}",
                    "kind": categorize.DECISION_KIND,
                    "decided_at": at,
                    "decision": "approve",
                    "note": e["line_item"],
                },
            )
        elif kind == "subscription":
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"subscription:{categorize.payee_key(e['key']) or e['key'].upper()}",
                    "kind": "subscription",
                    "decided_at": at,
                    "decision": "approve" if e["subscription"] == "yes" else "reject",
                    "note": e.get("note", ""),
                },
            )
        elif kind == "recurring_merge":
            into = _merge_key(e["same_as"]) if e["same_as"].strip() else ""
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"subscription_merge:{_merge_key(e['key'])}",
                    "kind": "subscription_merge",
                    "decided_at": at,
                    "decision": "approve" if into else "reject",
                    "note": into,
                },
            )
        elif kind == "recipient_merge":
            into = _merge_key(e["same_as"]) if e["same_as"].strip() else ""
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"{giving.MERGE}:{_merge_key(e['key'])}",
                    "kind": giving.MERGE,
                    "decided_at": at,
                    "decision": "approve" if into else "reject",
                    "note": into,
                },
            )
        elif kind == "budget_line_name":
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"{decisions.LINE_NAME}:{e['line'].strip()}",
                    "kind": decisions.LINE_NAME,
                    "decided_at": at,
                    "decision": "approve",
                    "note": e["name"].strip(),
                },
            )
        elif kind == "recurring_name":
            name = e["name"].strip()
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"subscription_name:{_merge_key(e['key'])}",
                    "kind": "subscription_name",
                    "decided_at": at,
                    "decision": "approve" if name else "reject",
                    "note": name,
                },
            )
        elif kind == "recurring_line":
            line = e["line"].strip()
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"subscription_line:{_merge_key(e['key'])}",
                    "kind": "subscription_line",
                    "decided_at": at,
                    "decision": "approve" if line else "reject",
                    "note": line,
                },
            )
        elif kind == "recipient":
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"{giving.PREFIX}{_merge_key(e['key'])}",
                    "kind": giving.KIND,
                    "decided_at": at,
                    "decision": "approve" if e["deductible"] == "yes" else "reject",
                    "note": "",
                },
            )
        elif kind == "owner":
            add("proposal_decisions", owners.decision(_merge_key(e["key"]), e["owner"], at))
        elif kind == "merchant":
            line_item = e.get("line_item", "")
            said = [(categorize.ASK_KIND, categorize.ASK_KIND, e["answer"] == merchants.ASK, "")]
            if line_item or e["answer"] == "none":  # the one Line Item, or none: an asked merchant may keep its guess
                said.insert(0, ("payee", categorize.DECISION_KIND, bool(line_item), line_item))
            if e.get("sweep") == "TRUE":
                said.append((categorize.SWEEP_KIND, categorize.SWEEP_KIND, True, at))
            for prefix, decision_kind, yes, note in said:
                add(
                    "proposal_decisions",
                    {
                        "proposal_key": f"{prefix}:{_merge_key(e['key'])}",
                        "kind": decision_kind,
                        "decided_at": at,
                        "decision": "approve" if yes else "reject",
                        "note": note,
                    },
                )
        elif kind == "tax_eligible":
            add("proposal_decisions", taxuse.decision(_merge_key(e["key"]), e["eligible"], at))
        elif kind == "line_item_type":
            add("proposal_decisions", linetypes.decision(linetypes.LINE_ITEM_KIND, e["line_item"], e["type"], at))
        elif kind == "merchant_type":
            add("proposal_decisions", linetypes.decision(linetypes.MERCHANT_KIND, _merge_key(e["key"]), e["type"], at))
        elif kind == "type_merge":
            add("proposal_decisions", linetypes.decision(linetypes.MERGE_KIND, e["type"], e["same_as"], at))
        elif kind == "merchant_merge":
            into = _merge_key(e["same_as"]) if e["same_as"].strip() else ""
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"{categorize.MERGE_KIND}:{_merge_key(e['key'])}",
                    "kind": categorize.MERGE_KIND,
                    "decided_at": at,
                    "decision": "approve" if into else "reject",
                    "note": into,
                },
            )
        elif kind == "event":
            add(
                "events",
                {
                    "event_id": e["event_id"],
                    "name": " ".join(e["name"].split()),
                    "date": e["date"],
                    "note": e.get("note", "") or f"from the views {at[:10]}",
                    "removed": e.get("remove", ""),
                    "recorded_at": at,
                    "ends": rowkinds.later(e, "ends"),
                },
            )
        elif kind == "person":
            add(
                "people",
                {
                    "person_id": e["person_id"],
                    "name": " ".join(e["name"].split()),
                    "role": e["role"],
                    "birth_date": e.get("birth_date", ""),
                    "line_items": ", ".join(people.line_items(e.get("line_items", ""))),
                    "note": e.get("note", "") or f"from the views {at[:10]}",
                    "removed": e.get("remove", ""),
                    "recorded_at": at,
                    "email": rowkinds.later(e, "email"),
                },
            )
        elif kind == "looks_right":
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"{budget_checks.KIND}:{e['check'].strip()}",
                    "kind": budget_checks.KIND,
                    "decided_at": at,
                    "decision": "approve" if e["looks_right"] == "yes" else "reject",
                    "note": "",
                },
            )
        elif kind == "line":
            add(
                "txn_corrections",
                {
                    "txn_id": e["txn_id"],
                    "field": e["field"],
                    "value": e["value"],
                    "recorded_at": at,
                    "reason": SOURCE,
                    "source": "hand",
                },
            )
        elif kind == "budget_line":
            add("budget_rules", {c: e.get(c, "") for c in BUDGET.columns})
        elif kind == "payee_rule":
            add("payee_rules", {c: e.get(c, "") for c in RULES.columns})
        elif kind == "line_item":
            add(
                "line_items",
                {
                    "line_item": e["line_item"],
                    "group": e.get("group", ""),
                    "priority": e.get("priority", ""),
                    # what the edit does not say rides along from the row it replaces
                    **{
                        f: (", ".join(facts.names(v)) if f == "counts_as" and v != schema.CARRY else v)
                        for f in ("counts_as", "offered", "retired")
                        for v in [rowkinds.later(e, f)]
                    },
                },
            )
        elif kind == "alias":
            add("line_item_aliases", {"alias": e["alias"], "line_item": e["line_item"], "note": e.get("note", "")})
        elif kind == "parameter":
            add(
                "parameters",
                # the day it was saved goes with it, so a setting's history can say when each value came in
                {
                    "year": "",
                    "jurisdiction": "household",
                    "key": e["key"],
                    "value": e["value"],
                    "source": f"{SOURCE} {at[:10]}" if at else SOURCE,
                },
            )
        elif kind == "security":
            was = e.get("was") or {}  # the row it replaces, as the ledger has it (check compared them)
            add(
                "securities",
                {
                    "symbol": e["symbol"],
                    "name": was.get("name", ""),
                    "asset_class": e["asset_class"].strip(),
                    "expense_ratio": was.get("expense_ratio", ""),
                    "quote": was.get("quote", ""),
                    "wash_group": was.get("wash_group", ""),
                    "proxy": rowkinds.later(e, "proxy"),
                },
            )
        elif kind == "estimate":
            add(
                "return_facts",
                {
                    "year": e["year"],
                    "kind": "estimate",
                    "key": e["key"],
                    "person": e.get("person", ""),
                    "value": e["value"].replace(",", ""),
                    "source_doc": tax.FROM_VIEWS,  # the whole figure: it stands in for the estimates before it
                    "note": e.get("note", "") or f"set from the views {at[:10]}".strip(),
                    "doc_id": "",
                },
            )
        elif kind == "improvement":
            add(
                "improvements",
                {
                    "date": e["date"],
                    "property_id": e["property_id"],
                    "description": e["description"].strip(),
                    "kind": e["work"],
                    "cost": e.get("cost", "").replace(",", ""),
                    "credit": e.get("credit", "").replace(",", ""),
                    "receipt": e.get("receipt", "").strip(),
                    "note": e.get("note", "") or f"from the views {at[:10]}",
                    "doc_id": "",
                    "project": " ".join(e.get("project", "").split()),
                },
            )
        elif kind == "project_document":
            add(
                "project_documents",
                {
                    "date": e["date"],
                    "property_id": e["property_id"],
                    "project": " ".join(e["project"].split()),
                    "kind": e["document"],
                    "vendor": e.get("vendor", "").strip(),
                    "amount": e.get("amount", "").replace(",", ""),
                    "link": e["link"].strip(),
                    "note": e.get("note", "") or f"from the views {at[:10]}",
                    "recorded_at": at,
                },
            )
        elif kind == "home_test":
            add(
                "home_tests",
                {
                    "date": e["date"],
                    "property_id": e["property_id"],
                    "test": e["test"].strip().lower(),
                    "location": " ".join(e.get("location", "").split()),
                    "result": e["result"].strip().lower(),
                    "unit": e.get("unit", "").strip(),
                    "by": e.get("by", "").strip(),
                    "link": e.get("link", "").strip(),
                    "note": e.get("note", "") or f"from the views {at[:10]}",
                    "removed": e.get("remove", ""),
                    "recorded_at": at,
                },
            )
        elif kind == "medical_line":
            add(
                "medical_lines",
                {
                    "txn_id": e["txn_id"],
                    "status": e["status"],
                    "service_date": e.get("service_date", ""),
                    "person": e.get("person", "").strip(),
                    "insurance": e.get("insurance", ""),
                    "reimbursed_on": e.get("reimbursed_on", "") if e["status"] == "hsa" else "",
                    "note": e.get("note", "") or f"from the views {at[:10]}",
                    "recorded_at": at,
                },
            )
        elif kind == "medical_document":
            add(
                "medical_documents",
                {
                    "txn_id": e["txn_id"],
                    "kind": e["document"],
                    "link": e["link"].strip(),
                    "date": e.get("date", ""),
                    "note": e.get("note", "") or f"from the views {at[:10]}",
                    "recorded_at": at,
                },
            )
        elif kind == "item":
            add(
                "item_line_items",
                {"item_id": e["item_id"], "line_item": e["line_item"], "recorded_at": at, "source": SOURCE},
            )
        elif kind == "job":
            add(
                "comp_events",
                {
                    c: e.get(c, "").replace(",", "") if c == "salary" else e.get(c, "")
                    for c in schema.table(schema.LEDGER, "comp_events").columns
                },
            )
        elif kind == "explanation":
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"{e['jurisdiction']}:{e['stub_id']}",
                    "kind": "withholding",
                    "decided_at": at,
                    "decision": "approve",
                    "note": e["note"],
                },
            )
        else:
            a, b = sorted((e["txn_a"], e["txn_b"]))  # the order possible_duplicates names a pair in
            add(
                "proposal_decisions",
                {
                    "proposal_key": f"{a}|{b}",
                    "kind": "duplicate",
                    "decided_at": at,
                    "decision": "reject",
                    "note": SOURCE,
                },
            )
        notes.append(_describe(e))
    tables = {
        name: pd.DataFrame(r, columns=list(schema.table(schema.LEDGER, name).columns)).astype(str)
        for name, r in rows.items()
    }
    return tables, notes


# --- against the ledger -------------------------------------------------------------------------


def _norm(value):
    """A value as text to compare: the Sheet's 600 and the editor's "600.00" are the same amount."""
    text = "" if value is None else str(value).strip()
    if text == "nan":
        return ""
    if text and _number(text):
        return ("%.10f" % float(text.replace(",", ""))).rstrip("0").rstrip(".")
    return text


def _in_force(df, key_columns, values, order=None):
    """The row now in force for a setting (the last in the sheet, after ordering by `order`), or None."""
    if df is None or df.empty:
        return None
    hit = df
    for column, value in zip(key_columns, values):
        hit = hit[hit[column].astype(str).str.strip() == value]
    if order is not None:
        hit = hit.sort_values(order, kind="stable")
    return None if hit.empty else hit.iloc[-1].to_dict()


def _other_budget(e, edits, read):
    """The budget a Line Item would hold beside this edit's, or "": a Line Item has one budget, so an edit that
    gives it a second (a new one, or one moved to it) is refused. A budget that was already on the Line Item
    is still changed where the ledger holds several from before (each can be ended, or merged into another),
    and one this change set ends is no longer in the way."""
    if e["rule"] in ("end", "scheduled"):
        return ""
    line, line_item = e["line"].strip(), e["line_item"].strip()
    before = budget.in_force(decisions.renamed_lines(read("budget_rules"), read("proposal_decisions")))
    if before.get(line) == line_item:
        return ""
    after = dict(before)
    for x in edits:
        if x["kind"] == "budget_line" and x["rule"] != "scheduled":
            if x["rule"] == "end":
                after.pop(x["line"].strip(), None)
            else:
                after[x["line"].strip()] = x["line_item"].strip()
    others = sorted(name for name, item in after.items() if item == line_item and name != line)
    return others[0] if others else ""


def _current(e, read):
    """The row an edit that carries `was` replaces, or None when there is none."""
    kind = e["kind"]
    if kind in rowkinds.KINDS:
        return rowkinds.KINDS[kind].current(e, read)
    if kind == "budget_line":
        rules = decisions.renamed_lines(read("budget_rules"), read("proposal_decisions"))  # as compute reads them
        if rules.empty:
            return None
        is_scheduled = rules["rule"].astype(str).str.strip() == "scheduled"
        if e["rule"] == "scheduled":  # the amount on that date, which a new one replaces (budget.py)
            on_day = rules[is_scheduled].assign(day=rules["effective"].astype(str).str[:10])
            return _in_force(on_day, ["line", "day"], [e["line"], e["effective"][:10]])
        rules = rules[~is_scheduled].assign(month=rules["effective"].astype(str).str[:7])
        return _in_force(rules, ["line"], [e["line"]], order="month")
    if kind == "payee_rule":
        return _in_force(read("payee_rules"), ["pattern"], [e["pattern"]], order="effective")
    if kind == "line_item":
        return _in_force(read("line_items"), ["line_item"], [e["line_item"]])
    if kind == "alias":
        return _in_force(read("line_item_aliases"), ["alias"], [e["alias"]])
    if kind == "security":
        return _in_force(read("securities"), ["symbol"], [e["symbol"]])
    if kind in RECORDS:  # the record as it stands, None once it is removed
        rows = people.in_force(read("people")) if kind == "person" else owners.events_in_force(read("events"))
        id_ = "person_id" if kind == "person" else "event_id"
        hit = rows[rows[id_].astype(str) == e[id_]] if len(rows) else rows
        if hit.empty:
            return None
        row = hit.iloc[0]
        return {f: str(row[f])[:10] if f in ("date", "ends") else str(row[f]) for f in WAS_FIELDS[kind]}
    if kind == "estimate":  # the figure in force: its parts added up, as the projection reads it
        total = tax.estimate_total(read("return_facts"), e["year"], e["key"], e.get("person", ""))
        return None if total is None else {"value": str(total)}
    parameters = read("parameters")
    return _in_force(parameters, ["jurisdiction", "key"], ["household", e["key"]])


def _conflict(e, read):
    """Why the ledger no longer matches what the edit says it replaced, or ""."""
    was = e.get("was")
    current = _current(e, read)
    if was is None:
        if current is not None:
            return "is new in the change set, but the ledger already has it: reload the views and edit again"
        return ""
    if current is None:
        return "replaces a row the ledger does not have: reload the views and edit again"
    changed = [f for f, v in was.items() if f not in current or _norm(current[f]) != _norm(v)]
    if changed:
        now = ", ".join(f"{f} is {_norm(current.get(f, ''))!r}" for f in changed)
        return f"changed in the ledger since you edited it ({now}): reload the views and edit again"
    return ""


def _shared_names(edits, line_items, household, read):
    """A reason for each name this change set would make both a Line Item and a Group (owners.shared_names:
    a setting or a page that names one could not tell which is meant). A name the ledger already shares is
    not this file's doing: the run says it (stage_compute), and an edit that leaves it alone is not held up."""
    if not any(e["kind"] in ("line_item", "alias") for e in edits):
        return []
    groups = {}
    for r in line_items.to_dict("records") if len(line_items) else []:
        groups[str(r["line_item"]).strip()] = str(r.get("group", "") or "").strip()
    aliases = read("line_item_aliases")
    gone = set(aliases["alias"].astype(str).str.strip()) if len(aliases) else set()
    over = set(owners.ended(household))
    before = owners.shared_names(groups, gone | over)
    for e in edits:
        if e["kind"] == "alias":
            gone.add(e["alias"].strip())
        elif e["kind"] == "line_item":
            name = e["line_item"].strip()
            groups[name] = str(e["group"]).strip() if "group" in e else groups.get(name, "")
            if "retired" in e:
                (over.add if str(e["retired"]).strip() else over.discard)(name)
    return [
        f"{name} would be both a Line Item and a Group: give one of them another name"
        for name in owners.shared_names(groups, gone | over)
        if name not in before
    ]


def check(edits, read):
    """Hold each edit against the ledger as it stands (rows staged earlier in this run included).

    read(name) returns a ledger table. Raises ParseError listing every edit that does not fit.
    """
    line_items = compute.latest(read("line_items"), ["line_item"])
    known = set(line_items["line_item"].astype(str).str.strip()) if len(line_items) else set()
    known |= {e["line_item"] for e in edits if e["kind"] == "line_item"}  # added by this change set
    txns = read("transactions")
    amounts = dict(zip(txns["txn_id"].astype(str), txns["amount"])) if len(txns) else {}
    stubs = read("paystubs")
    stub_ids = set(stubs["stub_id"].astype(str)) if len(stubs) else set()
    bought = read("order_items")
    item_ids = set(bought["item_id"].astype(str)) if len(bought) else set()
    # what the household has said, the facts kept on records with it (the types, what a Line Item counts as)
    household = settings.household(facts.with_records(read("parameters"), read))
    may_own = owners.may_own(known, household)
    kinds = set(linetypes.names(household)[0])
    for e in edits:  # with the types this change set adds
        if e["kind"] == "type" and e.get("remove", "") != "yes":
            kinds.add(e["type"])
        elif e["kind"] == "parameter" and e["key"] in (linetypes.TYPES, owners.OWNED_TYPES):
            kinds |= set(owners.names(e["value"]))  # from a page of before the types were records
    happenings = set(owners.events_in_force(read("events"))["event_id"])
    happenings |= {e["event_id"] for e in edits if e["kind"] == "event" and e.get("remove") != "TRUE"}
    joined = dict(decisions.approved_notes(read("proposal_decisions"), categorize.MERGE_KIND, upper=True))
    for e in edits:  # as this change set leaves the merges
        if e["kind"] == "merchant_merge" and e["same_as"].strip():
            joined[_merge_key(e["key"])] = _merge_key(e["same_as"])
        elif e["kind"] == "merchant_merge":
            joined.pop(_merge_key(e["key"]), None)
    problems = []
    for n, e in enumerate(edits, start=1):
        kind, wrong = e["kind"], []
        line_item = e.get("line_item", "")
        if kind in rowkinds.KINDS:
            wrong += rowkinds.KINDS[kind].check(e, read, edits)
        if kind == "line":
            if e["txn_id"] not in amounts:
                wrong.append("no such Transaction")
            elif e["field"] == "owner" and e["value"] and e["value"].strip().lower() not in may_own:
                wrong.append(f"not a Line Item to give it to: {e['value']}")
            elif e["field"] == "type" and e["value"] and e["value"] not in kinds:
                wrong.append(f"not a type: {e['value']}")
            elif e["field"] == "event" and e["value"] and e["value"] not in happenings:
                wrong.append(f"no such event: {e['value']}")
            elif e["field"] == "line_item" and e["value"] and e["value"] not in known:
                wrong.append(f"not a Line Item: {e['value']}")
            elif e["field"] == "split" and e["value"]:
                try:
                    parts = categorize.parse_split(e["value"], amounts[e["txn_id"]], known)
                except ValueError as err:
                    wrong.append(f"split: {err}")
                else:  # a part written type@owner names a line item that can be given a line
                    given = {c.split("@")[1] for c, _ in parts if "@" in c}
                    wrong += [f"split: not a Line Item to give it to: {o}" for o in sorted(given - may_own)]
        elif kind == "person":
            if e.get("remove") != "TRUE":
                unknown = [i for i in people.line_items(e.get("line_items", "")) if i not in known]
                wrong += [f"not a Line Item: {i}" for i in unknown]
        elif kind == "security":
            # each code must be a node of the allocation targets in force, or the fund would count nowhere
            nodes = allocation.tree(read("allocation_targets"), datetime.now(timezone.utc).date().isoformat())
            known_classes = {n for n, _, _ in nodes} if nodes else set()
            unknown = sorted(set(allocation.blend(e["asset_class"])) - known_classes) if known_classes else []
            if unknown:
                wrong.append("not an asset class in the allocation targets: " + ", ".join(unknown))
        elif kind == "item":
            if e["item_id"] not in item_ids:
                wrong.append("no such item")
            elif line_item not in known:
                wrong.append(f"not a Line Item: {line_item}")
        elif kind == "improvement":
            homes = read("properties")
            if e["property_id"] not in (set(homes["property_id"].astype(str)) if len(homes) else set()):
                wrong.append(f"no home {e['property_id']}")
            receipt = e.get("receipt", "").strip()
            if receipt and not receipt.startswith("https://") and receipt not in amounts:
                wrong.append(f"receipt {receipt!r} is neither a Transaction nor an https link")
        elif kind in ("project_document", "home_test"):
            homes = read("properties")
            if e["property_id"] not in (set(homes["property_id"].astype(str)) if len(homes) else set()):
                wrong.append(f"no home {e['property_id']}")
        elif kind in ("medical_line", "medical_document"):
            if e["txn_id"] not in amounts:
                wrong.append("no such Transaction")
        elif kind == "job":
            jobs = read("comp_events")
            paid = set(stubs["person"].astype(str)) if len(stubs) else set()
            paid |= set(jobs["person"].astype(str)) if len(jobs) else set()
            if e["person"] not in paid:
                wrong.append(f"no pay stubs or jobs for {e['person']}")
        elif kind in ("line_item_type", "merchant_type") and e["type"] and e["type"] not in kinds:
            wrong.append(f"not a type: {e['type']}")
        elif kind == "line_item_type" and e["line_item"] not in known:
            wrong.append(f"not a Line Item: {e['line_item']}")
        elif kind == "type_merge" and e["same_as"] and e["same_as"] not in kinds:
            wrong.append(f"not a type: {e['same_as']}")
        elif kind == "merchant" and line_item and line_item not in known:
            wrong.append(f"not a Line Item: {line_item}")
        elif kind == "merchant_merge" and e["same_as"].strip():
            at, seen = _merge_key(e["same_as"]), set()
            while at in joined and at not in seen and at != _merge_key(e["key"]):
                seen.add(at)
                at = joined[at]
            if at == _merge_key(e["key"]):
                wrong.append(f"{e['same_as']} already counts under {e['key']}: that would be a circle")
        elif kind == "owner" and e["owner"].strip() and e["owner"].strip().lower() not in may_own:
            wrong.append(f"not a Line Item to give it to: {e['owner']}")
        elif kind in ("payee", "alias") and line_item not in known:
            wrong.append(f"not a Line Item: {line_item}")
        elif kind in ("budget_line", "payee_rule") and line_item and line_item not in known:
            wrong.append(f"not a Line Item: {line_item}")
        elif kind == "budget_line" and line_item and (other := _other_budget(e, edits, read)):
            wrong.append(f"{line_item} already has a budget ({other}): a Line Item has one, so change that one")
        elif kind == "explanation" and e["stub_id"] not in stub_ids:
            wrong.append("no such pay stub")
        elif kind == "not_duplicate":
            wrong += [f"no such Transaction {t}" for t in (e["txn_a"], e["txn_b"]) if t not in amounts]
        elif kind in ("recurring_line", "budget_line_name") and e["line"].strip():
            rules = decisions.renamed_lines(read("budget_rules"), read("proposal_decisions"))
            lines = set(rules["line"].astype(str).str.strip()) if len(rules) else set()
            lines |= {x["line"].strip() for x in edits if x["kind"] == "budget_line"}  # added by this change set
            if e["line"].strip() not in lines:
                wrong.append(f"no budget line {e['line'].strip()}")
            elif kind == "budget_line_name" and e["name"].strip() in lines:
                wrong.append(f"a budget line is already named {e['name'].strip()}: merge the two instead")
        if kind in REPLACES or (kind in RECORDS and "was" in e):
            why = _conflict(e, read)
            if why:
                wrong.append(why)
        problems += [f"{_label(n, e)}: {w}" for w in wrong]
    problems += _shared_names(edits, line_items, household, read)
    _refuse(problems)
