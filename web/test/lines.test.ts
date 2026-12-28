import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// lines.ts is shared by the server and the page. Here it runs with the page's shared modules alone (the ones
// scripts/copy.mjs puts in the page), so an answer the page makes from the lines it holds cannot lean on code
// only the server has.
const PAGE_MODULES = /\[([^\]]*"lines\.js"[^\]]*)\]/.exec(
  readFileSync(join(__dirname, "..", "..", "scripts", "copy.mjs"), "utf8"),
);
if (!PAGE_MODULES) throw new Error("scripts/copy.mjs does not put lines.js in the page");
const compiled = [...PAGE_MODULES[1].matchAll(/"([\w.]+\.js)"/g)]
  .map((m) => readFileSync(join(__dirname, "..", "src", m[1]), "utf8"))
  .join("\n");
type Tables = { categorized: unknown[][]; events: unknown[][]; editor_categories: unknown[][]; subscriptions: unknown[][] };
const lines = new Function(`${compiled}\nreturn { LINE_ANSWERS, LINE_TABLES, runStamp };`)() as {
  LINE_ANSWERS: {
    getSearch: (t: Tables) => {
      lines: { id: string; category: string; event: string }[];
      groups: Record<string, string>;
      ascribed: boolean;
    };
    getTransaction: (t: Tables, id: string) => { id: string; payee: string } | null;
    getReviewLines: (t: Tables, key: string, who?: boolean) => { id: string }[];
    getTransactions: (t: Tables, period: string, categories: string[], through?: string) => { id: string }[];
    getLines: (t: Tables, from: string, to: string, categories: string[], groups: string[], types?: string[]) => { id: string }[];
  };
  LINE_TABLES: string[];
  runStamp: (log: unknown[][]) => string;
};

const TABLES: Tables = {
  categorized: [
    ["txn_id", "date", "account_id", "amount", "payee_raw", "payee_text", "category", "splits", "key", "status", "type"],
    ["t1", "2001-03-04", "card", -30, "ACME GROCER 12", "ACME GROCER", "food", "", "ACME GROCER", "decided", ""],
    ["t2", "2001-03-05", "card", -20, "BLUE PUMP FUEL", "", "kids", "", "BLUE PUMP FUEL", "decided", "petrol"],
    ["t3", "2001-04-06", "card", -50, "ACME GROCER 14", "ACME GROCER", "", "", "ACME GROCER", "open", ""],
  ],
  events: [],
  editor_categories: [
    ["category", "group"],
    ["food", "living"],
    ["kids", "family"],
  ],
  subscriptions: [],
};

test("every answer about lines is made from the tables with what the page has", () => {
  const A = lines.LINE_ANSWERS;
  assert.deepEqual(lines.LINE_TABLES, Object.keys(TABLES));
  assert.deepEqual(
    A.getSearch(TABLES).lines.map((l) => l.id),
    ["t3", "t2", "t1"],
  );
  assert.deepEqual(A.getSearch(TABLES).groups, { food: "living", kids: "family" });
  assert.equal(A.getTransaction(TABLES, " t2 ")?.payee, "BLUE PUMP FUEL");
  assert.equal(A.getTransaction(TABLES, "nope"), null);
  assert.deepEqual(
    A.getReviewLines(TABLES, "ACME GROCER").map((l) => l.id),
    ["t3"],
  );
  assert.deepEqual(
    A.getTransactions(TABLES, "2001-03", ["food", "kids"]).map((l) => l.id),
    ["t1", "t2"],
  );
  assert.deepEqual(
    A.getTransactions(TABLES, "2001-03", ["food", "kids"], "2001-03-04").map((l) => l.id),
    ["t1"],
  );
  // by dates: these categories, every category of these groups, and by type whatever the line is filed under
  assert.deepEqual(
    A.getLines(TABLES, "2001-03-01", "2001-03-31", [], ["family"]).map((l) => l.id),
    ["t2"],
  );
  assert.deepEqual(
    A.getLines(TABLES, "2001-03-01", "2001-04-30", ["food"], ["family"]).map((l) => l.id),
    ["t1", "t2"],
  );
});

test("with no lines yet, the answers that cannot do without them say to run compute, and the lists are empty", () => {
  const none: Tables = { categorized: [], events: [], editor_categories: [], subscriptions: [] };
  const A = lines.LINE_ANSWERS;
  assert.throws(() => A.getTransaction(none, "t1"), /The Reports categorized tab is empty: run compute first\./);
  assert.throws(() => A.getReviewLines(none, "ACME GROCER"), /run compute first/);
  assert.throws(() => A.getTransactions(none, "2001-03", ["food"]), /run compute first/);
  assert.deepEqual(A.getLines(none, "2001-03-01", "2001-03-31", ["food"], ["living"]), []);
  assert.deepEqual(A.getSearch(none).lines, []);
  assert.equal(A.getSearch(none).ascribed, false);
});

test("the runs a log holds are one word that changes when a stage finishes, and with nothing else", () => {
  const head = ["run_id", "computed_at", "stage"];
  const log = [head, ["r1", "2001-03-02T07:00:00Z", "ingest"], ["r1", "2001-03-02T07:04:00Z", "compute"]];
  assert.equal(lines.runStamp(log), "ingest:r1:2001-03-02T07:00:00Z|compute:r1:2001-03-02T07:04:00Z");
  assert.equal(lines.runStamp(log.map((r) => r.slice())), lines.runStamp(log));
  assert.notEqual(lines.runStamp([head, log[1], ["r2", "2001-03-03T07:04:00Z", "compute"]]), lines.runStamp(log));
  assert.equal(lines.runStamp([head]), "");
  assert.equal(lines.runStamp([]), "");
  assert.equal(lines.runStamp([head, ["", "", ""], log[1]]), "ingest:r1:2001-03-02T07:00:00Z"); // a blank row is no run
});
