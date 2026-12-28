/**
 * Reports rows to chart data. Pure functions, no Apps Script calls, so they run
 * the same in Apps Script (where every file shares one global scope) and under
 * Node in the tests, which evaluate the compiled file and pick the functions out.
 *
 * The Reports "flows" tab has one row per period, level, source and target
 * (see flows.py). A Sankey chart wants [source, target, amount] rows with
 * positive amounts, each pair once, and no cycles (Google's Sankey refuses a
 * chart with one).
 */

interface FlowRow {
  period: string;
  level: string;
  source: string;
  target: string;
  amount: number;
}

type SankeyRow = [string, string, number];

const FLOW_COLUMNS = ["period", "level", "source", "target", "amount"];

/** The tab's values (header first) to rows; rows with a missing field are skipped. */
function parseRows(values: unknown[][]): FlowRow[] {
  if (!values.length) return [];
  const header = values[0].map((h) => String(h).trim());
  const at = FLOW_COLUMNS.map((c) => header.indexOf(c));
  if (at.some((i) => i < 0)) {
    throw new Error(`flows tab is missing columns: ${FLOW_COLUMNS.filter((_, n) => at[n] < 0).join(", ")}`);
  }
  const rows: FlowRow[] = [];
  for (const v of values.slice(1)) {
    const [period, level, source, target] = at.slice(0, 4).map((i) => String(v[i] ?? "").trim());
    const amount = Number(v[at[4]]);
    if (period && level && source && target) rows.push({ period, level, source, target, amount });
  }
  return rows;
}

/**
 * Periods present, newest year first; within a year: the year, its monthly average, then its months
 * newest first ("2026", "2026 monthly average", "2026-10", "2026-09", ...).
 */
function periods(rows: FlowRow[]): string[] {
  const rank = (p: string): number => (p.length === 4 ? 0 : p.indexOf(" ") > 0 ? 1 : 2);
  return Array.from(new Set(rows.map((r) => r.period))).sort((a, b) => {
    const year = b.slice(0, 4).localeCompare(a.slice(0, 4));
    if (year !== 0) return year;
    const r = rank(a) - rank(b);
    return r !== 0 ? r : b.localeCompare(a);
  });
}

function roundCents(x: number): number {
  return Math.round(x * 100) / 100;
}

/** Whether target already reaches source through the edges kept so far. */
function reaches(edges: Map<string, Set<string>>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const node = stack.pop() as string;
    if (node === to) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const next of edges.get(node) ?? []) stack.push(next);
  }
  return false;
}

/**
 * The Sankey rows for one period and level: amounts summed per pair, rounded to
 * cents, zero, negative and self-loop rows dropped, biggest first. An edge that
 * would close a cycle is dropped (the smaller one, since edges are added
 * biggest first); dropped lists them so the page can say so.
 */
function toSankeyRows(rows: FlowRow[], period: string, level: string): { rows: SankeyRow[]; dropped: SankeyRow[] } {
  const sums = new Map<string, number>();
  for (const r of rows) {
    if (r.period !== period || r.level !== level || r.source === r.target) continue;
    if (!Number.isFinite(r.amount)) continue;
    const key = JSON.stringify([r.source, r.target]);
    sums.set(key, (sums.get(key) ?? 0) + r.amount);
  }
  const candidates: SankeyRow[] = [];
  for (const [key, total] of sums) {
    const amount = roundCents(total);
    if (amount > 0) {
      const [source, target] = JSON.parse(key) as [string, string];
      candidates.push([source, target, amount]);
    }
  }
  candidates.sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const edges = new Map<string, Set<string>>();
  const kept: SankeyRow[] = [];
  const dropped: SankeyRow[] = [];
  for (const row of candidates) {
    const [source, target] = row;
    if (reaches(edges, target, source)) {
      dropped.push(row);
      continue;
    }
    if (!edges.has(source)) edges.set(source, new Set());
    (edges.get(source) as Set<string>).add(target);
    kept.push(row);
  }
  return { rows: kept, dropped };
}

interface NodeTotal {
  name: string;
  into: number;
  out: number;
  total: number;
}

/**
 * Each node's money in and out across the chart's rows, biggest first. A node's total is the larger
 * of the two: everything a source sent, everything a sink received, what passed through a node in the
 * middle (in and out differ there only by rounding).
 */
function nodeTotals(rows: SankeyRow[]): NodeTotal[] {
  const by = new Map<string, NodeTotal>();
  const at = (name: string): NodeTotal => {
    let t = by.get(name);
    if (!t) {
      t = { name, into: 0, out: 0, total: 0 };
      by.set(name, t);
    }
    return t;
  };
  for (const [source, target, amount] of rows) {
    at(source).out += amount;
    at(target).into += amount;
  }
  const out = Array.from(by.values()).map((t) => {
    const into = roundCents(t.into);
    const sent = roundCents(t.out);
    return { name: t.name, into, out: sent, total: Math.max(into, sent) };
  });
  return out.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------------------------
// Budget against actuals. The Reports "budget_vs_actual" tab has one row per month and category:
// target and actual (spending, positive), with the category's group and the line's priority (see
// budget.py). The "categorized" tab has one row per transaction, a split charge carrying its parts
// in splits ("household -20.00; food -5.50").

interface BudgetRow {
  month: string;
  category: string;
  group: string;
  priority: string;
  target: number;
  actual: number;
}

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

const BUDGET_COLUMNS = ["month", "category", "group", "priority", "target", "actual"];
const TXN_COLUMNS = ["date", "account_id", "amount", "payee_raw", "payee_text", "category", "splits", "txn_id"];
const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

function columnsAt(values: unknown[][], wanted: string[], tab: string): number[] {
  const header = values[0].map((h) => String(h).trim());
  const at = wanted.map((c) => header.indexOf(c));
  if (at.some((i) => i < 0)) {
    throw new Error(`${tab} tab is missing columns: ${wanted.filter((_, n) => at[n] < 0).join(", ")}`);
  }
  return at;
}

function parseBudget(values: unknown[][]): BudgetRow[] {
  if (!values.length) return [];
  const at = columnsAt(values, BUDGET_COLUMNS, "budget_vs_actual");
  const rows: BudgetRow[] = [];
  for (const v of values.slice(1)) {
    const [month, category, group, priority] = at.slice(0, 4).map((i) => String(v[i] ?? "").trim());
    const target = Number(v[at[4]]) || 0;
    const actual = Number(v[at[5]]) || 0;
    if (month && category) rows.push({ month, category, group, priority, target, actual });
  }
  return rows;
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

/** The period's transactions in these categories, biggest spending first. */
// The Budget page's book (budgetview.ts shapes it, in the page and in tests).
/** The BudgetBook from the Reports tabs budget_vs_actual, daily_actuals, subscription_months and editor_categories. */
function budgetBook(
  budgetValues: unknown[][],
  dailyValues: unknown[][],
  recurringValues: unknown[][],
  categoryValues: unknown[][],
  lineValues: unknown[][] = [],
  flowValues: unknown[][] = [],
  givingValues: unknown[][] = [],
  fundValues: unknown[][] = [],
  typeValues: unknown[][] = [],
): BudgetBook {
  const book: BudgetBook = { targets: [], days: [], groups: {}, recurring: [], lineTargets: [], income: [] };
  for (const r of parseBudget(budgetValues)) {
    if (r.group) book.groups[r.category] = r.group;
    if (r.target) book.targets.push({ month: r.month, category: r.category, priority: r.priority, target: r.target });
  }
  if (categoryValues.length) {
    const [category, group] = columnsAt(categoryValues, ["category", "group"], "editor_categories");
    for (const v of categoryValues.slice(1)) {
      const c = String(v[category] ?? "").trim();
      if (c && String(v[group] ?? "").trim()) book.groups[c] = String(v[group]).trim();
    }
    const loan = categoryValues[0].indexOf("loan"); // a Reports tab from before 0.60 has no loan column
    if (loan >= 0) {
      book.loans = {};
      for (const v of categoryValues.slice(1)) {
        const c = String(v[category] ?? "").trim();
        if (c && String(v[loan] ?? "").trim()) book.loans[c] = String(v[loan]).trim();
      }
    }
  }
  if (dailyValues.length) {
    const [date, category, spend] = columnsAt(dailyValues, ["date", "category", "spend"], "daily_actuals");
    for (const v of dailyValues.slice(1)) {
      const d = String(v[date] ?? "").slice(0, 10),
        c = String(v[category] ?? "").trim(),
        n = Number(v[spend]) || 0;
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && c && n) book.days.push([d, c, n]);
    }
    const once = dailyValues[0].indexOf("one_off"); // a Reports tab from before 0.63 has no one_off column
    if (once >= 0) {
      book.oneOffs = [];
      for (const v of dailyValues.slice(1)) {
        const n = Number(v[once]) || 0;
        if (n) book.oneOffs.push([String(v[date] ?? "").slice(0, 10), String(v[category] ?? "").trim(), n]);
      }
    }
  }
  if (typeValues.length > 1) {
    // spending asks which budget line, by what was bought (daily_types): absent before types
    const [date, category, kind, spend, once] = columnsAt(
      typeValues,
      ["date", "category", "type", "spend", "one_off"],
      "daily_types",
    );
    book.types = [];
    for (const v of typeValues.slice(1)) {
      const d = String(v[date] ?? "").slice(0, 10),
        c = String(v[category] ?? "").trim(),
        t = String(v[kind] ?? "").trim(),
        n = Number(v[spend]) || 0;
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && c && t && n) book.types.push([d, c, t, n, Number(v[once]) || 0]);
    }
  }
  if (recurringValues.length) {
    const [month, key, category, expected, actual] = columnsAt(
      recurringValues,
      ["month", "key", "category", "expected", "actual"],
      "subscription_months",
    );
    for (const v of recurringValues.slice(1)) {
      const want = String(v[expected] ?? "");
      book.recurring.push({
        month: String(v[month] ?? ""),
        key: String(v[key] ?? ""),
        category: String(v[category] ?? ""),
        expected: want === "" ? null : Number(want),
        actual: Number(v[actual]) || 0,
      });
    }
  }
  if (flowValues.length) {
    // what came in each month, from the flows report's group level: net pay, and other income
    const [period, level, source, target, amount] = columnsAt(
      flowValues,
      ["period", "level", "source", "target", "amount"],
      "flows",
    );
    const byMonth = new Map<string, { month: string; pay: number; other: number }>();
    for (const v of flowValues.slice(1)) {
      const month = String(v[period] ?? "");
      if (!/^\d{4}-\d{2}$/.test(month) || v[level] !== "group" || v[target] !== "accounts") continue;
      const kind = v[source] === "net pay" ? "pay" : v[source] === "other income" ? "other" : "";
      if (!kind) continue;
      if (!byMonth.has(month)) byMonth.set(month, { month, pay: 0, other: 0 });
      byMonth.get(month)![kind] += Number(v[amount]) || 0;
    }
    book.income = Array.from(byMonth.values());
  }
  if (lineValues.length) {
    const [month, line, category, target] = columnsAt(lineValues, ["month", "line", "category", "target"], "budget_targets");
    for (const v of lineValues.slice(1)) {
      const n = Number(v[target]) || 0;
      if (n)
        book.lineTargets!.push({
          month: String(v[month] ?? ""),
          line: String(v[line] ?? ""),
          category: String(v[category] ?? ""),
          target: n,
        });
    }
  }
  if (fundValues.length) {
    // each annual (sinking fund) line's running balance at each month's end (budget.sinking_funds)
    const [month, line, category, balance] = columnsAt(fundValues, ["month", "line", "category", "balance"], "sinking_funds");
    const head = fundValues[0].map(String);
    const setAside = head.indexOf("set_aside"),
      spentAt = head.indexOf("spent"); // older Reports have the balance only
    book.funds = [];
    for (const v of fundValues.slice(1)) {
      const m = String(v[month] ?? "");
      if (/^\d{4}-\d{2}$/.test(m))
        book.funds.push({
          month: m,
          line: String(v[line] ?? ""),
          category: String(v[category] ?? ""),
          balance: Number(v[balance]) || 0,
          ...(setAside >= 0 ? { set_aside: Number(v[setAside]) || 0 } : {}),
          ...(spentAt >= 0 ? { spent: Number(v[spentAt]) || 0 } : {}),
        });
    }
  }
  if (givingValues.length) {
    // each month's gifts by recipient (giving.py), and whether the recipient is deductible
    const [month, key, name, category, given, gifts, deductible] = columnsAt(
      givingValues,
      ["month", "key", "name", "category", "given", "gifts", "deductible"],
      "giving",
    );
    book.giving = [];
    for (const v of givingValues.slice(1)) {
      const n = Number(v[given]) || 0;
      if (!n) continue;
      book.giving.push({
        month: String(v[month] ?? ""),
        key: String(v[key] ?? ""),
        name: String(v[name] ?? "") || String(v[key] ?? ""),
        category: String(v[category] ?? ""),
        given: n,
        gifts: Number(v[gifts]) || 0,
        deductible: String(v[deductible] ?? ""),
      });
    }
  }
  return book;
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

/**
 * The status page: the latest run of each stage (ingest, compute) from the Reports tabs run_log (its
 * summary, as JSON) and run_notes (every line it printed), and what in them needs the owner.
 */
interface StageRun {
  stage: string;
  runId: string;
  at: string;
  summary: Record<string, unknown>;
  lines: string[];
  levels: string[]; // each line's level (INFO, WARN, ERROR), "INFO" where Reports kept none
}

interface AttentionItem {
  title: string;
  detail: string;
  date?: string; // YYYY-MM-DD, worded by the page, when the thing has a day
  link?: string; // where it opens: "budget:<category>" for a line item's drawer, "charge:<key>" for a charge's
  under?: string; // what heads it in the list, when the list has headings: a download's institution
  underNote?: string; // what is said once under that heading: the file every account of the institution takes
}

interface Attention {
  key: string; // the summary count it comes from ("inbox_unread" for inbox files)
  label: string; // what the count counts, in words ("lines need a category")
  count: number;
  note: string; // one sentence more, from the reports ("" when there is nothing to add)
  items: AttentionItem[]; // the things themselves, when the reports list them (each download due)
  detail: string[]; // the log lines that say more, for a check with no items
  flags: string[]; // the log lines about it, marked in the run's log
  action: string; // the Edit tab that answers it, or ""
}

interface Breakdown {
  label: string;
  count: number;
  kind: string; // "decided", "waiting" or "open"
}

/** A warning or an error in the last runs that no card speaks for. */
interface Warned {
  stage: string;
  level: string; // WARN or ERROR
  line: string;
}

interface Status {
  stages: StageRun[];
  attention: Attention[];
  warnings: Warned[]; // so that nothing the engine raised stays only in its log
  stale: boolean; // compute has not run since the last ingest
  // the release that made these reports and the one these views were built from ("" when it isn't known), and
  // what to do when they differ ("" when they agree)
  versions: { engine: string; views: string; note: string };
  // when the receipt exporter last finished a run and the receipts of the week before, as the last compute read
  // them from its status file; null when it has never said (or there is none)
  exporter: { ranAt: string; receipts7d: number } | null;
  projection: [string, number][]; // scenario, owe (positive) or refund (negative)
  projectionYear: string;
  wiProjection: number | null; // Wisconsin, owed (positive) or refund (negative)
  categories: { since: string; total: number; segments: Breakdown[] } | null; // how lines were categorized
}

const RUN_LOG_COLUMNS = ["run_id", "computed_at", "stage", "detail"];
const RUN_NOTES_COLUMNS = ["run_id", "stage", "at", "n", "message"];
// a compute summary count that needs the owner when it is not zero: key, what it counts (for one, then for more),
// the lines that say more (what they start with, or a pattern), and what answers it: an Edit tab, or
// "view:<view>" or "view:<view>/<part of it>"
const CHECKS: [string, string, string, string | RegExp, string][] = [
  // a card's action names where it is answered and, after "?", what to find there: the things the card counts,
  // not the whole list (list.ts listFound)
  ["review_open_lines", "line needs a category", "lines need a category", "categories since", "review?asks=category"],
  ["review_unowned_lines", "line needs a line item", "lines need a line item", "owners:", "review?asks=owner"],
  // a vest withheld at another rate than the election in force that day (projection.vest_rate_checks)
  [
    "vest_rate_mismatches",
    "vest was withheld at another rate than elected",
    "vests were withheld at another rate than elected",
    "vest rate:",
    "view:equity",
  ],
  // a care line counts toward no credit until someone says whether it was so a parent could work (taxuse.py)
  [
    "care_unmarked_lines",
    "care line is not marked tax eligible or not",
    "care lines are not marked tax eligible or not",
    "care:",
    "merchants?waiting=yes",
  ],
  ["downloads_due", "download due", "downloads due", "coverage:", ""],
  [
    "receipts_missing",
    "history's emailed receipts stopped coming",
    "histories' emailed receipts stopped coming",
    "receipts:",
    "",
  ],
  // as the last compute saw it; the weekly email looks at the exporter's own word each Saturday
  ["exporter_late", "receipt exporter has not run lately", "receipt exporters have not run lately", /^receipt exporter: it /, ""],
  ["balances_off", "balance disagrees with the ledger", "balances disagree with the ledger", "balance_check:", ""],
  ["stubs_missing", "pay deposit has no stub", "pay deposits have no stub", "paychecks:", ""],
  ["pay_not_deposited", "pay stub has no deposit", "pay stubs have no deposit", "paychecks:", ""],
  [
    "possible_duplicates",
    "transaction may be a duplicate",
    "transactions may be duplicates",
    "possible_duplicates:",
    "duplicates",
  ],
  ["tax_check_mismatches", "filed tax line disagrees", "filed tax lines disagree", "tax_check:", ""],
  [
    "pay_mismatches",
    "run of paychecks disagrees with your jobs",
    "runs of paychecks disagree with your jobs",
    "pay_check:",
    "view:jobs",
  ],
  [
    "subscription_price_changes",
    "recurring charge changed price",
    "recurring charges changed price",
    "recurring charge: ",
    "view:recurring",
  ],
  ["tax_sources_unfiled", "tax value has no source PDF filed", "tax values have no source PDF filed", "tax_sources:", ""],
  [
    "withholding_unexplained",
    "federal withholding stub is unexplained",
    "federal withholding stubs are unexplained",
    "withholding_backtest:",
    "withholding",
  ],
  [
    "wi_withholding_unexplained",
    "Wisconsin withholding stub is unexplained",
    "Wisconsin withholding stubs are unexplained",
    "wi_withholding_backtest:",
    "withholding",
  ],
  [
    "pa_withholding_unexplained",
    "Pennsylvania withholding stub is unexplained",
    "Pennsylvania withholding stubs are unexplained",
    "pa_withholding_backtest:",
    "",
  ],
  [
    "funds_unclassified",
    "held fund has no asset class",
    "held funds have no asset class",
    /^valuation: [\d,]+ held funds? ha(s|ve) no asset class/,
    "view:investments/accounts",
  ],
  ["mismatches", "legacy month disagrees", "legacy months disagree", "legacy check", ""],
  ["legacy_uncategorized", "legacy line has no category", "legacy lines have no category", "legacy check", ""],
  ["transfers_unmatched", "transfer has no partner", "transfers have no partner", "transfers:", "review"],
  ["alerts_unassigned", "alert has no one to email", "alerts have no one to email", "alerts:", "alerts?unchosen=yes"],
];
const UNREAD = ["error", "unrecognized", "failed"]; // inbox file statuses that leave a file in the inbox
// who decided a line (categorize.py's decided_by), in the breakdown's words; any other is an order history
const DECIDED_BY: Record<string, string> = {
  "your decision": "Your answers",
  you: "Your answers",
  "you, split": "Your answers",
  rule: "Payee rules",
  "transfer pair": "Transfers",
  model: "Model",
  "old books": "Old books",
};
const DUE = ["due", "never downloaded"];

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

function sumOf(counts: unknown): number {
  return counts && typeof counts === "object"
    ? Object.values(counts as Record<string, unknown>).reduce((a: number, v) => a + (Number(v) || 0), 0)
    : 0;
}

/** Lines since REVIEW_FROM by how they were decided, waiting for a download, and open, biggest first. */
function categoryBreakdown(summary: Record<string, unknown>): Status["categories"] {
  const c = summary.categories as
    { since?: string; decided?: Record<string, number>; waiting?: Record<string, number>; open_lines?: number } | undefined;
  if (!c) return null;
  const by = new Map<string, number>();
  for (const [who, n] of Object.entries(c.decided || {})) {
    const label = DECIDED_BY[who] ?? "Receipts and order histories";
    by.set(label, (by.get(label) || 0) + Number(n));
  }
  const segments: Breakdown[] = Array.from(by.entries())
    .map(([label, count]) => ({ label, count, kind: "decided" }))
    .sort((a, b) => b.count - a.count);
  const waiting = sumOf(c.waiting);
  if (waiting) segments.push({ label: "Waiting for a download", count: waiting, kind: "waiting" });
  if (c.open_lines) segments.push({ label: "Waiting for you", count: Number(c.open_lines), kind: "open" });
  return { since: String(c.since || ""), total: segments.reduce((a, s) => a + s.count, 0), segments };
}

/** The downloads due, from Reports coverage: each source with how far it reaches and what waits for it. */
const CHANGED_KEY = "subscription_price_changes";
const CHANGED_PREFIX = "recurring charge: ";

/** Each recurring charge that changed price lately, from compute's notes ("recurring charge: <key> now <change>"),
 * opening its own drawer, where the line that set the new price can be marked not part of it. */
function priceChangeItems(lines: string[]): AttentionItem[] {
  return lines
    .filter((l) => l.startsWith(CHANGED_PREFIX))
    .map((l) => {
      const rest = l.slice(CHANGED_PREFIX.length);
      const at = rest.indexOf(" now ");
      const key = (at >= 0 ? rest.slice(0, at) : rest).trim();
      return { title: key, detail: at >= 0 ? "Now " + rest.slice(at + 5).trim() : "", link: "charge:" + key };
    })
    .filter((i) => i.title);
}

// What heads a download with no institution, as the weekly email has it (nudges.py): a history of orders, and
// an account whose institution the ledger doesn't say. A history that comes by email (kind email) is never a
// download: its status is never due.
const DOWNLOAD_HISTORIES = "Order histories";
const DOWNLOAD_NO_INSTITUTION = "Institution not set";

function downloadsDue(coverage: unknown[][]): AttentionItem[] {
  if (!coverage.length) return [];
  const header = coverage[0].map((h) => String(h).trim());
  const col = (v: unknown[], name: string): string => String(v[header.indexOf(name)] ?? "").trim();
  const headed = header.indexOf("institution") >= 0; // a table from before institutions were in it has no headings
  const has = (name: string) => header.indexOf(name) >= 0;
  const last = (under: string) => (under === DOWNLOAD_HISTORIES ? 2 : under === DOWNLOAD_NO_INSTITUTION ? 1 : 0);
  const underOf = (v: unknown[]) =>
    col(v, "kind") === "account" ? col(v, "institution") || DOWNLOAD_NO_INSTITUTION : DOWNLOAD_HISTORIES;
  const due = coverage.slice(1).filter((v) => DUE.indexOf(col(v, "status")) >= 0);
  // one institution's accounts together and in order, the institutions in order, then the histories
  if (headed)
    due.sort((a, b) => {
      const x = underOf(a);
      const y = underOf(b);
      const p = col(a, "source");
      const q = col(b, "source");
      return last(x) - last(y) || x.toLowerCase().localeCompare(y.toLowerCase()) || (p < q ? -1 : p > q ? 1 : 0);
    });
  return due.map((v): AttentionItem => {
    const newest = col(v, "newest").slice(0, 10);
    const age = Number(col(v, "age_days"));
    const waiting = Number(col(v, "waiting_lines")) || 0;
    const reach = newest
      ? `Has everything through ${newest}` + (age ? `, ${plural(age, "day", "days")} ago` : "")
      : "Never downloaded";
    const source = col(v, "source");
    // the file to get, and its name: once under the institution when all its accounts take the same
    const once = headed && has("institution_download") ? col(v, "institution_download") : "";
    const how = once || !has("download") ? "" : col(v, "download");
    const item: AttentionItem = {
      // as a person knows it (an account's id and its last four, a company's name), when the table says
      title: (has("name") && col(v, "name")) || source.charAt(0).toUpperCase() + source.slice(1),
      detail: reach + (waiting ? `; ${plural(waiting, "line waits", "lines wait")} for it` : "") + (how ? `. ${how}` : ""),
    };
    if (headed) item.under = underOf(v);
    if (once) item.underNote = once;
    return item;
  });
}

/** The review queue's questions in words: how many, and how many are whole merchants. */
function reviewNote(review: unknown[][]): string {
  if (!review.length) return "";
  const kind = review[0].map((h) => String(h).trim()).indexOf("kind");
  const rows = review.slice(1);
  if (!rows.length) return "";
  const of = (...kinds: string[]): number => (kind < 0 ? 0 : rows.filter((v) => kinds.indexOf(String(v[kind])) >= 0).length);
  const merchants = of("payee");
  const whose = of("owner", "owner_line"); // who a line of an owned type was for (owners.py)
  return (
    `${plural(rows.length, "question", "questions")}: ${plural(merchants, "merchant", "merchants")} answered once for all their lines, ` +
    `${plural(rows.length - merchants - whose, "single line", "single lines")}` +
    (whose ? `, ${whose} asking which line item` : "") +
    "."
  );
}

/** -1, 0 or 1 as release a is older than, the same as or newer than b; null when either isn't numbers and dots. */
function compareReleases(a: string, b: string): number | null {
  const parts = (v: string): number[] | null => (/^\d+(\.\d+)*$/.test(v.trim()) ? v.trim().split(".").map(Number) : null);
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** What to do when the engine that made the reports and these views are different releases; "" when they agree
 * or either isn't known. */
function versionNote(engine: string, views: string): string {
  const order = compareReleases(engine, views);
  if (!order) return "";
  return order < 0
    ? `These views are ${views} and the reports were made by engine ${engine}, so what is new here may be empty. ` +
        "Run all in the engine notebook: it installs the newest tagged release."
    : `The reports were made by engine ${engine} and these views are ${views}, so what is new in the reports may not show. ` +
        "Deploy the views from that release (tools/release.mjs).";
}

/** The things a check found, as compute listed them in its summary (things: {check: [{title, detail, link}]}). */
function thingsOf(summary: Record<string, unknown>, key: string): AttentionItem[] {
  const all = summary.things;
  const found = all && typeof all === "object" ? (all as Record<string, unknown>)[key] : null;
  if (!Array.isArray(found)) return [];
  return found
    .filter((t): t is Record<string, unknown> => !!t && typeof t === "object")
    .map((t) => {
      const item: AttentionItem = { title: String(t.title ?? ""), detail: String(t.detail ?? "") };
      if (t.link) item.link = String(t.link);
      if (t.date) item.date = String(t.date);
      return item;
    })
    .filter((i) => i.title);
}

function exporterOf(said: unknown): { ranAt: string; receipts7d: number } | null {
  if (!said || typeof said !== "object") return null;
  const s = said as { ran_at?: unknown; receipts_7d?: unknown };
  const ranAt = String(s.ran_at ?? "");
  return /^\d{4}-\d{2}-\d{2}/.test(ranAt) ? { ranAt, receipts7d: Number(s.receipts_7d) || 0 } : null;
}

/** The lines a check's card speaks for: each line that says it, and the indented lines under it (they belong
 * to the line above, as the engine log shows them). */
function linesAbout(lines: string[], says: string | RegExp): string[] {
  const out: string[] = [];
  let under = false;
  for (const l of lines) {
    if (/^\s/.test(l)) {
      if (under) out.push(l);
      continue;
    }
    under = typeof says === "string" ? l.startsWith(says) : says.test(l);
    if (under) out.push(l);
  }
  return out;
}

/**
 * The status page from run_log and run_notes, and, when given, Reports coverage (for the downloads due) and
 * editor_review (for how the review questions split).
 */
function parseStatus(
  runLog: unknown[][],
  notes: unknown[][],
  coverage: unknown[][] = [],
  review: unknown[][] = [],
  checks: unknown[][] = [],
): Status {
  const runs: StageRun[] = [];
  if (runLog.length) {
    const [id, at, stage, detail] = columnsAt(runLog, RUN_LOG_COLUMNS, "run_log");
    for (const v of runLog.slice(1)) {
      const name = String(v[stage] ?? "").trim();
      if (name !== "ingest" && name !== "compute" && name !== "run") continue; // an older run_log row ("versions")
      let summary: Record<string, unknown> = {};
      try {
        summary = JSON.parse(String(v[detail] ?? "")) as Record<string, unknown>;
      } catch (e) {
        summary = {}; // a summary from before the status page: no counts to show
      }
      runs.push({ stage: name, runId: String(v[id] ?? ""), at: String(v[at] ?? ""), summary, lines: [], levels: [] });
    }
  }
  if (notes.length) {
    const [id, stage, , n, message] = columnsAt(notes, RUN_NOTES_COLUMNS, "run_notes");
    const level = notes[0].map((h) => String(h).trim()).indexOf("level"); // kept since 0.40
    const sorted = notes
      .slice(1)
      .slice()
      .sort((a, b) => Number(a[n]) - Number(b[n]));
    for (const v of sorted) {
      const run = runs.find((r) => r.stage === String(v[stage] ?? "").trim() && r.runId === String(v[id] ?? ""));
      if (run) {
        run.lines.push(String(v[message] ?? ""));
        run.levels.push(level >= 0 && String(v[level] ?? "").trim() ? String(v[level]).trim() : "INFO");
      }
    }
  }
  const order: Record<string, number> = { run: 0, ingest: 1, compute: 2 };
  runs.sort((a, b) => order[a.stage] - order[b.stage]);
  const whole = runs.find((r) => r.stage === "run");
  const ingest = runs.find((r) => r.stage === "ingest");
  const compute = runs.find((r) => r.stage === "compute");
  const attention: Attention[] = [];
  const failed = whole
    ? ((whole.summary.stages as { stage?: string; status?: string; result?: string }[] | undefined) || []).filter(
        (s) => s.status === "failed",
      )
    : [];
  if (failed.length) {
    attention.push({
      key: "stages_failed",
      label: failed.length === 1 ? "engine stage failed" : "engine stages failed",
      count: failed.length,
      note: "The Engine log says where.",
      detail: [],
      action: "",
      // its errors, and the two lines a failed stage leaves at WARN: the run going on without it, a stage not run
      flags: whole
        ? whole.lines.filter(
            (l, i) =>
              whole.levels[i] === "ERROR" ||
              (whole.levels[i] === "WARN" && /: the run goes on without it$|\snot run\s*$/.test(l)),
          )
        : [],
      items: failed.map((s) => ({ title: String(s.stage), detail: String(s.result || "") })),
    });
  }
  if (ingest) {
    const files = (ingest.summary.files as { file?: string; status?: string; reason?: string }[] | undefined) || [];
    const unread = files.filter((f) => UNREAD.indexOf(String(f.status)) >= 0);
    if (unread.length) {
      attention.push({
        key: "inbox_unread",
        label: unread.length === 1 ? "inbox file was not read" : "inbox files were not read",
        count: unread.length,
        note: "",
        detail: [],
        flags: ingest.lines.filter((l) => unread.some((f) => f.file && l.indexOf(String(f.file)) >= 0)),
        items: unread.map((f) => ({ title: String(f.file), detail: f.reason || String(f.status) })),
        action: "",
      });
    }
  }
  if (compute) {
    for (const [key, one, many, prefix, action] of CHECKS) {
      const count = Number(compute.summary[key] ?? 0);
      if (!count) continue;
      const items =
        key === "downloads_due"
          ? downloadsDue(coverage)
          : key === CHANGED_KEY
            ? priceChangeItems(compute.lines)
            : thingsOf(compute.summary, key);
      let note = "";
      if (key === "review_open_lines") {
        const waiting = sumOf((compute.summary.categories as { waiting?: unknown } | undefined)?.waiting);
        note = [reviewNote(review), waiting ? `${plural(waiting, "more line waits", "more lines wait")} for a download.` : ""]
          .filter(Boolean)
          .join(" ");
      }
      const structured = items.length || key === "review_open_lines";
      const lines = linesAbout(compute.lines, prefix);
      attention.push({
        key,
        label: count === 1 ? one : many,
        count,
        note,
        items,
        // a transfer with no partner opens on its own page from the card; Review, until a run has listed them
        action: key === "transfers_unmatched" && items.length ? "" : action,
        flags: lines,
        detail: structured ? [] : lines,
      });
    }
  }
  const budgetCard = checksAttention(budgetChecks(checks));
  if (budgetCard) attention.push(budgetCard);
  // every warning and error the last runs raised that no card above speaks for
  const spoken = new Set(attention.flatMap((a) => a.flags));
  const warnings: Warned[] = [];
  for (const run of runs)
    run.lines.forEach((line, i) => {
      const level = run.levels[i];
      if ((level === "WARN" || level === "ERROR") && !spoken.has(line))
        warnings.push({ stage: run.stage, level, line: line.trim() });
    });
  const engine = String((compute && compute.summary.version) || (whole && whole.summary.version) || "");
  const projection =
    compute && compute.summary.projection && typeof compute.summary.projection === "object"
      ? Object.entries(compute.summary.projection as Record<string, number>).map(([k, v]) => [k, Number(v)] as [string, number])
      : [];
  return {
    stages: runs,
    attention,
    warnings,
    stale: !!(ingest && compute && ingest.at > compute.at),
    versions: { engine, views: "", note: "" }, // the server says which release it is (getStatus)
    exporter: exporterOf(compute ? compute.summary.exporter : null),
    projection,
    projectionYear: compute && compute.summary.projection_year ? String(compute.summary.projection_year) : "",
    wiProjection: compute && typeof compute.summary.wi_projection === "number" ? Number(compute.summary.wi_projection) : null,
    categories: compute ? categoryBreakdown(compute.summary) : null,
  };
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

/** The Recurring page: the charges you track with their yearly cost, and the total of the ones still charged. */
interface SubscriptionsPage {
  subscriptions: Record<string, string>[];
  total: number;
  computedAt: string;
}

function subscriptionsPage(values: unknown[][]): SubscriptionsPage {
  if (!values.length) return { subscriptions: [], total: 0, computedAt: "" };
  const header = values[0].map((h) => String(h).trim());
  const rows = values
    .slice(1)
    .map((v) => {
      const r: Record<string, string> = {};
      header.forEach((h, i) => {
        if (h && h !== "run_id") r[h] = String(v[i] ?? "").trim();
      });
      return r;
    })
    .filter((r) => r.key);
  const total = rows.filter((r) => r.status !== "stopped").reduce((t, r) => t + (Number(r.yearly) || 0), 0);
  return { subscriptions: rows, total: Math.round(total * 100) / 100, computedAt: "" };
}

interface GiftLine {
  txn_id: string;
  month: string;
  key: string; // the recipient's key, as giving.py sums it
  category: string;
  from_key: string; // the key it came under when that key was said to be the same recipient, else ""
}

/** Each gift line's recipient (the Reports gift_lines tab), so a recipient opens to its gifts. */
function giftLines(values: unknown[][]): GiftLine[] {
  if (!values.length) return [];
  const at = columnsAt(values, ["txn_id", "month", "key", "category"], "gift_lines");
  const from = values[0].map(String).indexOf("from_key"); // older Reports have no merges
  return values
    .slice(1)
    .map((v) => {
      const [txn, month, key, category] = at.map((i) => String(v[i] ?? "").trim());
      return { txn_id: txn, month: month.slice(0, 7), key, category, from_key: from >= 0 ? String(v[from] ?? "").trim() : "" };
    })
    .filter((g) => g.txn_id);
}

interface TargetInput {
  month: string; // the budget month whose target this works out
  line: string;
  category: string;
  rule: string; // trailing, lookback or seasonal
  input: string; // a month its average takes in
  spend: number; // what the category spent there, less the lines marked one-off
  left_out: number; // what those one-off lines spent
  mean: number;
  spread: number; // the months' standard deviation
  sigma: number; // how many spreads are added to the mean
  value: number; // the target the working gives
}

const TARGET_INPUT_COLUMNS = [
  "month",
  "line",
  "category",
  "rule",
  "input",
  "spend",
  "left_out",
  "mean",
  "spread",
  "sigma",
  "value",
];

/** How each floating target was worked out (the Reports target_inputs tab), or null before a run writes it. */
function targetInputs(values: unknown[][]): TargetInput[] | null {
  if (!values.length) return null;
  const at = columnsAt(values, TARGET_INPUT_COLUMNS, "target_inputs");
  return values.slice(1).map((v) => {
    const [month, line, category, rule, input, spend, leftOut, mean, spread, sigma, value] = at.map((i) =>
      String(v[i] ?? "").trim(),
    );
    return {
      month: month.slice(0, 7),
      line,
      category,
      rule,
      input: input.slice(0, 7),
      spend: Number(spend) || 0,
      left_out: Number(leftOut) || 0,
      mean: Number(mean) || 0,
      spread: Number(spread) || 0,
      sigma: Number(sigma) || 0,
      value: Number(value) || 0,
    };
  });
}

interface BudgetCheck {
  check: string; // its fingerprint: what "Looks right" settles (budget_checks.py)
  kind: string; // price_changed or target_high
  about: string; // the charge's key, or the budget line
  category: string; // the line item it sits under
  label: string; // a few words for the status column
  detail: string; // what it rests on, in a sentence or two
  open: string; // what to look at: "charge:<key>", "txn:<id>" or "line:<category>"
}

const BUDGET_CHECK_COLUMNS = ["check", "kind", "about", "category", "label", "detail", "open"];

/** What looks off in the budget (the Reports budget_checks tab), or null before a run has written it. */
function budgetChecks(values: unknown[][]): BudgetCheck[] | null {
  if (!values.length) return null;
  const at = columnsAt(values, BUDGET_CHECK_COLUMNS, "budget_checks");
  return values
    .slice(1)
    .map((v) => {
      const [check, kind, about, category, label, detail, open] = at.map((i) => String(v[i] ?? "").trim());
      return { check, kind, about, category, label, detail, open };
    })
    .filter((c) => c.check && c.category);
}

/** The Status page's card for the budget's checks: each one, opening its line item on the Budget page. */
function checksAttention(checks: BudgetCheck[] | null): Attention | null {
  if (!checks || !checks.length) return null;
  return {
    key: "budget_checks",
    label: checks.length === 1 ? "thing to check on the Budget page" : "things to check on the Budget page",
    count: checks.length,
    note: "Each is a number that may rest on a wrong input; its line item's drawer shows what to look at.",
    detail: [],
    flags: [],
    action: "view:budget",
    items: checks.map((c) => ({ title: c.label, detail: c.detail, link: "budget:" + c.category })),
  };
}

interface ChargeLine {
  key: string; // the recurring charge's merchant key
  txn_id: string;
  date: string;
  spend: number; // what the line spent, positive
  payee: string;
  counts: boolean; // whether it counts toward the charge's price and cadence
  why: string; // why it does not count, or that it sets the latest price; "" otherwise
}

const CHARGE_COLUMNS = ["key", "txn_id", "date", "spend", "payee", "counts", "why"];

/** Every line each recurring charge was matched with, newest first (the Reports recurring_charges tab). */
function chargeLines(values: unknown[][]): ChargeLine[] {
  if (!values.length) return [];
  const at = columnsAt(values, CHARGE_COLUMNS, "recurring_charges");
  return values
    .slice(1)
    .map((v) => {
      const [key, txn, date, spend, payee, counts, why] = at.map((i) => String(v[i] ?? "").trim());
      return {
        key,
        txn_id: txn,
        date: date.slice(0, 10),
        spend: Number(spend) || 0,
        payee,
        counts: counts.toLowerCase() === "yes",
        why,
      };
    })
    .filter((r) => r.key && r.txn_id);
}

/**
 * The flow chart's nodes by what they are to the household, for the cards beside the chart. The cards are about
 * cash; stock has a card of its own, since it is paid in shares, taxed in shares, and only becomes money to spend
 * when it is sold:
 *   income     what was earned in cash: pay, other income
 *   other      money in that wasn't earned: money drawn from savings (shares sold among it, as the bank has it),
 *              money back, cash already in the accounts
 *   taxes      the taxes on cash pay, and tax paid from the accounts
 *   benefits   what pay bought before it was paid out: cover, care, the spending accounts
 *   savings    what was put away from pay: a retirement plan, an HSA
 *   deductions an older report's deductions, which it doesn't say are benefits or savings
 *   went       where the cash ended up: each category, savings, cash left in the accounts
 *   stock      the stock's own lines, in order and signed: vested, less the taxes withheld in shares, the shares
 *              kept; then what the plan's sales brought in, their gain or loss, and whether more was sold than kept
 *   through    the stops on the way (net pay, accounts), each with the amount that passed through
 * A source only sends money on and an end only receives it, so a node's direction says which it is. An item that
 * is several of a stub's lines (a plan's contributions, one benefit for two people) lists them as its parts.
 */
interface FlowItem {
  name: string;
  amount: number;
  parts?: FlowItem[];
}

interface FlowSummary {
  income: FlowItem[];
  other: FlowItem[];
  taxes: FlowItem[];
  benefits: FlowItem[];
  savings: FlowItem[];
  deductions: FlowItem[];
  went: FlowItem[];
  stock: FlowItem[];
  through: FlowItem[];
  earned: number; // cash income and the stock that vested, together: what was earned in all (0 with no stock)
  stockTax: number; // the taxes withheld from vests, in shares
}

const TAX_NODES = ["federal tax", "state tax", "social security", "medicare", "taxes"];
const BENEFIT = "benefit: ";
const SAVING = "saving: ";
const GROUP_BENEFITS = "benefits";
const GROUP_SAVINGS = "retirement and HSA";
const OLD_DEDUCTIONS = ["pre-tax deductions", "post-tax deductions"];
const FROM_SAVINGS = "from savings";
const LOSSES = "capital losses";
const GAINS = "capital gains";
const GAINS_KEPT = "capital gains (to savings)";
const STOCK_PAY = "stock vested (";
const STOCK_TAX = "stock: withheld for taxes";
const SHARES_KEPT = "stock: shares kept";
const STOCK_SOLD = "stock: sold";

function notEarned(name: string): boolean {
  return (
    name === FROM_SAVINGS ||
    name.indexOf(FROM_SAVINGS + ": ") === 0 ||
    name === "money back" ||
    / \(money back\)$/.test(name) ||
    name === "from cash balances"
  );
}

/** The cards from each node's total; detail is the period's detail rows (a node and one of its parts). */
function flowSummary(totals: NodeTotal[], detail: SankeyRow[] = [], level: string = "category"): FlowSummary {
  const out: FlowSummary = {
    income: [],
    other: [],
    taxes: [],
    benefits: [],
    savings: [],
    deductions: [],
    went: [],
    stock: [],
    through: [],
    earned: 0,
    stockTax: 0,
  };
  const parts = new Map<string, FlowItem[]>();
  let sold = 0;
  for (const [node, part, amount] of detail) {
    if (node === STOCK_SOLD) sold += amount;
    else parts.set(node, (parts.get(node) ?? []).concat([{ name: part, amount: roundCents(amount) }]));
  }
  const biggest = (a: FlowItem, b: FlowItem): number => b.amount - a.amount || a.name.localeCompare(b.name);
  // an item under a shorter name, with the stub's lines it is made of when they say more than its name does
  const item = (node: string, name: string, amount: number): FlowItem => {
    const made = (parts.get(node) ?? []).slice().sort(biggest);
    return made.length ? { name, amount, parts: made } : { name, amount };
  };
  const vested: FlowItem[] = [];
  let kept = 0;
  let gain = 0;
  const byGroup = level === "group";
  for (const t of totals) {
    const n = t.name;
    if (n === LOSSES) gain -= t.into;
    else if (n === GAINS) gain += t.out;
    else if (n === GAINS_KEPT || n === FROM_SAVINGS + ": " + LOSSES)
      continue; // the other end of a gain or a loss
    else if (n.indexOf(STOCK_PAY) === 0) vested.push({ name: n.slice("stock ".length), amount: roundCents(t.out) });
    else if (n === STOCK_TAX) out.stockTax += t.into;
    else if (n === SHARES_KEPT) kept += t.into;
    else if (t.into > 0 && t.out > 0) out.through.push({ name: n, amount: roundCents(Math.max(t.into, t.out)) });
    else if (t.out > 0) (notEarned(n) ? out.other : out.income).push({ name: n, amount: roundCents(t.out) });
    else if (t.into > 0) {
      const amount = roundCents(t.into);
      // by category, "taxes" is the household's own category of that name: tax paid from the accounts
      if (TAX_NODES.indexOf(n) >= 0) out.taxes.push({ name: n === "taxes" && !byGroup ? "taxes paid directly" : n, amount });
      else if (n.indexOf(BENEFIT) === 0) out.benefits.push(item(n, n.slice(BENEFIT.length), amount));
      else if (n.indexOf(SAVING) === 0) out.savings.push(item(n, n.slice(SAVING.length), amount));
      else if (byGroup && n === GROUP_BENEFITS) out.benefits.push({ name: n, amount });
      else if (byGroup && n === GROUP_SAVINGS) out.savings.push({ name: n, amount });
      else if (OLD_DEDUCTIONS.indexOf(n) >= 0 || n.indexOf("pre-tax: ") === 0 || n.indexOf("post-tax: ") === 0)
        out.deductions.push({ name: n, amount });
      else out.went.push({ name: n, amount });
    }
  }
  (["income", "other", "taxes", "benefits", "savings", "deductions", "went", "through"] as const).forEach((k) =>
    out[k].sort(biggest),
  );
  out.stockTax = roundCents(out.stockTax);
  kept = roundCents(kept);
  gain = roundCents(gain);
  sold = roundCents(sold);
  const all = vested.reduce((a, v) => a + v.amount, 0);
  if (all > 0) {
    out.earned = roundCents(out.income.reduce((a, i) => a + i.amount, 0) + all);
    vested.sort(biggest).forEach((v) => out.stock.push(v));
    out.stock.push({ name: "withheld for taxes, in shares", amount: -out.stockTax });
    out.stock.push({ name: "shares kept", amount: kept });
  }
  if (sold > 0) out.stock.push({ name: "sold", amount: -sold });
  if (gain) out.stock.push({ name: gain > 0 ? "gain on sales" : "loss on sales", amount: gain });
  if (sold > 0) {
    // what the shares sold were worth when they vested, against the shares kept: sold more than kept, or less
    const drawn = roundCents(sold - gain - kept);
    out.stock.push({ name: drawn > 0 ? "shares drawn down" : "shares added", amount: Math.abs(drawn) });
  }
  return out;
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
