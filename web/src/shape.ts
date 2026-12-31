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
// Budget against actuals. The Reports "budget_vs_actual" tab has one row per month and Line Item:
// target and actual (spending, positive), with the Line Item's Group and the line's priority (see
// budget.py). The "categorized" tab has one row per transaction, a split charge carrying its parts
// in splits ("household -20.00; food -5.50").

interface BudgetRow {
  month: string;
  line_item: string;
  group: string;
  priority: string;
  target: number;
  actual: number;
}

const BUDGET_COLUMNS = ["month", "line_item", "group", "priority", "target", "actual"];
const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

function parseBudget(values: unknown[][]): BudgetRow[] {
  if (!values.length) return [];
  const at = columnsAt(values, BUDGET_COLUMNS, "budget_vs_actual");
  const rows: BudgetRow[] = [];
  for (const v of values.slice(1)) {
    const [month, line_item, group, priority] = at.slice(0, 4).map((i) => String(v[i] ?? "").trim());
    const target = Number(v[at[4]]) || 0;
    const actual = Number(v[at[5]]) || 0;
    if (month && line_item) rows.push({ month, line_item, group, priority, target, actual });
  }
  return rows;
}

/** The period's transactions in these Line Items, biggest spending first. */
// The Budget page's book (budgetview.ts shapes it, in the page and in tests).
/** The BudgetBook from the Reports tabs budget_vs_actual, daily_actuals, subscription_months and editor_line_items. */
function budgetBook(
  budgetValues: unknown[][],
  dailyValues: unknown[][],
  recurringValues: unknown[][],
  lineItemValues: unknown[][],
  lineValues: unknown[][] = [],
  flowValues: unknown[][] = [],
  givingValues: unknown[][] = [],
  fundValues: unknown[][] = [],
  typeValues: unknown[][] = [],
): BudgetBook {
  const book: BudgetBook = { targets: [], days: [], groups: {}, recurring: [], lineTargets: [], income: [] };
  for (const r of parseBudget(budgetValues)) {
    if (r.group) book.groups[r.line_item] = r.group;
    if (r.target) book.targets.push({ month: r.month, line_item: r.line_item, priority: r.priority, target: r.target });
  }
  if (lineItemValues.length) {
    const [line_item, group] = columnsAt(lineItemValues, ["line_item", "group"], "editor_line_items");
    for (const v of lineItemValues.slice(1)) {
      const c = String(v[line_item] ?? "").trim();
      if (c && String(v[group] ?? "").trim()) book.groups[c] = String(v[group]).trim();
    }
    const loan = lineItemValues[0].indexOf("loan"); // a Reports tab from before 0.60 has no loan column
    if (loan >= 0) {
      book.loans = {};
      for (const v of lineItemValues.slice(1)) {
        const c = String(v[line_item] ?? "").trim();
        if (c && String(v[loan] ?? "").trim()) book.loans[c] = String(v[loan]).trim();
      }
    }
  }
  if (dailyValues.length) {
    const [date, line_item, spend] = columnsAt(dailyValues, ["date", "line_item", "spend"], "daily_actuals");
    for (const v of dailyValues.slice(1)) {
      const d = String(v[date] ?? "").slice(0, 10),
        c = String(v[line_item] ?? "").trim(),
        n = Number(v[spend]) || 0;
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && c && n) book.days.push([d, c, n]);
    }
    const once = dailyValues[0].indexOf("one_off"); // a Reports tab from before 0.63 has no one_off column
    if (once >= 0) {
      book.oneOffs = [];
      for (const v of dailyValues.slice(1)) {
        const n = Number(v[once]) || 0;
        if (n) book.oneOffs.push([String(v[date] ?? "").slice(0, 10), String(v[line_item] ?? "").trim(), n]);
      }
    }
  }
  if (typeValues.length > 1) {
    // spending asks which budget line, by what was bought (daily_types): absent before types
    const [date, line_item, kind, spend, once] = columnsAt(
      typeValues,
      ["date", "line_item", "type", "spend", "one_off"],
      "daily_types",
    );
    book.types = [];
    for (const v of typeValues.slice(1)) {
      const d = String(v[date] ?? "").slice(0, 10),
        c = String(v[line_item] ?? "").trim(),
        t = String(v[kind] ?? "").trim(),
        n = Number(v[spend]) || 0;
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && c && t && n) book.types.push([d, c, t, n, Number(v[once]) || 0]);
    }
  }
  if (recurringValues.length) {
    const [month, key, line_item, expected, actual] = columnsAt(
      recurringValues,
      ["month", "key", "line_item", "expected", "actual"],
      "subscription_months",
    );
    for (const v of recurringValues.slice(1)) {
      const want = String(v[expected] ?? "");
      book.recurring.push({
        month: String(v[month] ?? ""),
        key: String(v[key] ?? ""),
        line_item: String(v[line_item] ?? ""),
        expected: want === "" ? null : Number(want),
        actual: Number(v[actual]) || 0,
      });
    }
  }
  if (flowValues.length) {
    // what came in each month, from the flows report's Group level: net pay, and other income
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
    const [month, line, line_item, target] = columnsAt(lineValues, ["month", "line", "line_item", "target"], "budget_targets");
    for (const v of lineValues.slice(1)) {
      const n = Number(v[target]) || 0;
      if (n)
        book.lineTargets!.push({
          month: String(v[month] ?? ""),
          line: String(v[line] ?? ""),
          line_item: String(v[line_item] ?? ""),
          target: n,
        });
    }
  }
  if (fundValues.length) {
    // each annual (sinking fund) line's running balance at each month's end (budget.sinking_funds)
    const [month, line, line_item, balance] = columnsAt(fundValues, ["month", "line", "line_item", "balance"], "sinking_funds");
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
          line_item: String(v[line_item] ?? ""),
          balance: Number(v[balance]) || 0,
          ...(setAside >= 0 ? { set_aside: Number(v[setAside]) || 0 } : {}),
          ...(spentAt >= 0 ? { spent: Number(v[spentAt]) || 0 } : {}),
        });
    }
  }
  if (givingValues.length) {
    // each month's gifts by recipient (giving.py), and whether the recipient is deductible
    const [month, key, name, line_item, given, gifts, deductible] = columnsAt(
      givingValues,
      ["month", "key", "name", "line_item", "given", "gifts", "deductible"],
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
        line_item: String(v[line_item] ?? ""),
        given: n,
        gifts: Number(v[gifts]) || 0,
        deductible: String(v[deductible] ?? ""),
      });
    }
  }
  return book;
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
  link?: string; // where it opens: "budget:<line_item>" for a line item's drawer, "charge:<key>" for a charge's
  under?: string; // what heads it in the list, when the list has headings: a download's institution
  underNote?: string; // what is said once under that heading: the file every account of the institution takes
}

interface Attention {
  key: string; // the summary count it comes from ("inbox_unread" for inbox files)
  label: string; // what the count counts, in words ("Transactions need a Line Item")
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
  line_items: { since: string; total: number; segments: Breakdown[] } | null; // how lines were categorized
}

const RUN_LOG_COLUMNS = ["run_id", "computed_at", "stage", "detail"];
const RUN_NOTES_COLUMNS = ["run_id", "stage", "at", "n", "message"];
// a compute summary count that needs the owner when it is not zero: key, what it counts (for one, then for more),
// the lines that say more (what they start with, or a pattern), and what answers it: an Edit tab, or
// "view:<view>" or "view:<view>/<part of it>"
const CHECKS: [string, string, string, string | RegExp, string][] = [
  // a card's action names where it is answered and, after "?", what to find there: the things the card counts,
  // not the whole list (list.ts listFound)
  [
    "review_open_lines",
    "Transaction needs a Line Item",
    "Transactions need a Line Item",
    "Line Items since",
    "review?asks=line_item",
  ],
  [
    "review_unowned_lines",
    "Transaction asks who it was for",
    "Transactions ask who they were for",
    "owners:",
    "review?asks=owner",
  ],
  // a vest or a bonus withheld at another rate than its job's election in force that day (projection.election_checks)
  [
    "vest_rate_mismatches",
    "vest or bonus was withheld at another rate than elected",
    "vests or bonuses were withheld at another rate than elected",
    "supplemental rate:",
    "view:equity",
  ],
  // a grant no record and no stub says whose it is (equity.grants): said on the grant, on Pay, Equity
  ["grants_unowned", "grant is no one's yet", "grants are no one's yet", "grants:", "view:equity"],
  // a name the ledger uses (an account's owner, a pay stub's person) that is not one of the household's people
  [
    "people_unknown",
    "name in the ledger is not one of the household's people",
    "names in the ledger are not among the household's people",
    "people:",
    "people",
  ],
  // a care line counts toward no credit until someone says whether it was so a parent could work (taxuse.py)
  [
    "care_unmarked_lines",
    "care Transaction is not marked tax eligible or not",
    "care Transactions are not marked tax eligible or not",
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
    "Transaction may be a duplicate",
    "Transactions may be duplicates",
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
  ["legacy_uncategorized", "legacy Transaction has no Line Item", "legacy Transactions have no Line Item", "legacy check", ""],
  ["transfers_unmatched", "transfer has no partner", "transfers have no partner", "transfers:", "review"],
  ["alerts_unassigned", "alert has no one to email", "alerts have no one to email", "alerts:", "alerts?unchosen=yes"],
  // what a Line Item still needs (stage_compute._line_item_notices): a name, a Group, a name no Group has, one budget where the
  // ledger holds several from before a Line Item had one, and its child where it is the children's
  ["line_items_unnamed", "Line Item needs a name", "Line Items need a name", /^line items: .* without a name/, "line_items"],
  ["line_items_ungrouped", "Line Item needs a Group", "Line Items need a Group", /^line items: .* in no Group/, "line_items"],
  [
    "line_items_shared_names",
    "Line Item shares its name with a Group",
    "Line Items share a name with a Group",
    /^line items: .* sharing a name with a Group/,
    "line_items",
  ],
  ["line_items_no_child", "Line Item needs a child", "Line Items need a child", /^line items: .* with no child named/, "people"],
  [
    "line_items_many_budgets",
    "Line Item has more than one budget",
    "Line Items have more than one budget",
    /^line items: .* with more than one budget/,
    "view:budget",
  ],
];
// inbox file statuses of a file that was not read: left in the inbox, or (unreadable) moved out of it
const UNREAD = ["error", "unrecognized", "failed", "unreadable"];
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
function lineItemBreakdown(summary: Record<string, unknown>): Status["line_items"] {
  const c = summary.line_items as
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
      detail:
        reach +
        (waiting ? `; ${plural(waiting, "Transaction waits", "Transactions wait")} for it` : "") +
        (how ? `. ${how}` : ""),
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
    `${plural(rows.length, "question", "questions")}: ${plural(merchants, "merchant", "merchants")} answered once for all their Transactions, ` +
    `${plural(rows.length - merchants - whose, "single Transaction", "single Transactions")}` +
    (whose ? `, ${whose} asking which Line Item` : "") +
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
        const waiting = sumOf((compute.summary.line_items as { waiting?: unknown } | undefined)?.waiting);
        note = [
          reviewNote(review),
          waiting ? `${plural(waiting, "more Transaction waits", "more Transactions wait")} for a download.` : "",
        ]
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
    line_items: compute ? lineItemBreakdown(compute.summary) : null,
  };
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
  line_item: string;
  from_key: string; // the key it came under when that key was said to be the same recipient, else ""
}

/** Each gift line's recipient (the Reports gift_lines tab), so a recipient opens to its gifts. */
function giftLines(values: unknown[][]): GiftLine[] {
  if (!values.length) return [];
  const at = columnsAt(values, ["txn_id", "month", "key", "line_item"], "gift_lines");
  const from = values[0].map(String).indexOf("from_key"); // older Reports have no merges
  return values
    .slice(1)
    .map((v) => {
      const [txn, month, key, line_item] = at.map((i) => String(v[i] ?? "").trim());
      return { txn_id: txn, month: month.slice(0, 7), key, line_item, from_key: from >= 0 ? String(v[from] ?? "").trim() : "" };
    })
    .filter((g) => g.txn_id);
}

interface TargetInput {
  month: string; // the budget month whose target this works out
  line: string;
  line_item: string;
  rule: string; // trailing, lookback or seasonal
  input: string; // a month its average takes in
  spend: number; // what the Line Item spent there, less the lines marked one-off
  left_out: number; // what those one-off lines spent
  mean: number;
  spread: number; // the months' standard deviation
  sigma: number; // how many spreads are added to the mean
  value: number; // the target the working gives
}

const TARGET_INPUT_COLUMNS = [
  "month",
  "line",
  "line_item",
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
    const [month, line, line_item, rule, input, spend, leftOut, mean, spread, sigma, value] = at.map((i) =>
      String(v[i] ?? "").trim(),
    );
    return {
      month: month.slice(0, 7),
      line,
      line_item,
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
  line_item: string; // the line item it sits under
  label: string; // a few words for the status column
  detail: string; // what it rests on, in a sentence or two
  open: string; // what to look at: "charge:<key>", "txn:<id>" or "line:<line_item>"
}

const BUDGET_CHECK_COLUMNS = ["check", "kind", "about", "line_item", "label", "detail", "open"];

/** What looks off in the budget (the Reports budget_checks tab), or null before a run has written it. */
function budgetChecks(values: unknown[][]): BudgetCheck[] | null {
  if (!values.length) return null;
  const at = columnsAt(values, BUDGET_CHECK_COLUMNS, "budget_checks");
  return values
    .slice(1)
    .map((v) => {
      const [check, kind, about, line_item, label, detail, open] = at.map((i) => String(v[i] ?? "").trim());
      return { check, kind, about, line_item, label, detail, open };
    })
    .filter((c) => c.check && c.line_item);
}

/** The Status page's card for the budget's checks: each one, opening its line item on the Budget page. */
function checksAttention(checks: BudgetCheck[] | null): Attention | null {
  if (!checks || !checks.length) return null;
  return {
    key: "budget_checks",
    label: checks.length === 1 ? "thing to check on the Budget page" : "things to check on the Budget page",
    count: checks.length,
    note: "Each is a number that may rest on a wrong input; its Line Item's drawer shows what to look at.",
    detail: [],
    flags: [],
    action: "view:budget",
    items: checks.map((c) => ({ title: c.label, detail: c.detail, link: "budget:" + c.line_item })),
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
 *   went       where the cash ended up: each Line Item, savings, cash left in the accounts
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
const GROUP_TAXES = "taxes";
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
function flowSummary(totals: NodeTotal[], detail: SankeyRow[] = [], level: string = "line_item"): FlowSummary {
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
  // the household's own Line Items in the taxes Group, whatever they are called: tax paid from the accounts
  const paidDirectly = new Set<string>();
  let sold = 0;
  for (const [node, part, amount] of detail) {
    if (node === STOCK_SOLD) sold += amount;
    else if (node === GROUP_TAXES) paidDirectly.add(part);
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
      // by Line Item, a Line Item of the taxes Group is tax paid from the accounts: it goes with the taxes the
      // stubs withheld, under its own name ("taxes" itself, the name it had at first, says what it is)
      if (TAX_NODES.indexOf(n) >= 0 || (level === "line_item" && paidDirectly.has(n)))
        out.taxes.push({ name: n === GROUP_TAXES && !byGroup ? "taxes paid directly" : n, amount });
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
