import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const compiled = readFileSync(join(__dirname, "..", "src", "medical.js"), "utf8");
const page = new Function(`${compiled}\nreturn medicalPage;`)() as (tabs: Record<string, unknown[][]>) => MedicalPage;

const LINES = ["txn_id", "date", "service_date", "year", "account_id", "payee", "line_item", "paid", "status", "stands"];
const MORE = ["person", "insurance", "papers", "documented", "reimbursed_on", "note", "run_id"];
const YEARS = ["year", "paid", "refunds", "fsa_reimbursed", "fsa_marked", "fsa_unmatched", "hsa_marked"];
const YEARS_MORE = ["hsa_withdrawn", "other", "out", "needs_papers", "documented", "withdrawable", "oop_paid", "oop_max"];

test("the medical Transactions carry their papers, newest first, beside each year's sums and the total", () => {
  const got = page({
    medical_lines: [
      LINES.concat(MORE),
      ["t1", "2001-02-01", "", "2001", "checking", "QUILL & INK", "medical", 80, "open", "documented"].concat([
        "alex",
        "",
        "bill, eob",
        "yes",
        "",
        "",
        "r",
      ]),
      ["t2", "2001-03-01", "2001-02-20", "2001", "checking", "WILLOW ST", "dental", 50, "hsa", "paid back from the HSA"].concat([
        "",
        "none",
        "",
        "",
        "2002-01-15",
        "",
        "r",
      ]),
    ],
    medical_documents: [
      ["txn_id", "kind", "link", "date", "note", "run_id"],
      ["t1", "bill", "https://example.test/b", "2001-02-01", "", "r"],
      ["t1", "eob", "https://example.test/e", "", "", "r"],
    ],
    medical_years: [
      YEARS.concat(YEARS_MORE),
      ["2001", 130, 0, 0, 0, 0, 0, 0, 0, 0, 0, 80, 0, 80, 200],
      ["2002", 0, 0, 0, 0, 0, 50, 50, 0, 0, 0, 0, 0, 0, 0],
      ["all", 130, 0, 0, 0, 0, 50, 50, 0, 0, 0, 80, 80, 80, 200],
    ],
    medical_facts: [
      ["key", "value", "run_id"],
      ["established", "2001-01-01", "r"],
      ["deducted_years", "1999, 2000", "r"],
      ["line_items", "dental, medical, vision", "r"],
      ["out_of_pocket_categories", "medical", "r"],
      ["year", "2002", "r"],
    ],
    medical_money_back: [
      ["txn_id", "date", "year", "payee", "amount", "kind", "run_id"],
      ["t8", "2001-05-01", "2001", "QUILL & INK", 10, "refund", "r"],
      ["t9", "2001-06-01", "2001", "Acme Widgets", 30, "fsa", "r"],
    ],
    medical_history: [
      ["txn_id", "recorded_at", "what", "run_id"],
      ["t2", "2002-01-16T10:00:00Z", "paid back from the HSA on 2002-01-15", "r"],
      ["t1", "2001-02-02T10:00:00Z", "bill attached", "r"],
      ["t1", "2001-02-09T10:00:00Z", "eob attached", "r"],
    ],
  });
  assert.deepEqual(
    got.lines.map((l) => [l.txn, l.paid, l.status, l.documented, l.papers.length, l.insurance, l.reimbursedOn]),
    [
      ["t2", 50, "hsa", false, 0, "none", "2002-01-15"],
      ["t1", 80, "open", true, 2, "", ""],
    ],
  );
  assert.deepEqual(got.lines[1].papers[1], { kind: "eob", link: "https://example.test/e", date: "" });
  assert.deepEqual(
    got.years.map((y) => [y.year, y.paid, y.hsaWithdrawn, y.oopPaid, y.oopMax]),
    [
      ["2002", 0, 50, 0, 0],
      ["2001", 130, 0, 80, 200],
    ],
  );
  assert.equal(got.total!.withdrawable, 80);
  assert.equal(got.established, "2001-01-01");
  assert.deepEqual(got.people, ["alex"]);
  // what the page works a line's standing out from as it is changed, and the money that came back, newest first
  assert.deepEqual(
    [got.deducted, got.line_items, got.oopLineItems, got.year],
    [["1999", "2000"], ["dental", "medical", "vision"], ["medical"], "2002"],
  );
  assert.deepEqual(
    got.back.map((b) => [b.txn, b.kind, b.amount]),
    [
      ["t9", "fsa", 30],
      ["t8", "refund", 10],
    ],
  );
  assert.deepEqual(
    got.history.t1.map((h) => h.what),
    ["bill attached", "eob attached"],
  );
});

test("nothing published yet is an empty page, not an error", () => {
  const got = page({});
  assert.deepEqual([got.lines, got.years, got.total, got.established], [[], [], null, ""]);
});
