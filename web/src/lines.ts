// The lines of the books, shaped: what Search, one line's page, Review's lines for a merchant and the lines
// behind a number are made of, from Reports' categorized table. Pure, and shared: the server answers with these,
// and the page, which reads the table once a visit and keeps it in memory, answers with the same code from what
// it holds (page/kept.ts), so the two cannot disagree.

/** An item an order history says a charge bought: its name and price. */
interface Item {
  name: string;
  amount: number;
}

interface Txn {
  id: string; // the line's txn_id, for correcting it in the ledger
  date: string;
  account: string;
  payee: string;
  category: string;
  amount: number;
  split: string; // a split charge's parts ("household -30.00; food -20.00"); "" for a whole one
  items: Item[];
  key: string; // the merchant it is answered under in review ("" in reports from before it)
  note: string; // the line's note in the ledger
  one_off: boolean; // marked one-off: left out of recurring charges and budget averages
  type: string; // what was bought: the category itself unless the line is asks which budget line
  typeBy: string; // how it got its type, "" when nothing gives it one (a split part: its line's, or its category)
  ownerBy: string; // how its owner was found: "" (it is its own line item), you, merchant, default or ask
  event: string; // the id of the event it is tagged with, or ""
  eventName: string; // that event's name (its id when the events tab doesn't list it)
}

const TXN_COLUMNS = ["date", "account_id", "amount", "payee_raw", "payee_text", "category", "splits", "txn_id"];

function columnsAt(values: unknown[][], wanted: string[], tab: string): number[] {
  const header = values[0].map((h) => String(h).trim());
  const at = wanted.map((c) => header.indexOf(c));
  if (at.some((i) => i < 0)) {
    throw new Error(`${tab} tab is missing columns: ${wanted.filter((_, n) => at[n] < 0).join(", ")}`);
  }
  return at;
}

/** The items column: JSON [[category, name, amount, item_id], ...] (reports before item ids have three), or
 * nothing (a line no order history explains). */
function parseItems(text: string): [string, string, number, string][] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed)
      ? parsed
          .filter((i) => Array.isArray(i) && i.length >= 3)
          .map((i) => [String(i[0]), String(i[1]), Number(i[2]) || 0, String(i[3] ?? "")] as [string, string, number, string])
      : [];
  } catch {
    return [];
  }
}

/**
 * Transactions as one row per category: a split charge becomes one row per part. A charge an order history
 * explains carries what it bought, each part only the items in its own category.
 */
function parseTransactions(values: unknown[][], happened: unknown[][] = []): Txn[] {
  if (!values.length) return [];
  const eventNames: Record<string, string> = {};
  eventRows(happened).forEach((e) => {
    eventNames[e.id] = e.name;
  });
  const at = columnsAt(values, TXN_COLUMNS, "categorized");
  const header = values[0].map((h) => String(h).trim());
  const itemsAt = header.indexOf("items"); // reports written before it: none
  const optional = (v: unknown[], name: string): string => {
    const i = header.indexOf(name);
    return i < 0 ? "" : String(v[i] ?? "").trim();
  };
  const out: Txn[] = [];
  for (const v of values.slice(1)) {
    const [date, account, amount, raw, named, category, splits, id] = at.map((i) => String(v[i] ?? "").trim());
    const bought = parseItems(itemsAt < 0 ? "" : String(v[itemsAt] ?? "").trim());
    const itemsIn = (c: string | null): Item[] =>
      bought.filter((i) => c === null || i[0] === c).map((i) => ({ name: i[1], amount: i[2] }));
    const base = {
      id,
      date: date.slice(0, 10),
      account,
      payee: named || raw,
      split: splits,
      key: optional(v, "key"),
      note: optional(v, "note"),
      one_off: optional(v, "one_off").toUpperCase() === "TRUE",
      typeBy: optional(v, "type_by"),
      ownerBy: optional(v, "owner_by"),
      event: optional(v, "event"),
      eventName: eventNames[optional(v, "event")] || optional(v, "event"),
    };
    if (splits) {
      // the same parts by type, in the same order (reports from before types: each part is its own type)
      const kinds = optional(v, "type_splits").split("; ");
      splits.split("; ").forEach((piece, n) => {
        const cut = piece.lastIndexOf(" ");
        const part = piece.slice(0, cut);
        const kind = kinds[n] && kinds[n].lastIndexOf(" ") > 0 ? kinds[n].slice(0, kinds[n].lastIndexOf(" ")) : part;
        // an order's items are filed by what they are, so a part's items are its type's
        const how = kind !== part ? "category" : base.typeBy;
        out.push({
          ...base,
          category: part,
          type: kind,
          typeBy: how,
          amount: Number(piece.slice(cut + 1)) || 0,
          items: itemsIn(kind),
        });
      });
    } else {
      out.push({ ...base, category, type: optional(v, "type") || category, amount: Number(amount) || 0, items: itemsIn(null) });
    }
  }
  return out;
}

/** A period's transactions in these categories, from its first day through `through` ("" for its last). */
function transactionsFor(txns: Txn[], period: string, categories: string[], through = ""): Txn[] {
  const [from, end] = periodDays(period);
  return linesBetween(txns, from, through || end, categories);
}

/** The lines of these categories from one day to another, both included: the most spent first. */
function linesBetween(txns: Txn[], from: string, to: string, categories: string[], types: string[] = []): Txn[] {
  const wanted = new Set(categories);
  const kinds = new Set(types); // lines by what was bought, whoever they are filed under
  // "untyped" asks for the lines nothing gives a type, once any line has one (flows.UNTYPED)
  const untyped = kinds.has("untyped") && txns.some((t) => t.typeBy);
  return txns
    .filter((t) => (wanted.has(t.category) || kinds.has(t.type) || (untyped && !t.typeBy)) && t.date >= from && t.date <= to)
    .sort((a, b) => a.amount - b.amount || b.date.localeCompare(a.date));
}

/** The categories of these groups (editor_categories: category, group), for a group's lines. */
function categoriesOf(values: unknown[][], groups: string[]): string[] {
  if (!values.length || !groups.length) return [];
  const [c, g] = columnsAt(values, ["category", "group"], "editor_categories");
  const wanted = new Set(groups);
  return values
    .slice(1)
    .filter((v) => wanted.has(String(v[g] ?? "").trim()))
    .map((v) => String(v[c] ?? "").trim())
    .filter(Boolean);
}

/** One whole line from the categorized tab, for the transaction page: a split charge with all its parts. */
interface Line {
  id: string;
  date: string;
  account: string;
  payee: string; // the name an explanation gave it, else the bank's
  payeeRaw: string;
  amount: number; // the whole line, signed as the ledger has it (money out is negative)
  category: string;
  parts: [string, number][]; // a split's parts, signed; [] for a whole line
  items: { category: string; name: string; amount: number; id: string }[]; // id "" in reports before item ids
  decidedBy: string;
  status: string;
  note: string;
  key: string;
  oneOff: boolean;
  recurring: string; // the tracked recurring charge it is ascribed to, "" for none (recurring.membership)
  recurringName: string;
  recurringCounts: boolean;
  source: string; // how the line was read (csv, ofx, pdf, hand)
  doc: string; // the file it came from, in the record store
  type: string; // what was bought (a split line's biggest part): the category unless the line is filed under an owner
  // a split's parts as its split is written: by type, a part that names its own owner as type@owner
  typeParts: [string, number][];
  owner: string; // who a person said the line was for, "" when no one has
  ownerBy: string; // how its owner was found: "" (it is its own line item), you, merchant, default or ask
  event: string; // the id of the event it is tagged with, "" for none
  typeBy: string; // how it got its type: you, merchant, category, asked, or "" when it is untyped (linetypes.py)
  taxUse: string; // the tax figure its type feeds when lines of it are asked whether they count ("care"), else ""
  taxEligible: string; // yes, no or "" (no one has said), the answer in force (taxuse.py)
  taxEligibleBy: string; // whose answer that is: you (this line's own) or merchant
}

function findLine(values: unknown[][], id: string): Line | null {
  if (!values.length || !id) return null;
  const header = values[0].map((h) => String(h).trim());
  const at = (name: string): number => header.indexOf(name);
  if (at("txn_id") < 0) throw new Error("categorized tab is missing columns: txn_id");
  const row = values.slice(1).find((v) => String(v[at("txn_id")] ?? "").trim() === id);
  if (!row) return null;
  const col = (name: string): string => (at(name) < 0 ? "" : String(row[at(name)] ?? "").trim());
  const parts: [string, number][] = col("splits")
    ? col("splits")
        .split("; ")
        .map((piece) => {
          const cut = piece.lastIndexOf(" ");
          return [piece.slice(0, cut), Number(piece.slice(cut + 1)) || 0] as [string, number];
        })
    : [];
  const owner = col("owner");
  const kinds = col("type_splits").split("; ");
  const typeParts = parts.map((p, n) => {
    const cut = kinds[n] ? kinds[n].lastIndexOf(" ") : -1;
    const kind = cut > 0 ? kinds[n].slice(0, cut) : p[0];
    // filed under someone who is not the line's owner: the part names them itself
    return [kind !== p[0] && p[0] !== owner ? `${kind}@${p[0]}` : kind, p[1]] as [string, number];
  });
  return {
    type: col("type") || col("category"),
    typeParts,
    owner,
    ownerBy: col("owner_by"),
    event: col("event"),
    typeBy: col("type_by"),
    taxUse: col("tax_use") === "care" ? "care" : "",
    taxEligible: col("tax_eligible"),
    taxEligibleBy: col("tax_eligible_by"),
    id,
    date: col("date").slice(0, 10),
    account: col("account_id"),
    payee: col("payee_text") || col("payee_raw"),
    payeeRaw: col("payee_raw"),
    amount: Number(col("amount")) || 0,
    category: col("category"),
    parts,
    items: parseItems(col("items")).map((i) => ({ category: i[0], name: i[1], amount: i[2], id: i[3] })),
    decidedBy: col("decided_by"),
    status: col("status"),
    note: col("note"),
    key: col("key"),
    oneOff: col("one_off").toUpperCase() === "TRUE",
    recurring: col("recurring"),
    recurringName: col("recurring_name") || col("recurring"),
    recurringCounts: col("recurring_counts") === "yes",
    source: col("source"),
    doc: col("doc_id"),
  };
}

/** One open line a merchant question in review covers, for answering it on its own. */
interface ReviewLine {
  id: string;
  date: string;
  account: string;
  payee: string; // what an email or download named it, else the bank's
  amount: number;
}

/**
 * The open lines a merchant question covers, newest first: open lines whose key is the question's key or starts
 * with it (a question can gather keys that begin the same), leaving out the ones in skip (asked on their own).
 * With who, the lines of an owned type waiting to be told who they were for, in place of the open ones.
 */
function reviewLines(values: unknown[][], key: string, skip: string[] = [], who = false): ReviewLine[] {
  if (!values.length || !key) return [];
  const header = values[0].map((h) => String(h).trim());
  const at = (name: string): number => header.indexOf(name);
  for (const name of ["txn_id", "key", "status"]) {
    if (at(name) < 0) throw new Error(`categorized tab is missing columns: ${name}`);
  }
  const col = (v: unknown[], name: string): string => (at(name) < 0 ? "" : String(v[at(name)] ?? "").trim());
  return values
    .slice(1)
    .filter(
      (v) =>
        (who ? col(v, "owner_by") === "ask" : col(v, "status") === "open") &&
        skip.indexOf(col(v, "txn_id")) < 0 &&
        (col(v, "key") === key || col(v, "key").startsWith(key)),
    )
    .map((v) => ({
      id: col(v, "txn_id"),
      date: col(v, "date").slice(0, 10),
      account: col(v, "account_id"),
      payee: col(v, "payee_text") || col(v, "payee_raw"),
      amount: Number(col(v, "amount")) || 0,
    }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

// Where the money went, Search: every line compute categorized (since the ledger's own downloads; the old
// workbooks' lines are not in Reports), with what each says about it. The bank's fields (date, account, amount,
// its text, the line's id, the file it came from) are the record and never change; category, split, note,
// one-off and the recurring charge it counts toward are what can be corrected (a line edit, or a recurring one).
interface SearchLine {
  id: string;
  date: string;
  account: string;
  payee: string; // the name an explanation gave it, else the bank's text
  raw: string; // the bank's text, as downloaded
  amount: number; // signed as the ledger has it: money out is negative
  category: string;
  split: string; // a split's parts ("household -30.00; food -20.00"), "" for a whole line
  items: string; // what an order history says it bought, the names joined
  key: string; // the merchant it is answered under
  note: string;
  oneOff: boolean;
  decidedBy: string;
  status: string; // decided, open or waiting
  recurring: string; // the tracked recurring charge it is ascribed to (its key), "" for none
  recurringName: string;
  recurringCounts: boolean; // whether it counts toward that charge's price and cadence
  source: string; // how it was read (csv, ofx, pdf, hand)
  doc: string; // the file it came from, in the record store
  type: string; // what was bought: the category unless the line is asks which budget line
  typeSplit: string; // a split's parts by type, in the order of split
  typeBy: string; // how it got its type: you, merchant, category, asked, or "" when it is untyped
  ownerBy: string; // how its owner was found: "" (it is its own line item), you, merchant, default or ask
  needsOwner: boolean; // of an owned type with no owner yet: open in review, though what it is has been decided
  event: string; // the name of the event it is tagged with, "" for none
  eventId: string;
}

/** An event with what it cost (owners.py). */
interface EventRow {
  id: string;
  name: string;
  date: string;
  lines: number;
  total: number;
  byType: [string, number][]; // biggest first
  byLineItem: [string, number][];
}

function eventRows(values: unknown[][]): EventRow[] {
  const sums = (text: string): [string, number][] => {
    try {
      const o = JSON.parse(text || "{}") as Record<string, number>;
      return Object.keys(o).map((k) => [k, Number(o[k]) || 0] as [string, number]);
    } catch {
      return [];
    }
  };
  return searchRows(values)
    .filter((r) => r.event_id)
    .map((r) => ({
      id: r.event_id,
      name: r.name || r.event_id,
      date: (r.date || "").slice(0, 10),
      lines: Number(r.lines) || 0,
      total: Number(r.total) || 0,
      byType: sums(r.by_type),
      byLineItem: sums(r.by_line_item),
    }));
}

interface SearchPage {
  lines: SearchLine[];
  groups: Record<string, string>; // category -> group
  categories: string[];
  events: EventRow[];
  charges: { key: string; name: string }[]; // the recurring charges you track, to count a line with
  ascribed: boolean; // false for a Reports tab from before lines carried their recurring charge and source
}

// a tab's rows by column name (edits.ts has the same, but this file stands alone under Node)
function searchRows(values: unknown[][]): Record<string, string>[] {
  if (!values.length) return [];
  const header = values[0].map((h) => String(h).trim());
  return values.slice(1).map((v) => {
    const r: Record<string, string> = {};
    header.forEach((h, i) => {
      if (h) r[h] = String(v[i] ?? "").trim();
    });
    return r;
  });
}

function searchPage(
  categorized: unknown[][],
  categories: unknown[][],
  subscriptions: unknown[][],
  happened: unknown[][] = [],
): SearchPage {
  const rows = searchRows(categorized).filter((r) => r.txn_id);
  const events = eventRows(happened);
  const eventName: Record<string, string> = {};
  events.forEach((e) => {
    eventName[e.id] = e.name;
  });
  const lines: SearchLine[] = rows.map((r) => {
    const items = parseItems(r.items || "")
      .map((i) => i[1])
      .join("; ");
    return {
      id: r.txn_id || "",
      date: (r.date || "").slice(0, 10),
      account: r.account_id || "",
      payee: r.payee_text || r.payee_raw || "",
      raw: r.payee_raw || "",
      amount: Number(r.amount) || 0,
      category: r.category || "",
      split: r.splits || "",
      items,
      key: r.key || "",
      note: r.note || "",
      oneOff: (r.one_off || "").toUpperCase() === "TRUE",
      decidedBy: r.decided_by || "",
      status: r.status || "",
      recurring: r.recurring || "",
      recurringName: r.recurring_name || r.recurring || "",
      recurringCounts: r.recurring_counts === "yes",
      source: r.source || "",
      doc: r.doc_id || "",
      type: r.type || r.category || "",
      typeSplit: r.type_splits || r.splits || "",
      typeBy: r.type_by || "",
      ownerBy: r.owner_by || "",
      needsOwner: r.owner_by === "ask",
      event: r.event ? eventName[r.event] || r.event : "",
      eventId: r.event || "",
    };
  });
  lines.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? -1 : 1));
  const groups: Record<string, string> = {};
  const names: string[] = [];
  searchRows(categories).forEach((c) => {
    if (!c.category) return;
    groups[c.category] = c.group || "";
    names.push(c.category);
  });
  const charges = searchRows(subscriptions)
    .filter((s) => s.key)
    .map((s) => ({ key: s.key, name: s.name || s.key }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const header = (categorized[0] || []).map((h) => String(h).trim());
  return { lines, groups, categories: names.sort(), events, charges, ascribed: header.indexOf("recurring") >= 0 };
}

/** The tables the answers about lines are made from, as Reports has them (a header, then a row per record). */
interface LineTables {
  categorized: unknown[][];
  events: unknown[][];
  editor_categories: unknown[][];
  subscriptions: unknown[][];
}

// (var, as the other names the server and the page share: a global of the script whichever file asks for it)
var LINE_TABLES = ["categorized", "events", "editor_categories", "subscriptions"];

/**
 * What each reader of lines answers, from the tables. The server's readers and the page's memory both ask here:
 * the page from the tables it holds, the server (for a page that does not hold them yet) from the tabs it reads
 * for that one answer. So an answer is the same wherever it is made. A reader that cannot do without the lines
 * says so.
 */
var LINE_ANSWERS = {
  getSearch: (t: LineTables): SearchPage => searchPage(t.categorized, t.editor_categories, t.subscriptions, t.events),
  getTransaction: (t: LineTables, id: string): Line | null => findLine(linesOrSay(t), String(id || "").trim()),
  getReviewLines: (t: LineTables, key: string, who?: boolean): ReviewLine[] =>
    reviewLines(linesOrSay(t), String(key || "").trim(), [], !!who),
  getTransactions: (t: LineTables, period: string, categories: string[], through?: string): Txn[] =>
    transactionsFor(parseTransactions(linesOrSay(t)), period, categories, through || ""),
  getLines: (t: LineTables, from: string, to: string, categories: string[], groups: string[], types?: string[]): Txn[] =>
    linesBetween(
      parseTransactions(t.categorized, t.events),
      from,
      to,
      categories.concat(categoriesOf(t.editor_categories, groups)),
      types || [],
    ),
};

/** The lines table, or the reason there is none. */
function linesOrSay(t: LineTables): unknown[][] {
  if (!t.categorized.length) throw new Error("The Reports categorized tab is empty: run compute first.");
  return t.categorized;
}

/** What the page's memory is checked against (code.ts getFresh): the runs Reports holds, and the saved change sets
 * that wait. */
interface Fresh {
  run: string;
  saved: string;
}

/** Which runs a run log holds, as one word: each stage's run and when, in the log's order ("" for no log). */
function runStamp(log: unknown[][]): string {
  return log
    .slice(1)
    .map((r) => [r[2], r[0], r[1]].map((c) => String(c ?? "").trim()).join(":"))
    .filter((r) => r !== "::")
    .join("|");
}
