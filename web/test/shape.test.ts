import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// shape.ts is an Apps Script file: no imports or exports, its functions are globals. Evaluate the
// compiled file the way Apps Script would and pick them out.
const compiled = ["shape.js", "lines.js", "budgetview.js"]
  .map((f) => readFileSync(join(__dirname, "..", "src", f), "utf8"))
  .join("\n");
const shape = new Function(
  `${compiled}\nreturn { sendToAccounts, parseRows, periods, toSankeyRows, nodeTotals, parseBudget, parseTransactions, transactionsFor, parseStatus, findLine, flowSummary, reviewLines, subscriptionsPage, chargeLines, budgetChecks, targetInputs, floatingValue, priceChanged, chargeCadence, planPreview, planExtra, planRate, versionNote, compareReleases, spendingOverTime, compileSearch, sortSearch, groupSearch, searchRange, stepRange, rangeLabel, parseAmount, searchSuggest, searchPage, sharePrice, grantKey, equityRange, lastVest, priceBand, giftLines, linesBetween, lineItemsIn, budgetBook, budgetView, periodOf, periodDays, shiftPeriod, periodName, quickPicks, lensPeriods };`,
)() as {
  parseRows: (values: unknown[][]) => FlowRow[];
  periods: (rows: FlowRow[]) => string[];
  toSankeyRows: (rows: FlowRow[], period: string, level: string) => { rows: SankeyRow[]; dropped: SankeyRow[] };
  nodeTotals: (rows: SankeyRow[]) => NodeTotal[];
  parseBudget: (values: unknown[][]) => BudgetRow[];
  parseTransactions: (values: unknown[][], happened?: unknown[][]) => Txn[];
  transactionsFor: (txns: Txn[], period: string, line_items: string[], through?: string) => Txn[];
  parseStatus: (
    runLog: unknown[][],
    notes: unknown[][],
    coverage?: unknown[][],
    review?: unknown[][],
    checks?: unknown[][],
  ) => Status;
  findLine: (values: unknown[][], id: string) => Line | null;
  flowSummary: (totals: NodeTotal[], detail?: [string, string, number][], level?: string) => FlowSummary;
  reviewLines: (values: unknown[][], key: string, skip?: string[], who?: boolean) => ReviewLine[];
  subscriptionsPage: (values: unknown[][]) => SubscriptionsPage;
  chargeLines: (values: unknown[][]) => ChargeLine[];
  budgetChecks: (values: unknown[][]) => BudgetCheck[] | null;
  targetInputs: (values: unknown[][]) => TargetInput[] | null;
  floatingValue: (values: number[], sigma: number) => number;
  priceChanged: (latest: number, previous: number | null) => boolean;
  planPreview: (row: PlanBasis, rate: number, extra: number) => { lands: number; penaltyFree: boolean | null };
  planExtra: (row: PlanBasis, rate: number, goal: number) => number;
  planRate: (row: PlanBasis, extra: number, goal: number, floor?: number, ceiling?: number) => number | null;
  versionNote: (engine: string, views: string) => string;
  compareReleases: (a: string, b: string) => number | null;
  spendingOverTime: (
    book: BudgetBook,
    by: "group" | "line_item" | "type",
    opts: { from?: string; to?: string; withoutOneOffs?: boolean; group?: string },
  ) => SpendOverTime;
  compileSearch: (
    query: SearchQuery,
    groups: Record<string, string>,
  ) => { test: (line: SearchLine) => boolean; errors: Record<string, string> };
  sortSearch: (lines: SearchLine[], by: string, descending: boolean, groups: Record<string, string>) => SearchLine[];
  groupSearch: (lines: SearchLine[], by: string, groups: Record<string, string>, ascending?: boolean) => SearchGroup[];
  searchRange: (r: SearchRange, today: string) => { from: string; to: string };
  stepRange: (r: SearchRange, dir: number, today: string) => SearchRange | null;
  rangeLabel: (r: SearchRange, today: string) => { label: string; span: string };
  parseAmount: (text: string) => { min: number | null; max: number | null } | null;
  searchSuggest: (text: string, draft: string, lines: SearchLine[], groups: Record<string, string>) => SearchOption[];
  searchPage: (
    categorized: unknown[][],
    line_items: unknown[][],
    subscriptions: unknown[][],
    happened?: unknown[][],
  ) => SearchPage;
  chargeCadence: (dates: string[]) => string | null;
  sharePrice: (awardType: string, price: number, grantPrice: number | null) => number;
  grantKey: (grantId: string) => string;
  equityRange: (text: string | null) => number;
  lastVest: (
    months: { month: string; symbol: string; price: number; basis: string }[],
    symbol: string,
  ) => { month: string; price: number } | null;
  priceBand: (
    anchor: number,
    range: number,
    worth: (price: number) => number,
  ) => { lowPrice: number; highPrice: number; low: number; mid: number; high: number };
  giftLines: (values: unknown[][]) => GiftLine[];
  linesBetween: (txns: Txn[], from: string, to: string, line_items: string[], types?: string[]) => Txn[];
  lineItemsIn: (values: unknown[][], groups: string[]) => string[];
  budgetBook: (
    budget: unknown[][],
    daily: unknown[][],
    recurring: unknown[][],
    line_items: unknown[][],
    lines?: unknown[][],
    flows?: unknown[][],
    giving?: unknown[][],
    funds?: unknown[][],
    types?: unknown[][],
  ) => BudgetBook;
  budgetView: (book: BudgetBook, period: string, compare: string, sameWeeks: boolean, today: string) => BudgetView;
  sendToAccounts: (
    lineTargets: { month: string; line: string; target: number }[],
    accounts: Record<string, string>,
    from: string,
    through: string,
  ) => { account: string; amount: number; budgets: number }[];
  periodOf: (date: string, lens: string) => string;
  periodDays: (period: string) => [string, string];
  shiftPeriod: (period: string, n: number) => string;
  periodName: (period: string) => string;
  quickPicks: (period: string) => string[];
  lensPeriods: (book: BudgetBook, lens: string, today: string) => string[];
};

const VALUES: unknown[][] = [
  ["period", "level", "source", "target", "amount", "run_id"],
  ["2001-03", "line_item", "gross pay (alex)", "net pay", 2500, "r1"],
  ["2001-03", "line_item", "net pay", "accounts", 2500, "r1"],
  ["2001-03", "line_item", "accounts", "food", 400.005, "r1"],
  ["2001-03", "line_item", "accounts", "food", 99.995, "r1"],
  ["2001-03", "line_item", "accounts", "hobby", 0, "r1"],
  ["2001-03", "line_item", "accounts", "refunds", -5, "r1"],
  ["2001-03", "line_item", "accounts", "accounts", 10, "r1"],
  ["2001-03", "group", "accounts", "food", 500, "r1"],
  ["2001", "line_item", "accounts", "food", 6000, "r1"],
  ["", "line_item", "accounts", "food", 1, "r1"],
];

test("parseRows reads the tab by header and skips incomplete rows", () => {
  const rows = shape.parseRows(VALUES);
  assert.equal(rows.length, 9);
  assert.deepEqual(rows[0], {
    period: "2001-03",
    level: "line_item",
    source: "gross pay (alex)",
    target: "net pay",
    amount: 2500,
  });
});

test("parseRows names missing columns", () => {
  assert.throws(() => shape.parseRows([["period", "source"]]), /level, target, amount/);
});

test("periods: newest year first, then its average, then its months newest first", () => {
  const rows = ["2001-03", "2001", "2002-01", "2001 monthly average", "2002", "2001-11", "2002 monthly average"].map(
    (period) => ({ period, level: "line_item", source: "a", target: "b", amount: 1 }),
  );
  assert.deepEqual(shape.periods(rows), [
    "2002",
    "2002 monthly average",
    "2002-01",
    "2001",
    "2001 monthly average",
    "2001-11",
    "2001-03",
  ]);
});

test("one period and level: merged, rounded, positive, no self loops, biggest first", () => {
  const { rows, dropped } = shape.toSankeyRows(shape.parseRows(VALUES), "2001-03", "line_item");
  assert.deepEqual(rows, [
    ["gross pay (alex)", "net pay", 2500],
    ["net pay", "accounts", 2500],
    ["accounts", "food", 500],
  ]);
  assert.deepEqual(dropped, []);
});

test("an edge that would close a cycle is dropped, the smaller one", () => {
  const rows = shape.parseRows([
    ["period", "level", "source", "target", "amount"],
    ["p", "group", "a", "b", 100],
    ["p", "group", "b", "c", 90],
    ["p", "group", "c", "a", 5],
  ]);
  const out = shape.toSankeyRows(rows, "p", "group");
  assert.deepEqual(out.rows, [
    ["a", "b", 100],
    ["b", "c", 90],
  ]);
  assert.deepEqual(out.dropped, [["c", "a", 5]]);
});

test("nothing for a period that is not there", () => {
  assert.deepEqual(shape.toSankeyRows(shape.parseRows(VALUES), "1999", "group").rows, []);
});

test("node totals: what each node took in and sent out, biggest first", () => {
  const totals = shape.nodeTotals([
    ["net pay", "accounts", 2500],
    ["other income", "accounts", 100.005],
    ["accounts", "food", 400],
    ["accounts", "hobby", 99.99],
    ["accounts", "to cash balances", 2100.02],
  ]);
  assert.deepEqual(
    totals.map((t) => [t.name, t.into, t.out, t.total]),
    [
      ["accounts", 2600.01, 2600.01, 2600.01],
      ["net pay", 0, 2500, 2500],
      ["to cash balances", 2100.02, 0, 2100.02],
      ["food", 400, 0, 400],
      ["other income", 0, 100.01, 100.01],
      ["hobby", 99.99, 0, 99.99],
    ],
  );
});

const BUDGET: unknown[][] = [
  ["month", "line_item", "group", "priority", "target", "actual", "remaining", "run_id"],
  ["2001-02", "food", "food", "high", 1000, 1100, -100, "r1"],
  ["2001-02", "media", "food", "low", 300, 120.5, 179.5, "r1"],
  ["2001-02", "family", "family", "", 0, 40, -40, "r1"],
  ["2001-01", "food", "food", "high", 1000, 900, 100, "r1"],
  ["2001-01", "media", "food", "low", 300, 310, -10, "r1"],
  ["2000-12", "food", "food", "medium", 900, 950, -50, "r1"],
];

test("Transactions: split charges become one row per part, filtered to the period and Line Items", () => {
  const txns = shape.parseTransactions([
    ["txn_id", "date", "account_id", "amount", "payee_raw", "payee_text", "key", "line_item", "splits"],
    ["t1", "2001-02-03", "card", -50, "SHOP*1", "Shop", "SHOP", "household", "household -30.00; food -20.00"],
    ["t2", "2001-02-10", "card", -12.5, "GROCER", "", "GROCER", "food", ""],
    ["t3", "2001-03-01", "card", -99, "GROCER", "", "GROCER", "food", ""],
  ]);
  assert.equal(txns.length, 4);
  assert.deepEqual(
    shape.transactionsFor(txns, "2001-02", ["food"]).map((t) => [t.date, t.payee, t.amount]),
    [
      ["2001-02-03", "Shop", -20],
      ["2001-02-10", "GROCER", -12.5],
    ],
  );
  assert.equal(shape.transactionsFor(txns, "2001", ["food"]).length, 3);
  assert.equal(shape.transactionsFor(txns, "2001-Q1", ["food"]).length, 3);
  assert.deepEqual(
    shape.transactionsFor(txns, "2001-Q1", ["food"], "2001-02-05").map((t) => t.id),
    ["t1"],
  ); // the same weeks
  assert.deepEqual(txns[0].items, []); // a report without an items column
  assert.deepEqual([txns[0].id, txns[0].split, txns[2].split], ["t1", "household -30.00; food -20.00", ""]);
});

test("Transactions: a charge an order history explains carries its items, each part its own", () => {
  const items = JSON.stringify([
    ["household", "Spatula", 30],
    ["food", "Coffee", 20],
  ]);
  const txns = shape.parseTransactions([
    ["txn_id", "date", "account_id", "amount", "payee_raw", "payee_text", "key", "line_item", "splits", "items"],
    ["t1", "2001-02-03", "card", -50, "SHOP*1", "", "SHOP", "household", "household -30.00; food -20.00", items],
    ["t2", "2001-02-04", "card", -9, "SHOP*2", "", "SHOP", "household", "", "not json"],
    ["t3", "2001-02-05", "card", -30, "SHOP*3", "", "SHOP", "household", "", JSON.stringify([["household", "Spatula", 30]])],
  ]);
  assert.deepEqual(
    txns.map((t) => [t.line_item, t.items.map((i) => i.name)]),
    [
      ["household", ["Spatula"]],
      ["food", ["Coffee"]],
      ["household", []],
      ["household", ["Spatula"]],
    ],
  );
});

const RUN_LOG: unknown[][] = [
  ["run_id", "computed_at", "stage", "detail"],
  [
    "r2",
    "2001-03-02T07:00:00+00:00",
    "compute",
    JSON.stringify({
      review_open_lines: 4,
      downloads_due: 1,
      balances_off: 0,
      transfers_unmatched: 2,
      projection: { "as is": -1500, "no extra withholding": 300 },
      projection_year: 2001,
      line_items: {
        since: "2001-01-01",
        decided: { "your decision": 30, you: 5, rule: 20, amazon: 8, co_op: 4 },
        waiting: { "waiting for amazon": 3 },
        open_lines: 4,
      },
    }),
  ],
  [
    "r1",
    "2001-03-02T06:00:00+00:00",
    "ingest",
    JSON.stringify({
      counts: { ingested: 1, unrecognized: 1 },
      files: [
        { file: "a.csv", status: "ingested" },
        { file: "notes.txt", status: "unrecognized" },
      ],
    }),
  ],
  ["r0", "2001-03-01T06:00:00+00:00", "versions", "pandas 2"],
];
const RUN_NOTES: unknown[][] = [
  ["run_id", "stage", "at", "n", "message"],
  [
    "r2",
    "compute",
    "2001-03-02T07:00:00+00:00",
    1,
    "transfers: 9 pairs between your accounts, 2 transfer Transactions with no partner",
  ],
  ["r2", "compute", "2001-03-02T07:00:00+00:00", 0, "run r2: reading the ledger"],
  ["r2", "compute", "2001-03-02T07:00:00+00:00", 2, "Line Items since 2001-01-01: decided {}; 4 Transactions open in review"],
  ["r2", "compute", "2001-03-02T07:00:00+00:00", 3, "coverage: 1 downloads due: amazon"],
  ["r1", "ingest", "2001-03-02T06:00:00+00:00", 0, "run r1: opening the ledger"],
  ["old", "ingest", "2001-02-01T06:00:00+00:00", 0, "an earlier run, not shown"],
];

const COVERAGE: unknown[][] = [
  ["source", "kind", "newest", "age_days", "due_after_days", "waiting_lines", "status", "run_id"],
  ["checking", "account", "2001-02-28", 2, 45, "", "ok", "r2"],
  ["amazon", "explanation", "2001-01-31", 30, "", 3, "due", "r2"],
  ["paypal", "explanation", "", "", "", 0, "not used", "r2"],
];
const REVIEW: unknown[][] = [
  ["key", "guess", "lines", "kind", "run_id"],
  ["ACME GROCER", "food", 3, "payee", "r2"],
  ["t9", "hobby", 1, "line", "r2"],
];

test("status counts a Transaction with no owner yet as needing review, and says what the questions are", () => {
  const log: unknown[][] = [
    RUN_LOG[0],
    ["r2", "2001-03-02T07:00:00+00:00", "compute", JSON.stringify({ review_open_lines: 1, review_unowned_lines: 7 })],
  ];
  const notes: unknown[][] = [
    RUN_NOTES[0],
    [
      "r2",
      "compute",
      "2001-03-02T07:00:00+00:00",
      0,
      "owners: 7 Transactions of an owned type wait to be told who they were for (7 hobby); 0 events, 0 Transactions tagged",
    ],
  ];
  const review: unknown[][] = [
    REVIEW[0],
    ["t9", "hobby", 1, "line", "r2"],
    ["who:QUILL & INK", "", 6, "owner", "r2"],
    ["who:t8", "", 1, "owner_line", "r2"],
  ];
  const status = shape.parseStatus(log, notes, [], review);
  assert.deepEqual(
    status.attention.map((a) => [a.label, a.count, a.action]),
    [
      // each opens Review on the questions it counts, not on all of them
      ["Transaction needs a Line Item", 1, "review?asks=line_item"],
      ["Transactions ask who they were for", 7, "review?asks=owner"],
    ],
  );
  assert.equal(
    status.attention[0].note,
    "3 questions: 0 merchants answered once for all their Transactions, 1 single Transaction, 2 asking which Line Item.",
  );
  assert.match(
    status.attention[1].detail.join(" "),
    /7 Transactions of an owned type wait to be told who they were for \(7 hobby\)/,
  );
});

test("status asks about care Transactions no one has marked, lists their merchants, and opens Merchants on those", () => {
  const things = {
    care_unmarked_lines: [
      { title: "PAGE TURNER", detail: "2 Transactions, 60", link: "merchant:PAGE TURNER" },
      { title: "WILLOW ST", detail: "30", link: "txn:t9", date: "2001-02-03" },
    ],
  };
  const log: unknown[][] = [
    RUN_LOG[0],
    ["r2", "2001-03-02T07:00:00+00:00", "compute", JSON.stringify({ care_unmarked_lines: 3, things })],
  ];
  const said =
    "care: 3 of 2001's care Transactions are not marked tax eligible or not, 90 paid, at 1 merchant: PAGE TURNER BOOKS (3, 90).";
  const notes: unknown[][] = [RUN_NOTES[0], ["r2", "compute", "2001-03-02T07:00:00+00:00", 0, said]];
  const status = shape.parseStatus(log, notes, [], []);
  assert.deepEqual(
    status.attention.map((a) => [a.label, a.count, a.action]),
    [["care Transactions are not marked tax eligible or not", 3, "merchants?waiting=yes"]],
  );
  // each merchant opens in Books, Merchants; a line with no merchant opens on its own page
  assert.deepEqual(
    status.attention[0].items.map((i) => [i.title, i.detail, i.link]),
    [
      ["PAGE TURNER", "2 Transactions, 60", "merchant:PAGE TURNER"],
      ["WILLOW ST", "30", "txn:t9"],
    ],
  );
  // a run from before the merchants were listed still says its sentence
  const older = shape.parseStatus(
    [RUN_LOG[0], ["r2", "2001-03-02T07:00:00+00:00", "compute", JSON.stringify({ care_unmarked_lines: 3 })]],
    notes,
    [],
    [],
  );
  assert.match(older.attention[0].detail.join(" "), /PAGE TURNER BOOKS \(3, 90\)/);
});

test("status says when the receipt exporter last ran, and makes a card when it stopped or receipts did", () => {
  const log = (summary: Record<string, unknown>): unknown[][] => [
    RUN_LOG[0],
    ["r2", "2001-03-02T07:00:00+00:00", "compute", JSON.stringify(summary)],
  ];
  const notes: unknown[][] = [
    RUN_NOTES[0],
    [
      "r2",
      "compute",
      "2001-03-02T07:00:00+00:00",
      0,
      "receipt exporter: last finished a run on 2001-02-20, 4 receipts in the week before",
    ],
    ["r2", "compute", "2001-03-02T07:00:00+00:00", 1, "receipt exporter: it last finished a run 10 days ago and runs every day"],
    [
      "r2",
      "compute",
      "2001-03-02T07:00:00+00:00",
      2,
      "receipts: paypal: 4 Transactions in the last 90 days had no emailed receipt",
    ],
  ];
  const fine = shape.parseStatus(log({ exporter: { ran_at: "2001-03-01T07:00:00", receipts: 1, receipts_7d: 4 } }), notes);
  assert.deepEqual(fine.exporter, { ranAt: "2001-03-01T07:00:00", receipts7d: 4 });
  assert.deepEqual(fine.attention, []);
  assert.equal(shape.parseStatus(log({ exporter: { ran_at: "soon" } }), notes).exporter, null);
  assert.equal(shape.parseStatus(log({}), notes).exporter, null);
  const stopped = shape.parseStatus(
    log({
      exporter: { ran_at: "2001-02-20T07:00:00", receipts_7d: 4 },
      exporter_late: 1,
      receipts_missing: 1,
      things: {
        exporter_late: [{ title: "Receipt exporter", detail: "it last finished a run 10 days ago", link: "" }],
        receipts_missing: [{ title: "paypal", date: "2001-02-10", detail: "4 Transactions had no emailed receipt", link: "" }],
      },
    }),
    notes,
  );
  assert.deepEqual(
    stopped.attention.map((a) => [a.key, a.count, a.label, a.items.map((i) => i.title), a.flags.length]),
    [
      ["receipts_missing", 1, "history's emailed receipts stopped coming", ["paypal"], 1],
      ["exporter_late", 1, "receipt exporter has not run lately", ["Receipt exporter"], 1], // not the line that it ran
    ],
  );
});

test("the status page shows each stage's latest run, its lines in order, and what needs the owner", () => {
  const status = shape.parseStatus(RUN_LOG, RUN_NOTES, COVERAGE, REVIEW);
  assert.deepEqual(
    status.stages.map((s) => [s.stage, s.runId]),
    [
      ["ingest", "r1"],
      ["compute", "r2"],
    ],
  );
  assert.equal(status.stages[1].lines.length, 4);
  assert.equal(status.stages[1].lines[1], "transfers: 9 pairs between your accounts, 2 transfer Transactions with no partner");
  assert.deepEqual(
    status.attention.map((a) => [a.label, a.count, a.action]),
    [
      ["inbox file was not read", 1, ""],
      ["Transactions need a Line Item", 4, "review?asks=line_item"],
      ["download due", 1, ""],
      ["transfers have no partner", 2, "review"], // Review, until a run lists the lines themselves on the card
    ],
  );
  const [unread, review, downloads, transfers] = status.attention;
  assert.deepEqual(unread.items, [{ title: "notes.txt", detail: "unrecognized" }]);
  assert.equal(
    review.note,
    "2 questions: 1 merchant answered once for all their Transactions, 1 single Transaction. 3 more Transactions wait for a download.",
  );
  assert.deepEqual(review.detail, []); // said in words, not as the log line
  assert.deepEqual(downloads.items, [
    { title: "Amazon", detail: "Has everything through 2001-01-31, 30 days ago; 3 Transactions wait for it" },
  ]);
  assert.deepEqual(transfers.detail, ["transfers: 9 pairs between your accounts, 2 transfer Transactions with no partner"]);
  assert.equal(status.stale, false);
  assert.deepEqual(status.projection, [
    ["as is", -1500],
    ["no extra withholding", 300],
  ]);
  assert.equal(status.projectionYear, "2001");
});

test("the categorization breakdown Groups who decided, then what waits", () => {
  const { line_items } = shape.parseStatus(RUN_LOG, RUN_NOTES);
  assert.ok(line_items);
  assert.equal(line_items.since, "2001-01-01");
  assert.equal(line_items.total, 74);
  assert.deepEqual(
    line_items.segments.map((s) => [s.label, s.count, s.kind]),
    [
      ["Your answers", 35, "decided"],
      ["Payee rules", 20, "decided"],
      ["Receipts and order histories", 12, "decided"],
      ["Waiting for a download", 3, "waiting"],
      ["Waiting for you", 4, "open"],
    ],
  );
});

test("downloads due sit under their institution, the histories after the accounts, as the weekly email has them", () => {
  const due = (source: string, kind: string, institution: string, download = "") =>
    [source, kind, institution, download, "2001-01-31", 30, "", 0].concat(["due", "r2"]);
  const coverage: unknown[][] = [
    ["source", "kind", "institution", "download", "newest", "age_days", "due_after_days", "waiting_lines"].concat([
      "status",
      "run_id",
    ]),
    due("savings", "account", "Willow St Bank"),
    due("amazon", "explanation", ""),
    // a history that comes by email is never a download, lines waiting for it or not
    ["venmo", "email", "", "", "2001-01-31", 30, "", 2, "waiting on email", "r2"],
    due("checking", "account", "acme bank"),
    due("spare", "account", ""),
    due("card", "account", "Willow St Bank", "File: OFX or QFX (Quicken or Web Connect), under any name"),
    ["house", "account", "acme bank", "", "2001-02-28", 2, "", 0, "ok", "r2"],
  ];
  const downloads = shape.parseStatus(RUN_LOG, RUN_NOTES, coverage, REVIEW).attention.filter((a) => a.key === "downloads_due")[0];
  assert.deepEqual(
    downloads.items.map((i) => [i.under, i.title]),
    [
      ["acme bank", "Checking"],
      ["Willow St Bank", "Card"], // in order within one institution
      ["Willow St Bank", "Savings"],
      ["Institution not set", "Spare"],
      ["Order histories", "Amazon"],
    ],
  );
  // a table that names each thing and says an institution's one file: the name as given, the file once
  const any = "File: OFX or QFX (Quicken or Web Connect), under any name";
  const named: unknown[][] = [
    ["source", "name", "kind", "institution", "download", "institution_download", "newest", "age_days", "status"],
    ["savings", "savings (x0077)", "account", "Willow St Bank", any, any, "2001-01-31", 30, "due"],
    ["card", "card (x0055)", "account", "Willow St Bank", any, any, "2001-01-31", 30, "due"],
    ["checking", "checking (x0042)", "account", "Acme Bank", "File: CSV", "", "2001-01-31", 30, "due"],
    ["amazon", "Amazon", "explanation", "", "File: the zip", "", "2001-01-31", 30, "due"],
  ];
  assert.deepEqual(
    shape.parseStatus(RUN_LOG, RUN_NOTES, named, REVIEW).attention.filter((a) => a.key === "downloads_due")[0].items,
    [
      { title: "checking (x0042)", detail: "Has everything through 2001-01-31, 30 days ago. File: CSV", under: "Acme Bank" },
      {
        title: "card (x0055)",
        detail: "Has everything through 2001-01-31, 30 days ago",
        under: "Willow St Bank",
        underNote: any,
      },
      {
        title: "savings (x0077)",
        detail: "Has everything through 2001-01-31, 30 days ago",
        under: "Willow St Bank",
        underNote: any,
      },
      { title: "Amazon", detail: "Has everything through 2001-01-31, 30 days ago. File: the zip", under: "Order histories" },
    ],
  );
  // a line says the file to get and how to name it, when the table says
  assert.deepEqual(
    downloads.items.filter((i) => i.title === "Card" || i.title === "Savings").map((i) => i.detail),
    [
      "Has everything through 2001-01-31, 30 days ago. File: OFX or QFX (Quicken or Web Connect), under any name",
      "Has everything through 2001-01-31, 30 days ago",
    ],
  );
});

test("the status page flags a compute older than the last ingest, and copes with no runs yet", () => {
  const later = RUN_LOG.map((r, n) => (n === 2 ? ["r3", "2001-03-02T08:00:00+00:00", "ingest", "{}"] : r));
  assert.equal(shape.parseStatus(later, []).stale, true);
  const empty = shape.parseStatus([], []);
  assert.deepEqual([empty.stages, empty.attention, empty.projection, empty.stale, empty.line_items], [[], [], [], false, null]);
});

test("findLine gives one whole Transaction, a split with all its parts and the items it bought", () => {
  const values: unknown[][] = [
    [
      "txn_id",
      "date",
      "account_id",
      "amount",
      "payee_raw",
      "payee_text",
      "key",
      "line_item",
      "splits",
      "items",
      "decided_by",
      "status",
      "note",
      "one_off",
      "run_id",
    ],
    [
      "t1",
      "2001-03-04",
      "card",
      -50,
      "ACME GROCER #2",
      "",
      "ACME GROCER",
      "food",
      "food -30.00; household -20.00",
      JSON.stringify([
        ["food", "Oats", 30, "i1"],
        ["household", "Candle", 20],
      ]),
      "you, split",
      "decided",
      "for the party",
      "TRUE",
      "r1",
    ],
    ["t2", "2001-03-05", "card", -12, "QUILL & INK", "", "QUILL & INK", "hobby", "", "", "rule", "decided", "", "", "r1"],
  ];
  const line = shape.findLine(values, "t1");
  assert.ok(line);
  assert.deepEqual(
    [line.amount, line.payee, line.parts, line.note, line.oneOff, line.key],
    [
      -50,
      "ACME GROCER #2",
      [
        ["food", -30],
        ["household", -20],
      ],
      "for the party",
      true,
      "ACME GROCER",
    ],
  );
  assert.deepEqual(line.items[0], { line_item: "food", name: "Oats", amount: 30, id: "i1" });
  assert.deepEqual(line.items[1], { line_item: "household", name: "Candle", amount: 20, id: "" }); // an older report
  assert.deepEqual(shape.findLine(values, "t2")?.parts, []);
  assert.equal(shape.findLine(values, "t9"), null);
});

test("the flow summary sorts nodes into cash in, taxes, benefits, savings, where it went, and stops on the way", () => {
  const node = (name: string, into: number, out: number): NodeTotal => ({ name, into, out, total: Math.max(into, out) });
  const totals = [
    node("gross pay (alex)", 0, 5000),
    node("from savings: brokerage", 0, 900),
    node("net pay", 3500, 3500),
    node("accounts", 4400, 4400),
    node("federal tax", 800, 0),
    node("saving: 401(k) pre-tax (alex)", 400, 0),
    node("saving: HSA (alex)", 100, 0),
    node("benefit: Medical", 200, 0),
    node("food", 600, 0),
    node("to cash balances", 1200, 0),
    node("kids", 2600, 0),
  ];
  const detail: [string, string, number][] = [
    ["saving: 401(k) pre-tax (alex)", "401K Pretax (alex, pre-tax)", 150],
    ["saving: 401(k) pre-tax (alex)", "Bonus 401K Pre (alex, pre-tax)", 250],
    ["benefit: Medical", "Medical (alex, pre-tax)", 200],
  ];
  const s = shape.flowSummary(totals, detail);
  assert.deepEqual(
    s.income.map((i) => i.name),
    ["gross pay (alex)"],
  );
  assert.deepEqual(
    s.other.map((i) => i.name),
    ["from savings: brokerage"],
  );
  assert.deepEqual(s.taxes, [{ name: "federal tax", amount: 800 }]);
  assert.deepEqual(shape.flowSummary([node("taxes", 90, 0)]).taxes, [{ name: "taxes paid directly", amount: 90 }]);
  // a Line Item of the taxes Group goes with the taxes under its own name; the engine's detail rows say which
  const filing = shape.flowSummary([node("gifts", 90, 0), node("food", 40, 0)], [["taxes", "gifts", 90]]);
  assert.deepEqual(filing.taxes, [{ name: "gifts", amount: 90 }]);
  assert.deepEqual(
    filing.went.map((i) => i.name),
    ["food"],
  );
  // a saving under its plan's name, with the stub's lines it is made of, biggest first
  assert.deepEqual(s.savings, [
    {
      name: "401(k) pre-tax (alex)",
      amount: 400,
      parts: [
        { name: "Bonus 401K Pre (alex, pre-tax)", amount: 250 },
        { name: "401K Pretax (alex, pre-tax)", amount: 150 },
      ],
    },
    { name: "HSA (alex)", amount: 100 },
  ]);
  assert.deepEqual(s.benefits, [{ name: "Medical", amount: 200, parts: [{ name: "Medical (alex, pre-tax)", amount: 200 }] }]);
  assert.deepEqual(
    s.went.map((i) => i.name),
    ["kids", "to cash balances", "food"],
  );
  assert.deepEqual(
    s.through.map((i) => [i.name, i.amount]),
    [
      ["accounts", 4400],
      ["net pay", 3500],
    ],
  );
  assert.deepEqual([s.stock, s.deductions, s.earned, s.stockTax], [[], [], 0, 0]);
  // by Group, the two Groups' own names are the cards; a Line Item that happens to be called so is spending
  const grouped = [node("benefits", 200, 0), node("retirement and HSA", 500, 0), node("taxes", 800, 0)];
  const g = shape.flowSummary(grouped, [], "group");
  assert.deepEqual([g.benefits[0].amount, g.savings[0].amount, g.taxes[0].amount, g.went.length], [200, 500, 800, 0]);
  assert.deepEqual(
    shape.flowSummary(grouped).went.map((i) => i.name),
    ["retirement and HSA", "benefits"],
  );
  // a report from before deductions were told apart keeps them in a card of their own
  const old = shape.flowSummary([node("pre-tax: 401k", 700, 0), node("post-tax deductions", 50, 0)]);
  assert.deepEqual(
    old.deductions.map((i) => i.name),
    ["pre-tax: 401k", "post-tax deductions"],
  );
});

test("stock has its own Transactions: vested, withheld in shares, kept, then sold against what was kept", () => {
  const node = (name: string, into: number, out: number): NodeTotal => ({ name, into, out, total: Math.max(into, out) });
  const totals = [
    node("salary and bonus (alex)", 0, 400),
    node("gross pay (sam)", 0, 300),
    node("stock vested (alex)", 0, 1000),
    node("stock: withheld for taxes", 320, 0),
    node("stock: shares kept", 680, 0),
    node("from savings: misc", 0, 900),
    node("capital gains", 0, 20),
    node("capital gains (to savings)", 20, 0),
    node("food (money back)", 0, 30),
    node("from cash balances", 0, 70),
    node("accounts", 1700, 1700),
    node("food", 1700, 0),
  ];
  const s = shape.flowSummary(totals, [["stock: sold", "proceeds", 900]]);
  // the cash cards hold no stock: not the vest as income, not the shares kept as where money went, not the gain
  assert.deepEqual(
    s.income.map((i) => [i.name, i.amount]),
    [
      ["salary and bonus (alex)", 400],
      ["gross pay (sam)", 300],
    ],
  );
  assert.deepEqual(
    s.other.map((i) => i.name),
    ["from savings: misc", "from cash balances", "food (money back)"],
  );
  assert.deepEqual(
    s.went.map((i) => i.name),
    ["food"],
  );
  assert.deepEqual([s.earned, s.stockTax], [1700, 320]);
  assert.deepEqual(
    s.stock.map((i) => [i.name, i.amount]),
    [
      ["vested (alex)", 1000],
      ["withheld for taxes, in shares", -320],
      ["shares kept", 680],
      ["sold", -900],
      ["gain on sales", 20],
      ["shares drawn down", 200], // sold 900, of which 20 was gain: 880 of vest value, against 680 kept
    ],
  );
  // a loss, and fewer shares sold than kept
  const lost = shape.flowSummary(
    [
      node("stock vested (alex)", 0, 1000),
      node("stock: withheld for taxes", 320, 0),
      node("stock: shares kept", 680, 0),
      node("from savings: capital losses", 0, 15),
      node("capital losses", 15, 0),
    ],
    [["stock: sold", "proceeds", 100]],
  );
  assert.deepEqual(
    lost.stock.slice(3).map((i) => [i.name, i.amount]),
    [
      ["sold", -100],
      ["loss on sales", -15],
      ["shares added", 565],
    ],
  );
  assert.deepEqual([lost.income, lost.other, lost.went], [[], [], []]);
  // no sale in the period: the card ends at the shares kept
  const quiet = shape.flowSummary(totals.slice(0, 5));
  assert.deepEqual(
    quiet.stock.map((i) => i.name),
    ["vested (alex)", "withheld for taxes, in shares", "shares kept"],
  );
});

test("a merchant question's open Transactions, newest first, for answering one by one", () => {
  const values = [
    ["txn_id", "date", "account_id", "amount", "payee_raw", "payee_text", "key", "status"],
    ["t1", "2026-09-01", "checking", "-20", "WILLOW ST 1", "WILLOW ST 1", "WILLOW ST", "open"],
    ["t2", "2026-10-01", "card", "-35", "WILLOW ST CAFE", "WILLOW ST CAFE", "WILLOW ST CAFE", "open"],
    ["t3", "2026-10-02", "card", "-10", "WILLOW ST", "WILLOW ST", "WILLOW ST", "decided"],
    ["t4", "2026-10-03", "card", "-12", "ACME GROCER", "ACME GROCER", "ACME GROCER", "open"],
    ["t5", "2026-10-04", "card", "-15", "WILLOW ST", "WILLOW ST", "WILLOW ST", "open"],
  ];
  assert.deepEqual(
    shape.reviewLines(values, "WILLOW ST", ["t5"]).map((l) => [l.id, l.amount]),
    [
      ["t2", -35],
      ["t1", -20],
    ],
  );
});

test("the subscriptions page totals what is still charged", () => {
  const page = shape.subscriptionsPage([
    ["key", "status", "yearly", "run_id"],
    ["PAGE TURNER BOOKS", "price changed", "155.88", "r1"],
    ["QUILL & INK", "active", "60", "r1"],
    ["WILLOW ST", "stopped", "240", "r1"],
  ]);
  assert.equal(page.total, 215.88);
  assert.deepEqual(
    page.subscriptions.map((r) => r.key),
    ["PAGE TURNER BOOKS", "QUILL & INK", "WILLOW ST"],
  );
  assert.equal("run_id" in page.subscriptions[0], false);
});

test("periods: a month, a quarter or a calendar year, shifted and named", () => {
  assert.deepEqual(
    ["month", "quarter", "year"].map((l) => shape.periodOf("2026-11-07", l)),
    ["2026-11", "2026-Q4", "2026"],
  );
  assert.deepEqual(shape.periodDays("2024-02"), ["2024-02-01", "2024-02-29"]);
  assert.deepEqual(shape.periodDays("2026-Q4"), ["2026-10-01", "2026-12-31"]);
  assert.deepEqual(shape.periodDays("2025"), ["2025-01-01", "2025-12-31"]);
  assert.deepEqual(
    [
      shape.shiftPeriod("2026-01", -1),
      shape.shiftPeriod("2026-Q1", -1),
      shape.shiftPeriod("2026-11", -12),
      shape.shiftPeriod("2026", -3),
    ],
    ["2025-12", "2025-Q4", "2025-11", "2023"],
  );
  assert.deepEqual(
    [shape.periodName("2026-10"), shape.periodName("2026-Q4"), shape.periodName("2026")],
    ["October 2026", "Q4 2026", "2026"],
  );
  assert.deepEqual(shape.quickPicks("2026-Q4"), ["2026-Q3", "2025-Q4"]);
  assert.deepEqual(shape.quickPicks("2026"), ["2025"]);
});

// food: 60 a month budgeted in October and November 2026; spending in November 2026 so far, and November 2025
const BOOK_VALUES = {
  budget: [
    ["month", "line_item", "group", "priority", "target", "actual"],
    ["2026-10", "food", "living", "high", 60, 55],
    ["2026-11", "food", "living", "high", 60, 12],
    ["2026-11", "media", "fun", "", 20, 13],
  ],
  daily: [
    ["date", "line_item", "spend", "run_id"],
    ["2026-10-12", "food", 55, "r1"],
    ["2026-11-03", "food", 10, "r1"],
    ["2026-11-06", "food", 2, "r1"],
    ["2026-11-05", "media", 13, "r1"],
    ["2025-11-02", "food", 8, "r1"],
    ["2025-11-15", "food", 40, "r1"],
    ["2024-10-20", "food", 30, "r1"],
    ["2024-11-01", "gifts", 25, "r1"],
  ],
  recurring: [
    ["month", "key", "line_item", "group", "expected", "actual", "run_id"],
    ["2026-11", "PAGE TURNER BOOKS", "media", "fun", "10", "13", "r1"],
    ["2025-11", "PAGE TURNER BOOKS", "media", "fun", "10", "10", "r1"],
  ],
  line_items: [
    ["line_item", "group", "priority", "run_id"],
    ["food", "living", "high", "r1"],
    ["media", "fun", "", "r1"],
  ],
};
const book = (): BudgetBook =>
  shape.budgetBook(BOOK_VALUES.budget, BOOK_VALUES.daily, BOOK_VALUES.recurring, BOOK_VALUES.line_items);

test("a month not over, beside the same days of another: the whole month's target, the other cut to as many days", () => {
  const v = shape.budgetView(book(), "2026-11", "2025-11", true, "2026-11-07");
  assert.deepEqual(
    [v.partial, v.sameWeeks, v.from, v.through, v.compareFrom, v.compareThrough],
    [true, true, "2026-11-01", "2026-11-07", "2025-11-01", "2025-11-07"],
  );
  assert.deepEqual(
    v.groups.map((g) => [g.name, g.target, g.actual, g.compared]),
    [
      ["living", 60, 12, 8],
      ["fun", 20, 13, 0],
    ],
  );
  const media = v.groups[1].lines[0];
  assert.deepEqual(media.recurring, [{ key: "PAGE TURNER BOOKS", expected: 10, actual: 13, compared: 10 }]);
  // a group the household gave a place comes first, in that order, whatever its size
  const placed = shape.budgetView({ ...book(), groupOrder: ["fun", "gone"] }, "2026-11", "2025-11", true, "2026-11-07");
  assert.deepEqual(
    placed.groups.map((g) => g.name),
    ["fun", "living"],
  );
  assert.deepEqual([v.target, v.actual, v.compared, v.recurring], [80, 25, 8, 13]);
  const whole = shape.budgetView(book(), "2026-11", "2025-11", false, "2026-11-07");
  assert.deepEqual(
    [whole.sameWeeks, whole.through, whole.compareThrough, whole.target, whole.compared],
    [false, "2026-11-30", "2025-11-30", 80, 48],
  );
});

test("a quarter beside any other: every month's target, and a Line Item only spent in the other still shows", () => {
  const v = shape.budgetView(book(), "2026-Q4", "2024-Q4", true, "2026-11-07");
  assert.deepEqual([v.through, v.compareThrough], ["2026-11-07", "2024-11-07"]);
  assert.deepEqual(
    v.groups.map((g) => [g.name, g.target, g.actual, g.compared, g.lines.map((l) => l.line_item)]),
    [
      ["living", 120, 67, 30, ["food"]],
      ["fun", 20, 13, 0, ["media"]],
      ["Other", 0, 0, 25, ["gifts"]],
    ],
  );
  const past = shape.budgetView(book(), "2025", "2024", true, "2026-11-07"); // a year that is over is whole
  assert.deepEqual(
    [past.partial, past.sameWeeks, past.through, past.actual, past.compared],
    [false, false, "2025-12-31", 48, 55],
  );
});

test("a lens's periods run from the first spending to today's, newest first", () => {
  assert.deepEqual(shape.lensPeriods(book(), "quarter", "2026-11-07").slice(0, 3), ["2026-Q4", "2026-Q3", "2026-Q2"]);
  assert.deepEqual(shape.lensPeriods(book(), "year", "2026-11-07"), ["2026", "2025", "2024"]);
  assert.equal(shape.lensPeriods(book(), "month", "2026-11-07").slice(-1)[0], "2024-10");
});

test("the run as a whole comes first with each line's level, and a failed stage needs you", () => {
  const log: unknown[][] = [
    ["run_id", "computed_at", "stage", "detail"],
    [
      "r9",
      "2001-03-02T07:10:00Z",
      "run",
      JSON.stringify({
        failed: ["legacy equity"],
        stages: [
          { stage: "legacy equity", status: "failed", seconds: 1, result: "ValueError: no grants tab" },
          { stage: "compute", status: "done", seconds: 9, result: "0 Transactions open in review" },
        ],
      }),
    ],
    ["r2", "2001-03-02T07:05:00Z", "compute", "{}"],
  ];
  const notes: unknown[][] = [
    ["run_id", "stage", "at", "n", "message", "level"],
    ["r9", "run", "", 0, "legacy equity: failed after 0:01: ValueError: no grants tab", "ERROR"],
    ["r9", "run", "", 1, "summary: 1 of 2 stages done", "ERROR"],
    ["r2", "compute", "", 0, "lots: a vest is missing", "WARN"],
  ];
  const status = shape.parseStatus(log, notes);
  assert.deepEqual(
    status.stages.map((s) => s.stage),
    ["run", "compute"],
  );
  assert.deepEqual(status.stages[1].levels, ["WARN"]);
  const failed = status.attention.find((a) => a.key === "stages_failed");
  assert.deepEqual(failed?.items, [{ title: "legacy equity", detail: "ValueError: no grants tab" }]);
  assert.equal(failed?.flags.length, 2);
  // Reports from before levels: every line INFO
  const old = shape.parseStatus(log.slice(0, 1).concat([log[2]]), [notes[0].slice(0, 5), notes[3].slice(0, 5)]);
  assert.deepEqual(old.stages[0].levels, ["INFO"]);
});

test("a check's card lists what compute found, and a warning no card speaks for is still on the page", () => {
  const log: unknown[][] = [
    ["run_id", "computed_at", "stage", "detail"],
    [
      "r2",
      "2001-03-02T07:05:00Z",
      "compute",
      JSON.stringify({
        version: "0.2.0",
        stubs_missing: 1,
        pay_not_deposited: 1,
        funds_unclassified: 2,
        things: {
          stubs_missing: [{ title: "sam, Acme Widgets", date: "2001-02-28", detail: "paid 90.00 into checking", link: "txn:t9" }],
          funds_unclassified: [
            { title: "PAGEX", detail: "20 in brokerage", link: "" },
            { title: "WILLX", detail: "50 in brokerage, ira", link: "" },
          ],
        },
      }),
    ],
  ];
  const notes: unknown[][] = [
    ["run_id", "stage", "at", "n", "message", "level"],
    ["r2", "compute", "", 0, "paychecks: 1 pay deposit with no stub, 1 stub with no deposit", "INFO"],
    ["r2", "compute", "", 1, "  did you forget sam's stubs? 1 missing, the latest paid 2001-02-28", "WARN"],
    ["r2", "compute", "", 2, "  2001-02-14 alex (Acme Widgets): net pay 80.00 never arrived in an account", "INFO"],
    ["r2", "compute", "", 3, "investments: 4 positions in 2 accounts worth 100 today; 3 dates valued", "INFO"],
    ["r2", "compute", "", 4, "valuation: 2 held funds have no asset class in securities: PAGEX, WILLX", "WARN"],
    ["r2", "compute", "", 5, "valuation: holdings for accounts the ledger doesn't list: old_ira", "WARN"],
    ["r2", "compute", "", 6, "lots: 2 sales whose basis before wash sales differs from the plan's", "WARN"],
  ];
  const status = shape.parseStatus(log, notes);
  const [stubs, lost, funds] = ["stubs_missing", "pay_not_deposited", "funds_unclassified"].map((key) =>
    status.attention.find((a) => a.key === key)!,
  );
  // each deposit with no stub, opening its own line; the log line is not repeated under them
  assert.deepEqual(stubs.items, [
    { title: "sam, Acme Widgets", date: "2001-02-28", detail: "paid 90.00 into checking", link: "txn:t9" },
  ]);
  assert.deepEqual(stubs.detail, []);
  // the lines under a check's line are its lines too: marked in the log, and said on a card with nothing listed
  assert.equal(stubs.flags.length, 3);
  assert.deepEqual(lost.detail, stubs.flags);
  // the funds, by name, and the way to where a class is set; a thing with no link has none
  assert.deepEqual([funds.label, funds.count, funds.action], ["held funds have no asset class", 2, "view:investments/accounts"]);
  assert.deepEqual(funds.items, [
    { title: "PAGEX", detail: "20 in brokerage" },
    { title: "WILLX", detail: "50 in brokerage, ira" },
  ]);
  assert.deepEqual(funds.flags, ["valuation: 2 held funds have no asset class in securities: PAGEX, WILLX"]);
  // the engine's wording before 0.66 is the same card
  const before = notes.map((n) =>
    n[3] === 4 ? [...n.slice(0, 4), "valuation: 1 held funds have no asset class in securities: PAGEX", "WARN"] : n,
  );
  assert.equal(shape.parseStatus(log, before).attention.find((a) => a.key === "funds_unclassified")!.flags.length, 1);
  // what no card speaks for: the two other warnings, as the engine said them
  assert.deepEqual(status.warnings, [
    { stage: "compute", level: "WARN", line: "valuation: holdings for accounts the ledger doesn't list: old_ira" },
    { stage: "compute", level: "WARN", line: "lots: 2 sales whose basis before wash sales differs from the plan's" },
  ]);
  // the release that made the reports: compute's own, else the whole run's
  assert.deepEqual(status.versions, { engine: "0.2.0", views: "", note: "" });
  const whole = [
    log[0],
    ["r9", "2001-03-02T07:00:00Z", "run", JSON.stringify({ version: "0.1.0", stages: [] })],
    ["r2", "", "compute", "{}"],
  ];
  assert.equal(shape.parseStatus(whole, []).versions.engine, "0.1.0");
  assert.equal(shape.parseStatus(RUN_LOG, RUN_NOTES).versions.engine, "");
  assert.deepEqual(shape.parseStatus(RUN_LOG, RUN_NOTES).warnings, []);
});

test("a failed stage's card speaks for the lines the run leaves about it, and for no other warning", () => {
  const log: unknown[][] = [
    ["run_id", "computed_at", "stage", "detail"],
    [
      "r9",
      "2001-03-02T07:10:00Z",
      "run",
      JSON.stringify({ stages: [{ stage: "legacy equity", status: "failed", seconds: 1, result: "ValueError: no grants tab" }] }),
    ],
  ];
  const notes: unknown[][] = [
    ["run_id", "stage", "at", "n", "message", "level"],
    ["r9", "run", "", 0, "run: no engine_settings.json in the household folder", "WARN"],
    ["r9", "run", "", 1, "legacy equity: failed after 0:01: ValueError: no grants tab", "ERROR"],
    ["r9", "run", "", 2, "legacy equity: the run goes on without it", "WARN"],
    ["r9", "run", "", 3, "  compute             not run", "WARN"],
  ];
  const status = shape.parseStatus(log, notes);
  assert.equal(status.attention.find((a) => a.key === "stages_failed")!.flags.length, 3);
  assert.deepEqual(status.warnings, [
    { stage: "run", level: "WARN", line: "run: no engine_settings.json in the household folder" },
  ]);
});

test("two releases are compared number by number, and the note says which side to bring up", () => {
  assert.deepEqual(
    [
      shape.compareReleases("0.9.0", "0.10.0"),
      shape.compareReleases("0.10.1", "0.10.0"),
      shape.compareReleases("1.0", "1.0.0"),
      shape.compareReleases("", "0.1.0"),
      shape.compareReleases("0.1.0-rc1", "0.1.0"),
    ],
    [-1, 1, 0, null, null],
  );
  assert.equal(shape.versionNote("0.2.0", "0.2.0"), "");
  assert.equal(shape.versionNote("", "0.2.0"), ""); // a run from before the engine said its release
  assert.match(
    shape.versionNote("0.1.0", "0.2.0"),
    /^These views are 0\.2\.0 and the reports were made by engine 0\.1\.0.*Run all/,
  );
  assert.match(
    shape.versionNote("0.3.0", "0.2.0"),
    /^The reports were made by engine 0\.3\.0 and these views are 0\.2\.0.*Deploy the views/,
  );
});

test("budget view: a Line Item's budgets each keep their part of its target, when it has two or more", () => {
  const lineTargets = [
    ["month", "line", "line_item", "target"],
    ["2026-10", "camp alex", "kids", 30],
    ["2026-11", "camp alex", "kids", 30],
    ["2026-11", "camp sam", "kids", 20],
    ["2026-11", "food", "food", 60],
  ];
  const budget = BOOK_VALUES.budget.concat([
    ["2026-10", "kids", "family", "high", 30, 0],
    ["2026-11", "kids", "family", "high", 50, 0],
  ]);
  const b = shape.budgetBook(budget, BOOK_VALUES.daily, BOOK_VALUES.recurring, BOOK_VALUES.line_items, lineTargets);
  const lines = (period: string) => {
    const out: Record<string, { line: string; target: number }[]> = {};
    for (const g of shape.budgetView(b, period, "2025-11", false, "2026-11-07").groups)
      for (const l of g.lines) out[l.line_item] = l.byLine;
    return out;
  };
  const month = lines("2026-11");
  assert.deepEqual(month.kids, [
    { line: "camp alex", target: 30 },
    { line: "camp sam", target: 20 },
  ]);
  assert.deepEqual(month.food, []); // one line: the Line Item's row is the line
  assert.deepEqual(lines("2026-Q4").kids[0], { line: "camp alex", target: 60 }); // summed over the period
});

test("budget view: what came in, from the flows report's months, summed over the period", () => {
  const flows = [
    ["period", "level", "source", "target", "amount", "run_id"],
    ["2026-10", "group", "net pay", "accounts", 50, "r1"],
    ["2026-11", "group", "net pay", "accounts", 60, "r1"],
    ["2026-11", "group", "other income", "accounts", 5, "r1"],
    ["2026-11", "line_item", "net pay", "accounts", 60, "r1"], // the Line Item level repeats it: left out
    ["2026", "group", "net pay", "accounts", 110, "r1"], // a year: left out, the months add up
  ];
  const b = shape.budgetBook(BOOK_VALUES.budget, BOOK_VALUES.daily, BOOK_VALUES.recurring, BOOK_VALUES.line_items, [], flows);
  const month = shape.budgetView(b, "2026-11", "2025-11", false, "2026-11-07");
  assert.deepEqual([month.pay, month.otherIncome], [60, 5]);
  const quarter = shape.budgetView(b, "2026-Q4", "2025-Q4", false, "2026-11-07");
  assert.deepEqual([quarter.pay, quarter.otherIncome], [110, 5]);
});

test("budget view: a giving Line Item's gifts by recipient, and the year's gifts to deductible recipients", () => {
  const giving = [
    ["month", "key", "name", "line_item", "given", "gifts", "deductible", "run_id"],
    ["2026-03", "QUILL & INK", "Quill & Ink", "gifts", 50, 2, "yes", "r1"],
    ["2026-11", "QUILL & INK", "Quill & Ink", "gifts", 20, 1, "yes", "r1"],
    ["2026-11", "WILLOW ST", "", "gifts", 40, 1, "", "r1"],
    ["2026-12", "WILLOW ST", "", "gifts", 10, 1, "", "r1"], // after today: not in the month so far
    ["2025-11", "WILLOW ST", "", "gifts", 30, 1, "no", "r1"],
  ];
  const b = shape.budgetBook(
    BOOK_VALUES.budget,
    BOOK_VALUES.daily,
    BOOK_VALUES.recurring,
    BOOK_VALUES.line_items,
    [],
    [],
    giving,
  );
  const month = shape.budgetView(b, "2026-11", "2025-11", true, "2026-11-07");
  const gifts = month.groups.flatMap((g) => g.lines).find((l) => l.line_item === "gifts");
  assert.deepEqual(gifts?.recipients, [
    // the year's so far, not only the month's: deductibility is a question of the tax year
    { key: "QUILL & INK", name: "Quill & Ink", given: 70, gifts: 3, deductible: "yes" },
    { key: "WILLOW ST", name: "WILLOW ST", given: 40, gifts: 1, deductible: "" },
  ]);
  assert.deepEqual(month.deductible, { year: "2026", given: 70, unsaid: 1 }); // March and November so far
  const last = shape.budgetView(b, "2025", "2024", false, "2026-11-07");
  assert.deepEqual(last.deductible, { year: "2025", given: 0, unsaid: 0 });
  const none = shape.budgetView(book(), "2026-11", "2025-11", true, "2026-11-07");
  assert.equal(none.deductible, null);
  // a month with no gifts still lists the year's recipients under the giving line item
  const quiet = shape.budgetView(b, "2026-10", "2025-10", true, "2026-11-07");
  const october = quiet.groups.flatMap((g) => g.lines).find((l) => l.line_item === "gifts");
  assert.deepEqual(
    october?.recipients.map((r) => [r.key, r.given]),
    [["QUILL & INK", 50]], // March's; November's are after October
  );
});

test("budget view: an annual Line Item's fund balance at the period's last month so far", () => {
  const funds = [
    ["month", "line", "line_item", "set_aside", "spent", "balance", "run_id"],
    ["2026-09", "upkeep", "food", 50, 0, 50, "r1"],
    ["2026-10", "upkeep", "food", 50, 20, 80, "r1"],
    ["2026-11", "upkeep", "food", 50, 90, 40, "r1"],
    ["2026-12", "upkeep", "food", 50, 0, 90, "r1"], // after today: not counted in November so far
  ];
  const b = shape.budgetBook(
    BOOK_VALUES.budget,
    BOOK_VALUES.daily,
    BOOK_VALUES.recurring,
    BOOK_VALUES.line_items,
    [],
    [],
    [],
    funds,
  );
  const food = (period: string) =>
    shape
      .budgetView(b, period, "2025-11", true, "2026-11-07")
      .groups.flatMap((g) => g.lines)
      .find((l) => l.line_item === "food");
  assert.equal(food("2026-11")?.balance, 40);
  assert.equal(food("2026-10")?.balance, 80); // a month that is over: its own end
  assert.equal(food("2026-Q4")?.balance, 40); // a quarter: its last month so far
  const none = shape.budgetView(book(), "2026-11", "2025-11", true, "2026-11-07").groups[0].lines[0];
  assert.equal(none.balance, null);
  // each month keeps what was set aside and spent, for the drawer's working; an older tab has the balance only
  assert.deepEqual(b.funds?.[1], { month: "2026-10", line: "upkeep", line_item: "food", balance: 80, set_aside: 50, spent: 20 });
  const old = shape.budgetBook(
    BOOK_VALUES.budget,
    BOOK_VALUES.daily,
    BOOK_VALUES.recurring,
    BOOK_VALUES.line_items,
    [],
    [],
    [],
    [
      ["month", "line", "line_item", "balance"],
      ["2026-10", "upkeep", "food", 80],
    ],
  );
  assert.deepEqual(old.funds, [{ month: "2026-10", line: "upkeep", line_item: "food", balance: 80 }]);
});

test("budget book: each Line Item's loan comes from editor_line_items, and an older tab without the column has none", () => {
  const cats = [
    ["line_item", "group", "priority", "loan", "run_id"],
    ["food", "living", "high", "", "r1"],
    ["interest", "home", "high", "acme_loan", "r1"],
  ];
  const b = shape.budgetBook(BOOK_VALUES.budget, BOOK_VALUES.daily, BOOK_VALUES.recurring, cats);
  assert.deepEqual(b.loans, { interest: "acme_loan" });
  assert.equal(book().loans, undefined);
});

test("charge Transactions: each recurring charge's Transactions, with whether each counts and why not", () => {
  const values = [
    ["key", "txn_id", "date", "spend", "payee", "counts", "why", "run_id"],
    ["PAGE TURNER BOOKS", "t2", "2026-10-03", "15", "PAGE TURNER BOOKS", "yes", "sets the latest price", "r1"],
    ["PAGE TURNER BOOKS", "t1", "2026-09-03 00:00:00", "4", "PAGE TURNER BOOKS", "no", "marked one-off", "r1"],
    ["", "t0", "2026-08-03", "15", "", "yes", "", "r1"], // no key: dropped
  ];
  assert.deepEqual(shape.chargeLines(values), [
    {
      key: "PAGE TURNER BOOKS",
      txn_id: "t2",
      date: "2026-10-03",
      spend: 15,
      payee: "PAGE TURNER BOOKS",
      counts: true,
      why: "sets the latest price",
    },
    {
      key: "PAGE TURNER BOOKS",
      txn_id: "t1",
      date: "2026-09-03",
      spend: 4,
      payee: "PAGE TURNER BOOKS",
      counts: false,
      why: "marked one-off",
    },
  ]);
  assert.deepEqual(shape.chargeLines([]), []);
  assert.throws(() => shape.chargeLines([["key", "date"]]), /recurring_charges tab is missing columns/);
});

test("budget checks: each check's row, none before a run writes the tab, and a Status card that opens each", () => {
  const values = [
    ["check", "kind", "about", "line_item", "label", "detail", "open", "run_id"],
    ["target_high|hobby|t9", "target_high", "hobby", "hobby", "Budget $55.00, usually $20.00", "Its budget...", "txn:t9", "r1"], // leak-guard: allow (made up)
    ["", "price_changed", "X", "media", "x", "x", "charge:X", "r1"], // no fingerprint: dropped
  ];
  const checks = shape.budgetChecks(values);
  assert.deepEqual(checks, [
    {
      check: "target_high|hobby|t9",
      kind: "target_high",
      about: "hobby",
      line_item: "hobby",
      label: "Budget $55.00, usually $20.00", // leak-guard: allow (made up)
      detail: "Its budget...",
      open: "txn:t9",
    },
  ]);
  assert.equal(shape.budgetChecks([]), null); // not written yet, unlike written and empty
  assert.deepEqual(shape.budgetChecks([values[0]]), []);
  const status = shape.parseStatus([], [], [], [], values);
  const card = status.attention.find((a) => a.key === "budget_checks");
  assert.equal(card?.label, "thing to check on the Budget page");
  assert.deepEqual(card?.items, [{ title: "Budget $55.00, usually $20.00", detail: "Its budget...", link: "budget:hobby" }]); // leak-guard: allow (made up)
  assert.equal(card?.action, "view:budget");
});

test("each charge that changed price is its own item on Status, opening that charge", () => {
  const log: unknown[][] = [
    ["run_id", "computed_at", "stage", "detail"],
    ["r2", "2001-03-02T07:00:00+00:00", "compute", JSON.stringify({ subscription_price_changes: 2 })],
  ];
  const notes: unknown[][] = [
    ["run_id", "stage", "at", "n", "message"],
    ["r2", "compute", "2001-03-02T07:00:00+00:00", 0, "tracked recurring charges: 3, 400 a year, 2 changed price lately"],
    [
      "r2",
      "compute",
      "2001-03-02T07:00:00+00:00",
      1,
      "recurring charge: PAGE TURNER BOOKS now 15.00, was 4.00 (+275%) from 2001-03-01", // leak-guard: allow (made up)
    ],
    ["r2", "compute", "2001-03-02T07:00:00+00:00", 2, "recurring charge: QUILL & INK now 9.00, was 8.00 (+12%) from 2001-02-20"], // leak-guard: allow (made up)
  ];
  const card = shape.parseStatus(log, notes).attention.find((a) => a.key === "subscription_price_changes");
  assert.equal(card?.label, "recurring charges changed price");
  assert.deepEqual(card?.items, [
    { title: "PAGE TURNER BOOKS", detail: "Now 15.00, was 4.00 (+275%) from 2001-03-01", link: "charge:PAGE TURNER BOOKS" }, // leak-guard: allow (made up)
    { title: "QUILL & INK", detail: "Now 9.00, was 8.00 (+12%) from 2001-02-20", link: "charge:QUILL & INK" }, // leak-guard: allow (made up)
  ]);
  assert.deepEqual(card?.detail, []); // the items say it, so the log lines aren't repeated under them
});

test("the page's floating preview gives the engine's numbers, from the fixture both check", () => {
  // tests/fixtures/floating_targets.json: worked out by budget.history and checked by tests/test_budget.py too
  const doc = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "tests", "fixtures", "floating_targets.json"), "utf8"));
  assert.ok(doc.cases.length >= 3);
  for (const c of doc.cases) {
    assert.ok(Math.abs(shape.floatingValue(c.values, c.sigma) - c.value) < 1e-6, c.why);
  }
  assert.equal(shape.floatingValue([], 0.25), 0);
});

test("target inputs: each month a floating target averages, and none before a run writes the tab", () => {
  const values = [
    ["month", "line", "line_item", "rule", "input", "spend", "left_out", "mean", "spread", "sigma", "value", "run_id"],
    ["2026-10", "petrol", "petrol", "trailing", "2026-06", "40", "0", "37.5", "26.3", "0.25", "44.07", "r1"],
    ["2026-10", "petrol", "petrol", "trailing", "2026-07", "60", "30", "37.5", "26.3", "0.25", "44.07", "r1"],
  ];
  const rows = shape.targetInputs(values);
  assert.deepEqual(rows?.[1], {
    month: "2026-10",
    line: "petrol",
    line_item: "petrol",
    rule: "trailing",
    input: "2026-07",
    spend: 60,
    left_out: 30,
    mean: 37.5,
    spread: 26.3,
    sigma: 0.25,
    value: 44.07,
  });
  assert.equal(shape.targetInputs([]), null);
  assert.throws(() => shape.targetInputs([["month", "line"]]), /target_inputs tab is missing columns/);
});

test("a Transaction says whether it is marked one-off", () => {
  const head = ["date", "account_id", "amount", "payee_raw", "payee_text", "line_item", "splits", "txn_id", "one_off"];
  const txns = shape.parseTransactions([
    head,
    ["2026-07-02", "a1", "-30", "WILLOW ST", "", "petrol", "", "t1", "TRUE"],
    ["2026-07-03", "a1", "-20", "WILLOW ST", "", "petrol", "", "t2", ""],
  ]);
  assert.deepEqual(
    txns.map((t) => [t.id, t.one_off]),
    [
      ["t1", true],
      ["t2", false],
    ],
  );
});

test("Transactions between two days: these Line Items', both days in, the most spent first; a Group's Line Items", () => {
  const t = (id: string, date: string, line_item: string, amount: number) =>
    ({
      id,
      date,
      line_item,
      amount,
      account: "",
      payee: "",
      split: "",
      items: [],
      key: "",
      note: "",
      one_off: false,
      type: "",
      typeBy: "",
      ownerBy: "",
      event: "",
      eventName: "",
    }) as Txn;
  const txns = [
    t("a", "2001-07-01", "food", -20),
    t("b", "2001-07-31", "food", -50),
    t("c", "2001-08-01", "food", -90),
    t("d", "2001-07-10", "hobby", -10),
  ];
  assert.deepEqual(
    shape.linesBetween(txns, "2001-07-01", "2001-07-31", ["food", "hobby"]).map((x) => x.id),
    ["b", "a", "d"],
  );
  const cats = [
    ["line_item", "group", "priority"],
    ["food", "living", "high"],
    ["hobby", "fun", "low"],
    ["gifts", "living", "low"],
  ];
  assert.deepEqual(shape.lineItemsIn(cats, ["living"]), ["food", "gifts"]);
  assert.deepEqual(shape.lineItemsIn(cats, []), []);
  assert.deepEqual(shape.lineItemsIn([], ["living"]), []);
});

test("the page's price change preview follows the engine's rule, from the fixture both check", () => {
  // tests/fixtures/charge_prices.json: checked by tests/test_subscriptions.py against recurring.price_changed
  const doc = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "tests", "fixtures", "charge_prices.json"), "utf8"));
  assert.ok(doc.cases.length >= 5);
  for (const c of doc.cases) assert.equal(shape.priceChanged(c.latest, c.previous), c.changed, c.why);
});

test("the page's cadence preview finds the engine's cadence, from the fixture both check", () => {
  const doc = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "tests", "fixtures", "charge_cadences.json"), "utf8"));
  assert.ok(doc.cases.length >= 5);
  for (const c of doc.cases) assert.equal(shape.chargeCadence(c.dates), c.cadence, c.why);
});

test("equity: a share's worth, a grant's setting name and the price range, as equity.py and settings have them", () => {
  assert.equal(shape.sharePrice("RSU", 50, 40), 50);
  assert.equal(shape.sharePrice("option", 50, 40), 10); // an option is worth what the price is over its grant price
  assert.equal(shape.sharePrice("NSO", 30, 40), 0);
  assert.equal(shape.grantKey("C-1234 A"), "c_1234_a"); // settings.symbol_key
  // the range is a share of the price, as a fraction or a percent; anything else is the default
  assert.equal(shape.equityRange(null), 0.2);
  assert.equal(shape.equityRange("0.1"), 0.1);
  assert.equal(shape.equityRange("25%"), 0.25);
  for (const bad of ["nothing", "0", "-10%", "150%", ""]) assert.equal(shape.equityRange(bad), 0.2, bad);
  // the last vest is the latest month valued at its vest's own price, for that symbol
  const months = [
    { month: "2001-02", symbol: "ACME", price: 40, basis: "vested" },
    { month: "2001-03", symbol: "ACME", price: 50, basis: "vested" },
    { month: "2001-04", symbol: "ACME", price: 60, basis: "latest" },
    { month: "2001-05", symbol: "OTHER", price: 70, basis: "vested" },
  ];
  assert.deepEqual(shape.lastVest(months, "ACME"), { month: "2001-03", price: 50 });
  assert.equal(shape.lastVest(months, "NONE"), null);
  // a share award moves the same both ways; an option is worth nothing under its grant price
  const award = shape.priceBand(50, 0.2, (p) => 10 * shape.sharePrice("RSU", p, null));
  assert.deepEqual(award, { lowPrice: 40, highPrice: 60, low: 400, mid: 500, high: 600 });
  const option = shape.priceBand(50, 0.2, (p) => 10 * shape.sharePrice("NSO", p, 45));
  assert.deepEqual([option.low, option.mid, option.high], [0, 50, 150]);
});

test("gift Transactions name each gift's recipient, for a recipient to open to its gifts", () => {
  const values = [
    ["txn_id", "month", "key", "line_item", "run_id"],
    ["t1", "2001-03", "QUILL & INK", "gifts", "r1"],
    ["", "2001-03", "WILLOW ST", "gifts", "r1"], // no line: dropped
  ];
  // an older tab, before recipients could be merged: no key came from another
  assert.deepEqual(shape.giftLines(values), [
    { txn_id: "t1", month: "2001-03", key: "QUILL & INK", line_item: "gifts", from_key: "" },
  ]);
  assert.deepEqual(shape.giftLines([]), []);
  const merged = [
    ["txn_id", "month", "key", "line_item", "from_key", "run_id"],
    ["t2", "2001-03", "QUILL & INK", "gifts", "WILLOW ST", "r1"],
  ];
  assert.deepEqual(shape.giftLines(merged), [
    { txn_id: "t2", month: "2001-03", key: "QUILL & INK", line_item: "gifts", from_key: "WILLOW ST" },
  ]);
});

test("the withholding plan previews a vest rate and an extra as the engine would plan them", () => {
  // tests/fixtures/withholding_preview.json: checked by tests/test_projection.py against projection.plan_preview
  const doc = JSON.parse(
    readFileSync(join(__dirname, "..", "..", "..", "tests", "fixtures", "withholding_preview.json"), "utf8"),
  );
  for (const c of doc.cases) {
    assert.deepEqual(shape.planPreview(c.row, c.rate, c.extra), { lands: c.lands, penaltyFree: c.penalty_free }, c.why);
    assert.equal(shape.planExtra(c.row, c.rate, 0), c.goal_extra, c.why);
    assert.equal(shape.planRate(c.row, c.extra, 0, doc.floor, doc.ceiling), c.goal_rate, c.why);
    assert.equal(shape.planRate(c.row, c.extra, 0), c.goal_rate, c.why); // the page's own bounds are the same
  }
});

test("spending over time: each month's spending by Group or Line Item, one-offs out on request", () => {
  const book = shape.budgetBook(
    [],
    [
      ["date", "line_item", "spend", "one_off"],
      ["2026-01-05", "food", 40, 0],
      ["2026-01-09", "petrol", 30, 0],
      ["2026-03-02", "food", 50, 0],
      ["2026-03-04", "hobby", 80, 50],
      ["2026-03-20", "petrol", -40, 0], // a refund bigger than the month's fuel
    ],
    [],
    [
      ["line_item", "group"],
      ["food", "home"],
      ["petrol", "commute"],
      ["hobby", "fun"],
    ],
  );
  const g = shape.spendingOverTime(book, "group", {});
  assert.deepEqual(g.months, ["2026-01", "2026-02", "2026-03"]); // a month with nothing still has its place
  assert.deepEqual(g.keys, ["home", "fun", "commute"]); // most spent first; commute got more back than it spent
  assert.deepEqual(g.values.home, [40, 0, 50]);
  // a month's total is what was spent less what came back; above the line is what was spent
  assert.deepEqual(
    [g.totals, g.spent],
    [
      [70, 0, 90],
      [70, 0, 130],
    ],
  );
  assert.deepEqual(g.below, { commute: [0, 0, 40] });
  assert.deepEqual(shape.spendingOverTime(book, "group", { withoutOneOffs: true }).totals, [70, 0, 40]);
  // a Group opened into its Line Items, and a range: the keys keep their order from the whole book
  const c = shape.spendingOverTime(book, "line_item", { group: "home", from: "2026-02" });
  assert.deepEqual([c.months, c.keys, c.values.food], [["2026-02", "2026-03"], ["food"], [0, 50]]);
  const p = shape.spendingOverTime(book, "line_item", {});
  assert.deepEqual(p.keys, ["food", "hobby", "petrol"]);
  // however it is stacked, each month comes to the same: money back in one Line Item is not lost in the other view
  assert.deepEqual([p.totals, p.spent], [g.totals, g.spent]);
  const mixed = shape.budgetBook(
    [],
    [
      ["date", "line_item", "spend"],
      ["2026-01-05", "food", 40],
      ["2026-01-06", "household", -15], // money back in one Line Item of a Group that spent in another
    ],
    [],
    [
      ["line_item", "group"],
      ["food", "home"],
      ["household", "home"],
    ],
  );
  const byGroup = shape.spendingOverTime(mixed, "group", {});
  const byLineItem = shape.spendingOverTime(mixed, "line_item", {});
  assert.deepEqual([byGroup.totals, byLineItem.totals], [[25], [25]]);
  assert.deepEqual([byGroup.spent, byLineItem.spent], [[25], [40]]); // by Line Item the 15 back is under the line
  assert.deepEqual(byLineItem.below, { household: [15] });
});

test("spending over time keeps a refund month at zero and says how far below it went", () => {
  const book = shape.budgetBook(
    [],
    [
      ["date", "line_item", "spend"],
      ["2026-01-05", "petrol", 30],
      ["2026-02-05", "petrol", -10],
    ],
    [],
    [],
  );
  const t = shape.spendingOverTime(book, "line_item", {});
  assert.deepEqual(
    [t.values.petrol, t.below.petrol, t.totals],
    [
      [30, 0],
      [0, 10],
      [30, -10],
    ],
  );
  assert.equal(book.oneOffs, undefined); // a Reports tab from before the one_off column
});

const SEARCH_TAB = [
  [
    "txn_id",
    "date",
    "account_id",
    "amount",
    "payee_raw",
    "payee_text",
    "key",
    "line_item",
    "splits",
    "items",
    "decided_by",
    "status",
    "note",
    "one_off",
    "recurring",
    "recurring_name",
    "recurring_counts",
    "source",
    "doc_id",
  ],
  [
    "t1",
    "2026-03-04",
    "card",
    -12.5,
    "PAGE TURNER BOOKS 0042",
    "Page Turner Books",
    "PAGE TURNER BOOKS",
    "media",
    "",
    "",
    "rule",
    "decided",
    "",
    "FALSE",
    "PAGE TURNER BOOKS",
    "Book club",
    "yes",
    "csv",
    "d1",
  ],
  [
    "t2",
    "2026-03-09",
    "card",
    -50,
    "ACME GROCER",
    "ACME GROCER",
    "ACME GROCER",
    "food",
    "food -30.00; household -20.00",
    '[["household","Broom",20,"i1"]]',
    "you, split",
    "decided",
    "party",
    "TRUE",
    "",
    "",
    "",
    "ofx",
    "d2",
  ],
  [
    "t3",
    "2025-12-30",
    "checking",
    80,
    "WILLOW ST REFUND",
    "WILLOW ST REFUND",
    "WILLOW ST",
    "family",
    "",
    "",
    "",
    "open",
    "",
    "FALSE",
    "",
    "",
    "",
    "csv",
    "d3",
  ],
];

test("search reads every Transaction with what can be corrected beside what came from the bank", () => {
  const page = shape.searchPage(
    SEARCH_TAB,
    [
      ["line_item", "group"],
      ["food", "living"],
      ["media", "fun"],
    ],
    [
      ["key", "name"],
      ["PAGE TURNER BOOKS", "Book club"],
    ],
  );
  assert.deepEqual(
    page.lines.map((l) => l.id),
    ["t2", "t1", "t3"],
  ); // newest first
  const t2 = page.lines[0];
  assert.deepEqual(
    [t2.items, t2.oneOff, t2.split, t2.source, t2.doc],
    ["Broom", true, "food -30.00; household -20.00", "ofx", "d2"],
  );
  assert.deepEqual([page.lines[1].recurringName, page.lines[1].recurringCounts], ["Book club", true]);
  assert.deepEqual(page.charges, [{ key: "PAGE TURNER BOOKS", name: "Book club" }]);
});

test("a search's dates are a length and the day it ends, stepped back and on by the length", () => {
  const today = "2026-11-15";
  const r = (unit: SearchRange["unit"], end: string, days = 90): SearchRange => ({ unit, days, end });
  // days count back from the end, that day included
  assert.deepEqual(shape.searchRange(r("days", "today"), today), { from: "2026-08-18", to: "2026-11-15" });
  assert.deepEqual(shape.rangeLabel(r("days", "today"), today), {
    label: "90 days ending today",
    span: "Aug 18 to Nov 15, 2026",
  });
  assert.deepEqual(shape.searchRange(r("days", "2026-01-10", 30), today), { from: "2025-12-12", to: "2026-01-10" });
  assert.equal(shape.rangeLabel(r("days", "2026-01-10", 30), today).span, "Dec 12, 2025 to Jan 10, 2026");
  assert.equal(shape.rangeLabel(r("days", "2026-01-10", 1), today).label, "1 day ending Jan 10, 2026");
  // a calendar length is the one the end falls in, up to the end
  assert.deepEqual(shape.searchRange(r("month", "month"), today), { from: "2026-10-01", to: "2026-10-31" });
  assert.equal(shape.rangeLabel(r("month", "month"), today).label, "October 2026");
  assert.equal(shape.rangeLabel(r("month", "today"), today).label, "November 2026 so far");
  assert.deepEqual(shape.searchRange(r("quarter", "quarter"), today), { from: "2026-07-01", to: "2026-09-30" });
  assert.equal(shape.rangeLabel(r("quarter", "2026-11-10"), today).label, "Q4 2026 to Nov 10");
  assert.deepEqual(shape.searchRange(r("year", "year"), today), { from: "2025-01-01", to: "2025-12-31" });
  assert.equal(shape.rangeLabel(r("year", "year"), today).label, "2025");
  // back by the length; on stops at today, and can't go past it
  assert.deepEqual(shape.stepRange(r("days", "today"), -1, today), r("days", "2026-08-17"));
  assert.deepEqual(shape.stepRange(r("days", "2026-08-17"), 1, today), r("days", "today"));
  assert.equal(shape.stepRange(r("days", "today"), 1, today), null);
  assert.deepEqual(shape.stepRange(r("month", "month"), -1, today), r("month", "2026-09-30"));
  assert.deepEqual(shape.stepRange(r("month", "2026-09-30"), 1, today), r("month", "2026-10-31"));
  assert.deepEqual(shape.stepRange(r("month", "2026-10-31"), 1, today), r("month", "today")); // November so far
  assert.deepEqual(shape.stepRange(r("month", "2024-02-29"), -1, today), r("month", "2024-01-31"));
  assert.deepEqual(shape.stepRange(r("quarter", "quarter"), 1, today), r("quarter", "today"));
  // years are whole months, the end's and those before it; all time has no first day and no steps
  const yrs = (end: string, years = 2): SearchRange => ({ unit: "years", days: 0, years, end });
  assert.deepEqual(shape.searchRange(yrs("today"), today), { from: "2024-12-01", to: "2026-11-15" });
  assert.equal(shape.rangeLabel(yrs("today", 1), today).label, "1 year ending today");
  assert.deepEqual(shape.stepRange(yrs("today"), -1, today), yrs("2024-11-30"));
  assert.deepEqual(shape.searchRange(yrs("2024-11-30"), today), { from: "2022-12-01", to: "2024-11-30" });
  assert.deepEqual(shape.stepRange(yrs("2024-11-30"), 1, today), yrs("today"));
  const all: SearchRange = { unit: "all", days: 0, end: "today" };
  assert.deepEqual(shape.searchRange(all, today), { from: "", to: "2026-11-15" });
  assert.equal(shape.stepRange(all, -1, today), null);
  assert.deepEqual(shape.rangeLabel(all, today), { label: "All time", span: "Every day up to Nov 15, 2026" });
});

test("an amount typed in the search bar: exactly, at least, at most or between", () => {
  assert.deepEqual(
    ["50", ">50", "50+", "<20", "<=20", "20..100", "100-20", "$1,200", "abc", ""].map((t) => shape.parseAmount(t)), // leak-guard: allow (made up)
    [
      { min: 50, max: 50 },
      { min: 50, max: null },
      { min: 50, max: null },
      { min: null, max: 20 },
      { min: null, max: 20 },
      { min: 20, max: 100 },
      { min: 20, max: 100 },
      { min: 1200, max: 1200 },
      null,
      null,
    ],
  );
});

test("the search bar offers any text, the fields named, and values the Transactions hold; a field chosen offers its values", () => {
  const line = (id: string, payee: string, line_item: string, amount: number) =>
    ({
      id,
      date: "2026-03-01",
      payee,
      line_item,
      amount,
      key: payee.toUpperCase(),
      account: "card",
      recurring: "",
      recurringName: "",
    }) as SearchLine;
  const lines = [line("a", "Cat Care", "kids", -40), line("b", "Cat Care", "kids", -20), line("c", "ACME GROCER", "food", -9)];
  const groups = { kids: "home", food: "living" };
  const opts = (text: string, draft = "") =>
    shape.searchSuggest(text, draft, lines, groups).map((o) => [o.kind, o.field, o.value, o.label]);
  // nothing typed: every field
  assert.equal(shape.searchSuggest("", "", lines, groups).filter((o) => o.kind === "field").length, 23);
  // "cat": any text, then values, the commonest first
  assert.deepEqual(opts("cat"), [
    ["any", "", "cat", "Any text holds cat"],
    ["value", "payee", "^Cat Care$", "Payee is Cat Care"],
    ["value", "key", "^CAT CARE$", "Merchant key is CAT CARE"],
  ]);
  assert.equal(shape.searchSuggest("cat", "", lines, groups)[1].detail, "2 Transactions, -$60.00"); // leak-guard: allow (made up)
  // "item": the fields whose names hold it come after any text
  assert.deepEqual(
    opts("item").filter((o) => o[0] === "field"),
    [
      ["field", "line_item", "", "Line Item"],
      ["field", "items", "", "Items bought"],
    ],
  );
  // a field chosen: a pattern, its values holding what is typed, and grouping by it
  assert.deepEqual(opts("o", "line_item"), [
    ["pattern", "line_item", "o", "Line Item holds o"],
    ["value", "line_item", "^food$", "food"],
    ["group", "line_item", "", "Group by Line Item"],
  ]);
  // "field: text" chooses the field
  assert.deepEqual(opts("payee: acme")[0], ["pattern", "payee", "acme", "Payee holds acme"]);
  // an amount, a choice, and a field to group by only
  assert.deepEqual(opts("20..100", "amount"), [["amount", "amount", "20..100", "Amount 20 to 100"]]);
  assert.deepEqual(opts("", "direction"), [
    ["choice", "direction", "out", "Money: Out"],
    ["choice", "direction", "in", "Money: In"],
  ]);
  assert.deepEqual(opts("", "month"), [["group", "month", "", "Group by month"]]);
  // a value with regex characters is found as written
  assert.equal(shape.searchSuggest("", "payee", [line("d", "A+B (NY)", "food", -1)], groups)[0].value, "^A\\+B \\(NY\\)$");
});

test("the Transactions found group by any field, each group with its totals, the biggest first or by date", () => {
  const line = (id: string, date: string, line_item: string, amount: number) =>
    ({ id, date, line_item, amount, recurring: "", recurringName: "", payee: "x" }) as SearchLine;
  const lines = [
    line("a", "2001-03-02", "food", -20),
    line("b", "2001-02-10", "media", -90),
    line("c", "2001-03-15", "food", -30.1),
    line("d", "2001-03-20", "food", 5.05),
    line("e", "2000-12-01", "", -1),
  ];
  const groups = { food: "living", media: "fun" };
  const by = (field: string, ascending?: boolean) =>
    shape
      .groupSearch(lines, field, groups, ascending)
      .map((g) => [g.key, g.lines.map((l) => l.id).join(""), g.out, g.inn, g.net]);
  // the biggest net first, lines in the order they came, cents kept
  assert.deepEqual(by("line_item"), [
    ["media", "b", 90, 0, -90],
    ["food", "acd", 50.1, 5.05, -45.05],
    ["", "e", 1, 0, -1],
  ]);
  assert.deepEqual(
    by("group").map((g) => g[0]),
    ["fun", "living", ""],
  );
  // months and years by date, newest first unless ascending
  assert.deepEqual(
    by("month").map((g) => g[0]),
    ["2001-03", "2001-02", "2000-12"],
  );
  assert.deepEqual(
    by("year", true).map((g) => g[0]),
    ["2000", "2001"],
  );
});

test("each search field is a pattern found anywhere in it, ignoring case; dates by prefix, amounts either way of zero", () => {
  const page = shape.searchPage(
    SEARCH_TAB,
    [
      ["line_item", "group"],
      ["food", "living"],
      ["media", "fun"],
    ],
    [],
  );
  const ids = (q: SearchQuery) => page.lines.filter(shape.compileSearch(q, page.groups).test).map((l) => l.id);
  assert.deepEqual(ids({ text: { payee: "turner" } }), ["t1"]); // anywhere in the field
  assert.deepEqual(ids({ text: { payee: "^page" } }), ["t1"]); // ^ and $ anchor it
  assert.deepEqual(ids({ text: { payee: "^turner" } }), []);
  assert.deepEqual(ids({ text: { payee: "^page turner books$" } }), ["t1"]);
  assert.deepEqual(ids({ text: { payee: ".*turner.*" } }), ["t1"]); // a pattern written for the old rule still works
  assert.deepEqual(ids({ text: { raw: "\\d{4}" } }), ["t1"]); // the bank's own text
  assert.deepEqual(ids({ text: { line_item: "household" } }), ["t2"]); // a split's part counts
  assert.deepEqual(ids({ text: { group: "living" } }), ["t2"]);
  assert.deepEqual(ids({ text: { recurring: "book club|x" } }), ["t1"]);
  assert.deepEqual(ids({ text: { items: "broom" }, oneOff: "yes", split: "yes" }), ["t2"]);
  assert.deepEqual(ids({ text: {}, from: "2026", to: "2026-03-05" }), ["t1"]);
  assert.deepEqual(ids({ text: {}, min: 40, max: 60 }), ["t2"]);
  assert.deepEqual(ids({ text: {}, direction: "in" }), ["t3"]);
  assert.deepEqual(ids({ text: {}, recurring: "no", status: "open" }), ["t3"]);
  const bad = shape.compileSearch({ text: { payee: "(", note: "x".repeat(201) } }, {});
  assert.ok(bad.errors.payee && bad.errors.note === "at most 200 characters");
  assert.equal(bad.test(page.lines[0]), true); // a broken pattern filters nothing until it is fixed
});

test("search sorts by any field, newest first among equals", () => {
  const page = shape.searchPage(
    SEARCH_TAB,
    [
      ["line_item", "group"],
      ["food", "living"],
      ["media", "fun"],
      ["family", "family"],
    ],
    [],
  );
  const by = (f: string, d = false) => shape.sortSearch(page.lines, f, d, page.groups).map((l) => l.id);
  assert.deepEqual(by("amount"), ["t2", "t1", "t3"]);
  assert.deepEqual(by("amount", true), ["t3", "t1", "t2"]);
  assert.deepEqual(by("account"), ["t2", "t1", "t3"]); // card, card (newest first), checking
  assert.deepEqual(by("group"), ["t3", "t1", "t2"]);
  assert.deepEqual(by("oneOff", true)[0], "t2");
});

// hobby is a type asks which line item (owners.py): kids and family are who.
const OWNED_LINES = [
  [
    "txn_id",
    "date",
    "account_id",
    "amount",
    "payee_raw",
    "payee_text",
    "key",
    "line_item",
    "splits",
    "type",
    "type_splits",
    "owner",
    "owner_by",
    "event",
    "items",
    "status",
  ],
  [
    "t1",
    "2026-03-01",
    "card",
    -30,
    "QUILL & INK",
    "",
    "QUILL & INK",
    "kids",
    "",
    "hobby",
    "",
    "kids",
    "you",
    "lake",
    "",
    "decided",
  ],
  ["t2", "2026-03-02", "card", -20, "QUILL & INK 2", "", "QUILL & INK", "hobby", "", "hobby", "", "", "ask", "", "", "decided"],
  [
    "t3",
    "2026-03-03",
    "card",
    -60,
    "PAGE TURNER BOOKS",
    "",
    "PAGE TURNER BOOKS",
    "kids",
    "kids -30.00; family -10.00; household -20.00",
    "hobby",
    "hobby -30.00; hobby -10.00; household -20.00",
    "kids",
    "you",
    "lake",
    '[["hobby", "Glue", -8, "i1"], ["household", "Soap", -20, "i2"]]',
    "decided",
  ],
  ["t4", "2026-03-04", "card", -50, "ACME GROCER", "", "ACME GROCER", "food", "", "food", "", "", "", "", "", "open"],
];
const HAPPENED = [
  ["event_id", "name", "date", "lines", "total", "by_type", "by_line_item"],
  ["lake", "The lake", "2026-03-02", 2, 90, '{"hobby": 70, "household": 20}', '{"kids": 60, "household": 20, "family": 10}'],
  ["fair", "Fair", "2026-08-01", 0, 0, "{}", "{}"],
];

test("a Transaction asks which Line Item carries what it is, how its owner was found and its event", () => {
  const txns = shape.parseTransactions(OWNED_LINES, HAPPENED);
  const of = (id: string) => txns.filter((t) => t.id === id).map((t) => [t.line_item, t.type, t.amount, t.ownerBy, t.eventName]);
  assert.deepEqual(of("t1"), [["kids", "hobby", -30, "you", "The lake"]]);
  assert.deepEqual(of("t2"), [["hobby", "hobby", -20, "ask", ""]]);
  // a split line: one row per part, each with its type; an order's items go with the part of their type
  assert.deepEqual(of("t3"), [
    ["kids", "hobby", -30, "you", "The lake"],
    ["family", "hobby", -10, "you", "The lake"],
    ["household", "household", -20, "you", "The lake"],
  ]);
  assert.deepEqual(
    txns.filter((t) => t.id === "t3").map((t) => t.items.map((i) => i.name)),
    [["Glue"], ["Glue"], ["Soap"]],
  );
  // a Reports tab from before types: each line is its own type
  const old = shape.parseTransactions(OWNED_LINES.map((r) => r.slice(0, 9)));
  assert.deepEqual(
    old.map((t) => t.type),
    old.map((t) => t.line_item),
  );
  // the lines of a type, whoever they are filed under, beside a Line Item's own
  const ids = (list: Txn[]) => list.map((t) => t.id + ":" + t.line_item).sort();
  assert.deepEqual(ids(shape.linesBetween(txns, "2026-03-01", "2026-03-31", [], ["hobby"])), [
    "t1:kids",
    "t2:hobby",
    "t3:family",
    "t3:kids",
  ]);
  assert.deepEqual(ids(shape.linesBetween(txns, "2026-03-01", "2026-03-31", ["kids"])), ["t1:kids", "t3:kids"]);
  // "untyped" asks for the lines nothing gives a type, once any line has one
  const said = txns.map((t) => ({ ...t, typeBy: t.type === "hobby" ? "merchant" : "" }));
  assert.deepEqual(ids(shape.linesBetween(said, "2026-03-01", "2026-03-31", [], ["untyped"])), ["t3:household", "t4:food"]);
  assert.deepEqual(ids(shape.linesBetween(old, "2026-03-01", "2026-03-31", [], ["untyped"])), []); // before types
});

test("the Transaction page is given a split as it is written: by type, a part naming its own owner", () => {
  const line = shape.findLine(OWNED_LINES, "t3")!;
  assert.deepEqual([line.type, line.owner, line.ownerBy, line.event], ["hobby", "kids", "you", "lake"]);
  assert.deepEqual(line.typeParts, [
    ["hobby", -30], // filed under the line's owner
    ["hobby@family", -10], // filed under someone else: the part says who
    ["household", -20],
  ]);
  const whole = shape.findLine(OWNED_LINES, "t1")!;
  assert.deepEqual([whole.line_item, whole.type, whole.typeParts], ["kids", "hobby", []]);
});

test("review's Transactions: the open ones, or with who the ones waiting to be told who they were for", () => {
  assert.deepEqual(
    shape.reviewLines(OWNED_LINES, "QUILL & INK", [], true).map((l) => l.id),
    ["t2"],
  );
  assert.deepEqual(shape.reviewLines(OWNED_LINES, "QUILL & INK"), []);
  assert.deepEqual(
    shape.reviewLines(OWNED_LINES, "ACME GROCER").map((l) => l.id),
    ["t4"],
  );
});

test("search finds, Groups and sorts by type and by event", () => {
  const page = shape.searchPage(OWNED_LINES, [["line_item", "group"]], [], HAPPENED);
  assert.deepEqual(
    page.events.map((e) => [e.id, e.name, e.total, e.byType[0]]),
    [
      ["lake", "The lake", 90, ["hobby", 70]],
      ["fair", "Fair", 0, undefined],
    ],
  );
  const found = (q: Partial<SearchQuery["text"]>) =>
    page.lines
      .filter(shape.compileSearch({ text: q }, page.groups).test)
      .map((l) => l.id)
      .sort();
  assert.deepEqual(found({ type: "^hobby$" }), ["t1", "t2", "t3"]); // a split line by any part's type
  assert.deepEqual(found({ type: "^household$" }), ["t3"]);
  assert.deepEqual(found({ event: "lake" }), ["t1", "t3"]); // by the event's name or id
  assert.deepEqual(found({ ownerBy: "^ask$" }), ["t2"]);
  // a line with no owner yet is open in review, beside the one with no Line Item
  const open = page.lines.filter(shape.compileSearch({ text: {}, status: "open" }, page.groups).test).map((l) => l.id);
  assert.deepEqual(open.sort(), ["t2", "t4"]);
  assert.deepEqual(
    shape.groupSearch(page.lines, "event", page.groups).map((g) => [g.key, g.lines.length]),
    [
      ["The lake", 2],
      ["", 2],
    ],
  );
});

test("spending over time by type: what was filed under who it was for counts under what was bought", () => {
  const book = shape.budgetBook(
    [],
    [
      ["date", "line_item", "spend", "one_off"],
      ["2026-03-01", "kids", 90, 40],
      ["2026-03-02", "food", 50, 0],
      ["2026-03-03", "hobby", 20, 0], // no owner yet: under its own name either way
    ],
    [],
    [
      ["line_item", "group"],
      ["kids", "family"],
      ["food", "home"],
      ["hobby", "fun"],
    ],
    [],
    [],
    [],
    [],
    [
      ["date", "line_item", "type", "spend", "one_off"],
      ["2026-03-01", "kids", "hobby", 60, 40],
    ],
  );
  const by = (lens: "line_item" | "type", opts = {}) => {
    const d = shape.spendingOverTime(book, lens, opts);
    return [d.keys.map((k) => k + " " + d.values[k][0]), d.totals];
  };
  assert.deepEqual(by("line_item"), [["kids 90", "food 50", "hobby 20"], [160]]);
  assert.deepEqual(by("type"), [["hobby 80", "food 50", "kids 30"], [160]]); // the same total, cut another way
  assert.deepEqual(by("type", { withoutOneOffs: true }), [["food 50", "hobby 40", "kids 30"], [120]]);
  // once the household keeps a list of types, what is none of them is untyped: one key, the same total
  book.typeNames = ["hobby", "food"];
  assert.deepEqual(by("type"), [["hobby 80", "food 50", "untyped 30"], [160]]);
  assert.deepEqual(by("line_item"), [["kids 90", "food 50", "hobby 20"], [160]]); // only the view by type changes
  book.typeNames = [];
  // a book from before types has nothing to move
  const old = shape.budgetBook(
    [],
    [
      ["date", "line_item", "spend"],
      ["2026-03-01", "kids", 90],
    ],
    [],
    [],
  );
  assert.deepEqual(shape.spendingOverTime(old, "type", {}).keys, ["kids"]);
});

test("what the budgets send to each account: the months' targets added up by the account each is paid from", () => {
  const targets = [
    { month: "2001-01", line: "food", target: 60 },
    { month: "2001-02", line: "food", target: 60 },
    { month: "2001-02", line: "kids", target: 40 },
    { month: "2001-02", line: "hobby", target: 10 },
    { month: "2001-02", line: "media", target: 0 }, // nothing to send
    { month: "2001-03", line: "kids", target: 40 },
  ];
  const accounts = { food: "checking", kids: "checking", hobby: "", media: "savings" };
  assert.deepEqual(shape.sendToAccounts(targets, accounts, "2001-02", "2001-02"), [
    { account: "checking", amount: 100, budgets: 2 },
    { account: "", amount: 10, budgets: 1 }, // a budget that names no account
  ]);
  // a quarter adds its months up, and a budget counts once however many months it has
  assert.deepEqual(shape.sendToAccounts(targets, accounts, "2001-01", "2001-03"), [
    { account: "checking", amount: 200, budgets: 2 },
    { account: "", amount: 10, budgets: 1 },
  ]);
  assert.deepEqual(shape.sendToAccounts([], accounts, "2001-01", "2001-03"), []);
});

test("status says what a Line Item still needs: a name, a Group, one budget in place of several, or its child", () => {
  const things = {
    line_items_unnamed: [{ title: "needs_name_1", detail: "Needs a name", link: "line_item:needs_name_1" }],
    line_items_ungrouped: [{ title: "hobby", detail: "Needs a Group", link: "line_item:hobby" }],
    line_items_shared_names: [{ title: "media", detail: "Shares its name with a Group", link: "line_item:media" }],
    line_items_many_budgets: [{ title: "kids", detail: "2 budgets: camp alex, camp sam", link: "budget:kids" }],
    line_items_no_child: [{ title: "kids", detail: "Needs a child", link: "line_item:kids" }],
  };
  const counts = {
    line_items_unnamed: 1,
    line_items_ungrouped: 1,
    line_items_shared_names: 1,
    line_items_many_budgets: 1,
    line_items_no_child: 1,
    things,
  };
  const log: unknown[][] = [RUN_LOG[0], ["r2", "2001-03-02T07:00:00+00:00", "compute", JSON.stringify(counts)]];
  const notes: unknown[][] = [
    RUN_NOTES[0],
    ["r2", "compute", "2001-03-02T07:00:00+00:00", 0, "line items: 1 Line Item without a name: needs_name_1"],
    ["r2", "compute", "2001-03-02T07:00:00+00:00", 1, "line items: 1 Line Item in no Group: hobby"],
    [
      "r2",
      "compute",
      "2001-03-02T07:00:00+00:00",
      2,
      "line items: 1 Line Item with more than one budget (kids): a Line Item has one",
    ],
    ["r2", "compute", "2001-03-02T07:00:00+00:00", 3, "line items: 1 Line Item of the children's with no child named: kids"],
    ["r2", "compute", "2001-03-02T07:00:00+00:00", 4, "line items: 1 Line Item sharing a name with a Group (media)"],
  ];
  const status = shape.parseStatus(log, notes, [], []);
  assert.deepEqual(
    status.attention.map((a) => [a.label, a.count, a.action, a.items.map((i) => i.link)]),
    [
      ["Line Item needs a name", 1, "line_items", ["line_item:needs_name_1"]],
      ["Line Item needs a Group", 1, "line_items", ["line_item:hobby"]],
      ["Line Item shares its name with a Group", 1, "line_items", ["line_item:media"]],
      ["Line Item needs a child", 1, "people", ["line_item:kids"]],
      ["Line Item has more than one budget", 1, "view:budget", ["budget:kids"]],
    ],
  );
  // each card lists the Line Items it counts, each with what it needs
  assert.deepEqual(
    status.attention.map((a) => a.items.map((i) => [i.title, i.detail])),
    [
      [["needs_name_1", "Needs a name"]],
      [["hobby", "Needs a Group"]],
      [["media", "Shares its name with a Group"]],
      [["kids", "Needs a child"]],
      [["kids", "2 budgets: camp alex, camp sam"]],
    ],
  );
});

test("a file that could not be opened is listed once with its plain reason", () => {
  const log: unknown[][] = [
    ["run_id", "computed_at", "stage", "detail"],
    [
      "r1",
      "2001-03-02T06:00:00Z",
      "ingest",
      JSON.stringify({
        counts: { unreadable: 1 },
        files: [{ file: "receipt.pdf", status: "unreadable", reason: "the file is empty; moved to the unreadable folder" }],
      }),
    ],
    ["r2", "2001-03-02T07:00:00Z", "compute", "{}"],
  ];
  const status = shape.parseStatus(log, [["run_id", "stage", "at", "n", "message", "level"]]);
  const unread = status.attention.find((a) => a.key === "inbox_unread");
  assert.deepEqual(unread?.items, [{ title: "receipt.pdf", detail: "the file is empty; moved to the unreadable folder" }]);
});
