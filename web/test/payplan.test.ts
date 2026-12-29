import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const compiled = readFileSync(join(__dirname, "..", "src", "payplan.js"), "utf8");
const page = new Function(`${compiled}\nreturn { payPlanPage, payPlanMonthsSooner };`)() as {
  payPlanPage: (tabs: Record<string, unknown[][]>) => PayPlanPage;
  payPlanMonthsSooner: (front: PayPlanScenario, level: PayPlanScenario) => number;
};
// tests/fixtures/payplan_tabs.json: a made-up plan as payplan.py works it out, checked by tests/test_payplan.py
const tabs = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "tests", "fixtures", "payplan_tabs.json"), "utf8"));

test("the pay plan sets the front-loaded and level scenarios side by side, each adult and the household", () => {
  const got = page.payPlanPage(tabs);
  assert.equal(got.year, "2027");
  assert.deepEqual(
    got.scenarios.map((s) => s.key),
    ["front", "level"],
  );
  const [front, level] = got.scenarios;
  assert.deepEqual(
    front.people.map((p) => [p.person, p.limit, p.reached, p.match, p.trueUp, p.lost]),
    [
      ["alex", 14300, "2027-03-05", 7150, 0, 0],
      ["sam", 14300, "2027-04-02", 1050, 2850, 0], // the match on small paychecks comes as a true-up, the year after
    ],
  );
  assert.equal(level.people[1].match, 3900);
  assert.deepEqual(front.monthsFromShares, ["2027-01", "2027-02"]);
  assert.deepEqual(level.monthsFromShares, []);
  assert.ok(front.realized < 0 && front.washed > 0 && front.short === 0);
  assert.equal(front.months.length, 12);
  assert.equal(front.checks.filter((c) => c.kind === "bonus").length, 1);
  const first = front.checks[0];
  assert.ok(Math.abs(first.gross - first.deferral - first.taxes - first.other - first.net) < 0.006); // the parts add up
  // each dollar goes in some months sooner front-loaded, and the same dollars go in either way
  const sooner = page.payPlanMonthsSooner(front, level);
  assert.ok(sooner > 3 && sooner < 7, String(sooner));
  // what changes a row: a field of the job's own record, with whose job it is
  const most = got.assumptions.filter((a) => a.setting === "job:max_deferral");
  assert.deepEqual(
    most.map((a) => [a.person, a.employer]),
    [["alex", "Acme Widgets"]],
  );
});

test("no plan in Reports is no plan on the page", () => {
  assert.deepEqual(page.payPlanPage({}), { year: "", scenarios: [], assumptions: [] });
});
