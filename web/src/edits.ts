/**
 * Editing in the views: what the editors show, and the change set Save writes. Pure functions, no Apps
 * Script calls, so the tests run them under Node (see shape.ts).
 *
 * The views never write the ledger. Edits are held in the browser; Save sends them here, and saveChanges
 * (code.ts) writes them as one change set file into the views' own folder inside the inbox, where ingest
 * reads it (parsers/changes.py). These checks mirror the engine's shape checks so a mistake is caught
 * at Save; the engine checks everything again, against the ledger, and refuses the whole file if
 * anything does not fit.
 */

type Row = Record<string, string>;

/** One edit, as parsers/changes.py reads it: a kind and its fields, `was` for edits that replace a setting. */
interface Edit {
  kind: string;
  was?: Row | null;
  [field: string]: string | Row | null | undefined;
}

interface EditorData {
  baseRun: string;
  budgetLines: Row[];
  scheduled: Row[]; // each scheduled amount in force, one per line and date
  payeeRules: Row[];
  line_items: Row[];
  aliases: Row[];
  parameters: Row[];
  parameterHistory: Row[]; // every value each household setting has had, in the ledger's order (n from 1)
  review: Row[];
  duplicates: Row[];
  withholding: Row[]; // stubs whose withholding is unexplained, federal and wi
  jobs: Row[]; // comp_events, newest first per person, each with what the paychecks under it say
  payCheck: Row[]; // runs of paychecks beside comp_events that disagree or have no row in force
  subscriptions: Row[]; // yours, then recurring charges not marked, then the ones you said are not
  alerts: Row[]; // every alert the weekly emails can send (nudges.py): key, section, name, dates, who gets it
  events: Row[]; // each event with what it cost (owners.py): event_id, name, date, ends, lines, total, by_type, by_line_item
  types: Row[]; // the types the household keeps (linetypes.py): type, asks, lines, total, Line Items, merchants
  people: Row[]; // the household's people (people.py): person_id, name, role, birth_date, line_items
  accounts: Row[]; // each account as the ledger has it (editor_accounts)
  loans: Row[]; // each loan's terms (editor_loans)
  loanEvents: Row[]; // extra principal, recasts and rate changes in force (editor_loan_events)
  allocation: Row[]; // the allocation targets in force, a row a node, each with the whole tree on one line
  // every record that stands (editor_records): records[kind][id] is the record's fields, key included; a loan's
  // parts are under loan_split, a step a record (loan_id, from_month, parts)
  records: Record<string, Record<string, Row>>;
  recordHistory: Row[]; // every value a record's field has had, where more than one (kind, id, field, n, value, recorded)
}

const CHANGE_FORMAT = "household_changes";
const CHANGE_VERSION = 1;
const MAX_CHANGE_EDITS = 1000;
const MAX_CHANGE_TEXT = 500;
const MAX_CHANGE_BYTES = 1024 * 1024;

// kind -> [required fields, optional fields], as in parsers/changes.py
const EDIT_KINDS: Record<string, [string[], string[]]> = {
  payee: [["key", "line_item"], []],
  line: [["txn_id", "field", "value"], []],
  budget_line: [
    ["line", "effective", "rule"],
    ["line_item", "account", "priority", "amount", "per", "note", "was"],
  ],
  payee_rule: [
    ["pattern", "line_item", "effective"],
    ["precedence", "ask", "was"],
  ],
  line_item: [["line_item"], ["group", "priority", "counts_as", "offered", "retired", "was"]],
  alias: [
    ["alias", "line_item"],
    ["note", "was"],
  ],
  parameter: [["key", "value"], ["was"]],
  explanation: [["jurisdiction", "stub_id", "note"], []],
  not_duplicate: [["txn_a", "txn_b"], []],
  item: [["item_id", "line_item"], []],
  job: [
    ["effective", "person", "employer"],
    ["salary", "band", "rating", "fte", "note"],
  ],
  subscription: [["key", "subscription"], ["note"]],
  recurring_merge: [["key", "same_as"], []],
  recurring_name: [["key", "name"], []],
  recurring_line: [["key", "line"], []],
  budget_line_name: [["line", "name"], []],
  recipient: [["key", "deductible"], []],
  owner: [["key", "owner"], []],
  merchant: [
    ["key", "answer"],
    ["line_item", "sweep"],
  ],
  merchant_merge: [["key", "same_as"], []],
  tax_eligible: [["key", "eligible"], []],
  line_item_type: [["line_item", "type"], []],
  merchant_type: [["key", "type"], []],
  type_merge: [["type", "same_as"], []],
  event: [
    ["event_id", "name", "date"],
    ["ends", "note", "remove", "was"],
  ],
  person: [
    ["person_id", "name", "role"],
    ["birth_date", "line_items", "email", "note", "remove", "was"],
  ],
  recipient_merge: [["key", "same_as"], []],
  looks_right: [["check", "looks_right"], []],
  security: [
    ["symbol", "asset_class"],
    ["proxy", "was"],
  ],
  estimate: [
    ["year", "key", "value"],
    ["person", "note", "was"],
  ],
  improvement: [
    ["property_id", "date", "description", "work"],
    ["cost", "credit", "receipt", "note", "project"],
  ],
  project_document: [
    ["property_id", "project", "date", "document", "link"],
    ["vendor", "amount", "note"],
  ],
  home_test: [
    ["property_id", "test", "date", "result"],
    ["location", "unit", "by", "link", "note", "remove"],
  ],
  medical_line: [
    ["txn_id", "status"],
    ["service_date", "person", "insurance", "reimbursed_on", "note"],
  ],
  medical_document: [
    ["txn_id", "document", "link"],
    ["date", "note"],
  ],
  // one record of a ledger table each (parsers/rowkinds.py)
  account: [
    ["account_id", "type"],
    ["institution", "owner", "tax_treatment", "opened", "closed", "last4", "shown_as", "transfer_payee", "legacy_ids", "was"],
  ],
  // what a loan's payment splits into from a month on (the opening step has no month); no parts takes a step back
  loan_split: [["loan_id", "from_month", "parts"], []],
  loan: [
    ["loan_id", "originated", "principal", "rate", "term_months"],
    ["lender", "escrow", "was"],
  ],
  loan_event: [["loan_id", "date", "event", "amount"], []],
  tax_bill: [
    ["property_id", "tax_year", "amount_due"],
    ["assessed", "mill_rate", "total_taxes", "credits", "specials"],
  ],
  home_value: [
    ["property_id", "as_of", "value"],
    ["source", "note"],
  ],
  allocation: [["weights"], ["was"]],
  grant: [
    ["grant_id"],
    ["award_date", "symbol", "award_type", "shares", "first_vest", "vests", "every_months", "grant_price", "expires", "remove"],
  ],
};

// every field an edit that replaces a setting can change: its `was` gives them all (WAS_FIELDS in changes.py)
const WAS_FIELDS: Record<string, string[]> = {
  budget_line: ["effective", "line_item", "account", "priority", "rule", "amount", "per", "note"],
  payee_rule: ["line_item", "precedence", "effective", "ask"],
  line_item: ["group", "priority", "counts_as", "offered", "retired"],
  alias: ["line_item", "note"],
  parameter: ["value"],
  security: ["name", "asset_class", "expense_ratio", "quote", "wash_group", "proxy"],
  estimate: ["value"],
  // a record two people can change: its `was` is the record as the page read it, null for a new one
  event: ["name", "date", "ends"],
  person: ["name", "role", "birth_date", "line_items", "email"],
  account: [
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
  ],
  loan: ["lender", "originated", "principal", "rate", "term_months", "escrow"],
  allocation: ["weights"],
};

// what the records of rowkinds.py may hold (the same lists as the ledger's schema and that module)
const ACCOUNT_TYPES = [
  "checking",
  "savings",
  "credit_card",
  "brokerage",
  "retirement",
  "workplace_plan",
  "ira",
  "hsa",
  "education",
  "savings_bonds",
  "loan",
  "other",
];
const TAX_TREATMENTS = ["taxable", "pre_tax", "roth", "hsa", "education", "none"];
const LOAN_EVENTS = ["prepayment", "recast", "rate_change"];
const VALUE_SOURCES = ["appraisal", "hand"];
const VEST_EVERY = ["1", "3", "6", "12"];
const GRANT_FIELDS = ["award_date", "symbol", "award_type", "shares", "first_vest", "vests", "every_months"];
const RECORD_ID = /^[a-z][a-z0-9_]{0,59}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real day written YYYY-MM-DD. */
function isDay(text: string): boolean {
  if (!ISO_DAY.test(text)) return false;
  const d = new Date(text + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

/** An amount of zero or more, as ingest reads one (commas allowed), or null. */
function amountOf(text: string): number | null {
  const t = String(text).replace(/,/g, "").trim();
  if (t === "" || !/^-?\d*\.?\d+$/.test(t)) return null;
  return Number(t);
}

/** The allocation tree an edit carries on one line ("stocks=80; us<stocks=100; bonds=20"), or why it is not one. */
function allocationProblem(text: string): string {
  const nodes: { node: string; parent: string; weight: number }[] = [];
  const parts = String(text)
    .split(";")
    .map((p) => p.replace(/ /g, ""))
    .filter(Boolean);
  for (const part of parts) {
    const m = /^([A-Za-z_]{1,40})(?:<([A-Za-z_]{1,40}))?=([0-9]+(?:\.[0-9]+)?)$/.exec(part);
    if (!m) return `${JSON.stringify(part)} is not node=weight or node<parent=weight`;
    nodes.push({ node: m[1], parent: m[2] || "", weight: Number(m[3]) });
  }
  if (!nodes.length) return "no nodes";
  const names = nodes.map((n) => n.node);
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  if (twice.length) return "named twice: " + Array.from(new Set(twice)).sort().join(", ");
  const orphans = nodes.filter((n) => n.parent && names.indexOf(n.parent) < 0).map((n) => n.parent);
  if (orphans.length) return "under a node that is not there: " + Array.from(new Set(orphans)).sort().join(", ");
  for (const parent of Array.from(new Set(nodes.map((n) => n.parent))).sort()) {
    const total = nodes.filter((n) => n.parent === parent).reduce((s, n) => s + n.weight, 0);
    if (Math.abs(total - 100) > 0.01)
      return `the weights under ${parent || "the top"} add up to ${Number(total.toFixed(4))}, not 100`;
  }
  return "";
}

// What a value may be (valuekinds.py): each kind says why a value can't be used, or "". A blank value clears, and
// is always usable (valueProblem).
const VALUE_KINDS: Record<string, (v: string) => string> = {
  text: (v) => (v.length <= 200 && v.indexOf("\n") < 0 ? "" : "is longer than 200 characters"),
  day: (v) => (isDay(v) ? "" : "is not a date (YYYY-MM-DD)"),
  month: (v) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? "" : "is not a month (YYYY-MM)"),
  share: (v) => (/^(0(\.\d+)?|1(\.0+)?|\d{1,2}(\.\d+)?%|100%)$/.test(v) ? "" : "is not a share (0.5, or 50%)"),
  amount: (v) => (amountOf(v) != null && (amountOf(v) as number) >= 0 ? "" : "is not an amount"),
  number: (v) => (amountOf(v) != null ? "" : "is not a number"),
  year: (v) => (/^(19|20)\d{2}$/.test(v) ? "" : "is not a year"),
  whole: (v) => (/^\d+$/.test(v) && Number(v) > 0 && Number(v) <= 600 ? "" : "is not a whole number (1 to 600)"),
  true_false: (v) => (v.toUpperCase() === "TRUE" || v.toUpperCase() === "FALSE" ? "" : "is not TRUE or FALSE"),
  yes_no: (v) => (v.toLowerCase() === "yes" || v.toLowerCase() === "no" ? "" : "is not yes or no"),
  name: (v) => (/^[a-z][a-z0-9_]*$/.test(v) ? "" : "is not a name (lower case letters, digits and _)"),
  names: (v) =>
    v.split(",").every((n) => /^[a-z][a-z0-9_]*$/.test(n.trim()))
      ? ""
      : "is not names separated by commas (lower case, digits, _)",
  id: (v) => (RECORD_ID.test(v) ? "" : "is not an id (lower case letters, digits and _)"),
  email: (v) => (EMAIL_ADDRESS.test(v) ? "" : "is not one email address"),
  ticker: (v) => (/^[A-Z0-9.:^-]{1,20}$/.test(v) ? "" : "is not a ticker (VFIAX, NYSEARCA:BND)"),
  pattern: (v) => {
    try {
      new RegExp(v);
      return "";
    } catch (e) {
      return "is not a pattern";
    }
  },
  link: (v) => (v.indexOf("https://") === 0 ? "" : "is not an https link"),
};

/** Why a value can't be used as a kind, or "". */
function valueProblem(kind: string, value: string): string {
  const v = String(value ?? "").trim();
  return v && VALUE_KINDS[kind] ? VALUE_KINDS[kind](v) : "";
}

// A fact about a thing is kept on that thing's record (records.py): each record is a key, its fields and what
// kind of value each holds. An edit of one gives the whole record as it should stand, and in `was` every field
// as the page read it (null for a new record).
interface RecordKind {
  table: string;
  key: Record<string, string>;
  fields: Record<string, string>;
  words: string;
}
const RECORD_KINDS: Record<string, RecordKind> = {
  job_terms: {
    table: "jobs",
    key: { person: "name", employer: "text" },
    fields: {
      ended: "day",
      match_rate: "share",
      match_up_to: "share",
      match_true_up: "yes_no",
      max_deferral: "share",
      bonus_target: "share",
      next_bonus: "amount",
      next_bonus_date: "day",
      next_bonus_deferral: "share",
      after_tax_to_roth: "yes_no",
      note: "text",
    },
    words: "job",
  },
  election: {
    table: "supplemental_elections",
    key: { person: "name", employer: "text", effective: "day" },
    fields: { rate: "share" },
    words: "supplemental withholding election",
  },
  grant_about: {
    table: "grants",
    key: { grant_id: "text" },
    fields: { person: "name", employer: "text", name: "text", grant_price: "amount", note: "text" },
    words: "grant",
  },
  type: { table: "types", key: { type: "name" }, fields: { asks: "yes_no" }, words: "type" },
  line_item_word: {
    table: "line_item_words",
    key: { source: "name", word: "name" },
    fields: { line_item: "name" },
    words: "word for a Line Item",
  },
  home_test_kind: {
    table: "home_test_kinds",
    key: { test: "name" },
    fields: { name: "text", level: "number", every: "whole" },
    words: "kind of home test",
  },
  tax_paid: {
    table: "property_tax_payments",
    key: { property_id: "id", tax_year: "year" },
    fields: { paid: "day" },
    words: "property tax payment",
  },
};
const WORD_SOURCES = ["bank", "store"];
// what a Line Item can count as (facts.COUNTS)
const LINE_ITEM_COUNTS = [
  "dcfsa",
  "lpfsa",
  "medical",
  "out_of_pocket",
  "care",
  "mortgage_interest",
  "property_tax",
  "interest",
  "tuition",
];
Object.keys(RECORD_KINDS).forEach((kind) => {
  const r = RECORD_KINDS[kind];
  EDIT_KINDS[kind] = [Object.keys(r.key), Object.keys(r.fields).concat(["remove", "was"])];
  WAS_FIELDS[kind] = Object.keys(r.fields);
});

/** A record's id: its key's parts joined by |, as editor_records gives it. */
function recordId(kind: string, edit: Edit | Row): string {
  return Object.keys(RECORD_KINDS[kind].key)
    .map((k) => String((edit as Row)[k] ?? ""))
    .join("|");
}

/** [(line_item, part)] from "a=interest, b=50" (mortgage.pieces), or null when a piece doesn't read. */
function splitPieces(text: string): [string, string | number][] | null {
  const out: [string, string | number][] = [];
  for (const piece of text.split(",")) {
    if (!piece.trim()) continue;
    const at = piece.indexOf("=");
    if (at < 0) return null;
    const line_item = piece.slice(0, at).trim();
    const part = piece.slice(at + 1).trim();
    if (!/^[a-z][a-z0-9_]*$/.test(line_item)) return null;
    if (part === "interest" || part === "principal") out.push([line_item, part]);
    else {
      const amount = Number(part.replace(/,/g, ""));
      if (part === "" || isNaN(amount) || amount < 0) return null;
      out.push([line_item, Math.round(amount * 100) / 100]);
    }
  }
  return out;
}

/** What is wrong with the values of an edit that is one record of a ledger table (rowkinds.py's checks). */
function recordProblems(edit: Edit): string[] {
  const out: string[] = [];
  const f = (name: string) => String(edit[name] ?? "");
  const days = (names: string[], blank: boolean) =>
    names.forEach((n) => {
      if (!(isDay(f(n)) || (blank && !f(n)))) out.push(`${n} is not a date (YYYY-MM-DD)`);
    });
  const amounts = (names: string[], blank: boolean) =>
    names.forEach((n) => {
      const v = amountOf(f(n));
      if ((!f(n) && !blank) || (f(n) && (v == null || v < 0))) out.push(`${n} is not an amount`);
    });
  if (edit.kind === "account") {
    if (!RECORD_ID.test(f("account_id"))) out.push("account_id must be lower case letters, digits and _, a letter first");
    if (ACCOUNT_TYPES.indexOf(f("type")) < 0) out.push(`type must be one of ${ACCOUNT_TYPES.join(", ")}`);
    if (f("tax_treatment") && TAX_TREATMENTS.indexOf(f("tax_treatment")) < 0)
      out.push(`tax_treatment must be one of ${TAX_TREATMENTS.join(", ")}`);
    if (f("last4") && !/^[0-9]{4}$/.test(f("last4"))) out.push("last4 must be four digits");
    days(["opened", "closed"], true);
    if (f("shown_as") && !RECORD_ID.test(f("shown_as")))
      out.push("shown_as must be lower case letters, digits and _, a letter first");
    if (valueProblem("pattern", f("transfer_payee"))) out.push("transfer_payee is not a pattern");
    if (valueProblem("names", f("legacy_ids"))) out.push("legacy_ids " + valueProblem("names", f("legacy_ids")));
  }
  const record = RECORD_KINDS[edit.kind];
  if (record) {
    Object.keys(record.key).forEach((k) => {
      if (!f(k)) out.push(`${k} is empty`);
      else if (f(k).indexOf("|") >= 0)
        out.push(`${k} can't have a | in it`); // a record's id joins its key by |
      else if (valueProblem(record.key[k], f(k))) out.push(`${k} ${valueProblem(record.key[k], f(k))}`);
    });
    Object.keys(record.fields).forEach((k) => {
      if (valueProblem(record.fields[k], f(k))) out.push(`${k} ${valueProblem(record.fields[k], f(k))}`);
    });
    if (f("remove") && f("remove") !== "yes") out.push("remove must be yes");
    if (edit.kind === "line_item_word" && WORD_SOURCES.indexOf(f("source")) < 0)
      out.push(`source must be one of ${WORD_SOURCES.join(", ")}`);
  }
  if (edit.kind === "loan_split") {
    if (!RECORD_ID.test(f("loan_id"))) out.push("loan_id must be lower case letters, digits and _, a letter first");
    if (valueProblem("month", f("from_month"))) out.push("from_month " + valueProblem("month", f("from_month")));
    if (!f("parts")) {
      if (!f("from_month")) out.push("the opening split can be changed, not taken back");
    } else {
      const parts = splitPieces(f("parts"));
      if (parts == null)
        out.push("parts must be line_item=interest, line_item=principal or line_item=amount, separated by commas");
      else {
        const roles = parts
          .filter((p) => typeof p[1] === "string")
          .map((p) => p[1])
          .sort()
          .join(",");
        if (!f("from_month") && roles !== "interest,principal")
          out.push("the opening split names interest and principal once each");
        if (f("from_month") && roles) out.push("a later step gives the escrow parts alone");
      }
    }
  }
  if (edit.kind === "line_item") {
    const unknown = f("counts_as")
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t && LINE_ITEM_COUNTS.indexOf(t) < 0);
    if (unknown.length) out.push(`counts_as ${JSON.stringify(unknown[0])} is not one of ${LINE_ITEM_COUNTS.join(", ")}`);
    if (["", "yes", "no"].indexOf(f("offered")) < 0) out.push("offered must be yes, no or empty");
    if (valueProblem("day", f("retired"))) out.push("retired " + valueProblem("day", f("retired")));
  }
  if (edit.kind === "security" && valueProblem("ticker", f("proxy"))) out.push("proxy " + valueProblem("ticker", f("proxy")));
  if (edit.kind === "person" && valueProblem("email", f("email"))) out.push("email " + valueProblem("email", f("email")));
  if (edit.kind === "loan") {
    if (!RECORD_ID.test(f("loan_id"))) out.push("loan_id must be lower case letters, digits and _, a letter first");
    days(["originated"], false);
    const principal = amountOf(f("principal"));
    const rate = amountOf(f("rate"));
    const term = amountOf(f("term_months"));
    if (principal == null || principal <= 0) out.push("principal must be an amount above zero");
    if (rate == null || rate < 0 || rate > 30) out.push("rate must be a yearly rate, as a percent (6.5) or a fraction (0.065)");
    if (term == null || term !== Math.floor(term) || term < 1 || term > 600)
      out.push("term_months must be a whole number of months, 600 at most");
    amounts(["escrow"], true);
  }
  if (edit.kind === "loan_event") {
    days(["date"], false);
    if (LOAN_EVENTS.indexOf(f("event")) < 0) out.push(`event must be one of ${LOAN_EVENTS.join(", ")}`);
    const amount = amountOf(f("amount"));
    if (f("amount") && (amount == null || amount <= 0)) out.push("amount must be above zero, or blank to take the event back");
  }
  if (edit.kind === "tax_bill") {
    if (!/^(19|20)[0-9]{2}$/.test(f("tax_year"))) out.push("tax_year is not a year");
    amounts(["amount_due"], false);
    amounts(["assessed", "mill_rate", "total_taxes", "credits", "specials"], true);
  }
  if (edit.kind === "home_value") {
    days(["as_of"], false);
    const value = amountOf(f("value"));
    if (value == null || value <= 0) out.push("value must be an amount above zero");
    if (f("source") && VALUE_SOURCES.indexOf(f("source")) < 0) out.push(`source must be one of ${VALUE_SOURCES.join(", ")}`);
  }
  if (edit.kind === "allocation") {
    const why = allocationProblem(f("weights"));
    if (why) out.push("weights: " + why);
  }
  if (edit.kind === "grant") {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(f("grant_id"))) out.push("grant_id must be letters, digits, - and _");
    if (f("remove") && f("remove") !== "yes") out.push("remove must be yes");
    if (f("remove") !== "yes") {
      const missing = GRANT_FIELDS.filter((n) => edit[n] === undefined);
      missing.forEach((n) => out.push(`missing ${n}`));
      if (!missing.length) {
        days(["award_date", "first_vest"], false);
        days(["expires"], true);
        if (!/^[A-Za-z0-9][A-Za-z0-9 .\-_/]{0,39}$/.test(f("symbol"))) out.push("symbol is not a ticker");
        if (!/^[A-Z]{2,5}$/.test(f("award_type"))) out.push("award_type must be capital letters (RSU)");
        const shares = amountOf(f("shares"));
        const vests = amountOf(f("vests"));
        if (shares == null || shares <= 0) out.push("shares must be above zero");
        if (vests == null || vests !== Math.floor(vests) || vests < 1 || vests > 120)
          out.push("vests must be a whole number, 120 at most");
        if (VEST_EVERY.indexOf(f("every_months")) < 0) out.push(`every_months must be one of ${VEST_EVERY.join(", ")}`);
        amounts(["grant_price"], true);
      }
    }
  }
  return out;
}

/** editor_records' rows (kind, id, field, value) as {kind: {id: {field: value}}}. */
function recordsByKind(rows: Row[]): Record<string, Record<string, Row>> {
  const out: Record<string, Record<string, Row>> = {};
  rows.forEach((r) => {
    const of = (out[r.kind] = out[r.kind] || {});
    (of[r.id] = of[r.id] || {})[r.field] = r.value;
  });
  return out;
}

/** A tab's values (header first) as rows of text by column name; blank rows are skipped. */
function records(values: unknown[][]): Row[] {
  if (!values.length) return [];
  const header = values[0].map((h) => String(h).trim());
  const out: Row[] = [];
  for (const v of values.slice(1)) {
    const row: Row = {};
    header.forEach((h, i) => {
      if (h) row[h] = String(v[i] ?? "").trim();
    });
    if (Object.values(row).some((x) => x !== "")) out.push(row);
  }
  return out;
}

/** The latest compute's run id, from run_log: a change set names the run its edits were made on. */
function latestComputeRun(runLog: unknown[][]): string {
  const runs = records(runLog)
    .filter((r) => r.stage === "compute")
    .sort((a, b) => a.computed_at.localeCompare(b.computed_at));
  return runs.length ? runs[runs.length - 1].run_id : "";
}

/** Stubs a backtest left unexplained, with the jurisdiction an explanation is filed under. */
function unexplained(rows: Row[], jurisdiction: string): Row[] {
  return rows.filter((r) => (r.explanation || "").indexOf("unexplained") === 0).map((r) => ({ ...r, jurisdiction }));
}

/** What the editors show, from the Reports tabs compute writes for them. */
function editorData(tabs: Record<string, unknown[][]>): EditorData {
  const tab = (name: string): Row[] => records(tabs[name] || []);
  const drop = (rows: Row[]): Row[] =>
    rows.map((r) => {
      const { run_id, ...rest } = r;
      return rest;
    });
  return {
    baseRun: latestComputeRun(tabs.run_log || []),
    budgetLines: drop(tab("editor_budget_lines")),
    scheduled: drop(tab("editor_scheduled")),
    payeeRules: drop(tab("editor_payee_rules")),
    line_items: drop(tab("editor_line_items")).sort((a, b) => a.line_item.localeCompare(b.line_item)),
    aliases: drop(tab("editor_aliases")),
    parameters: drop(tab("editor_parameters")),
    parameterHistory: drop(tab("editor_parameter_history")),
    review: drop(tab("editor_review")),
    duplicates: drop(tab("possible_duplicates")),
    withholding: drop(
      unexplained(tab("withholding_backtest"), "federal").concat(unexplained(tab("wi_withholding_backtest"), "wi")),
    ),
    jobs: drop(tab("editor_jobs")),
    payCheck: drop(tab("pay_check")).filter((r) => r.status !== "agrees"),
    subscriptions: drop(tab("editor_subscriptions")),
    alerts: drop(tab("nudges")),
    events: drop(tab("events")),
    people: drop(tab("people")),
    types: drop(tab("types")),
    accounts: drop(tab("editor_accounts")),
    loans: drop(tab("editor_loans")),
    loanEvents: drop(tab("editor_loan_events")),
    allocation: drop(tab("editor_allocation")),
    records: recordsByKind(tab("editor_records")),
    recordHistory: drop(tab("editor_record_history")),
  };
}

/** What is wrong with one edit's shape, judged alone ([] when nothing). */
function editProblems(edit: Edit): string[] {
  if (!edit || typeof edit !== "object") return ["not an edit"];
  const spec = EDIT_KINDS[edit.kind];
  if (!spec) return [`unknown kind ${JSON.stringify(edit.kind)}`];
  const [required, optional] = spec;
  const fields = Object.keys(edit).filter((f) => f !== "kind");
  const out = required.filter((f) => fields.indexOf(f) < 0).map((f) => `missing ${f}`);
  for (const f of fields) {
    const value = edit[f];
    if (required.indexOf(f) < 0 && optional.indexOf(f) < 0) out.push(`unknown field ${f}`);
    else if (f === "was") {
      if (value != null && (typeof value !== "object" || Object.values(value as Row).some((v) => typeof v !== "string"))) {
        out.push("was must be null or an object of strings");
      } else if (value != null && WAS_FIELDS[edit.kind]) {
        const missing = WAS_FIELDS[edit.kind].filter((w) => !(w in (value as Row)));
        if (missing.length) out.push(`was must give every field the edit replaces; missing ${missing.join(", ")}`);
      }
    } else if (typeof value !== "string") out.push(`${f} must be text`);
    else if (value.length > MAX_CHANGE_TEXT) out.push(`${f} is longer than ${MAX_CHANGE_TEXT} characters`);
    else if (value !== value.trim()) out.push(`${f} has spaces at its ends`);
  }
  // the value checks ingest makes that an editor could get wrong: caught here, they don't refuse a whole save
  if (MERCHANT_KINDS.indexOf(edit.kind) >= 0 && edit.key === "") out.push("key is empty");
  if (edit.kind === "looks_right" && edit.check === "") out.push("check is empty");
  if (edit.kind === "event") {
    if (!EVENT_ID.test(String(edit.event_id ?? ""))) out.push("event_id must be lower case letters, digits, - and _");
    if (!String(edit.name ?? "").trim()) out.push("name is empty");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(edit.date ?? ""))) out.push("date is not a date (YYYY-MM-DD)");
    const ends = String(edit.ends ?? "");
    if (ends && !/^\d{4}-\d{2}-\d{2}$/.test(ends)) out.push("ends is not a date (YYYY-MM-DD)");
    else if (ends && ends < String(edit.date ?? "")) out.push("its last day is before its first");
  }
  if (edit.kind === "line_item_type" || edit.kind === "merchant_type" || edit.kind === "type_merge") {
    const named = [edit.type].concat(edit.kind === "type_merge" ? [edit.same_as] : []);
    named.forEach((n) => {
      if (n && !/^[a-z][a-z0-9_]*$/.test(String(n))) out.push(`type ${JSON.stringify(n)}: use lower case letters, digits and _`);
    });
    if (edit.kind === "type_merge" && (!edit.type || edit.type === edit.same_as))
      out.push("a type is counted as another type, or as none");
  }
  if (edit.kind === "tax_eligible" && edit.eligible !== "" && edit.eligible !== "yes" && edit.eligible !== "no")
    out.push("eligible must be yes, no or blank");
  if (edit.kind === "line" && edit.field === "tax_eligible" && edit.value !== "" && edit.value !== "yes" && edit.value !== "no")
    out.push("tax_eligible must be yes, no or blank");
  if (edit.kind === "merchant") {
    const every = edit.answer === "every";
    if (!every && edit.answer !== "ask" && edit.answer !== "none")
      out.push(`answer ${JSON.stringify(edit.answer)} is not every, ask or none`);
    else if (every && !edit.line_item) out.push("an answer for every Transaction needs a Line Item");
    else if (edit.answer === "none" && edit.line_item) out.push("no standing answer has no Line Item");
    if (edit.sweep !== undefined && (edit.sweep !== "TRUE" || !every))
      out.push("sweep is TRUE with an answer for every Transaction, or left out");
  }
  if (edit.kind === "merchant_merge" && String(edit.same_as ?? "").toUpperCase() === String(edit.key ?? "").toUpperCase())
    out.push("same_as must be another key");
  if (edit.kind === "person") {
    const born = String(edit.birth_date ?? "");
    if (!PERSON_ID.test(String(edit.person_id ?? "")))
      out.push("person_id must be lower case letters, digits and _, a letter first");
    if (!String(edit.name ?? "").trim()) out.push("name is empty");
    if (edit.role !== "adult" && edit.role !== "child") out.push(`role ${JSON.stringify(edit.role)} is not adult or child`);
    if (born && !/^\d{4}-\d{2}-\d{2}$/.test(born)) out.push("birth_date is not a date (YYYY-MM-DD)");
    else if (!born && edit.role === "child" && edit.remove !== "TRUE") out.push("a child needs a birth_date");
  }
  out.push(...recordProblems(edit));
  const yesNo = YES_NO_FIELDS[edit.kind];
  if (yesNo && edit[yesNo] !== undefined && edit[yesNo] !== "yes" && edit[yesNo] !== "no")
    out.push(`${yesNo} ${JSON.stringify(edit[yesNo])} is not yes or no`);
  return out;
}

// an event's id, as parsers/changes.py has it (EVENT_ID)
const EVENT_ID = /^[a-z0-9][a-z0-9_-]{0,59}$/;

/** An id for a new event from its day and name ("2026-07-04_lake_trip"), not one of taken. */
function eventId(name: string, date: string, taken: string[]): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  const base = `${date}_${slug || "event"}`;
  let id = base;
  for (let n = 2; taken.indexOf(id) >= 0; n++) id = `${base}_${n}`;
  return id;
}

// a person's id, as parsers/changes.py has it (PERSON_ID)
const PERSON_ID = /^[a-z][a-z0-9_]{0,39}$/;

/** An id for a new person from their name ("alex"), not one of taken. */
function newPersonId(name: string, taken: string[]): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[_0-9]+|_+$/g, "")
    .slice(0, 30);
  const base = slug || "person";
  let id = base;
  for (let n = 2; taken.indexOf(id) >= 0; n++) id = `${base}_${n}`;
  return id;
}

// one email address, as settings.ADDRESS has it
const EMAIL_ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

// kinds about a merchant key, and the fields that are yes or no, as parsers/changes.py checks them
const MERCHANT_KINDS = [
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
];
const YES_NO_FIELDS: Record<string, string> = {
  subscription: "subscription",
  recipient: "deductible",
  looks_right: "looks_right",
};

/** The setting an edit changes: one change set holds one edit per setting, so a newer edit replaces an older one. */
function editTarget(edit: Edit): string {
  const f = (name: string): string => String(edit[name] ?? "");
  switch (edit.kind) {
    case "budget_line":
      return f("rule") === "scheduled" ? `budget_line|${f("line")}|scheduled|${f("effective")}` : `budget_line|${f("line")}`;
    case "line":
      return `line|${f("txn_id")}|${f("field") === "split" ? "line_item" : f("field")}`;
    case "payee":
      return `payee|${f("key").toUpperCase()}`;
    case "payee_rule":
      return `payee_rule|${f("pattern")}`;
    case "line_item":
      return `line_item|${f("line_item")}`;
    case "alias":
      return `alias|${f("alias")}`;
    case "parameter":
      return `parameter|${f("key")}`;
    case "explanation":
      return `explanation|${f("jurisdiction")}|${f("stub_id")}`;
    case "not_duplicate":
      return `not_duplicate|${[f("txn_a"), f("txn_b")].sort().join("|")}`;
    case "item":
      return `item|${f("item_id")}`;
    case "job":
      return `job|${f("person")}|${f("effective")}|${f("employer")}`;
    case "subscription":
      return `subscription|${f("key").toUpperCase()}`;
    case "recurring_merge":
      return `recurring_merge|${f("key").toUpperCase()}`;
    case "recurring_name":
      return `recurring_name|${f("key").toUpperCase()}`;
    case "recurring_line":
      return `recurring_line|${f("key").toUpperCase()}`;
    case "budget_line_name":
      return `budget_line_name|${f("line")}`;
    case "recipient":
      return `recipient|${f("key").toUpperCase()}`;
    case "recipient_merge":
      return `recipient_merge|${f("key").toUpperCase()}`;
    case "owner":
      return `owner|${f("key").toUpperCase()}`;
    case "merchant":
      return `merchant|${f("key").toUpperCase()}`;
    case "merchant_merge":
      return `merchant_merge|${f("key").toUpperCase()}`;
    case "tax_eligible":
      return `tax_eligible|${f("key").toUpperCase()}`;
    case "merchant_type":
      return `merchant_type|${f("key").toUpperCase()}`;
    case "line_item_type":
      return `line_item_type|${f("line_item")}`;
    case "type_merge":
      return `type_merge|${f("type")}`;
    case "event":
      return `event|${f("event_id")}`;
    case "person":
      return `person|${f("person_id")}`;
    case "looks_right":
      return `looks_right|${f("check")}`;
    case "security":
      return `security|${f("symbol")}`;
    case "estimate":
      return `estimate|${f("year")}|${f("key")}|${f("person")}`;
    case "improvement": // one piece of work: its home, date and description (house.improvements)
      return `improvement|${f("property_id")}|${f("date")}|${f("description").trim().toLowerCase()}`;
    case "project_document": // one paper: its home and its link (house.documents)
      return `project_document|${f("property_id")}|${f("link").trim()}`;
    case "home_test": // one reading: its home, test, day and place (hometests.in_force)
      return `home_test|${f("property_id")}|${f("test").trim().toLowerCase()}|${f("date")}|${f("location").split(/\s+/).filter(Boolean).join(" ").toLowerCase()}`;
    case "medical_line":
      return `medical_line|${f("txn_id")}`;
    case "medical_document": // one paper: its transaction and its link (medical.documents)
      return `medical_document|${f("txn_id")}|${f("link").trim()}`;
    case "account":
      return `account|${f("account_id")}`;
    case "loan":
      return `loan|${f("loan_id")}`;
    case "loan_event":
      return `loan_event|${f("loan_id")}|${f("date")}|${f("event")}`;
    case "tax_bill":
      return `tax_bill|${f("property_id")}|${f("tax_year")}`;
    case "home_value":
      return `home_value|${f("property_id")}|${f("as_of")}|${f("source") || "hand"}`;
    case "allocation":
      return "allocation";
    case "grant":
      return `grant|${f("grant_id")}`;
    case "loan_split":
      return `loan_split|${f("loan_id")}|${f("from_month")}`;
    default:
      if (RECORD_KINDS[edit.kind]) return `${edit.kind}|${recordId(edit.kind, edit)}`;
      return `${edit.kind}|${JSON.stringify(edit)}`;
  }
}

/** "changes_2026-01-31T120000Z.json": named by when it was saved, so ingest reads change sets in order. */
function changeSetName(createdAt: string, suffix = ""): string {
  return "changes_" + createdAt.slice(0, 23).replace(/:/g, "") + "Z" + (suffix ? "_" + suffix : "") + ".json";
}

/** createdAt made later than the last save's, so one person's change sets are strictly in order. */
function laterThan(createdAt: string, last: string): string {
  return last && createdAt <= last ? new Date(Date.parse(last) + 1).toISOString() : createdAt;
}

/**
 * The change set file for these edits, or an error listing every problem. createdAt is an ISO time in
 * UTC ("2026-01-31T12:00:00.000Z").
 */
function changeSet(edits: Edit[], createdAt: string, baseRun: string, suffix = ""): { name: string; text: string } {
  const problems: string[] = [];
  if (!Array.isArray(edits) || !edits.length) problems.push("nothing to save");
  else if (edits.length > MAX_CHANGE_EDITS) problems.push(`${edits.length} edits, more than ${MAX_CHANGE_EDITS}`);
  const seen: Record<string, number> = {};
  (Array.isArray(edits) ? edits : []).forEach((e, n) => {
    editProblems(e).forEach((p) => problems.push(`edit ${n + 1} (${e && e.kind}): ${p}`));
    const target = editTarget(e);
    if (seen[target]) problems.push(`edit ${n + 1} (${e.kind}): edits the same thing as edit ${seen[target]}`);
    seen[target] = n + 1;
  });
  const at = createdAt.slice(0, 23) + "Z"; // milliseconds: two saves in one second stay in order
  const text = JSON.stringify(
    { format: CHANGE_FORMAT, version: CHANGE_VERSION, created_at: at, base_run: baseRun, edits },
    null,
    1,
  );
  if (text.length > MAX_CHANGE_BYTES) problems.push(`the change set is over ${MAX_CHANGE_BYTES} bytes`);
  if (problems.length) throw new Error("Not saved: " + problems.join("; "));
  return { name: changeSetName(createdAt, suffix), text };
}

interface Saved {
  id: string;
  name: string;
  savedAt: string;
  request?: string; // the browser's id for the Save that wrote it (see saveChanges)
  edits: string[]; // each edit in words, as the browser described it at Save, as many as fit
  more?: number; // edits left out of edits to keep the record small
}

const SAVED_RECORD_BYTES = 8000; // under Apps Script's 9 KB a property
const SAVED_TEXT_CHARS = 200; // one edit's words, at most

/**
 * The saved change set's record for its own user property: its edits in words, each cut to
 * SAVED_TEXT_CHARS and as many as fit in maxBytes, with how many more there were.
 */
function savedRecord(
  id: string,
  name: string,
  savedAt: string,
  described: string[],
  request = "",
  maxBytes = SAVED_RECORD_BYTES,
): string {
  const texts = (described || []).map((d) => String(d).slice(0, SAVED_TEXT_CHARS));
  const record: Saved = { id, name, savedAt, request, edits: [], more: 0 };
  const bytes = (s: string): number => unescape(encodeURIComponent(s)).length;
  for (const text of texts) {
    record.edits.push(text);
    record.more = texts.length - record.edits.length;
    if (bytes(JSON.stringify(record)) > maxBytes) {
      record.edits.pop();
      break;
    }
  }
  record.more = texts.length - record.edits.length;
  return JSON.stringify(record);
}

/**
 * A Save's request id, as the browser made it: letters, digits and dashes, 8 to 64 of them, so it is safe
 * inside a Drive query. "" when it is not one.
 */
function requestId(request: unknown): string {
  return typeof request === "string" && /^[A-Za-z0-9-]{8,64}$/.test(request) ? request : "";
}

interface Waiting extends Saved {
  refused: string; // why the last ingest refused it, or ""
  unseen: boolean; // ingest ran after it was saved and never listed it: ingest can't see the views' folder
}

/**
 * Change sets still in the views' folder (ingest moves each one out once it is written), with what the
 * last ingest said about each: a refused one stays, with its reason, until it is discarded.
 */
function waitingChangeSets(
  files: { id: string; name: string; createdTime?: string }[],
  saved: Record<string, Saved>,
  runLog: unknown[][],
): Waiting[] {
  const ingests = records(runLog)
    .filter((r) => r.stage === "ingest")
    .sort((a, b) => a.computed_at.localeCompare(b.computed_at));
  const reasons: Record<string, string> = {};
  const listed = new Set<string>();
  let lastIngest = 0; // when the last ingest ran, if its row lists the files it read
  if (ingests.length) {
    try {
      const last = ingests[ingests.length - 1];
      const detail = JSON.parse(last.detail) as { files?: { file?: string; status?: string; reason?: string }[] };
      for (const f of detail.files || []) {
        if (f.file) listed.add(f.file);
        if (f.file && f.status && f.status !== "ingested" && f.status !== "already_present")
          reasons[f.file] = f.reason || f.status;
      }
      if (Array.isArray(detail.files)) lastIngest = Date.parse(last.computed_at) || 0;
    } catch (e) {
      // an older run_log row: no reasons to show
    }
  }
  return files
    .map((f) => {
      const known = saved[f.id];
      const edits = known ? known.edits.concat(known.more ? [`and ${known.more} more`] : []) : [];
      const savedAt = known ? known.savedAt : f.createdTime || "";
      const unseen = !!lastIngest && !!savedAt && Date.parse(savedAt) < lastIngest && !listed.has(f.name);
      return { id: f.id, name: f.name, savedAt, edits, refused: reasons[f.name] || "", unseen };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A waiting change set's edits as saved, each with its words, for the page to show as saved until applied. */
interface WaitingEdits {
  id: string;
  savedAt: string;
  edits: Edit[];
  texts: string[]; // each edit in words, as it was described at Save ("" past the ones the record kept)
}

interface Discarded extends Saved {
  discardedAt: string;
}

interface AppliedAnyway extends Discarded {
  writtenAt: string; // when the ingest that wrote it received it
}

/**
 * Discarded change sets the ledger holds anyway. Trashing a file stops every ingest from then on, but one
 * already running may have read it first. changes_written (compute's Reports, written by each ingest from
 * the ledger's source_documents) lists every change set written lately, so a later run never hides one, and
 * one whose filing in Drive failed after its rows were written is there too.
 */
function appliedAnyway(discarded: Record<string, Discarded>, changesWritten: unknown[][]): AppliedAnyway[] {
  const written: Record<string, string> = {}; // by Drive file id: names need not be unique, ids are
  for (const r of records(changesWritten)) if (r.file_id) written[r.file_id] = r.written_at;
  return Object.values(discarded)
    .filter((d) => d.id in written)
    .map((d) => ({ ...d, writtenAt: written[d.id] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
