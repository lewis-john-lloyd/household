import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const compiled = readFileSync(join(__dirname, "..", "src", "taxes.js"), "utf8");
const taxes = new Function(`${compiled}\nreturn { taxPage };`)() as { taxPage: (tabs: Record<string, unknown[][]>) => TaxPage };

const LINES: unknown[][] = [
  ["year", "scenario", "order", "form", "line", "key", "label", "value", "filed", "run_id"],
  [2001, "as is", 1, "Form 1040", "11", "11a", "Adjusted gross income", 90000, "", "r2"],
  [2001, "as is", 0, "Form 1040", "1z", "1z", "Wages (W-2 box 1)", 90000, "", "r2"],
  [2001, "as is", 2, "Wisconsin Form 1", "", "wi_net_tax", "Net tax", 4000, "", "r2"],
  [2001, "stock 20% lower", 0, "Form 1040", "1z", "1z", "Wages (W-2 box 1)", 80000, "", "r2"],
  [2000, "as is", 0, "Form 1040", "24", "24", "Total tax", 9000, 9100, "r2"],
];

test("the tax page groups each year's lines by form, in order, with filed values", () => {
  const page = taxes.taxPage({ tax_lines: LINES });
  assert.deepEqual(
    page.years.map((y) => [y.year, y.filed]),
    [
      ["2001", false],
      ["2000", true],
    ],
  );
  assert.deepEqual(
    page.years[0].forms["Form 1040"].map((l) => l.line),
    ["1z", "11"],
  );
  assert.equal(page.years[0].forms["Wisconsin Form 1"][0].value, 4000);
  assert.equal(page.years[1].forms["Form 1040"][0].filed, 9100);
  assert.equal(page.years[0].forms["Form 1040"][0].filed, null);
});

test("the forms show a year as it stands, whatever scenarios an older compute left", () => {
  const page = taxes.taxPage({ tax_lines: LINES });
  assert.deepEqual(
    page.years[0].forms["Form 1040"].map((l) => l.value),
    [90000, 90000],
  );
  assert.equal("scenarios" in page.years[0], false);
});

test("the plan, accounts and notes come from the latest year and the latest compute", () => {
  const page = taxes.taxPage({
    withholding_plan: [
      ["year", "return", "suggested_extra", "run_id"],
      [2001, "federal", 50, "r2"],
      [2000, "federal", 9, "r1"],
    ],
    elections: [
      ["year", "person", "plan", "ytd", "run_id"],
      [2001, "alex", "401(k) elective deferral", 900, "r2"],
    ],
    projection: [
      ["scenario", "owe_or_refund", "wi_owe_or_refund", "run_id"],
      ["as is", -1500, 200, "r2"],
    ],
    run_log: [
      ["run_id", "computed_at", "stage", "detail"],
      ["r1", "2001-01-01T00:00:00Z", "compute", "{}"],
      ["r2", "2001-02-01T00:00:00Z", "compute", "{}"],
    ],
    run_notes: [
      ["run_id", "stage", "at", "n", "message"],
      ["r2", "compute", "", 2, "projection 2001: alex/Acme Widgets: 3 more monthly vests of about 900 at 35%"],
      ["r2", "compute", "", 1, "budget: 3 Transactions"],
      ["r1", "compute", "", 1, "projection 2001: an older run"],
    ],
  });
  assert.deepEqual(
    page.plan.map((p) => p.suggested_extra),
    ["50"],
  );
  assert.equal(page.accounts[0].ytd, "900");
  assert.deepEqual(page.totals, [{ scenario: "as is", federal: -1500, wisconsin: 200 }]);
  assert.deepEqual(page.notes, ["alex/Acme Widgets: 3 more monthly vests of about 900 at 35%"]);
});

test("the tax history comes oldest year first, each split's parts in order", () => {
  const page = taxes.taxPage({
    tax_lines: LINES,
    tax_history: [
      ["year", "jurisdiction", "split", "part", "order", "value", "total", "run_id"],
      ["2001", "federal", "went", "Federal income tax", 4, 9000, 90000, "r2"],
      ["2001", "federal", "went", "Kept after income tax", 0, 81000, 90000, "r2"],
      ["2000", "federal", "came", "Capital gains", 2, -3000, 77000, "r2"],
      ["2000", "federal", "came", "Wages, alex", 0, 80000, 77000, "r2"],
    ],
  });
  assert.deepEqual(
    page.history.map((h) => [h.year, h.part, h.value]),
    [
      ["2000", "Wages, alex", 80000],
      ["2000", "Capital gains", -3000],
      ["2001", "Kept after income tax", 81000],
      ["2001", "Federal income tax", 9000],
    ],
  );
  assert.equal(taxes.taxPage({ tax_lines: LINES }).history.length, 0);
});

test("any filed year's lines come form by form in order, and a projected year in the history says so", () => {
  const page = taxes.taxPage({
    filed_lines: [
      ["year", "form", "order", "line", "key", "label", "value", "run_id"],
      [2019, "Form 1040", 24, "24", "24", "Total tax", 16000, "r"],
      [2019, "Form 1040", 0, "1z", "1z", "Wages", 150000, "r"],
    ],
    tax_history: [
      ["year", "jurisdiction", "split", "part", "order", "value", "total", "basis", "run_id"],
      [2019, "federal", "went", "Federal income tax", 4, 16000, 150000, "filed", "r"],
      [2020, "federal", "went", "Federal income tax", 4, 17000, 160000, "projected", "r"],
    ],
  });
  assert.deepEqual(
    page.filed["2019"]["Form 1040"].map((l) => l.line),
    ["1z", "24"],
  );
  assert.deepEqual(
    page.history.map((h) => [h.year, h.projected]),
    [
      ["2019", false],
      ["2020", true],
    ],
  );
});

test("a projected line's parts come by year and key, in the order compute wrote them", () => {
  const page = taxes.taxPage({
    tax_lines: LINES,
    tax_inputs: [
      ["year", "key", "person", "employer", "part", "amount", "detail", "run_id"],
      ["2026", "1z", "alex", "Acme Widgets", "so far", "90", "20 pay stubs through 2026-09-25", "r1"],
      ["2026", "1z", "alex", "Acme Widgets", "paychecks", "30", "7 more paychecks like the latest", "r1"],
      ["2026", "7a", "", "", "short-term", "5", "2 sales on Form 8949", "r1"],
      ["", "1z", "", "", "so far", "1", "", "r1"], // no year: dropped
    ],
  });
  assert.deepEqual(
    page.parts["2026|1z"].map((p) => [p.part, p.amount]),
    [
      ["so far", 90],
      ["paychecks", 30],
    ],
  );
  assert.deepEqual(page.parts["2026|7a"], [
    { person: "", employer: "", part: "short-term", amount: 5, detail: "2 sales on Form 8949" },
  ]);
  assert.deepEqual(taxes.taxPage({ tax_lines: LINES }).parts, {});
});

test("the overview's rows come in the engine's order, an empty figure empty; a row from before it had sections is left out", () => {
  const head = ["year", "order", "section", "key", "label", "amount_label", "amount", "effect_label", "effect", "note"];
  const page = taxes.taxPage({
    tax_lines: LINES,
    tax_overview: [
      head,
      ["2026", "1", "decide", "charity", "Giving", "Given so far", "500", "Each 1,000 more", "-40", "All of it counts."],
      ["2026", "0", "moved", "vests", "Vests", "Pay this year", "9000", "Moved the bottom line", "70", ""],
      ["2026", "2", "also", "care", "Dependent care", "Credit", "0", "", "", "Nothing counts yet."],
      ["2026", "3", "", "salt", "State and local taxes that count", "", "", "", "", ""],
    ],
  });
  assert.deepEqual(
    page.overview.map((f) => [f.section, f.key, f.amount, f.effect]),
    [
      ["moved", "vests", 9000, 70],
      ["decide", "charity", 500, -40],
      ["also", "care", 0, null],
    ],
  );
  assert.equal(page.overview[1].effectLabel, "Each 1,000 more");
});

test("education savings come a year at a time, newest first: each account, its Schedule CS year and the tuition paid", () => {
  const head = ["year", "account_id", "owner", "contributed", "rolled_in", "withdrawn", "limit"];
  const cs = ["carryover_in", "within_365", "added_back", "subtraction", "carryover_out", "typed_carryover", "typed_subtraction"];
  const education: unknown[][] = [
    [...head, ...cs, "tuition_paid", "run_id"],
    [2000, "plan_alex", "alex", 50, 0, 0, "", "", "", "", "", "", "", "", "", "r2"],
    [2000, "", "", 50, 0, 0, "", "", "", "", "", "", "", "", 0, "r2"],
    [2001, "plan_alex", "alex", 7000, 400, 900, 5000, 2000, 900, 300, 5000, 3800, 2000, "", "", "r2"],
    [2001, "plan_sam", "sam", 60, 0, 0, "", "", "", "", "", "", "", "", "", "r2"],
    [2001, "", "", 7060, 400, 900, "", 2000, 900, 300, 5000, 3800, "", "", 950, "r2"],
  ];
  const school_tuition: unknown[][] = [
    ["year", "person", "paid", "from_plan", "limit", "subtraction", "typed_subtraction", "run_id"],
    [2001, "", 70, 0, 0, 0, "", "r2"], // tuition in a Line Item that names no child
    [2001, "alex", 9000, 6000, 4000, 3000, "", "r2"],
    [2001, "sam", 8000, 0, 10000, 1234, 1234, "r2"], // the household's own figure
    [2002, "sam", 500, 0, 10000, 500, "", "r2"], // a year with no education account
    [2000, "alex", 0, 0, 4000, 0, "", "r2"], // nothing paid and nothing subtracted: no row
  ];
  const page = taxes.taxPage({ education, school_tuition });
  assert.deepEqual(
    page.education.map((y) => y.year),
    ["2002", "2001", "2000"],
  );
  assert.deepEqual(page.education[0].school, [
    { person: "sam", paid: 500, fromPlan: 0, limit: 10000, subtraction: 500, typedSubtraction: null },
  ]);
  assert.deepEqual(page.education[0].accounts, []);
  page.education.shift();
  assert.deepEqual(
    page.education[0].school.map((s) => [s.person, s.paid, s.fromPlan, s.limit, s.subtraction, s.typedSubtraction]),
    [
      ["", 70, 0, 0, 0, null],
      ["alex", 9000, 6000, 4000, 3000, null],
      ["sam", 8000, 0, 10000, 1234, 1234],
    ],
  );
  assert.deepEqual(page.education[1].school, []);
  const y = page.education[0];
  assert.deepEqual(
    [y.contributed, y.rolledIn, y.withdrawn, y.subtraction, y.addedBack, y.tuitionPaid],
    [7060, 400, 900, 5000, 300, 950],
  );
  const alex = { carryoverIn: 2000, within365: 900, addedBack: 300, subtraction: 5000, carryoverOut: 3800 };
  assert.deepEqual(y.accounts, [
    {
      account: "plan_alex",
      owner: "alex",
      contributed: 7000,
      rolledIn: 400,
      withdrawn: 900,
      limit: 5000,
      cs: { ...alex, typedCarryover: 2000, typedSubtraction: null }, // the carryover is the household's own figure
    },
    // another state's plan: Wisconsin has no limit to say and no Schedule CS year
    { account: "plan_sam", owner: "sam", contributed: 60, rolledIn: 0, withdrawn: 0, limit: null, cs: null },
  ]);
  assert.deepEqual([page.education[1].subtraction, page.education[1].addedBack], [null, null]);
  assert.deepEqual(taxes.taxPage({}).education, []); // Reports from before the engine wrote the tab
});

test("each flexible spending account's plan years come newest first, with the deposits and spending under each", () => {
  const fsa_balances: unknown[][] = [
    ["year", "account", "elected", "reimbursed", "left", "claim_deadline", "line_items", "run_id"],
    [2000, "dcfsa", 50, 50, 0, "", "kids", "r2"],
    [2001, "dcfsa", 100, 60, 40, "2002-03-31", "kids, hobby", "r2"],
    [2001, "lpfsa", 30, 0, 30, "", "", "r2"],
  ];
  const fsa_lines: unknown[][] = [
    ["year", "account", "kind", "txn_id", "date", "payee", "line_item", "amount", "run_id"],
    [2001, "dcfsa", "paid back", "t8", "2001-03-02", "WILLOW ST", "kids", 20, "r2"],
    [2001, "dcfsa", "paid back", "t9", "2001-06-02", "WILLOW ST", "kids", 40, "r2"],
    [2001, "dcfsa", "spent", "t7", "2001-02-01", "ACME GROCER", "kids", 70, "r2"],
    [2001, "dcfsa", "spent", "t6", "2001-04-01", "ACME GROCER", "hobby", -10, "r2"], // money back takes away
    [1999, "dcfsa", "spent", "t0", "1999-01-01", "ACME GROCER", "kids", 5, "r2"], // a year with no election
  ];
  const fsa = taxes.taxPage({ fsa_balances, fsa_lines }).fsa;
  assert.deepEqual(Object.keys(fsa).sort(), ["dcfsa", "lpfsa"]);
  assert.deepEqual(
    fsa.dcfsa.map((y) => [y.year, y.elected, y.reimbursed, y.left, y.deadline, y.spent, y.lineItems]),
    [
      ["2001", 100, 60, 40, "2002-03-31", 60, ["kids", "hobby"]],
      ["2000", 50, 50, 0, "", 0, ["kids"]],
    ],
  );
  assert.deepEqual(
    fsa.dcfsa[0].paidBack.map((l) => [l.txn, l.date, l.amount]),
    [
      ["t9", "2001-06-02", 40],
      ["t8", "2001-03-02", 20],
    ],
  );
  assert.deepEqual(
    fsa.dcfsa[0].spentOn.map((l) => [l.txn, l.lineItem, l.amount]),
    [
      ["t6", "hobby", -10],
      ["t7", "kids", 70],
    ],
  );
  assert.deepEqual(fsa.lpfsa[0].lineItems, []);
  // Reports from before these tabs: no accounts, and nothing breaks
  assert.deepEqual(taxes.taxPage({}).fsa, {});
});
