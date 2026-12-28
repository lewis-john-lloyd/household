// How long the views take, as the views time themselves. A call from the page to the server is a run of the
// script of its own: Google starts it, it reads Reports, shapes an answer and ends, and the page draws what
// came back. The server says what it spent with each answer; the page, which alone knows how long it waited,
// keeps the two together as one row and sends rows back in batches to a record in the person's Drive. This
// module is what both sides share: a row, the check the server makes of rows a page sends, the record's file,
// and the table Status shows. Pure, so it runs in Apps Script, in the page and under Node.
//
// A row holds no household value: which call, when, how long each part took, how much was read and sent,
// whether the screen was a phone's, and the views' release.

/** What the server says a call spent, sent back with its answer. */
interface ServerSpent {
  ms: number; // in the script, from the call's first line to its answer
  sheets: number; // of that, waiting for Sheets
  requests: number; // requests made to Sheets
  cells: number; // cells Sheets handed over
}

/** A server answer with what the server spent on it. */
interface Timed<T> {
  answer: T;
  spent: ServerSpent;
}

/** One call, in the order of SPEED_COLUMNS. */
type SpeedRow = [number, string, number, number, number, number, number, number, number, number, number, string];

const SPEED_COLUMNS = [
  "at", // when the page asked, in milliseconds since 1970
  "call", // the server function asked for
  "wait", // ms from asking to the answer in the page's hands
  "server", // ms the script says it ran (-1 when it did not say: a failed call)
  "sheets", // ms of that waiting for Sheets
  "requests", // requests to Sheets
  "cells", // cells read from Sheets
  "draw", // ms the page then spent on the answer before giving the screen back
  "bytes", // the answer's size as JSON, measured on a call's first answer of a visit (0 when not measured)
  "phone", // 1 on a narrow screen
  "ok", // 1 answered, 0 failed
  "release", // the views' release
];
const SPEED_FORMAT = "steward-speed";
const SPEED_KEEP = 3000; // rows the record holds, the newest
const SPEED_BATCH = 300; // rows a page may send at once
const SPEED_LONGEST = 600000; // ten minutes: no call or draw is longer, so a longer figure is not a figure
const SPEED_DAY = 24 * 60 * 60 * 1000;
const SPEED_MOST = 1e8; // cells read or bytes sent: far past what a call can

function speedWhole(v: unknown, low: number, high: number): number | null {
  if (typeof v !== "number" || !isFinite(v)) return null;
  const n = Math.round(v);
  return n < low || n > high ? null : n;
}

/** A row as a page may send it, or null: every field of the kind and within the bounds a real call has. */
function speedRow(sent: unknown, now: number): SpeedRow | null {
  if (!Array.isArray(sent) || sent.length !== SPEED_COLUMNS.length) return null;
  const at = speedWhole(sent[0], now - 400 * SPEED_DAY, now + SPEED_DAY);
  const call = sent[1];
  const wait = speedWhole(sent[2], 0, SPEED_LONGEST);
  const server = speedWhole(sent[3], -1, SPEED_LONGEST);
  const sheets = speedWhole(sent[4], 0, SPEED_LONGEST);
  const requests = speedWhole(sent[5], 0, 1000);
  const cells = speedWhole(sent[6], 0, SPEED_MOST);
  const draw = speedWhole(sent[7], 0, SPEED_LONGEST);
  const bytes = speedWhole(sent[8], 0, SPEED_MOST);
  const phone = speedWhole(sent[9], 0, 1);
  const ok = speedWhole(sent[10], 0, 1);
  const release = sent[11];
  if (typeof call !== "string" || !/^[a-z][A-Za-z0-9]{1,39}$/.test(call)) return null;
  if (typeof release !== "string" || !/^[0-9A-Za-z.+-]{0,20}$/.test(release)) return null;
  if (at === null || wait === null || server === null || sheets === null || requests === null) return null;
  if (cells === null || draw === null || bytes === null || phone === null || ok === null) return null;
  return [at, call, wait, server, sheets, requests, cells, draw, bytes, phone, ok, release];
}

/** The rows of a batch that are rows (the rest are left out, never kept), a batch's worth at most. */
function speedRows(sent: unknown, now: number, most?: number): SpeedRow[] {
  if (!Array.isArray(sent)) return [];
  const out: SpeedRow[] = [];
  for (let i = 0; i < sent.length && out.length < (most || SPEED_BATCH); i++) {
    const row = speedRow(sent[i], now);
    if (row) out.push(row);
  }
  return out;
}

/** The record with rows added: each call once (by when and which), oldest first, the newest SPEED_KEEP. */
function speedMerged(held: SpeedRow[], rows: SpeedRow[]): SpeedRow[] {
  const seen: Record<string, boolean> = {};
  const all: SpeedRow[] = [];
  held.concat(rows).forEach((r) => {
    const key = r[0] + " " + r[1];
    if (seen[key]) return;
    seen[key] = true;
    all.push(r);
  });
  all.sort((a, b) => a[0] - b[0]);
  return all.slice(Math.max(0, all.length - SPEED_KEEP));
}

/** The record's file: its format, what each column of a row is, and the rows. */
function speedFile(rows: SpeedRow[]): string {
  return JSON.stringify({ format: SPEED_FORMAT, version: 1, columns: SPEED_COLUMNS, rows });
}

/** The rows a record's file holds: none when it is not such a file. */
function speedHeld(text: string, now: number): SpeedRow[] {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (e) {
    return [];
  }
  const f = file as { format?: unknown; version?: unknown; rows?: unknown } | null;
  if (!f || typeof f !== "object" || f.format !== SPEED_FORMAT || f.version !== 1) return [];
  return speedRows(f.rows, now, SPEED_KEEP);
}

/** What Status says of one call (or of every call together): typical figures are medians, in ms. */
interface SpeedLine {
  call: string; // "" for every call together
  calls: number;
  failed: number;
  wait: number; // a typical wait for the answer
  slowest: number;
  outside: number; // of the wait, outside the script: Google starting it, and the trip there and back
  sheets: number; // reading Reports
  code: number; // the views' own code in the script
  draw: number; // the page's work on the answer
  cells: number; // cells read, typically
  bytes: number; // the answer's size, the largest measured
  split: boolean; // whether any answered call said what the script spent
}

function speedMedian(values: number[]): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function speedLine(call: string, rows: SpeedRow[]): SpeedLine {
  const ok = rows.filter((r) => r[10] === 1);
  const told = ok.filter((r) => r[3] >= 0);
  return {
    call,
    calls: rows.length,
    failed: rows.length - ok.length,
    wait: speedMedian(ok.map((r) => r[2])),
    slowest: ok.reduce((m, r) => Math.max(m, r[2]), 0),
    outside: speedMedian(told.map((r) => Math.max(0, r[2] - r[3]))),
    sheets: speedMedian(told.map((r) => r[4])),
    code: speedMedian(told.map((r) => Math.max(0, r[3] - r[4]))),
    draw: speedMedian(ok.map((r) => r[7])),
    cells: speedMedian(told.map((r) => r[6])),
    bytes: ok.reduce((m, r) => Math.max(m, r[8]), 0),
    split: told.length > 0,
  };
}

/** What to count: a screen ("phone", "computer" or "" for both) and a release ("" for every one). */
interface SpeedLens {
  screen: string;
  release: string;
}

function speedSeen(rows: SpeedRow[], lens: SpeedLens): SpeedRow[] {
  return rows.filter(
    (r) => (lens.screen === "" || (lens.screen === "phone") === (r[9] === 1)) && (lens.release === "" || r[11] === lens.release),
  );
}

/** Status's table: every call together first, then each call, the longest typical wait first. */
function speedTable(rows: SpeedRow[], lens: SpeedLens): { all: SpeedLine; calls: SpeedLine[]; since: number } {
  const seen = speedSeen(rows, lens);
  const by: Record<string, SpeedRow[]> = {};
  seen.forEach((r) => {
    (by[r[1]] = by[r[1]] || []).push(r);
  });
  const calls = Object.keys(by)
    .map((name) => speedLine(name, by[name]))
    .sort((a, b) => b.wait - a.wait || (a.call < b.call ? -1 : 1));
  return { all: speedLine("", seen), calls, since: seen.reduce((m, r) => Math.min(m, r[0]), Infinity) };
}
