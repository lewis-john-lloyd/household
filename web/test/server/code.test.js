// The views' server code (dist/code.js and the files it shares a scope with) under Node, with Apps Script's
// services faked: the user property store enforces Apps Script's limits (9 KB a value, 500 KB in all), so a
// save's bookkeeping meets the same walls it would in Apps Script. Run after `npm run build`.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DIST = path.join(__dirname, "..", "..", "dist");
const CODE = ["version.js", "shape.js", "lines.js", "budgetview.js", "edits.js", "taxes.js", "speed.js", "code.js"]
  .map((f) => fs.readFileSync(path.join(DIST, f), "utf8"))
  .join("\n");
// the release the build stamped into dist/version.js: pyproject.toml's
const RELEASE = /^version\s*=\s*"([^"]+)"/m.exec(
  fs.readFileSync(path.join(__dirname, "..", "..", "..", "pyproject.toml"), "utf8"),
)[1];
const VALUE_LIMIT = 9 * 1024,
  STORE_LIMIT = 500 * 1024;

function server({
  refuseProperties = false,
  failCreate = false,
  failUpdate = false,
  now = () => new Date("2026-01-31T12:00:00.123Z"),
  props: start = {},
  runLog = [
    ["run_id", "computed_at", "stage", "detail"],
    ["r1", "2026-01-31T00:00:00Z", "compute", "{}"],
  ],
  changesWritten = [["file_id", "file", "written_at"]],
  refusals = [],
  user = "alex@example.test",
  users = "Alex@example.test, sam@example.test",
  more = {}, // other tabs of Reports
  noCache = false,
} = {}) {
  const cache = {},
    cacheFor = {};
  const tabs = { run_log: runLog, changes_written: changesWritten, ...more };
  const props = { ...start };
  const files = [];
  const reads = [],
    slept = [];
  let uuid = 0;
  const sheetsCall = (what) => {
    // Sheets' answer to each request: a refusal from the list given, else the data
    reads.push(what);
    const refusal = refusals.shift();
    if (refusal) throw new Error(refusal);
  };
  const store = {
    getProperty: (k) => (k in props ? props[k] : null),
    getProperties: () => ({ ...props }),
    setProperty: (k, v) => {
      if (refuseProperties || props.__refuse) throw new Error("Service invoked too many times: properties");
      if (Buffer.byteLength(String(v), "utf8") > VALUE_LIMIT) throw new Error("Argument too large: value");
      const total = Object.entries({ ...props, [k]: String(v) }).reduce((a, [kk, vv]) => a + kk.length + vv.length, 0);
      if (total > STORE_LIMIT) throw new Error("You have exceeded the property storage quota");
      props[k] = String(v);
    },
    deleteProperty: (k) => {
      delete props[k];
    },
  };
  const FakeDate = class extends Date {
    constructor(...a) {
      if (a.length) super(...a);
      else super(now().getTime());
    }
    static now() {
      return now().getTime();
    }
  };
  const context = {
    console: { log: () => {} },
    JSON,
    Math,
    Object,
    Array,
    String,
    Number,
    Error,
    RegExp,
    Set,
    Map,
    Buffer,
    unescape,
    encodeURIComponent,
    Date: FakeDate,
    PropertiesService: {
      getUserProperties: () => store,
      getScriptProperties: () => ({ getProperty: (k) => (k === "VIEWS_USERS" ? users : "reports-id") }),
    },
    Session: { getActiveUser: () => ({ getEmail: () => user }), getScriptTimeZone: () => "America/Chicago" },
    HtmlService: {
      createHtmlOutput: (html) => {
        const page = { html, set: {} };
        page.setTitle = (t) => ((page.set.title = t), page);
        return page;
      },
      createHtmlOutputFromFile: (file) => {
        const page = { file, set: {} };
        page.setTitle = (t) => ((page.set.title = t), page);
        page.setFaviconUrl = (u) => ((page.set.favicon = u), page);
        return page;
      },
    },
    LockService: { getUserLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    // the script's cache: what a call keeps for the calls after it (each call here is the same script, run again)
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (noCache || !(k in cache) ? null : cache[k]),
        put: (k, v, seconds) => {
          if (noCache) throw new Error("Service invoked too many times: cache");
          cache[k] = String(v);
          cacheFor[k] = seconds;
        },
      }),
    },
    Utilities: {
      newBlob: (text, type) => ({ text, type }),
      base64Decode: (text) => [...Buffer.from(text, "base64")].map((b) => (b > 127 ? b - 256 : b)), // signed, as Apps Script
      getUuid: () => `u${String(++uuid).padStart(7, "0")}-rest`,
      sleep: (ms) => slept.push(ms),
    },
    Sheets: {
      Spreadsheets: {
        get: () => {
          sheetsCall("titles");
          return { sheets: Object.keys(tabs).map((title) => ({ properties: { title } })) };
        },
        Values: {
          get: (_, name) => {
            sheetsCall(name);
            // a tab, or its first columns ("run_log!A:C")
            const [tab, range] = name.split("!");
            const wide = range ? range.charCodeAt(2) - 64 : Infinity;
            return { values: tabs[tab] && tabs[tab].map((r) => r.slice(0, wide)) };
          },
          batchGet: (_, { ranges }) => {
            sheetsCall(ranges.join(","));
            return { valueRanges: ranges.map((r) => ({ values: tabs[r.replace(/^'|'$/g, "")] })) };
          },
        },
      },
    },
    Drive: {
      Files: {
        create: (meta, blob) => {
          if (failCreate) throw new Error("Drive is not answering");
          const id = meta.mimeType === "application/vnd.google-apps.folder" ? "folder" : `f${files.length + 1}`;
          if (id !== "folder")
            files.push({
              id,
              name: meta.name,
              text: blob.text,
              type: meta.mimeType,
              parents: meta.parents,
              appProperties: meta.appProperties || {},
            });
          return { id };
        },
        get: (id, opts) => {
          if (id === "folder") return { id, trashed: false };
          const f = files.find((x) => x.id === id);
          if (!f || f.deleted) throw new Error("File not found: " + id);
          if (opts && opts.alt === "media") return f.text;
          return { id, trashed: !!f.trashed, parents: f.parents, name: f.name };
        },
        list: ({ q }) => {
          const asked = /appProperties has \{ key='(\w+)' and value='([^']*)' \}(?: and trashed = (true|false))?/.exec(q);
          if (asked) {
            // every file the views made, wherever ingest has moved it (Drive's default includes the trash)
            return {
              files: files
                .filter(
                  (f) =>
                    !f.deleted &&
                    f.appProperties[asked[1]] === asked[2] &&
                    (asked[3] === undefined || String(!!f.trashed) === asked[3]),
                )
                .map((f) => ({ id: f.id, name: f.name, appProperties: f.appProperties })),
            };
          }
          return { files: files.filter((f) => !f.filed).map((f) => ({ id: f.id, name: f.name, createdTime: "" })) };
        },
        update: (meta, id, blob) => {
          const f = files.find((x) => x.id === id);
          if (!f || f.deleted) throw new Error("File not found: " + id);
          if (blob && failUpdate) throw new Error("Drive will not write that file in place");
          if (meta.trashed) f.trashed = true;
          if (blob) f.text = blob.text;
          return {};
        },
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(CODE, context);
  // a call from the page is a run of the script of its own: what the last one knew in its variables is gone
  const nextCall = () => vm.runInContext("tabTitles = null; tabTitlesKept = false;", context);
  return { context, props, files, runLog, changesWritten, reads, slept, tabs, cache, cacheFor, nextCall };
}

const EDIT = { kind: "parameter", key: "transfer_account", value: "savings", was: { value: "checking" } };

test("a save with a thousand edits keeps a record under the 9 KB limit and says so in the Saved tab", () => {
  const s = server();
  const described = Array.from({ length: 1000 }, (_, n) => `budget line line_${n}: fixed 100 monthly for food from 2026-11-01`);
  const r = s.context.saveChanges([EDIT], described);
  assert.equal(r.warning, "");
  assert.equal(s.files.length, 1);
  const record = Object.entries(s.props).filter(([k]) => k.startsWith("SAVED_"));
  assert.equal(record.length, 1);
  assert.ok(Buffer.byteLength(record[0][1], "utf8") <= 8000);
  const waiting = s.context.getWaiting().answer;
  assert.equal(waiting[0].edits[waiting[0].edits.length - 1].startsWith("and "), true);
});

test("when the record can't be kept the save still succeeds, once, with a warning", () => {
  // the folder is made already (a first save that can't record its folder fails before any file is written,
  // so "not saved" is true there)
  const s = server({ refuseProperties: true, props: { EDITS_FOLDER_ID: "folder" } });
  const r = s.context.saveChanges([EDIT], ["setting transfer_account = savings"]);
  assert.equal(s.files.length, 1); // the change set is in Drive: a retry would write it twice
  assert.match(r.warning, /could not be kept .*the change set itself is saved/);
  assert.equal(r.name, s.files[0].name);
});

test("many saves stay inside the store: old records are dropped, and filed ones tidied", () => {
  let t = Date.parse("2026-01-31T12:00:00.000Z");
  const s = server({ now: () => new Date((t += 1000)) });
  const described = Array.from({ length: 400 }, (_, n) => `a long description of edit ${n} `.repeat(3));
  for (let n = 0; n < 60; n++) s.context.saveChanges([EDIT], described);
  const kept = Object.keys(s.props).filter((k) => k.startsWith("SAVED_"));
  assert.equal(kept.length, 40);
  s.files.slice(0, 55).forEach((f) => {
    f.filed = true;
  }); // ingest moved them out
  s.context.getWaiting();
  assert.equal(Object.keys(s.props).filter((k) => k.startsWith("SAVED_")).length, 5);
});

test("two saves in the same millisecond get distinct names in the order they were made", () => {
  const s = server(); // the clock never moves
  const a = s.context.saveChanges([EDIT], []);
  const b = s.context.saveChanges([EDIT], []);
  assert.notEqual(a.name, b.name);
  assert.ok(a.name < b.name, `${a.name} before ${b.name}`);
  const at = s.files.map((f) => JSON.parse(f.text).created_at);
  assert.deepEqual(at, ["2026-01-31T12:00:00.123Z", "2026-01-31T12:00:00.124Z"]);
});

const REQUEST = "0b9d6e4a-1c2f-4b7e-9a10-3d5e7f9a1b2c";

test("the same request saved twice writes one file and answers with it both times", () => {
  const s = server();
  const a = s.context.saveChanges([EDIT], ["setting transfer_account = savings"], REQUEST);
  const b = s.context.saveChanges([EDIT], ["setting transfer_account = savings"], REQUEST);
  assert.equal(s.files.length, 1);
  assert.equal(b.id, a.id);
  assert.equal(b.name, a.name);
  assert.equal(b.again, true);
  assert.equal(a.again, false);
  assert.deepEqual(s.context.findSave(REQUEST), b);
});

test("a request is found on its file when its record was never kept or was tidied after ingest", () => {
  const s = server({ refuseProperties: true, props: { EDITS_FOLDER_ID: "folder" } });
  const a = s.context.saveChanges([EDIT, { ...EDIT, key: "target_refund", value: "90", was: { value: "50" } }], [], REQUEST);
  assert.match(a.warning, /could not be kept/);
  s.files[0].filed = true; // ingest moved it out of the views' folder
  const found = s.context.findSave(REQUEST);
  assert.equal(found.id, a.id);
  assert.equal(found.count, 2);
  assert.equal(s.context.saveChanges([EDIT], [], REQUEST).again, true);
  assert.equal(s.files.length, 1);
});

test("a request that never reached Drive is not found, and saving it then writes it", () => {
  const s = server({ failCreate: true, props: { EDITS_FOLDER_ID: "folder" } });
  assert.throws(() => s.context.saveChanges([EDIT], [], REQUEST), /not answering/);
  assert.equal(s.context.findSave(REQUEST), null);
  assert.throws(() => s.context.findSave("x' or trashed = true or name contains '"), /Not a request id/);
});

test("a request whose file was discarded since reads as discarded, by its record and by Drive's search", () => {
  const s = server();
  const a = s.context.saveChanges([EDIT], ["setting transfer_account = savings"], REQUEST);
  s.context.discardWaiting(a.id);
  const byRecord = s.context.findSave(REQUEST);
  assert.equal(byRecord.discarded, true);
  assert.equal(byRecord.id, a.id);
  for (const k of Object.keys(s.props)) if (k.startsWith("SAVED_")) delete s.props[k]; // the record is gone
  assert.equal(s.context.findSave(REQUEST).discarded, true);
  const again = s.context.saveChanges([EDIT], [], REQUEST); // saving it again writes it anew
  assert.equal(again.again, false);
  assert.equal(s.files.length, 2);
  assert.equal(s.context.findSave(REQUEST).discarded, false);
  assert.equal(s.context.findSave(REQUEST).id, again.id);
});

test("a record whose file Drive no longer has falls back to Drive's search", () => {
  const s = server();
  const a = s.context.saveChanges([EDIT], [], REQUEST);
  s.files[0].deleted = true;
  assert.equal(s.context.findSave(REQUEST), null);
  assert.equal(s.context.saveChanges([EDIT], [], REQUEST).again, false);
  assert.notEqual(s.files[1].id, a.id);
});

test("a discarded change set is remembered, and told as applied anyway once the ledger holds it", () => {
  const s = server();
  const a = s.context.saveChanges([EDIT], ["setting transfer_account = savings"], REQUEST);
  assert.equal(s.context.discardWaiting(a.id).remembered, true);
  assert.equal(s.files[0].trashed, true);
  assert.deepEqual(JSON.parse(JSON.stringify(s.context.getAppliedAnyway().answer)), []); // the ledger doesn't hold it
  // an ingest that had downloaded it before the discard wrote it all the same, whatever its run_log row says
  s.changesWritten.push(["another-file", a.name, "2026-01-31T12:00:01+00:00"]); // the same name is not the same file
  assert.equal(s.context.getAppliedAnyway().answer.length, 0);
  s.changesWritten.push([a.id, a.name, "2026-01-31T12:00:05+00:00"]);
  const told = s.context.getAppliedAnyway().answer;
  assert.deepEqual(
    told.map((d) => [d.id, d.writtenAt, d.edits]),
    [[a.id, "2026-01-31T12:00:05+00:00", ["setting transfer_account = savings"]]],
  );
  s.context.forgetDiscarded(a.id);
  assert.equal(s.context.getAppliedAnyway().answer.length, 0);
});

test("a discard that can't be remembered says so, and the file is discarded all the same", () => {
  const s = server();
  const a = s.context.saveChanges([EDIT], [], REQUEST);
  s.props.__refuse = "1";
  const out = s.context.discardWaiting(a.id);
  assert.equal(s.files[0].trashed, true);
  assert.equal(out.remembered, false);
  assert.match(out.warning, /could not remember this discard/);
});

test("only the newest discards are remembered, and none past thirty days", () => {
  const s = server();
  for (let n = 0; n < 25; n++) {
    const a = s.context.saveChanges([EDIT], ["x"], `req-${String(n).padStart(6, "0")}`);
    s.context.discardWaiting(a.id);
  }
  assert.equal(Object.keys(s.props).filter((k) => k.startsWith("DISCARDED_")).length, 20);
  s.props.DISCARDED_old = JSON.stringify({ id: "old", name: "n", savedAt: "", edits: [], discardedAt: "2025-01-01T00:00:00Z" });
  s.context.getAppliedAnyway();
  assert.equal("DISCARDED_old" in s.props, false);
});

test("a page reads its tabs in one request, and a tab not made yet reads as empty", () => {
  const s = server();
  const status = s.context.getStatus().answer;
  assert.deepEqual(s.reads, ["titles", "'run_log'"]); // run_notes, coverage and editor_review aren't in Reports yet
  assert.ok(status);
});

test("the status page says which release these views are, and what to do when the engine's is another", () => {
  const made = (version) => [
    ["run_id", "computed_at", "stage", "detail"],
    ["r1", "2026-01-31T00:00:00Z", "compute", JSON.stringify({ version })],
  ];
  const versions = (s) => JSON.parse(JSON.stringify(s.context.getStatus().answer.versions)); // out of the server's realm
  assert.match(RELEASE, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(versions(server({ runLog: made(RELEASE) })), { engine: RELEASE, views: RELEASE, note: "" });
  const older = versions(server({ runLog: made("0.0.1") }));
  assert.equal(older.note.indexOf(`These views are ${RELEASE} and the reports were made by engine 0.0.1`), 0);
  const newer = versions(server({ runLog: made("99.0.0") }));
  assert.equal(newer.note.indexOf(`The reports were made by engine 99.0.0 and these views are ${RELEASE}`), 0);
  // a run from before the engine said its release: nothing to compare
  assert.deepEqual(versions(server()), { engine: "", views: RELEASE, note: "" });
});

test("a request Sheets refuses for quota waits and is tried again; past the waits, the page says so", () => {
  const quota = "Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute per user'";
  const s = server({ refusals: [quota, quota] });
  s.context.getStatus();
  assert.deepEqual(s.reads, ["titles", "titles", "titles", "'run_log'"]);
  assert.deepEqual(s.slept, [4000, 10000]);
  const t = server({ refusals: ["", quota, quota, quota, quota] });
  assert.throws(() => t.context.getStatus(), /Could not read the run_log tabs of Reports.*Quota exceeded/);
  assert.equal(t.slept.length, 3);
  const u = server({ refusals: ["The caller does not have permission"] });
  assert.throws(() => u.context.getStatus(), /Could not open Reports.*permission/);
  assert.deepEqual(u.slept, []); // only quota is waited out
});

test("the page has its own tab icon, served from the image kept in the repo", () => {
  const page = server().context.doGet();
  assert.equal(page.file, "index");
  assert.equal(page.set.title, "The Steward");
  const at = /^https:\/\/github\.com\/[\w.-]+\/household\/raw\/main\/(web\/assets\/icon\.png)$/.exec(page.set.favicon);
  assert.ok(at, page.set.favicon);
  const png = fs.readFileSync(path.join(__dirname, "..", "..", "..", at[1]));
  assert.equal(png.subarray(1, 4).toString(), "PNG");
});

test("the edits of change sets still waiting come back with their words, oldest first, and leave once filed", () => {
  const s = server();
  const second = { kind: "parameter", key: "views_url", value: "https://example.test/", was: null };
  s.context.saveChanges([EDIT], ["transfer account: savings"], "req-a");
  s.context.saveChanges([second, EDIT], ["views link", "transfer account: savings"], "req-b");
  const waiting = JSON.parse(JSON.stringify(s.context.getWaitingEdits().answer));
  assert.deepEqual(
    waiting.map((w) => [w.id, w.edits.map((e) => e.value), w.texts]),
    [
      ["f1", ["savings"], ["transfer account: savings"]],
      ["f2", ["https://example.test/", "savings"], ["views link", "transfer account: savings"]],
    ],
  );
  s.files[0].filed = true; // ingest took the first in
  assert.equal(
    s.context
      .getWaitingEdits()
      .answer.map((w) => w.id)
      .join(),
    "f2",
  );
});

test("only the accounts VIEWS_USERS lists get the page or any answer; unset, the views are closed", () => {
  const listed = server();
  assert.equal(listed.context.doGet().file, "index");
  const stranger = server({ user: "someone@example.test" });
  const page = stranger.context.doGet();
  assert.equal(page.file, undefined);
  assert.match(page.html, /someone@example\.test is not one of the accounts these views are for/);
  assert.throws(() => stranger.context.getStatus(), /not one of the accounts/);
  assert.throws(() => stranger.context.saveChanges([], []), /not one of the accounts/);
  assert.deepEqual(stranger.reads, []); // refused before anything is read
  assert.equal(stranger.files.length, 0);
  const closed = server({ users: "" });
  assert.match(closed.context.doGet().html, /closed until the script property VIEWS_USERS/);
  assert.throws(() => server({ user: "" }).context.getStatus(), /This account is not one/);
  // a name that would be markup is shown as text
  assert.match(server({ user: "<b>x</b>@example.test" }).context.doGet().html, /&#60;b&#62;x/);
});

test("every call the page can make is refused to an account not on the list", () => {
  // the page reaches the server through its public functions (no trailing underscore): each must start with allow_()
  const code = fs.readFileSync(path.join(DIST, "code.js"), "utf8");
  const publicFns = [...code.matchAll(/^function ([A-Za-z]\w*[^_\W])\(/gm)].map((m) => m[1]).filter((n) => n !== "doGet");
  assert.ok(publicFns.length >= 20);
  for (const name of publicFns) {
    const body = code.slice(code.indexOf(`function ${name}(`));
    const open = body.indexOf("{", body.indexOf(")"));
    assert.match(body.slice(open, open + 40), /^\{\s*allow_\(\);/, `${name} does not start with allow_()`);
  }
});

test("a project's paper is kept in the papers' folder under a clean name, and its link comes back", () => {
  const s = server();
  const pdf = Buffer.from("%PDF-1.7 a made-up quote").toString("base64");
  const r = s.context.uploadDocument("C:\\papers\\Acme Widgets quote.PDF", "application/pdf", pdf);
  assert.equal(r.name, "Acme Widgets quote.pdf");
  assert.equal(r.link, "https://drive.google.com/file/d/f1/view"); // leak-guard: allow (made up, the fake's id)
  assert.equal(r.madeFolder, true);
  assert.equal(s.props.DOCUMENTS_FOLDER_ID, "folder");
  assert.equal(
    JSON.stringify(s.files.map((f) => [f.name, f.type, f.parents, f.text.length])),
    JSON.stringify([["Acme Widgets quote.pdf", "application/pdf", ["folder"], 24]]),
  );
  // the folder is made once
  assert.equal(s.context.uploadDocument("", "application/pdf", pdf).madeFolder, false);
  assert.equal(s.files[1].name, "document.pdf");
});

test("a medical paper is kept in a folder of its own, and no other place takes a document", () => {
  const s = server();
  const pdf = Buffer.from("%PDF-1.7 a made-up bill").toString("base64");
  const r = s.context.uploadDocument("bill.pdf", "application/pdf", pdf, "medical");
  assert.equal(r.madeFolder, true);
  assert.equal(s.props.DOCUMENTS_FOLDER_ID_MEDICAL, "folder");
  assert.equal(s.props.DOCUMENTS_FOLDER_ID, undefined); // the home papers' folder is another
  assert.equal(s.context.uploadDocument("eob.pdf", "application/pdf", pdf, "medical").madeFolder, false);
  for (const place of ["attic", "__proto__", "constructor"])
    assert.throws(() => s.context.uploadDocument("a.pdf", "application/pdf", pdf, place), /No such place for a document/);
  assert.equal(s.files.length, 2);
});

test("only a PDF or an image is kept, the bytes its type says, and none over 10 MB", () => {
  const s = server();
  const pdf = Buffer.from("%PDF-1.7 a made-up quote").toString("base64");
  const png = Buffer.concat([Buffer.from([0x89]), Buffer.from("PNG\r\n and its picture")]).toString("base64");
  assert.throws(() => s.context.uploadDocument("a.html", "text/html", pdf), /a PDF or an image/);
  assert.throws(() => s.context.uploadDocument("a.pdf", "application/pdf", png), /isn't the PDF its type says/);
  assert.throws(() => s.context.uploadDocument("a.png", "image/png", pdf), /isn't the image its type says/);
  assert.throws(() => s.context.uploadDocument("a.pdf", "application/pdf", "not base64!"), /didn't arrive whole/);
  assert.throws(() => s.context.uploadDocument("a.pdf", "application/pdf", ""), /didn't arrive whole/);
  const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024)]).toString("base64");
  assert.throws(() => s.context.uploadDocument("a.pdf", "application/pdf", big), /over 10 MB/);
  assert.equal(s.files.length, 0);
  assert.equal(s.context.uploadDocument("a.png", "image/png", png).name, "a.png");
});

// --- how long the views take ---------------------------------------------------------------------------------------

// at, call, wait, server, sheets, requests, cells, draw, bytes, phone, ok, release
const timedCall = (at, call = "getStatus", wait = 900) => [at, call, wait, 500, 400, 2, 60, 40, 0, 0, 1, "1.2.3"];
const NOW = new Date("2026-01-31T12:00:00.123Z").getTime();

test("a call that reads for a page answers with what it spent: its requests to Sheets and the cells it read", () => {
  const s = server();
  const first = s.context.getStatus();
  assert.deepEqual(Object.keys(first), ["answer", "spent"]);
  // the tab names, then the tabs asked for in one request; the run log is one row of four and its heading
  assert.deepEqual(JSON.parse(JSON.stringify(first.spent)), { ms: 0, sheets: 0, requests: 2, cells: 8 });
  // each call counts from its own first line, as each is a run of the script of its own
  assert.equal(s.context.getStatus().spent.requests, 1); // the names are already in hand in this test's one realm
  assert.equal(s.context.getAppliedAnyway().spent.cells, 3);
});

test("the speed record: batches are added to one file, each call once, and read back for Status", () => {
  const s = server();
  assert.deepEqual(JSON.parse(JSON.stringify(s.context.getSpeed())), []); // nothing yet, and no file made to say so
  assert.equal(s.files.length, 0);
  assert.equal(s.context.saveSpeed([timedCall(NOW - 3000), timedCall(NOW - 2000, "getHome")]), 2);
  assert.equal(s.files.length, 1);
  assert.equal(s.files[0].name, "the_steward_speed.json");
  assert.equal(s.props.SPEED_FILE_ID, s.files[0].id);
  // the next batch is written into the same file, a call sent twice kept once
  assert.equal(s.context.saveSpeed([timedCall(NOW - 2000, "getHome"), timedCall(NOW - 1000)]), 2);
  assert.equal(s.files.length, 1);
  const file = JSON.parse(s.files[0].text);
  assert.deepEqual([file.format, file.version, file.columns.length], ["steward-speed", 1, 12]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(s.context.getSpeed())).map((r) => [NOW - r[0], r[1]]),
    [
      [3000, "getStatus"],
      [2000, "getHome"],
      [1000, "getStatus"],
    ],
  );
});

test("the speed record keeps only rows: what a page could not have timed is left out, and nothing is written for it", () => {
  const s = server();
  const junk = [
    timedCall(NOW - 1000, "=HYPERLINK(1)"),
    timedCall(NOW - 1000, "getStatus", -5),
    [NOW, "getStatus"],
    { call: "getStatus" },
    "getStatus",
  ];
  assert.equal(s.context.saveSpeed(junk), 0);
  assert.equal(s.context.saveSpeed("everything"), 0);
  assert.equal(s.files.length, 0);
  assert.equal(s.context.saveSpeed(junk.concat([timedCall(NOW - 500)])), 1);
  assert.deepEqual(JSON.parse(s.files[0].text).rows, [timedCall(NOW - 500)]);
});

test("the speed record survives Drive refusing to write in place, a file deleted for good, and is not emptied by a bad read", () => {
  // Drive won't write the file in place: a new file takes its place and the old one goes to the trash
  const s = server({ failUpdate: true });
  s.context.saveSpeed([timedCall(NOW - 3000)]);
  s.context.saveSpeed([timedCall(NOW - 2000)]);
  assert.deepEqual(
    s.files.map((f) => !!f.trashed),
    [true, false],
  );
  assert.equal(s.props.SPEED_FILE_ID, s.files[1].id);
  assert.equal(JSON.parse(s.files[1].text).rows.length, 2);
  // deleted for good: the record begins again
  const t = server();
  t.context.saveSpeed([timedCall(NOW - 3000)]);
  t.files[0].deleted = true;
  assert.deepEqual(JSON.parse(JSON.stringify(t.context.getSpeed())), []);
  t.context.saveSpeed([timedCall(NOW - 2000)]);
  assert.equal(JSON.parse(t.files[1].text).rows.length, 1);
  // Drive not answering is not an empty record: the batch is refused, so the page sends it again later
  const u = server();
  u.context.saveSpeed([timedCall(NOW - 3000)]);
  const kept = u.files[0].text;
  u.context.Drive.Files.get = () => {
    throw new Error("Internal error: try again later");
  };
  assert.throws(() => u.context.saveSpeed([timedCall(NOW - 2000)]), /can't be read just now/);
  assert.equal(u.files[0].text, kept);
});

test("the speed record is cleared by putting its file in the trash, and the next batch begins a new one", () => {
  const s = server();
  s.context.forgetSpeed(); // nothing to clear is no error
  s.context.saveSpeed([timedCall(NOW - 3000)]);
  s.context.forgetSpeed();
  assert.equal(s.files[0].trashed, true);
  assert.equal("SPEED_FILE_ID" in s.props, false);
  assert.deepEqual(JSON.parse(JSON.stringify(s.context.getSpeed())), []);
  s.context.saveSpeed([timedCall(NOW - 2000)]);
  assert.equal(s.files.length, 2);
});

test("the speed record is the listed accounts' alone", () => {
  const stranger = server({ user: "stranger@example.test" });
  for (const call of [
    () => stranger.context.saveSpeed([timedCall(NOW - 1000)]),
    () => stranger.context.getSpeed(),
    () => stranger.context.forgetSpeed(),
  ])
    assert.throws(call, /not one of the accounts/);
  assert.equal(stranger.files.length, 0);
});

const LINES = {
  categorized: [
    ["txn_id", "date", "account_id", "amount", "payee_raw", "payee_text", "category", "splits", "key", "status", "event"],
    ["t1", "2001-03-04", "card", -30, "ACME GROCER 12", "ACME GROCER", "food", "", "ACME GROCER", "decided", "lake"],
    ["t2", "2001-03-05", "card", -20, "BLUE PUMP FUEL", "", "petrol", "", "BLUE PUMP FUEL", "decided", ""],
    ["t3", "2001-03-06", "card", -50, "ACME GROCER 14", "ACME GROCER", "", "", "ACME GROCER", "open", ""],
  ],
  events: [
    ["event_id", "name", "date"],
    ["lake", "The lake", "2001-03-04"],
  ],
  editor_categories: [
    ["category", "group"],
    ["food", "living"],
    ["petrol", "living"],
  ],
  subscriptions: [
    ["key", "name"],
    ["WILLOW ST", "Willow St"],
  ],
};

test("the lines' tables come whole in one read, and the page answers from them as the server would", () => {
  const s = server({ more: LINES });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const got = s.context.getLineTables();
  assert.deepEqual(s.reads, ["titles", "'categorized','events','editor_categories','subscriptions'"]);
  assert.deepEqual(plain(got.answer), LINES); // as Reports has them: a header and a row a line
  assert.equal(got.spent.cells, 11 * 4 + 3 * 2 + 2 * 3 + 2 * 2);
  // what the page makes from the tables it holds is what the server answers a page that does not hold them
  const answers = vm.runInContext("LINE_ANSWERS", s.context);
  const tables = got.answer;
  for (const [name, args] of [
    ["getTransaction", ["t1"]],
    ["getTransaction", ["nope"]],
    ["getReviewLines", ["ACME GROCER"]],
    ["getTransactions", ["2001-03", ["food"]]],
    ["getLines", ["2001-03-01", "2001-03-31", ["food"], ["living"]]],
    ["getLines", ["2001-03-05", "2001-03-31", [], [], ["petrol"]]],
  ]) {
    assert.deepEqual(plain(answers[name](tables, ...args)), plain(s.context[name](...args).answer), `${name}(${args})`);
  }
  assert.equal(s.context.getTransaction("t1").answer.payee, "ACME GROCER");
  assert.deepEqual(plain(s.context.getReviewLines("ACME GROCER").answer.map((l) => l.id)), ["t3"]);
  assert.deepEqual(plain(s.context.getLines("2001-03-01", "2001-03-31", [], ["living"]).answer.map((l) => l.id)), ["t1", "t2"]);
  // Search is made from the tables too, in the page: every line, newest first, an event by its name
  const search = plain(answers.getSearch(tables));
  assert.deepEqual(
    search.lines.map((l) => [l.id, l.payee, l.event]),
    [
      ["t3", "ACME GROCER", ""],
      ["t2", "BLUE PUMP FUEL", ""],
      ["t1", "ACME GROCER", "The lake"],
    ],
  );
  assert.deepEqual(search.charges, [{ key: "WILLOW ST", name: "Willow St" }]);
  // no lines yet: the readers that cannot do without them say so, here and in the page alike
  const empty = server();
  assert.deepEqual(plain(empty.context.getLineTables().answer), {
    categorized: [],
    events: [],
    editor_categories: [],
    subscriptions: [],
  });
  assert.throws(() => empty.context.getTransaction("t1"), /The Reports categorized tab is empty: run compute first\./);
  assert.throws(() => answers.getTransaction(empty.context.getLineTables().answer, "t1"), /run compute first/);
  assert.deepEqual(plain(empty.context.getLines("2001-03-01", "2001-03-31", ["food"], []).answer), []);
});

test("what a page's memory is checked against: the runs Reports holds, and the saved change sets that wait", () => {
  const runLog = [
    ["run_id", "computed_at", "stage", "detail"],
    ["r1", "2026-01-31T00:00:00Z", "ingest", '{"long": "summary"}'],
    ["r1", "2026-01-31T00:04:00Z", "compute", "{}"],
  ];
  const s = server({ runLog });
  const fresh = () => JSON.parse(JSON.stringify(s.context.getFresh().answer));
  const first = fresh();
  assert.deepEqual(first, { run: "ingest:r1:2026-01-31T00:00:00Z|compute:r1:2026-01-31T00:04:00Z", saved: "" });
  assert.deepEqual(s.reads.slice(-2), ["titles", "run_log!A:C"]); // the runs' names and times, not their summaries
  assert.deepEqual(fresh(), first); // nothing ran, nothing saved: the same word
  // a stage finishing changes the word, and nothing else about Reports does
  runLog[2] = ["r2", "2026-02-01T00:04:00Z", "compute", "{}"];
  assert.equal(fresh().run, "ingest:r1:2026-01-31T00:00:00Z|compute:r2:2026-02-01T00:04:00Z");
  // a change set saved, from this page or another, and one discarded or filed by ingest
  s.context.saveChanges([EDIT], ["transfer account: savings"], "req-a");
  s.context.saveChanges([EDIT], ["transfer account: savings"], "req-b");
  assert.equal(fresh().saved, "f1,f2");
  s.context.discardWaiting("f1");
  s.files[0].filed = true; // the fake lists a discarded file until it is filed, as it does for getWaiting
  assert.equal(fresh().saved, "f2");
  // before any run, and with no log at all
  assert.equal(
    JSON.parse(JSON.stringify(server({ runLog: [["run_id", "computed_at", "stage", "detail"]] }).context.getFresh().answer)).run,
    "",
  );
});

test("Reports' tab names are kept between calls, so a call makes one request; a tab made since is still found", () => {
  const s = server({ more: LINES });
  s.context.getStatus();
  assert.deepEqual(s.reads, ["titles", "'run_log'"]); // the first call of all reads the names
  assert.deepEqual(Object.values(s.cacheFor), [600]); // kept ten minutes
  // the next call is the script run again: it has the names from the cache, and asks Sheets once
  s.nextCall();
  s.reads.length = 0;
  s.context.getLineTables();
  assert.deepEqual(s.reads, ["'categorized','events','editor_categories','subscriptions'"]);
  // a tab the engine made a moment ago is not in the kept names: they are read again, once, and it is found
  s.tabs.coverage = [["source", "name"]];
  s.nextCall();
  s.reads.length = 0;
  s.context.getStatus();
  assert.deepEqual(s.reads, ["titles", "'run_log','coverage'"]);
  s.nextCall();
  s.reads.length = 0;
  s.context.getStatus(); // and kept from then on (run_notes and the rest are still not there, so the names are checked)
  assert.equal(s.reads.filter((r) => r === "titles").length, 1);
  // a tab the kept names have and Reports no longer does: the read fails, the names are read again, and the call
  // answers with what is there
  delete s.tabs.events;
  s.nextCall();
  s.reads.length = 0;
  const batchGet = s.context.Sheets.Spreadsheets.Values.batchGet;
  s.context.Sheets.Spreadsheets.Values.batchGet = (id, opts) => {
    if (opts.ranges.some((r) => r === "'events'")) {
      s.reads.push(opts.ranges.join(","));
      throw new Error("Unable to parse range: 'events'");
    }
    return batchGet(id, opts);
  };
  assert.deepEqual(JSON.parse(JSON.stringify(s.context.getLineTables().answer.events)), []);
  assert.deepEqual(s.reads, [
    "'categorized','events','editor_categories','subscriptions'",
    "titles",
    "'categorized','editor_categories','subscriptions'",
  ]);
  // with no cache to be had, every call reads the names, as before
  const bare = server({ noCache: true });
  bare.context.getStatus();
  bare.nextCall();
  bare.context.getStatus();
  assert.deepEqual(bare.reads, ["titles", "'run_log'", "titles", "'run_log'"]);
});
