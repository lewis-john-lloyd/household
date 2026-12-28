import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const compiled = readFileSync(join(__dirname, "..", "src", "speed.js"), "utf8");
const speed = new Function(
  `${compiled}\nreturn { speedRows, speedMerged, speedFile, speedHeld, speedTable, SPEED_KEEP, SPEED_BATCH, SPEED_COLUMNS };`,
)() as {
  speedRows: (sent: unknown, now: number, most?: number) => SpeedRow[];
  speedMerged: (held: SpeedRow[], rows: SpeedRow[]) => SpeedRow[];
  speedFile: (rows: SpeedRow[]) => string;
  speedHeld: (text: string, now: number) => SpeedRow[];
  speedTable: (rows: SpeedRow[], lens: SpeedLens) => { all: SpeedLine; calls: SpeedLine[]; since: number };
  SPEED_KEEP: number;
  SPEED_BATCH: number;
  SPEED_COLUMNS: string[];
};

const NOW = Date.UTC(2026, 0, 31, 12);
const DAY = 24 * 60 * 60 * 1000;
// at, call, wait, server, sheets, requests, cells, draw, bytes, phone, ok, release
const row = (over: Partial<Record<string, unknown>> = {}): unknown[] => {
  const r: Record<string, unknown> = {
    at: NOW - 1000,
    call: "getSearch",
    wait: 900,
    server: 500,
    sheets: 400,
    requests: 2,
    cells: 60,
    draw: 40,
    bytes: 0,
    phone: 0,
    ok: 1,
    release: "1.2.3",
    ...over,
  };
  return speed.SPEED_COLUMNS.map((c) => r[c]);
};

test("a row a page sends is kept as whole numbers; anything that is not one is left out", () => {
  assert.deepEqual(speed.speedRows([row({ wait: 900.4 })], NOW), [
    [NOW - 1000, "getSearch", 900, 500, 400, 2, 60, 40, 0, 0, 1, "1.2.3"],
  ]);
  const bad = [
    row({ call: "getSearch(); drop" }), // a name is a function's name and nothing else
    row({ call: "=IMPORTXML(1)" }),
    row({ call: 7 }),
    row({ wait: -1 }),
    row({ wait: 1e9 }), // longer than any call
    row({ wait: "900" }),
    row({ wait: NaN }),
    row({ server: -2 }),
    row({ at: NOW + 3 * DAY }), // from the future
    row({ at: NOW - 500 * DAY }), // older than the record keeps anything
    row({ phone: 2 }),
    row({ ok: "yes" }),
    row({ release: "<b>1</b>" }),
    row().slice(1), // a field short
    { at: NOW, call: "getSearch" }, // not a row at all
    null,
  ];
  assert.deepEqual(speed.speedRows(bad, NOW), []);
  assert.deepEqual(speed.speedRows("rows", NOW), []);
  // a failed call says nothing of the server: -1, and no release yet is an empty one
  assert.equal(speed.speedRows([row({ server: -1, ok: 0, release: "" })], NOW).length, 1);
  // a batch's worth at most
  const many = Array.from({ length: speed.SPEED_BATCH + 50 }, (_, i) => row({ at: NOW - 100000 + i }));
  assert.equal(speed.speedRows(many, NOW).length, speed.SPEED_BATCH);
});

test("the record takes each call once, oldest first, and keeps the newest", () => {
  const a = speed.speedRows([row({ at: NOW - 3000 }), row({ at: NOW - 1000 })], NOW);
  const b = speed.speedRows([row({ at: NOW - 1000 }), row({ at: NOW - 2000 }), row({ at: NOW - 1000, call: "getHome" })], NOW);
  assert.deepEqual(
    speed.speedMerged(a, b).map((r) => [NOW - r[0], r[1]]),
    [
      [3000, "getSearch"],
      [2000, "getSearch"],
      [1000, "getSearch"],
      [1000, "getHome"],
    ],
  );
  const full = speed.speedRows(
    Array.from({ length: speed.SPEED_KEEP }, (_, i) => row({ at: NOW - DAY + i })),
    NOW,
    speed.SPEED_KEEP,
  );
  const merged = speed.speedMerged(full, a);
  assert.equal(merged.length, speed.SPEED_KEEP);
  assert.equal(merged[merged.length - 1][0], NOW - 1000); // the newest stays
  assert.equal(merged[0][0], NOW - DAY + 2); // the two oldest went
});

test("the record's file says its format and columns, and anything else reads as no rows", () => {
  const rows = speed.speedRows([row(), row({ at: NOW - 5000, call: "getHome" })], NOW);
  const text = speed.speedFile(rows);
  assert.deepEqual(JSON.parse(text).columns, speed.SPEED_COLUMNS);
  assert.deepEqual(speed.speedHeld(text, NOW), rows);
  assert.deepEqual(speed.speedHeld("not json", NOW), []);
  assert.deepEqual(speed.speedHeld(JSON.stringify({ format: "other", version: 1, rows }), NOW), []);
  assert.deepEqual(speed.speedHeld(JSON.stringify({ format: "steward-speed", version: 2, rows }), NOW), []);
  assert.deepEqual(speed.speedHeld("null", NOW), []);
});

test("Status's table: a typical wait split into its parts, the slowest call first, by screen and release", () => {
  const rows = speed.speedRows(
    [
      // Search three times: waits 800, 900, 4000 (a cold start); the script 500 each, 400 of it in Sheets
      row({ at: NOW - 9000, wait: 800, draw: 30 }),
      row({ at: NOW - 8000, wait: 900, draw: 40, bytes: 2048 }),
      row({ at: NOW - 7000, wait: 4000, draw: 50 }),
      // Home twice on a phone, one failed
      row({ at: NOW - 6000, call: "getHome", wait: 1500, server: 700, sheets: 650, cells: 90, phone: 1, release: "1.2.4" }),
      row({ at: NOW - 5000, call: "getHome", wait: 9000, server: -1, sheets: 0, cells: 0, phone: 1, ok: 0, release: "1.2.4" }),
    ],
    NOW,
  );
  const all = speed.speedTable(rows, { screen: "", release: "" });
  assert.equal(all.since, NOW - 9000);
  assert.deepEqual(
    all.calls.map((l) => l.call),
    ["getHome", "getSearch"],
  );
  const [home, search] = all.calls;
  assert.deepEqual(
    [search.calls, search.failed, search.wait, search.slowest, search.outside, search.sheets, search.code, search.draw],
    [3, 0, 900, 4000, 400, 400, 100, 40],
  );
  assert.deepEqual([search.cells, search.bytes, search.split], [60, 2048, true]);
  // the failed call is counted, and no figure is made from it
  assert.deepEqual([home.calls, home.failed, home.wait, home.slowest, home.outside, home.cells], [2, 1, 1500, 1500, 800, 90]);
  assert.deepEqual([all.all.calls, all.all.failed, all.all.wait], [5, 1, 1200]); // the middle of 800, 900, 1500, 4000
  // a screen, and a release
  assert.deepEqual(
    speed.speedTable(rows, { screen: "phone", release: "" }).calls.map((l) => l.call),
    ["getHome"],
  );
  assert.deepEqual(
    speed.speedTable(rows, { screen: "computer", release: "1.2.3" }).calls.map((l) => [l.call, l.calls]),
    [["getSearch", 3]],
  );
  assert.equal(speed.speedTable(rows, { screen: "computer", release: "1.2.4" }).all.calls, 0);
  // a call no server spoke for has a wait and no split
  const bare = speed.speedTable(speed.speedRows([row({ call: "saveChanges", server: -1, sheets: 0 })], NOW), {
    screen: "",
    release: "",
  });
  assert.deepEqual([bare.calls[0].wait, bare.calls[0].split], [900, false]);
});
