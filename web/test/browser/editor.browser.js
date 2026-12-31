// The views in a real browser (Playwright's Chromium), with google.script.run faked so each call's answer can
// be held back: Save's lifecycle, and loads that fail, as a person meets them. Run after `npm run build`:
//   node --test test/browser/editor.browser.js
// The data is made up.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const HTML = fs.readFileSync(path.join(__dirname, "..", "..", "dist", "index.html"), "utf8");

// Every call is recorded in window.__calls and answered from window.__answers, at once unless window.__hold
// names it: then it waits in window.__held until the test calls window.__release(name).
// The page keeps what it reads until it is reloaded (page/kept.ts), so a test says what the server answers before
// the page first asks. The pages are not read in the background unless a test asks (window.__warm = true in its
// setup), so a test's calls are the ones it made.
const FAKE = `
window.__calls = []; window.__held = []; window.__hold = {}; window.__fail = {};
// What the real google.script.run hands the page: a copy of the server's answer in which an object's property
// whose value is null is gone (it reads undefined). An array keeps its nulls.
function asSent(v) {
  if (Array.isArray(v)) return v.map(asSent);
  if (v === null || typeof v !== "object") return v;
  var out = {};
  Object.keys(v).forEach(function (k) { if (v[k] !== null && v[k] !== undefined) out[k] = asSent(v[k]); });
  return out;
}
window.__answers = {
  getStatus: { stages: [{ stage: "compute", runId: "r1", at: "2001-03-02T07:00:00Z", summary: {}, lines: ["run r1"] }],
               attention: [], warnings: [], versions: { engine: "", views: "", note: "" }, exporter: null, stale: false,
               projection: [],
               projectionYear: "", wiProjection: null, line_items: null },
  getWaiting: [],
  getWaitingEdits: [],
  getAppliedAnyway: [],
  getNavOrder: {},
  discardWaiting: { remembered: true, warning: "" },
  findSave: null,
  getPeriods: [],
  getBudgetBook: { book: { targets: [], days: [], groups: {}, recurring: [] }, tracked: [], charges: [] },
  getEditor: { baseRun: "r1", jobs: [], payCheck: [], subscriptions: [], alerts: [], scheduled: [], parameterHistory: [], budgetLines: [], payeeRules: [], aliases: [], review: [], duplicates: [], withholding: [],
    line_items: [{ line_item: "food", group: "living", priority: "high" }, { line_item: "kids", group: "family", priority: "" }],
    parameters: [{ key: "transfer_account", value: "checking", source: "seed" }, { key: "target_refund", value: "2000", source: "web" }] },
};
// Reports' tables of lines, as getLineTables hands them over, made from the Search page a test describes
// (window.__answers.getSearch: its lines, groups, line_items, charges and events), so a test says what Search
// shows and the page makes it from tables as it does from Reports.
window.__lineTables = function (search) {
  search = search || { lines: [], groups: {}, line_items: [], charges: [], events: [] };
  var head = ["txn_id", "date", "account_id", "payee_text", "payee_raw", "amount", "line_item", "splits", "items", "key", "note",
              "one_off", "decided_by", "status", "source", "doc_id", "type", "type_splits", "type_by", "owner_by", "event"];
  if (search.ascribed !== false) head = head.concat(["recurring", "recurring_name", "recurring_counts"]);
  var named = {};
  (search.events || []).forEach(function (e) { named[e.id] = e; });
  var rows = (search.lines || []).map(function (l) {
    if (l.eventId && !named[l.eventId]) named[l.eventId] = { id: l.eventId, name: l.event || l.eventId, date: "" };
    var items = l.items ? JSON.stringify(String(l.items).split("; ").map(function (n) { return [l.line_item, n, 0, ""]; })) : "";
    var at = { txn_id: l.id, date: l.date, account_id: l.account, payee_text: l.payee, payee_raw: l.raw, amount: l.amount,
               line_item: l.line_item, splits: l.split, items: items, key: l.key, note: l.note, one_off: l.oneOff ? "TRUE" : "",
               decided_by: l.decidedBy, status: l.status, source: l.source, doc_id: l.doc,
               type: l.type === l.line_item ? "" : l.type, type_splits: l.typeSplit === l.split ? "" : l.typeSplit, type_by: l.typeBy,
               owner_by: l.needsOwner ? "ask" : l.ownerBy, event: l.eventId, recurring: l.recurring,
               recurring_name: l.recurringName === l.recurring ? "" : l.recurringName, recurring_counts: l.recurringCounts ? "yes" : "" };
    return head.map(function (h) { return at[h] === undefined || at[h] === null ? "" : at[h]; });
  });
  var cats = {};
  (search.line_items || []).forEach(function (c) { cats[c] = ""; });
  Object.keys(search.groups || {}).forEach(function (c) { cats[c] = search.groups[c]; });
  return {
    categorized: [head].concat(rows),
    editor_line_items: [["line_item", "group"]].concat(Object.keys(cats).map(function (c) { return [c, cats[c]]; })),
    subscriptions: [["key", "name"]].concat((search.charges || []).map(function (c) { return [c.key, c.name]; })),
    events: [["event_id", "name", "date", "lines", "total", "by_type", "by_line_item"]].concat(Object.keys(named).map(function (id) {
      var e = named[id];
      var sums = function (pairs) { var o = {}; (pairs || []).forEach(function (p) { o[p[0]] = p[1]; }); return JSON.stringify(o); };
      return [e.id, e.name, e.date || "", e.lines || 0, e.total || 0, sums(e.byType), sums(e.byLineItem)];
    })),
  };
};
// A card's sections are folded to their headings until one is chosen (page/list.ts foldSections). The tests work
// in the forms, so each is opened as it is drawn, unless a test says window.__fold = true to see the folding.
new MutationObserver(function () {
  if (window.__fold) return;
  document.querySelectorAll('.fold-head[aria-expanded="false"]').forEach(function (b) { b.click(); });
}).observe(document.documentElement, { childList: true, subtree: true });
window.__release = function (name) {
  var keep = [];
  window.__held.forEach(function (h) { if (h.name === name) h.answer(); else keep.push(h); });
  window.__held = keep;
};
function runner(ok, fail) {
  return new Proxy({}, { get: function (_, name) {
    if (name === "withSuccessHandler") return function (f) { return runner(f, fail); };
    if (name === "withFailureHandler") return function (f) { return runner(ok, f); };
    return function () {
      var args = Array.prototype.slice.call(arguments);
      window.__calls.push({ name: name, args: JSON.parse(JSON.stringify(args)) });
      var answer = function () {
        if (window.__fail[name]) { fail && fail(new Error(window.__fail[name])); return; }
        var value = name === "saveChanges" ? { id: "f1", name: "changes_2001-03-02T070000.000Z_a1.json", count: args[0].length,
                                               madeFolder: false, warning: window.__saveWarning || "" }
                                           : name === "getLineTables" && !window.__answers.getLineTables
                                             ? window.__lineTables(window.__answers.getSearch)
                                           : window.__answers[name];
        ok && ok(asSent(value));
      };
      if (window.__hold[name]) window.__held.push({ name: name, answer: answer }); else setTimeout(answer, 0);
    };
  } });
}
window.google = { script: { run: runner(null, null),
                            url: { getLocation: function (f) { setTimeout(function () {
                              var at = window.__location || { parameter: {} };
                              if (!window.__warm && at.parameter.warm === undefined) at.parameter.warm = "no";
                              f(at); window.__opened = true; }, 0); } } },
  charts: { load: function () {}, setOnLoadCallback: function (f) { setTimeout(f, 0); } } };
`;

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser.close();
});

// The middle of this month, for a test of a month that is running on: on a month's last day the period is over
// and the page compares whole months, so such a test pins the page's clock here.
function midMonth() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 15, 12).toISOString();
}

async function open(setup, { now } = {}) {
  const page = await browser.newPage();
  if (now) await page.clock.setFixedTime(new Date(now)); // the page's today, for what counts back from it
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("https://www.gstatic.com/charts/loader.js", (r) =>
    r.fulfill({ contentType: "text/javascript", body: FAKE + (setup || "") }),
  );
  await page.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ contentType: "text/css", body: "" }));
  await page.route("http://views.test/", (r) => r.fulfill({ contentType: "text/html", body: HTML }));
  await page.goto("http://views.test/");
  // the page picks its first view a moment after it loads: a click before that would be undone by it
  await page.waitForFunction(() => window.__opened);
  page.errors = errors;
  return page;
}

async function changeSetting(page, key, value) {
  // settings live on the Status page now, as one of its parts
  if (!(await page.isVisible("#edit-tabs button[data-tab='edit:settings']"))) {
    await page.click("#view-status");
    await page.click("#view-setup");
    await page.click("#edit-tabs button[data-tab='edit:settings']");
  }
  await page.click("#edit-tabs button[data-tab='edit:settings']");
  await page.click(`.md-row:has-text('${key}')`);
  await page.fill(".md-detail label:has-text('Value') input", value);
  await page.click(".md-detail button:text-is('Keep')");
}

// review, payee rules and duplicates live on Cashflow
async function openReview(page) {
  await page.click("#view-books"); // Books opens on its first part, Review
}

const staged = (page) => page.$$eval("#pending-list li", (lis) => lis.map((li) => li.firstChild.textContent));

test("a setting shows every value it has had, newest first, where it is changed", async () => {
  const page = await open(
    "window.__answers.getEditor.parameterHistory = [" +
      "  { key: 'transfer_account', n: '1', value: 'checking', source: 'seed' }," +
      "  { key: 'transfer_account', n: '2', value: 'savings', source: 'web' }," +
      "  { key: 'transfer_account', n: '3', value: 'brokerage', source: 'web 2026-11-13' }," +
      "  { key: 'target_refund', n: '1', value: '2000', source: 'web' }];" +
      "window.__answers.getEditor.parameters = [{ key: 'transfer_account', value: 'brokerage', source: 'web 2026-11-13' }," +
      "  { key: 'target_refund', value: '2000', source: 'web' }];",
  );
  await page.click("#view-setup");
  await page.click("#edit-tabs button[data-tab='edit:settings']");
  await page.click(".md-row:has-text('transfer_account')");
  await page.waitForSelector(".md-detail .setting-history");
  assert.deepEqual(await page.$$eval(".md-detail .setting-history li", (lis) => lis.map((li) => li.textContent)), [
    "brokerage from the views, Nov 13, 2026, in force",
    "savings from the views",
    "checking when the ledger was set up",
  ]);
  assert.match(await page.textContent(".md-detail"), /Sourcefrom the views, Nov 13, 2026/);
  // a setting with one value has no history to show
  await page.click(".md-row:has-text('target_refund')");
  await page.waitForSelector(".md-detail:has-text('target_refund')");
  assert.equal(await page.locator(".md-detail .setting-history").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a change made while Save runs stays for the next save; only what was sent is cleared", async () => {
  const page = await open("window.__hold.saveChanges = true;");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save"); // the save is now in flight, held
  await changeSetting(page, "target_refund", "1500"); // made while it runs
  await page.evaluate(() => window.__release("saveChanges"));
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(
    sent.map((e) => e.key),
    ["transfer_account"],
  );
  assert.deepEqual(await staged(page), ["setting target_refund = 1500"]);
  assert.match(await page.textContent("#pending-msg"), /1 change made since is still here/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a setting changed again while its save runs keeps the newer value", async () => {
  const page = await open("window.__hold.saveChanges = true;");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await changeSetting(page, "transfer_account", "brokerage");
  await page.evaluate(() => window.__release("saveChanges"));
  await page.waitForSelector("#pending-msg.saved");
  assert.deepEqual(await staged(page), ["setting transfer_account = brokerage"]);
  await page.close();
});

test("a save that fails keeps every change and says so", async () => {
  const page = await open("window.__fail.saveChanges = 'Drive said no';");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.error");
  assert.match(await page.textContent("#pending-msg"), /Save did not confirm \(your changes are still here\): .*Drive said no/);
  assert.deepEqual(await staged(page), ["setting transfer_account = savings"]);
  await page.close();
});

test("a load that fails says so instead of showing nothing", async () => {
  const page = await open(
    "window.__fail.getStatus = 'Could not read the run_log tab of Reports';" +
      "window.__fail.getWaiting = 'Could not open Reports';",
  );
  await page.waitForFunction(() => /Could not load/.test(document.getElementById("status-title").textContent));
  assert.match(await page.textContent("#status-title"), /Could not load: .*run_log/);
  await page.click("#status-tabs button[data-tab='edit:waiting']");
  await page.waitForFunction(() => /Could not load/.test(document.getElementById("edit-body").textContent));
  await page.close();
});

test("the status page's cards, the panels below them and the heading above keep apart", async () => {
  const page = await open(
    "window.__answers.getStatus.attention = [1, 2, 3, 4].map(function (n) { return { key: 'stubs_missing', " +
      "label: 'pay deposit has no stub', count: 1, note: 'line ' + n, items: [], detail: [], flags: [], action: 'review' }; });",
  );
  await page.waitForSelector("#status-attention .attention");
  const box = (s) => page.locator(s).first().boundingBox();
  const [head, cards, panels] = [await box(".status-head"), await box("#status-attention"), await box("#status-overview .two")];
  assert.ok(cards.y >= head.y + head.height + 16, "the cards sit below the heading");
  assert.ok(panels.y >= cards.y + cards.height + 16, "the panels sit below the cards");
  await page.close();
});

test("status: the receipt exporter's last run sits with the runs, and is left out when it never said", async () => {
  const page = await open("window.__answers.getStatus.exporter = { ranAt: '2001-03-01T07:00:00', receipts7d: 4 };");
  await page.click("#view-status");
  await page.waitForSelector("#status-exporter");
  assert.match(await page.textContent("#status-exporter"), /^Receipt exporter ran Mar 1, 2001: 4 receipts that week$/);
  assert.deepEqual(page.errors, []);
  await page.close();
  const none = await open("");
  await none.click("#view-status");
  await none.waitForSelector("#status-runs .chip");
  assert.equal(await none.$("#status-exporter"), null);
  await none.close();
});

test("status: downloads due are listed under their institution", async () => {
  const thing = (title, under) =>
    Object.assign(
      { title, detail: "Has everything through 2001-01-31", under },
      under === "Acme Bank" ? { underNote: "File: CSV" } : {},
    );
  const page = await open(
    "window.__answers.getStatus.attention = [{ key: 'downloads_due', label: 'downloads due', count: 3, note: '', action: ''," +
      " detail: [], flags: [], items: " +
      JSON.stringify([thing("Checking", "Acme Bank"), thing("Savings", "Acme Bank"), thing("Card", "Willow St Bank")]) +
      " }];",
  );
  await page.click("#view-status");
  await page.waitForSelector("#status-attention .attention ul.things");
  assert.deepEqual(
    await page.$$eval("#status-attention ul.things li", (lis) =>
      lis.map((li) => (li.className === "thing-under" ? "[" + li.textContent + "]" : li.querySelector("strong").textContent)),
    ),
    ["[Acme BankFile: CSV]", "Checking", "Savings", "[Willow St Bank]", "Card"], // the file all its accounts take, once
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a save whose bookkeeping failed reads as saved, with the warning, and clears what it sent", async () => {
  const page = await open(
    "window.__saveWarning = 'Its list of edits for the Saved tab could not be kept (quota); the change set itself is saved.';",
  );
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const text = await page.textContent("#pending-msg");
  assert.match(text, /^Saved 1 changes/);
  assert.match(text, /the change set itself is saved/);
  assert.doesNotMatch(text, /Not saved/);
  assert.deepEqual(await staged(page), []);
  await page.close();
});

test("after a save whose answer was lost, Save finds the file it wrote and writes nothing twice", async () => {
  const page = await open("window.__fail.saveChanges = 'The connection was lost';");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.error");
  await page.evaluate(() => {
    // Drive had it after all
    window.__answers.findSave = {
      id: "f1",
      name: "changes_2001-03-02T070000.000Z_a1.json",
      count: 1,
      madeFolder: false,
      warning: "",
      again: true,
    };
  });
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges" || c.name === "findSave"));
  assert.deepEqual(
    calls.map((c) => c.name),
    ["saveChanges", "findSave"],
  );
  assert.equal(calls[1].args[0], calls[0].args[2]); // asked about the very request that failed
  assert.match(await page.textContent("#pending-msg"), /^The last save did go through\. Saved 1 changes/);
  assert.deepEqual(await staged(page), []);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("after a save that did not land, Save saves what is staged as a new request", async () => {
  const page = await open("window.__fail.saveChanges = 'Drive said no';");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.error");
  await page.evaluate(() => {
    window.__fail.saveChanges = "";
  }); // findSave answers null: it did not land
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges" || c.name === "findSave"));
  assert.deepEqual(
    calls.map((c) => c.name),
    ["saveChanges", "findSave", "saveChanges"],
  );
  assert.notEqual(calls[2].args[2], calls[0].args[2]);
  assert.deepEqual(
    calls[2].args[0].map((e) => e.key),
    ["transfer_account"],
  );
  assert.deepEqual(await staged(page), []);
  await page.close();
});

test("a past year opens from the history with its forms as they were, and a second click closes it", async () => {
  const line = (key, label, value, filed) => ({ form: "Form 1040", line: key, key, label, value, filed });
  const year = (y, filed) => ({
    year: y,
    filed: !!filed,
    forms: { "Form 1040": [line("24", "Total tax", 90, filed ? 90 : null)] },
  });
  const part = (y, projected) => ({
    year: y,
    jurisdiction: "federal",
    split: "went",
    part: "Federal income tax",
    order: 0,
    value: 90,
    total: 900,
    projected,
  });
  const page = await open(
    "window.__answers.getTaxes = " +
      JSON.stringify({
        years: [year("2002"), year("2001", true)],
        plan: [],
        accounts: [],
        notes: [],
        filed: {},
        history: [part("2001", false), part("2002", true)],
        totals: [
          { scenario: "as is", federal: 10, wisconsin: 5 },
          { scenario: "stock 20% lower", federal: 0, wisconsin: 0 },
        ],
      }) +
      ";",
  );
  await page.click("#view-taxes");
  await page.waitForSelector("#taxes-body .panel");
  assert.match(await page.textContent("#taxes-body"), /Taxes for 2002/);
  await page.click("#taxes-body .subtabs button:has-text('History')");
  assert.match(await page.textContent("#taxes-body"), /2002 \(projected\)/);
  await page.click("#taxes-body .history-column:not(.projected) rect[fill=transparent]");
  await page.waitForSelector("#tax-year-detail");
  assert.doesNotMatch(await page.textContent("#taxes-body"), /Scenarios for this year|stock 20%/i);
  assert.match(await page.textContent("#taxes-body"), /2001 return.*Total tax/s);
  await page.click("#taxes-body .history-column:not(.projected) rect[fill=transparent]");
  assert.equal(await page.$("#tax-year-detail"), null);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("after a save whose file was discarded since, Save says so and keeps every change", async () => {
  const page = await open("window.__fail.saveChanges = 'The connection was lost';");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.error");
  await page.evaluate(() => {
    window.__answers.findSave = {
      id: "f1",
      name: "changes_2001-03-02T070000.000Z_a1.json",
      count: 1,
      madeFolder: false,
      warning: "",
      again: true,
      discarded: true,
    };
  });
  await page.click("#pending-save");
  await page.waitForFunction(() => /discarded since/.test(document.getElementById("pending-msg").textContent));
  assert.deepEqual(await staged(page), ["setting transfer_account = savings"]);
  const names = await page.evaluate(() =>
    window.__calls.map((c) => c.name).filter((n) => n === "saveChanges" || n === "findSave"),
  );
  assert.deepEqual(names, ["saveChanges", "findSave"]);
  await page.evaluate(() => {
    window.__fail.saveChanges = "";
  });
  await page.click("#pending-save"); // the next Save sends them as a new request
  await page.waitForSelector("#pending-msg.saved");
  assert.deepEqual(await staged(page), []);
  await page.close();
});

test("the budget opens on the last month that is over, and a link can open any period", async () => {
  const last = (() => {
    const d = new Date();
    d.setDate(0); // the last day of last month
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
  })();
  let page = await open("window.__location = { parameter: { view: 'budget' } };");
  await page.waitForSelector(".bv-picker");
  assert.equal(await page.getAttribute(".bv-picker", "data-period"), last);
  assert.doesNotMatch(await page.textContent(".bv-picker .search-datechip"), /so far/);
  await page.close();
  page = await open("window.__location = { parameter: { view: 'budget', period: '2001-Q3' } };");
  await page.waitForSelector(".bv-picker");
  assert.equal(await page.getAttribute(".bv-picker", "data-period"), "2001-Q3");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a scheduled amount on a date that has one says what it replaces, so ingest can tell if it moved", async () => {
  const line = {
    line: "camp",
    effective: "2001-06-01",
    line_item: "kids",
    account: "",
    priority: "",
    rule: "scheduled",
    amount: "90",
    per: "",
    note: "",
    in_force: "scheduled only",
    in_words: "scheduled amounts only",
    this_month: "0",
    last_12_months: "0",
    scheduled: "2001-06-01 90.00",
    spends_from: "kids",
  };
  const page = await open(
    "window.__location = { parameter: { period: new Date().toISOString().slice(0, 7) } };" + // this month, so far
      "window.__answers.getEditor.budgetLines = [" +
      JSON.stringify(line) +
      "];" +
      "window.__answers.getEditor.scheduled = [" +
      JSON.stringify({
        line: "camp",
        effective: "2001-06-01",
        line_item: "kids",
        account: "",
        priority: "",
        rule: "scheduled",
        amount: "90",
        per: "",
        note: "",
      }) +
      "];",
  );
  await page.evaluate(() => {
    window.__answers.getBudgetBook.book.days = [
      [
        (function (d) {
          return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
        })(new Date()),
        "kids",
        30,
      ],
    ];
  });
  await page.click("#view-budget");
  await page.click("table.bv tr.line:has-text('Kids')"); // the Line Item's row: its budget has no name of its own
  await page.click(".drawer .line-change button:text-is('Change')"); // the form waits behind Change
  for (const [date, amount] of [
    ["2001-06-01", "100"],
    ["2001-07-01", "40"],
  ]) {
    // the drawer stays open between them
    await page.fill(".drawer label:has-text('Scheduled on') input", date);
    await page.fill(".drawer label:has-text('Amount that month') input", amount);
    await page.click(".drawer button:has-text('Schedule it')");
  }
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(
    sent.map((e) => [e.effective, e.amount, e.was && e.was.amount]),
    [
      ["2001-06-01", "100", "90"],
      ["2001-07-01", "40", null],
    ],
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("change sets the last ingest never saw say the views' folder isn't in the inbox, not to run ingest", async () => {
  const page = await open(
    "window.__answers.getWaiting = [{ id: 'f2', name: 'changes_2001-03-02T060000.000Z_b2.json', " +
      "savedAt: '2001-03-02T06:00:00.000Z', edits: ['payee ACME GROCER: food'], refused: '', unseen: true }];",
  );
  await page.waitForSelector("#status-attention .attention");
  const text = await page.textContent("#status-attention");
  assert.match(text, /saved change set ingest hasn't seen/);
  assert.match(text, /Move web_edits into the inbox once/);
  assert.doesNotMatch(text, /Run ingest, then compute, to apply it/);
  await page.close();
});

const leaving = (page) =>
  page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });

test("while a save runs, Discard all and undo of what it sent wait for its answer", async () => {
  const page = await open("window.__hold.saveChanges = true;");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForFunction(() => window.__held.length === 1);
  assert.equal(await page.isDisabled("#pending-discard"), true);
  assert.equal(await page.isDisabled("#pending-save"), true);
  assert.equal(await page.isDisabled("#pending-list li button"), true);
  assert.equal(await leaving(page), true);
  await page.click("#pending-discard", { force: true }); // a click that lands anyway does nothing
  assert.deepEqual(await staged(page), ["setting transfer_account = savings"]);
  await page.evaluate(() => window.__release("saveChanges"));
  await page.waitForSelector("#pending-msg.saved");
  assert.deepEqual(await staged(page), []);
  assert.equal(await leaving(page), false);
  await page.close();
});

test("Discard all after a save that didn't confirm finds it saved, and offers to discard its file too", async () => {
  const page = await open("window.__fail.saveChanges = 'The connection was lost';");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.error");
  assert.equal(await page.isDisabled("#pending-list li button"), true); // undo waits until the save is settled
  await page.evaluate(() => {
    window.__answers.findSave = {
      id: "f1",
      name: "changes_2001-03-02T070000.000Z_a1.json",
      count: 1,
      madeFolder: false,
      warning: "",
      again: true,
      discarded: false,
    };
  });
  await page.click("#pending-discard");
  await page.waitForFunction(() => /did go through/.test(document.getElementById("pending-msg").textContent));
  assert.match(await page.textContent("#pending-msg"), /its 1 changes are saved and ingest will apply them/);
  assert.deepEqual(await staged(page), []);
  await page.click("#pending-msg button:has-text('Discard that change set too')");
  await page.waitForFunction(() => /no ingest from now on will read it/.test(document.getElementById("pending-msg").textContent));
  assert.match(await page.textContent("#pending-msg"), /An ingest already running may have read it first/);
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.name === "discardWaiting"));
  assert.deepEqual(
    calls.map((c) => c.args),
    [["f1"]],
  );
  assert.equal(await leaving(page), false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Discard all after a save that didn't land discards here and touches nothing in Drive", async () => {
  const page = await open("window.__fail.saveChanges = 'Drive said no';");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.error");
  await page.click("#pending-discard"); // findSave answers null
  await page.waitForFunction(() => /hadn't gone through/.test(document.getElementById("pending-msg").textContent));
  assert.deepEqual(await staged(page), []);
  const names = await page.evaluate(() => window.__calls.map((c) => c.name));
  assert.equal(names.indexOf("discardWaiting"), -1);
  assert.equal(names.filter((n) => n === "findSave").length, 1);
  await page.close();
});

test("a save that didn't confirm keeps Save and the leave warning even with nothing staged", async () => {
  const page = await open("window.__fail.saveChanges = 'The connection was lost';");
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.error");
  await changeSetting(page, "transfer_account", "brokerage"); // a newer edit replaces the one sent; it can be undone
  await page.click("#pending-show");
  await page.click("#pending-list li button");
  assert.deepEqual(await staged(page), []);
  assert.equal(await page.isVisible("#pending-save"), true);
  assert.equal(await leaving(page), true);
  await page.click("#pending-save"); // findSave answers null: nothing to save
  await page.waitForFunction(() => /nothing to save/.test(document.getElementById("pending-msg").textContent));
  assert.equal(await leaving(page), false);
  await page.close();
});

test("a discarded change set an ingest applied anyway is told on the status page, until Got it", async () => {
  const page = await open(
    "window.__answers.getAppliedAnyway = [{ id: 'e5', name: 'changes_2001-03-02T060000.000Z_e5.json', " +
      "savedAt: '', discardedAt: '2001-03-02T06:00:30Z', edits: ['payee ACME GROCER: food'], more: 0, writtenAt: '2001-03-02T06:01:00Z' }];",
  );
  await page.waitForSelector("#status-attention .attention");
  const text = await page.textContent("#status-attention");
  assert.match(text, /discarded change set was applied anyway/);
  assert.match(text, /written .*: payee ACME GROCER: food/);
  await page.click("#status-attention button:has-text('Got it')");
  const calls = await page.evaluate(() => window.__calls.filter((c) => c.name === "forgetDiscarded").map((c) => c.args));
  assert.deepEqual(calls, [["e5"]]);
  assert.doesNotMatch(await page.textContent("#status-attention"), /applied anyway/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a discard the views couldn't remember says the status page can't tell, instead of promising it will", async () => {
  const page = await open(
    "window.__fail.saveChanges = 'The connection was lost';" +
      "window.__answers.discardWaiting = { remembered: false, warning: 'The views could not remember this discard (quota), so check the next ingest.' };",
  );
  await openReview(page);
  await page.waitForSelector(".md-list");
  await changeSetting(page, "transfer_account", "savings");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.error");
  await page.evaluate(() => {
    window.__answers.findSave = {
      id: "f1",
      name: "changes_2001-03-02T070000.000Z_a1.json",
      count: 1,
      madeFolder: false,
      warning: "",
      again: true,
      discarded: false,
    };
  });
  await page.click("#pending-discard");
  await page.click("#pending-msg button:has-text('Discard that change set too')");
  await page.waitForFunction(() => /could not remember this discard/.test(document.getElementById("pending-msg").textContent));
  assert.doesNotMatch(await page.textContent("#pending-msg"), /the status page will say so/);
  await page.close();
});

test("a link opens the page it names, and a known setting not set yet is added as a new one", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'settings' } };" +
      "window.__answers.getEditor.parameters.push({ key: 'payroll_url', value: '', source: 'not set', " +
      "about: 'Where W-4, WT-4 and supplemental withholding are changed' });",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  assert.equal(await page.getAttribute("#edit-tabs button[data-tab='edit:settings']", "aria-pressed"), "true");
  assert.equal(await page.getAttribute("#view-setup", "aria-pressed"), "true"); // settings live under Setup
  assert.match(await page.textContent(".md-row:has-text('payroll_url')"), /not set: Where W-4/);
  await changeSetting(page, "payroll_url", "https://payroll.example");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [{ kind: "parameter", key: "payroll_url", value: "https://payroll.example", was: null }]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a merchant split into its Transactions leaves review once every Transaction has a Line Item, and comes back on undo", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'review' } };" +
      "window.__answers.getEditor.review = [{ key: 'ACME GROCER', kind: 'payee', lines: '2', total: '-60', first: '2001-02-01', " +
      "last: '2001-02-15', accounts: 'checking', example: 'ACME GROCER 12', guess: '', guessed_by: '', note: '' }];" +
      "window.__answers.getReviewLines = [{ id: 't1', date: '2001-02-01', payee: 'ACME GROCER 12', account: 'checking', amount: -20 }, " +
      "{ id: 't2', date: '2001-02-15', payee: 'ACME GROCER 12', account: 'checking', amount: -40 }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  const split = async (choices) => {
    await page.click(".md-row:has-text('ACME GROCER')");
    await page.click(".md-detail button:has-text('Split into its Transactions')");
    await page.waitForSelector("table.split-lines");
    const picks = await page.$$("table.split-lines select");
    for (let i = 0; i < choices.length; i++) if (choices[i]) await picks[i].selectOption(choices[i]);
    await page.click(".md-detail button:text-is('Keep')");
  };
  await split(["food", ""]); // one line left on (choose): the question stays for it
  assert.equal(await page.$$eval(".md-row:has-text('ACME GROCER')", (r) => r.length), 1);
  await split(["food", "kids"]);
  assert.equal(await page.$$eval(".md-row:has-text('ACME GROCER')", (r) => r.length), 0);
  assert.deepEqual(await staged(page), ["ACME GROCER 12 2001-02-01: Food", "ACME GROCER 12 2001-02-15: Kids"]);
  await page.evaluate(() =>
    Array.from(document.querySelectorAll("#pending-list li")) // undo one: the question is back
      .filter((li) => li.textContent.includes("2001-02-15"))[0]
      .querySelector("button")
      .click(),
  );
  assert.equal(await page.$$eval(".md-row:has-text('ACME GROCER')", (r) => r.length), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

// five made-up questions: two merchants, then three single lines that read the same but for their numbers
const QUESTIONS =
  "window.__location = { parameter: { view: 'edit', tab: 'review' } };" +
  "window.__answers.getEditor.line_items = [{ line_item: 'food', group: 'living', priority: 'high' }, " +
  "{ line_item: 'household', group: 'living', priority: '' }, { line_item: 'kids', group: 'family', priority: '' }];" +
  "window.__answers.getEditor.review = [" +
  "{ key: 'ACME GROCER', kind: 'payee', lines: '3', total: '-60', first: '2001-02-01', last: '2001-02-15', accounts: 'checking', " +
  "example: 'ACME GROCER 12', guess: 'food', guessed_by: 'model', confidence: '0.9', note: '' }," +
  "{ key: 'BLUE PUMP FUEL', kind: 'payee', lines: '1', total: '-40', first: '2001-02-03', last: '2001-02-03', accounts: 'card', " +
  "example: 'BLUE PUMP FUEL 7', guess: '', guessed_by: '', confidence: '', note: '' }," +
  "{ key: 't1', kind: 'line', lines: '1', total: '-20', first: '2001-02-05', last: '2001-02-05', accounts: 'checking', " +
  "example: 'PAY APP PAYMENT ***111', guess: 'kids', guessed_by: 'pay app, not in its emails or downloads', confidence: '0.6', note: '' }," +
  "{ key: 't2', kind: 'line', lines: '1', total: '-30', first: '2001-02-08', last: '2001-02-08', accounts: 'checking', " +
  "example: 'PAY APP PAYMENT ***222', guess: 'kids', guessed_by: 'pay app, not in its emails or downloads', confidence: '0.6', note: '' }," +
  "{ key: 't3', kind: 'line', lines: '1', total: '-50', first: '2001-02-09', last: '2001-02-09', accounts: 'checking', " +
  "example: 'PAY APP PAYMENT ***333', guess: 'food', guessed_by: 'pay app, not in its emails or downloads', confidence: '0.3', note: '' }];";
const heading = (page) => page.textContent(".md-detail .md-heading");

test("review: a merchant's answer can be for its Transactions now only, leaving the merchant to be asked again", async () => {
  const page = await open(
    QUESTIONS +
      "window.__answers.getReviewLines = [{ id: 't7', date: '2001-02-01', payee: 'ACME GROCER 12', account: 'checking', amount: -20 }," +
      " { id: 't8', date: '2001-02-10', payee: 'ACME GROCER 13', account: 'checking', amount: -10 }," +
      " { id: 't9', date: '2001-02-15', payee: 'ACME GROCER 14', account: 'checking', amount: -30 }," +
      " { id: 't1', date: '2001-02-05', payee: 'PAY APP PAYMENT ***111', account: 'checking', amount: -20 }];", // t1 is its own question
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  await page.click(".md-row:has-text('ACME GROCER')");
  assert.match(
    await page.textContent(".md-detail .review-scope"),
    /This answer is for Every ACME GROCER Transaction, now and later Only these 3 Transactions; the next one from it is asked about again/,
  );
  await page.check(".md-detail .review-scope input[value='lines']");
  assert.equal(await page.isDisabled(".md-detail input.wide"), true); // its spelling matters only to the merchant
  await page.selectOption(".md-detail select", "household");
  await page.click(".md-detail button:text-is('Keep')");
  await page.waitForFunction(() => document.querySelector(".md-detail .md-heading")?.textContent === "BLUE PUMP FUEL");
  // each line its own correction, and no answer for the merchant
  assert.deepEqual((await staged(page)).sort(), [
    "ACME GROCER 12 2001-02-01: Household",
    "ACME GROCER 13 2001-02-10: Household",
    "ACME GROCER 14 2001-02-15: Household",
  ]);
  assert.equal(await page.locator(".md-row:has-text('ACME GROCER')").count(), 0); // answered, so out of the list
  assert.match(await page.textContent(".md-head .review-kept"), /^Kept: the 3 ACME GROCER Transactions only: Household\. Undo$/);
  // Answer later leaves a question in the list
  assert.equal(await page.locator(".md-detail button:has-text('Answer later')").count(), 1);
  await page.click(".md-head .review-kept button:has-text('Undo')");
  assert.deepEqual(await staged(page), []);
  assert.equal(await page.locator(".md-row:has-text('ACME GROCER')").count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("review: a merchant can be asked about Transaction by Transaction from now on, its Transactions now answered", async () => {
  const page = await open(
    QUESTIONS +
      "window.__answers.getReviewLines = [{ id: 't7', date: '2001-02-01', payee: 'ACME GROCER 12', account: 'checking', amount: -20 }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  await page.click(".md-row:has-text('ACME GROCER')");
  await page.check(".md-detail .review-scope input[value='ask']");
  await page.click(".md-detail button:text-is('Keep')");
  await page.waitForFunction(() => document.querySelector(".md-detail .md-heading")?.textContent === "BLUE PUMP FUEL");
  const today = await page.evaluate(() => today());
  assert.deepEqual(await staged(page), [
    "ACME GROCER 12 2001-02-01: Food",
    "payee rule \\bACME\\W*GROCER\\b: asks about each Transaction, guessing Food",
  ]);
  const rule = await page.evaluate(() =>
    JSON.parse(JSON.stringify(Object.values(staged).find((p) => p.edit.kind === "payee_rule").edit)),
  );
  assert.deepEqual(rule, {
    kind: "payee_rule",
    pattern: "\\bACME\\W*GROCER\\b",
    line_item: "food",
    effective: today,
    precedence: "",
    ask: "TRUE",
    was: null,
  });
  // the pattern finds the merchant however the bank spells what stands between its words
  assert.equal(await page.evaluate(() => new RegExp(reviewKeyPattern("AV KL RF"), "i").test("PAYPAL *AV-KL-RF-GL 402")), true);
  assert.equal(await page.evaluate(() => new RegExp(reviewKeyPattern("ACME GROCER"), "i").test("ACMEGROCERIES")), false);
  assert.match(
    await page.textContent(".md-head .review-kept"),
    /^Kept: the ACME GROCER Transaction: Food, and each of its Transactions asked about from now on\. Undo$/,
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("review: keeping an answer far down the list leaves the list where it was, the next question in view", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'review' } };" +
      "window.__answers.getEditor.review = Array.from({ length: 40 }, function (_, i) {" +
      "  return { key: 'ACME GROCER ' + i, kind: 'payee', lines: '1', total: '-20', first: '2001-02-01', last: '2001-02-01'," +
      "    accounts: 'checking', example: 'ACME GROCER ' + i, guess: 'food', guessed_by: 'model', confidence: '0.9', note: '' }; });",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-items");
  await page.$eval(".md-items", (l) => (l.scrollTop = l.scrollHeight / 2));
  const before = await page.$eval(".md-items", (l) => l.scrollTop);
  assert.ok(before > 0);
  await page.click(".md-row:has(.md-title:text-is('ACME GROCER 21'))");
  await page.click(".md-detail button:has-text('Keep')");
  assert.equal(await heading(page), "ACME GROCER 22"); // moved on
  const inView = await page.$eval(".md-items", (l) => {
    const row = [...l.querySelectorAll(".md-row")].find((r) => r.getAttribute("aria-current") === "true");
    const a = l.getBoundingClientRect(),
      b = row.getBoundingClientRect();
    return [l.scrollTop, b.top >= a.top && b.bottom <= a.bottom];
  });
  assert.ok(Math.abs(inView[0] - before) < 200, "the list stayed near where it was: " + inView[0] + " against " + before);
  assert.equal(inView[1], true);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("review: Enter keeps the answer and opens the next question, and the answer just kept can be undone there", async () => {
  const page = await open(QUESTIONS);
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  assert.equal(await page.textContent(".md-count"), "5 questions");
  assert.deepEqual(await page.$$eval(".md-section", (s) => s.map((x) => x.textContent)), ["Merchants", "Single Transactions"]);
  await page.click(".md-row:has-text('ACME GROCER')");
  // the box to type in stands over the answer a moment after the question is drawn: Enter goes to it
  await page.waitForSelector(".md-detail .pick-input");
  await page.focus(".md-detail .pick-input");
  await page.keyboard.press("Enter"); // the guess is already chosen
  assert.deepEqual(await staged(page), ["every ACME GROCER Transaction: Food"]);
  assert.equal(await heading(page), "BLUE PUMP FUEL"); // moved on
  // with the cursor on its answer (put there once the question is drawn)
  await page.waitForFunction(
    () => document.activeElement && document.activeElement.classList.contains("pick-input"), // the box to type in
    null,
    { timeout: 2000 },
  );
  assert.equal(await page.textContent(".md-count"), "5 questions, 1 answered");
  assert.match(await page.textContent(".review-kept"), /^Kept: every ACME GROCER Transaction: Food\. Undo$/);
  // beside the count, not in the question now open; on a phone, where the list is hidden, at the question's top
  assert.equal(await page.isVisible(".md-head .review-kept"), true);
  assert.equal(await page.isVisible(".md-detail .review-kept"), false);
  await page.setViewportSize({ width: 400, height: 800 });
  assert.equal(await page.isVisible(".md-head .review-kept"), false);
  assert.match(
    await page.textContent(".md-detail .review-kept"),
    /^Previous question kept: every ACME GROCER Transaction: Food\. Undo$/,
  );
  assert.equal(await page.isVisible(".md-detail .review-kept"), true);
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.keyboard.press("Enter"); // no guess here, and none chosen
  assert.match(await page.textContent(".md-detail .error"), /Give the merchant and a Line Item/);
  assert.equal(await heading(page), "BLUE PUMP FUEL");
  await page.keyboard.press("Shift+Enter"); // skip it
  assert.equal(await heading(page), "PAY APP PAYMENT ***111");
  assert.deepEqual(await staged(page), ["every ACME GROCER Transaction: Food"]);

  await page.click(".review-kept button:has-text('Undo')"); // the answer before the skip, taken back
  assert.deepEqual(await staged(page), []);
  assert.equal(await heading(page), "ACME GROCER");
  assert.equal(await page.locator(".review-kept").count(), 0);
  assert.equal(await page.inputValue(".md-detail select"), "food"); // its guess again, ready to keep
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("review: a Line Item is found by typing part of its name, and a Transaction's answer can carry a note", async () => {
  const page = await open(QUESTIONS);
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  await page.click(".md-row:has-text('***111')");
  await page.waitForSelector(".md-detail .pick-input");
  await page.fill(".md-detail .pick-input", "ki"); // any part of a name, not only its first letters
  assert.deepEqual(await page.$$eval(".pick-menu .opt", (o) => o.map((x) => x.textContent)), ["Kids"]);
  await page.keyboard.press("Enter"); // chooses it
  assert.equal(await page.inputValue(".md-detail select"), "kids");
  await page.fill(".md-detail label:has-text('Note') input", "school trip");
  await page.keyboard.press("Enter"); // keeps the answer, the note with it
  const kept = await staged(page);
  assert.equal(kept.length, 2);
  assert.match(kept[1], /: note school trip$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("review: a single Transaction is answered without the server, and Transactions that read the same take its answer when ticked", async () => {
  const page = await open(QUESTIONS + "window.__answers.getTransaction = null;");
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  await page.click(".md-row:has-text('***111')");
  await page.waitForSelector("fieldset.review-alike");
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "getTransaction").length), 0);
  const facts = await page.textContent(".md-detail dl.facts");
  assert.match(facts, /Date2001-02-05/);
  assert.match(facts, /Guesskids \(60% sure\)/);
  assert.match(facts, /Asked by itselfpay app, not in its emails or downloads/);
  assert.equal(await page.textContent("fieldset.review-alike legend"), "2 more Transactions read the same");
  const ticked = () => page.$$eval(".review-alike-list input", (boxes) => boxes.map((b) => b.checked));
  assert.deepEqual(await ticked(), [false, false]); // none until asked for: an answer is never spread unseen
  assert.equal(await page.textContent(".md-detail button[type=submit]"), "Keep");
  await page.click("fieldset.review-alike button:has-text('The 1 guessed kids')");
  assert.deepEqual(await ticked(), [true, false]);
  assert.equal(await page.textContent(".md-detail button[type=submit]"), "Keep for 2 Transactions");
  await page.click(".md-detail button[type=submit]");
  assert.deepEqual(await staged(page), ["PAY APP PAYMENT ***111 2001-02-05: Kids", "PAY APP PAYMENT ***222 2001-02-08: Kids"]);
  assert.equal(await heading(page), "PAY APP PAYMENT ***333"); // the one left of the three
  assert.equal(await page.locator("fieldset.review-alike").count(), 0); // nothing left that reads the same
  assert.match(await page.textContent(".review-kept"), /Kept: 2 Transactions reading PAY APP PAYMENT \*\*\*111: Kids/);
  await page.click(".review-kept button:has-text('Undo')"); // both at once
  assert.deepEqual(await staged(page), []);

  await page.click(".md-row:has-text('***333')");
  await page.click(".md-detail button:has-text('Open the whole Transaction')"); // its split, note and flags, on request
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "getTransaction" && c.args[0] === "t3"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("review: a long queue is found by its fields as chips, and grouped by the guess", async () => {
  // ten made-up questions: six single lines guessed kids, four merchants guessed food
  const rows = [];
  for (let i = 0; i < 6; i++)
    rows.push(
      `{ key: 't${i}', kind: 'line', lines: '1', total: '-${10 + i}', first: '2001-02-0${i + 1}', last: '', accounts: 'checking', ` +
        `example: 'PAY APP PAYMENT ${i}', guess: 'kids', guessed_by: 'pay app', confidence: '0.6', note: '' }`,
    );
  for (const m of ["ACME GROCER", "BLUE PUMP FUEL", "PAGE TURNER BOOKS", "WILLOW ST"])
    rows.push(
      `{ key: '${m}', kind: 'payee', lines: '2', total: '-40', first: '2001-02-01', last: '2001-02-09', accounts: 'card', ` +
        `example: '${m} 1', guess: 'food', guessed_by: 'model', confidence: '0.9', note: '' }`,
    );
  const page = await open(QUESTIONS + `window.__answers.getEditor.review = [${rows.join(",")}];`);
  await page.waitForSelector("#edit:not([hidden]) .md-list .search-bar");
  assert.equal(await page.textContent(".md-count"), "10 questions");
  const shown = () => page.$$eval(".md-items li:not([hidden]) .md-title", (t) => t.map((x) => x.textContent));
  // a field and its value typed together; the guess offered as the pages name it
  await page.fill(".md-head input.search-input", "guess: kids");
  assert.match(await page.textContent("#list-menu"), /Guess holds kids/);
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.$$eval(".md-head .search-chips .fchip", (c) => c.map((x) => x.textContent)), ["Guesskids"]);
  assert.equal(await page.textContent(".md-count"), "6 of 10 questions");
  assert.equal((await shown()).length, 6);
  // an amount: at least 14 dollars, in or out
  await page.fill(".md-head input.search-input", "amount: >14");
  await page.keyboard.press("Enter");
  assert.deepEqual(await shown(), ["PAY APP PAYMENT 4", "PAY APP PAYMENT 5"]);
  // Backspace in the empty box drops the last chip, then the next
  await page.keyboard.press("Backspace");
  assert.equal(await page.textContent(".md-count"), "6 of 10 questions");
  await page.keyboard.press("Backspace");
  assert.equal(await page.textContent(".md-count"), "10 questions");
  // grouped by the guess: a section per Line Item, the biggest first, with its count and sum
  await page.fill(".md-head input.search-input", "guess");
  await page.keyboard.press("ArrowDown"); // past "any text holds guess" to the field
  await page.keyboard.press("Shift+Enter");
  assert.deepEqual(await page.$$eval(".md-items .md-section:not([hidden])", (s) => s.map((x) => x.textContent)), [
    "Kids: 6 questions, -$75.00", // leak-guard: allow (made up)
    "Food: 4 questions, -$160.00", // leak-guard: allow (made up)
  ]);
  // an answer redraws the list; what the bar holds stays
  await page.click(".md-row:has-text('ACME GROCER')");
  await page.click(".md-detail button:text-is('Keep')");
  assert.equal(await page.locator(".md-head .fchip.group").count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("review: after the last answer it says so, and on a phone the next question stays open", async () => {
  const page = await open(QUESTIONS);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  await page.click(".md-row:has-text('ACME GROCER')");
  await page.click(".md-detail button[type=submit]");
  assert.equal(await heading(page), "BLUE PUMP FUEL");
  assert.equal(await page.isVisible(".md-detail"), true); // not back at the list
  assert.equal(await page.isVisible(".md-list"), false);
  await page.selectOption(".md-detail select", "household");
  await page.click(".md-detail button[type=submit]");
  for (const _ of [1, 2, 3]) await page.click(".md-detail button[type=submit]"); // the three lines, each its guess
  assert.equal(await heading(page), "Every question has an answer");
  assert.equal((await staged(page)).length, 5);
  assert.equal(await page.locator(".md-detail button:has-text('Answer later')").count(), 0);
  await page.click(".md-detail button:has-text('Back to the list')");
  assert.equal(await page.textContent(".md-count"), "5 questions, 5 answered");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("recurring: a charge that comes back is offered to track, and one that stopped merges into the one that replaced it", async () => {
  const row = (key, status, last) => ({
    key,
    marked: "",
    status,
    cadence: "monthly",
    charges: "4",
    last,
    latest: "30",
    yearly: "360",
    line_item: "petrol",
    example: key,
    note: "",
    includes: "",
    merged: "",
  });
  const page = await open(
    "window.__location = { parameter: { view: 'budget', tab: 'recurring' } };" +
      "window.__answers.getEditor.subscriptions = " +
      JSON.stringify([row("BLUE PUMP FUEL", "stopped", "2001-01-03"), row("WILLOW ST", "active", "2001-06-03")]) +
      ";",
  );
  await page.waitForSelector("#budget:not([hidden]) table.rec-table");
  // what needs an answer leads, open; what stopped is folded at the foot
  assert.deepEqual(await page.$$eval("table.rec-table tr.group", (rs) => rs.map((r) => r.cells[0].textContent)), [
    "Not tracked yet",
    "Seem to have stopped",
  ]);
  assert.match(await page.textContent("tr.charge[data-key='WILLOW ST']"), /WILLOW STmonthly.*\$30\.00\$30\.00Track it/); // leak-guard: allow (made up)
  assert.equal(await page.locator("tr.charge[data-key='BLUE PUMP FUEL']").count(), 0);
  await page.click("tr.group:has-text('Seem to have stopped')");
  assert.match(await page.textContent("tr.charge[data-key='BLUE PUMP FUEL']"), /Jan 3, 2001.*Stopped/);
  await page.click("tr.charge[data-key='WILLOW ST'] button:has-text('Track it')");
  assert.equal(await page.locator(".drawer").count(), 0); // the answer doesn't open the drawer
  await page.click("tr.charge[data-key='BLUE PUMP FUEL']");
  await page.selectOption(".drawer label:has-text('Merge into') select", "WILLOW ST");
  await page.click(".drawer button:has-text('Merge')");
  assert.deepEqual(await staged(page), ["WILLOW ST: track as recurring", "BLUE PUMP FUEL: part of WILLOW ST"]);
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [
    { kind: "subscription", key: "WILLOW ST", subscription: "yes" },
    { kind: "recurring_merge", key: "BLUE PUMP FUEL", same_as: "WILLOW ST" },
  ]);
  // saved, the page says so until a run applies it, instead of going back to how it was
  const willow = "tr.charge[data-key='WILLOW ST']";
  await page.waitForSelector(willow + ":has-text('Saved, applies at the next run')");
  assert.match(await page.textContent(willow), /Saved, applies at the next run: WILLOW ST: track as recurring/);
  assert.equal(await page.locator(willow + " button:has-text('Undo')").count(), 0); // saved is not undone here
  assert.equal(await page.locator(willow + " button:has-text('Track it')").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a change saved earlier and not yet applied reads as saved when the page opens, until a discard", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', tab: 'recurring' } };" +
      "window.__answers.getEditor.subscriptions = [{ key: 'WILLOW ST', marked: '', status: 'active', cadence: 'monthly', " +
      "charges: '4', last: '2001-06-03', latest: '30', yearly: '360', line_item: 'petrol', example: 'WILLOW ST', note: '', " +
      "includes: '', merged: '' }];" +
      "window.__answers.getWaitingEdits = [{ id: 'f9', savedAt: '2001-06-04T00:00:00Z', " +
      "edits: [{ kind: 'subscription', key: 'WILLOW ST', subscription: 'yes' }], texts: ['WILLOW ST: track as recurring'] }];",
  );
  await page.waitForSelector("tr.charge:has-text('Saved, applies at the next run: WILLOW ST: track as recurring')");
  assert.deepEqual(await staged(page), []); // nothing waits to be saved: it is saved
  // the header counts it on every page, and its menu says what it will do and leads to the full list
  assert.equal(await page.textContent("#waiting-count summary"), "1 change waits for a run");
  await page.click("#waiting-count summary");
  assert.deepEqual(await page.$$eval("#waiting-count li", (lis) => lis.map((li) => li.textContent)), [
    "WILLOW ST: track as recurring",
  ]);
  await page.click("#waiting-count button:has-text('See saved changes')");
  assert.equal(await page.getAttribute("#view-status", "aria-pressed"), "true");
  assert.equal(await page.isVisible("#waiting-count .menu-panel"), false);
  await page.evaluate(() => {
    forgetSaved("f9");
    setView("budget");
  });
  await page.waitForSelector("tr.charge button:has-text('Track it')");
  assert.equal(await page.locator("#waiting-count summary").count(), 0); // discarded: no count
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the budget compares any period with another, and a budget's target can come from its recurring charges", async () => {
  // made-up spending: today, and the same day a year earlier; food budgeted at 60 this month
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var t = (function (d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })(new Date()), y = (Number(t.slice(0, 4)) - 1) + t.slice(4);" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { food: 'living', media: 'fun' }, recurring: []," +
      "    targets: [{ month: t.slice(0, 7), line_item: 'food', priority: 'high', target: 60 }]," +
      "    days: [[t, 'food', 12], [y, 'food', 8], [t, 'media', 5]] } };" +
      "  window.__answers.getEditor.budgetLines = [{ line: 'food', effective: '2001-01-01', line_item: 'food', account: '', priority: 'high'," +
      "    rule: 'fixed', amount: '60', per: 'monthly', note: '', in_force: 'yes', in_words: '60.00 a month', this_month: '12'," +
      "    last_12_months: '0', scheduled: '', spends_from: 'food' }];" +
      "  window.__answers.getEditor.subscriptions = [{ key: 'PAGE TURNER BOOKS', marked: 'yes', status: 'active', cadence: 'monthly'," +
      "    charges: '9', last: t, latest: '10', yearly: '120', line_item: 'food', example: '', note: '', includes: '', merged: '' }];" +
      "})();",
    { now: midMonth() }, // the month is running on: on its last day the page sets whole months side by side
  );
  await page.waitForSelector("table.bv");
  const food = await page.$$eval("table.bv tr.line:has-text('food') td", (tds) => tds.map((td) => td.textContent));
  // food is living's one Line Item: its row alone, the Group's name a tag on it
  assert.deepEqual([food[0], food[1], food[2], food[3], food[4]], ["FoodLiving", "60 a month", "Fixed", "$60", "$12"]); // leak-guard: allow (made up)
  // the period's head, as the A2 design has it: what went out, and four cards
  assert.match(await page.textContent(".a2-headline"), /^\$17 went out$/); // leak-guard: allow (made up)
  assert.match(await page.textContent(".a2-head"), /against the same weeks of /); // the other period
  assert.match(await page.textContent(".a2-card:has-text('Planned')"), /\$60/); // leak-guard: allow (made up)
  await page.click("table.bv th button.sort:has-text('Spent')"); // sorts by spent, largest first; again reverses
  assert.equal(await page.getAttribute("table.bv th:nth-child(5)", "aria-sort"), "descending");
  await page.click("table.bv th button.sort:has-text('Spent')");
  assert.equal(await page.getAttribute("table.bv th:nth-child(5)", "aria-sort"), "ascending");
  assert.equal(await page.locator(".a2-card").count(), 4);
  // two levels and no more: living's one Line Item stands alone, and so does fun's, media, which has no budget
  // and is a row like any other with what it spent
  assert.equal(await page.$$eval("table.bv tr.group", (rows) => rows.length), 0);
  assert.match(await page.textContent("table.bv tr.unplanned-item"), /MediaFun\s*No budget.*\$5/); // leak-guard: allow (made up)
  await page.click(".bv-controls button:has-text('Year')");
  const year = String(new Date().getFullYear());
  assert.equal(await page.getAttribute(".bv-picker", "data-period"), year);
  assert.equal(await page.inputValue(".bv-compare select"), String(Number(year) - 1));
  await page.click(".bv-controls button:has-text('Quarter')");
  assert.match(await page.getAttribute(".bv-picker", "data-period"), /^\d{4}-Q[1-4]$/);
  await page.click("table.bv tr.line:has-text('food')");
  await page.waitForSelector(".drawer svg.history");
  await page.click(".drawer .line-change button:text-is('Change')"); // the form waits behind Change
  await page.selectOption(".drawer label:has-text('Target from') select", "recurring");
  await page.fill(".drawer label:has-text('Allowance') input", "20");
  // the tracked charges filed to its Line Item are what it counts: there is nothing to pick
  assert.match(await page.textContent(".drawer .recurring-sum"), /Tracked recurring charges in FoodPAGE TURNER BOOKS/);
  assert.equal(await page.locator(".drawer .charge-pick input").count(), 0);
  assert.match(await page.textContent(".drawer .recurring-sum"), /Monthly target\$30\.00/); // leak-guard: allow (made up)
  await page.click(".drawer button:text-is('Keep')");
  const kept = await staged(page);
  assert.equal(kept.length, 1); // the budget alone: a charge is tied to no budget
  assert.match(kept[0], /^budget of food: recurring 20 monthly from /);
  await page.keyboard.press("Escape");
  assert.equal(await page.$$eval(".drawer", (d) => d.length), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("budgets from before that share a Line Item are one row, and merge into one in its drawer", async () => {
  const bl = (line, amount) => ({
    line,
    effective: "2001-01-01",
    line_item: "kids",
    account: "",
    priority: "high",
    rule: "fixed",
    amount: String(amount),
    per: "annually",
    note: "",
    in_force: "yes",
    in_words: amount + ".00 a year",
    this_month: "",
    last_12_months: "0",
    scheduled: "",
    spends_from: "kids",
  });
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7);" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { kids: 'family' }, recurring: [], days: []," +
      "    targets: [{ month: m, line_item: 'kids', priority: 'high', target: 50 }]," +
      "    lineTargets: [{ month: m, line: 'camp alex', line_item: 'kids', target: 30 }, { month: m, line: 'camp sam', line_item: 'kids', target: 20 }] } };" +
      "  window.__answers.getEditor.budgetLines = " +
      JSON.stringify([bl("camp alex", 60), bl("camp sam", 40)]) +
      ";" +
      "  window.__answers.getEditor.subscriptions = [{ key: 'QUILL & INK', marked: 'yes', line: 'camp sam' }];" +
      "})();",
  );
  // one row for the Line Item, its budgets' targets together; nothing opens beneath it
  const row = "table.bv tr.line:has-text('Kids')";
  await page.waitForSelector(row);
  assert.equal(await page.locator(row + " button.chev").count(), 0);
  assert.equal(await page.locator("table.bv tr.subline").count(), 0);
  assert.match(await page.textContent(row), /Kids.*2 budgets.*\$50/); // leak-guard: allow (made up)
  await page.click(row);
  await page.waitForSelector(".drawer h2:has-text('Kids')");
  // the drawer says why there are two and what to do, and shows each under the name it had
  assert.match(await page.textContent(".drawer"), /More than one budget.*holds 2 budgets from before a Line Item had one/);
  assert.deepEqual(await page.$$eval(".drawer h3", (hs) => hs.map((h) => h.textContent).filter((t) => /^Budget: /.test(t))), [
    "Budget: camp alex",
    "Budget: camp sam",
  ]);
  assert.equal(await page.locator(".drawer button:text-is('Rename')").count(), 0); // a budget has no name to change
  await page.click(".drawer .line-change >> nth=1 >> button:text-is('Merge into…')");
  // the two budget the same way, so the merged budget carries both
  assert.equal(await page.inputValue(".drawer label:has-text('Amount') input"), "100");
  await page.fill(".drawer label:has-text('From') input", "2001-01-01"); // the two were one all along
  await page.fill(".drawer label:has-text('Amount') input", "60");
  await page.click(".drawer button:text-is('Merge')");
  assert.deepEqual(await staged(page), [
    "budget camp alex: camp sam merged in, 60 annually from 2001-01-01",
    "budget camp sam: merged into camp alex from 2001-01-01",
    "QUILL & INK: pays budget camp alex", // a charge a ledger from before tied to it follows it
  ]);
  // a bill can be budgeted at the average of its last bills: the amount is then how many
  await page.click(".drawer .line-change button:text-is('Change')");
  await page.selectOption(".drawer label:has-text('Target from') select", "billed_average");
  assert.equal(await page.locator(".drawer label:has-text('Bills averaged') input").count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a Line Item is one row whatever it holds, its budgets from before are changed in its drawer, and it takes no second", async () => {
  const bl = (line, amount) => ({
    line,
    effective: "2001-01-01",
    line_item: "kids",
    account: "",
    priority: "high",
    rule: "fixed",
    amount: String(amount),
    per: "annually",
    note: "",
    in_force: "yes",
    in_words: amount + ".00 a year",
    this_month: "",
    last_12_months: "0",
    scheduled: "",
    spends_from: "kids",
  });
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7);" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { kids: 'family', gifts: 'family' }, recurring: [], days: []," +
      "    targets: [{ month: m, line_item: 'kids', priority: 'high', target: 50 }, { month: m, line_item: 'gifts', priority: 'low', target: 10 }]," +
      "    lineTargets: [{ month: m, line: 'camp alex', line_item: 'kids', target: 30 }, { month: m, line: 'camp sam', line_item: 'kids', target: 20 }] } };" +
      "  window.__answers.getEditor.budgetLines = " +
      JSON.stringify([bl("camp alex", 360), bl("camp sam", 240)]) +
      ";" +
      "})();",
  );
  const kids = "table.bv tr.line:has-text('Kids')";
  await page.waitForSelector(kids);
  // two levels and no more: the Group and its Line Items, each row with its budget beside what it spent
  assert.equal(await page.locator(kids + " button.chev").count(), 0);
  assert.equal(await page.locator("table.bv tr.subline, table.bv tr.rec").count(), 0);
  const row = await page.$$eval(kids + " td", (tds) => tds.map((td) => td.textContent));
  assert.deepEqual([row[0], row[1], row[2], row[3]], ["Kids", "2 budgets", "Fixed", "$50"]); // leak-guard: allow (made up)
  const group = await page.$$eval("table.bv tr.group td", (tds) => tds.map((td) => td.textContent));
  assert.deepEqual([group[0], group[1], group[3]], ["Family", "2 Line Items", "$60"]); // leak-guard: allow (made up)
  await page.click(kids);
  await page.waitForSelector(".drawer h2:has-text('Kids')");
  assert.equal(await page.locator(".drawer .line-change").count(), 2); // each budget from before, to change or merge
  assert.equal(await page.locator(".drawer form.edit").count(), 0); // its form behind Change
  await page.click(".drawer .line-change >> nth=1 >> button:text-is('Change')");
  assert.equal(await page.locator(".drawer label:has-text('Budget') input").count(), 0); // a budget has no name to give
  await page.fill(".drawer label:has-text('Amount') input", "300");
  await page.click(".drawer button:text-is('Keep')");
  assert.match((await staged(page))[0], /^budget of kids: fixed 300 annually from /);
  await page.waitForSelector(kids + " .tag.warn"); // the Line Item says it changed
  assert.equal(await page.locator(".drawer form.edit").count(), 1); // kept: still open, for another change
  await page.click(".drawer .line-change button:has-text('Cancel')");
  assert.equal(await page.locator(".drawer form.edit").count(), 0);
  await page.keyboard.press("Escape");
  // a Line Item has one budget: a new one for a Line Item that has one is refused where it is asked for
  await page.click("#budget-body button:text-is('New budget')");
  await page.selectOption(".drawer label:has-text('Line Item') select", "kids");
  await page.fill(".drawer label:has-text('Amount') input", "10");
  await page.click(".drawer button:text-is('Add budget')");
  assert.match(await page.textContent(".drawer .error"), /Kids already has a budget: a Line Item has one, so change that one\./);
  // and one for a Line Item with none is kept under the Line Item's own name
  await page.selectOption(".drawer label:has-text('Line Item') select", "food");
  await page.click(".drawer button:text-is('Add budget')");
  assert.match((await staged(page)).pop(), /^budget of food: fixed 10 monthly from /);
  const sent = await page.evaluate(() => Object.values(window.staged).map((x) => x.edit));
  assert.deepEqual(sent.pop().line, "food"); // kept under its Line Item's name
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Groups open and shut, a loan's parts are Line Items of their Group, and no click moves the page", async () => {
  const cats = ["interest", "principal", "misc", "household"];
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01', groups = { food: 'living' }, targets = [];" +
      JSON.stringify(cats) +
      ".forEach(function (c) { groups[c] = 'home'; targets.push({ month: m, line_item: c, priority: 'high', target: 20 }); });" +
      "  for (var i = 0; i < 40; i++) { groups['c' + i] = 'g' + (i >> 1); targets.push({ month: m, line_item: 'c' + i, priority: 'low', target: 10 }); }" +
      "  var loans = { interest: 'acme_loan', principal: 'acme_loan', misc: 'acme_loan' };" + // compute says which are a loan's
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: groups, loans: loans, recurring: [], days: [[d, 'interest', 15]], targets: targets } };" +
      "})();",
  );
  // a loan's parts are Line Items of their Group like any others: the Group is what adds them up
  const home = "table.bv tr.group:has-text('Home')";
  await page.waitForSelector(home);
  assert.equal(await page.locator("table.bv tr.loan, table.bv tr.part").count(), 0);
  const group = await page.$$eval(home + " td", (tds) => tds.map((td) => td.textContent));
  assert.deepEqual([group[0], group[1], group[3], group[4]], ["Home", "4 Line Items", "$80", "$15"]); // leak-guard: allow (made up)
  for (const name of ["Interest", "Principal", "Misc", "Household"])
    assert.equal(await page.locator("table.bv tr.line td:first-child:text-is('" + name + "')").count(), 1);
  await page.click(home);
  assert.equal(await page.locator("table.bv tr.line td:first-child:text-is('Interest')").count(), 0); // shut: none of its rows
  assert.equal(await page.$eval(home, (r) => r.getAttribute("aria-expanded")), "false");
  await page.click(home);
  await page.waitForSelector("table.bv tr.line td:first-child:text-is('Interest')"); // open again, as it was
  assert.equal(await page.locator(".drawer").count(), 0);
  const last = "table.bv tr.group:has-text('g19')";
  await page.$eval(last, (r) => r.scrollIntoView({ block: "center" })); // clear of the sticky bar, so the click needs no scroll
  const before = await page.evaluate(() => window.scrollY);
  assert.ok(before > 0);
  await page.click(last);
  assert.equal(await page.evaluate(() => window.scrollY), before);
  assert.equal(
    await page.evaluate(() => document.activeElement && document.activeElement.textContent),
    await page.textContent(last),
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the budget table's three views: by Group, by kind and a card per Group, each opening the same drawer", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { food: 'living', hobby: 'living', media: 'fun' }, recurring: []," +
      "    days: [[d, 'food', 40], [d, 'hobby', 5], [d, 'media', 9]], funds: [{ month: m, line: 'hobby', line_item: 'hobby', balance: -15 }]," +
      "    targets: [{ month: m, line_item: 'food', priority: 'high', target: 60 }, { month: m, line_item: 'hobby', priority: 'low', target: 20 }] } };" +
      "  var bl = function (line, line_item, rule, amount) { return { line: line, effective: '2001-01-01', line_item: line_item, account: '', priority: 'high'," +
      "    rule: rule, amount: amount, per: 'monthly', note: '', in_force: 'yes', in_words: 'x', this_month: '', last_12_months: '0', scheduled: '', spends_from: line_item }; };" +
      "  window.__answers.getEditor.budgetLines = [bl('groceries', 'food', 'trailing', '60'), bl('hobby', 'hobby', 'sinking_fund', '20')];" +
      "})();",
  );
  await page.waitForSelector("table.bv");
  assert.equal(await page.getAttribute(".layout-switch button:has-text('By Group')", "aria-pressed"), "true");
  await page.click(".layout-switch button:has-text('By kind')");
  await page.waitForSelector(".kind-view");
  const panels = await page.$$eval(".kind-view .item-panel h3", (hs) => hs.map((h) => h.textContent));
  assert.deepEqual(panels, ["Floating", "Annual", "Unplanned"]);
  assert.match(await page.textContent(".kind-panel-annual"), /Overdrawn \$15/); // leak-guard: allow (made up)
  assert.match(await page.textContent(".kind-panel-floating"), /Groceries\s*Living, from the last 4 months/);
  assert.match(await page.textContent(".a2-cards"), /Floating\$40 of \$60/); // leak-guard: allow (made up)
  await page.click(".layout-switch button:has-text('Cards')");
  await page.waitForSelector(".group-cards");
  const cards = await page.$$eval(".group-card h3", (hs) => hs.map((h) => h.textContent));
  assert.deepEqual(cards, ["Living", "Fun"]);
  assert.equal(await page.getAttribute(".group-card .item-row:has-text('Hobby') .kind-mark", "title"), "Annual");
  assert.match(await page.textContent(".group-card .item-row:has-text('Hobby')"), /Overdrawn \$15/); // leak-guard: allow (made up)
  await page.click(".group-card .item-row:has-text('Groceries')");
  await page.waitForSelector(".drawer h2:has-text('food')");
  await page.keyboard.press("Escape");
  await page.click(".layout-switch button:has-text('By Group')");
  assert.match(await page.textContent("table.bv tr.line:has-text('Hobby') td.status"), /Overdrawn \$15/); // leak-guard: allow (made up)
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a Line Item's Transactions over a year are by date, as its chart reads, and the fixes stay in their cell", async () => {
  const page = await open(
    "(function () { var y = new Date().toISOString().slice(0, 4);" +
      "  window.__location = { parameter: { view: 'budget', period: y } };" +
      "  var t = function (id, date, amount, payee) { return { id: id, date: y + date, account: 'card', payee: payee," +
      "    line_item: 'food', amount: amount, split: '', items: [], key: payee, note: '', one_off: false }; };" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { food: 'living' }, recurring: []," +
      "    days: [[y + '-01-05', 'food', 90]], targets: [{ month: y + '-01', line_item: 'food', priority: 'high', target: 60 }] } };" +
      "  window.__answers.getTransactions = [t('a', '-01-20', -90, 'ACME GROCER'), t('b', '-01-03', -40, 'WILLOW ST')," +
      "    t('c', '-01-11', -20, 'QUILL & INK ' + 'LONGWORDWITHOUTANYBREAKSATALL'.repeat(3))];" +
      "})();",
  );
  await page.waitForSelector("table.bv tr.line");
  await page.click("table.bv tr.line:has-text('food')");
  await page.click(".drawer button:has-text('Show its Transactions')");
  await page.waitForSelector(".drawer table.line-list");
  const ids = () => page.$$eval(".drawer table.line-list tr[data-txn]", (rs) => rs.map((r) => r.dataset.txn));
  assert.deepEqual(await ids(), ["b", "c", "a"]); // the year: by date
  // a long payee wraps in its own cell, and the fixes keep theirs: neither runs over the other
  const overlap = await page.$$eval(".drawer table.line-list tr[data-txn]", (rs) =>
    rs.some((r) => {
      const about = r.querySelector("td.about"),
        acts = r.querySelector("td.acts").getBoundingClientRect();
      const buttons = [...r.querySelectorAll("td.acts button")].map((b) => b.getBoundingClientRect());
      return about.scrollWidth > about.clientWidth || buttons.some((b) => b.left < acts.left || b.top !== buttons[0].top);
    }),
  );
  assert.equal(overlap, false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the comparison is one button saying what it is, opening its choices, and closing like a menu", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { food: 'living' }, recurring: []," +
      "    days: [[d, 'food', 40]], targets: [{ month: m, line_item: 'food', priority: 'high', target: 60 }] } };" +
      "})();",
    { now: midMonth() }, // a month that is running on, whatever day the test is run
  );
  await page.waitForSelector(".bv-compare-menu summary");
  const said = () => page.textContent(".bv-compare-menu summary");
  const shown = () => page.isVisible(".bv-compare-menu .menu-panel");
  // this month runs on, so it is set beside the same weeks a year earlier, and says so
  assert.match(await said(), /^Compared with \w+ \d{4}, same weeks$/);
  assert.equal(await shown(), false); // out of the way until wanted
  await page.click(".bv-compare-menu summary");
  assert.equal(await shown(), true);
  await page.uncheck(".bv-compare-menu .check input");
  assert.match(await said(), /^Compared with \w+ \d{4}$/); // the page draws again, the menu stays open beside the choice
  assert.equal(await shown(), true);
  const before = await page.inputValue(".bv-compare select");
  const other = await page.$$eval(".bv-compare select option", (os) => os.map((o) => o.value));
  const pick = other.find((p) => p !== before);
  await page.selectOption(".bv-compare select", pick);
  assert.equal(await shown(), false); // chosen: it closes
  assert.equal(await page.inputValue(".bv-compare select"), pick);
  await page.click(".bv-compare-menu summary");
  await page.keyboard.press("Escape");
  assert.equal(await shown(), false);
  await page.click(".bv-compare-menu summary");
  await page.click(".a2-headline"); // anywhere else
  assert.equal(await shown(), false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone the page leads with the answer: cards, the period's judgment under the headline", async () => {
  const page = await browser.newPage({ viewport: { width: 412, height: 860 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("https://www.gstatic.com/charts/loader.js", (r) =>
    r.fulfill({
      contentType: "text/javascript",
      body:
        FAKE +
        "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
        "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
        "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { kids: 'family', family: 'family' }, recurring: []," +
        "    days: [[d, 'kids', 1200], [d, 'family', 5]], targets: [{ month: m, line_item: 'kids', priority: 'high', target: 100 }," +
        "      { month: m, line_item: 'family', priority: 'high', target: 10 }] } };" +
        "  var bl = function (line, line_item, rule, amount, per) { return { line: line, effective: '2001-01-01', line_item: line_item," +
        "    account: '', priority: 'high', rule: rule, amount: amount, per: per, note: '', in_force: 'yes', in_words: 'x', this_month: ''," +
        "    last_12_months: '0', scheduled: '', spends_from: line_item }; };" +
        "  window.__answers.getEditor.budgetLines = [bl('kids', 'kids', 'fixed', '1200', 'annually'), bl('family', 'family', 'fixed', '10', 'monthly')];" +
        "})();",
    }),
  );
  await page.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ contentType: "text/css", body: "" }));
  await page.route("http://views.test/", (r) => r.fulfill({ contentType: "text/html", body: HTML }));
  await page.goto("http://views.test/");
  await page.waitForSelector(".group-cards");
  assert.equal(await page.getAttribute(".layout-switch button:has-text('Cards')", "aria-pressed"), "true");
  // the lens and the period share one row, the month short, the comparison in a few words
  const lens = await page.locator(".bv-controls .segmented").boundingBox();
  const period = await page.locator(".bv-picker .search-datechip").boundingBox();
  assert.equal(Math.round(lens.y + lens.height / 2), Math.round(period.y + period.height / 2));
  assert.match(await page.textContent(".bv-picker .search-datechip .dl span:first-child"), /^[A-Z][a-z]{2} \d{4}$/);
  assert.match(await page.textContent(".bv-compare-menu summary"), /^Against /);
  assert.equal(await page.isVisible(".a2-sub"), true);
  assert.equal(await page.isVisible(".a2-card .a2-small"), false);
  // the year's payment landed this month: neither the line item nor its Group reads as over
  assert.equal(await page.locator(".group-card .spent-bar i.over").count(), 0);
  assert.equal(await page.locator(".group-card .item-num.over").count(), 0);
  // a choice is kept: the table, once picked, stays
  await page.click(".layout-switch button:has-text('By Group')");
  await page.waitForSelector("table.bv");
  assert.deepEqual(errors, []);
  await page.close();
});

test("an annual fund's balance shows its working: from zero each year, set aside, spent, and a Transaction moved out", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-02', y = m.slice(0, 4), k = Number(m.slice(5, 7));" +
      "  var funds = [{ month: (Number(y) - 1) + '-12', line: 'media', line_item: 'media', set_aside: 10, spent: 0, balance: 30 }];" +
      "  for (var i = 1; i <= k; i++) { var mm = y + '-' + String(i).padStart(2, '0');" +
      "    funds.push({ month: mm, line: 'media', line_item: 'media', set_aside: 10, spent: i === k ? 9 : 0, balance: 10 * i - (i === k ? 9 : 0) }); }" +
      "  window.__k = k;" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { media: 'fun' }, recurring: [], funds: funds," +
      "    days: [[d, 'media', 9]], targets: [{ month: m, line_item: 'media', priority: 'low', target: 10 }] } };" +
      "  window.__answers.getEditor.budgetLines = [{ line: 'media', effective: '2001-01-01', line_item: 'media', account: ''," +
      "    priority: 'low', rule: 'sinking_fund', amount: '10', per: 'monthly', note: '', in_force: 'yes', in_words: '120 a year, set aside'," +
      "    this_month: '', last_12_months: '0', scheduled: '', spends_from: 'media' }];" +
      "  window.__answers.getLines = [{ id: 't1', date: d, account: 'a1', payee: 'PAGE TURNER BOOKS', line_item: 'media', amount: -9," +
      "    split: '', items: [], key: 'PAGE TURNER BOOKS', note: '', one_off: false }];" +
      "})();",
  );
  await page.waitForSelector("table.bv tr.line:has-text('Media')");
  await page.click("table.bv tr.line:has-text('Media') td:nth-child(2)");
  await page.waitForSelector(".drawer .fund-working");
  const k = await page.evaluate(() => window.__k);
  const year = new Date().getFullYear();
  assert.match(
    await page.textContent(".drawer .fund-working p.support"),
    new RegExp(`^It starts ${year} from zero; nothing carries over`),
  ); // last year's balance is not this year's
  assert.equal(await page.locator(".drawer .fund-months tr[data-month]").count(), k); // this year's months so far
  const end = 10 * k - 9;
  assert.match(
    await page.textContent(".drawer .fund-working .working-sum"),
    new RegExp(`^\\$${10 * k}\\.00 set aside, less \\$9\\.00 spent: \\$${end}\\.00 at the end of `), // leak-guard: allow (made up)
  );
  // the month's line belongs elsewhere: moved out, the balance after the next run is said
  await page.click(".drawer .fund-months tr[data-month]:last-of-type button:has-text('Its Transactions')");
  await page.waitForSelector(".drawer .fund-months tr[data-txn='t1']");
  await page.click(".drawer .fund-months tr[data-txn='t1'] button:has-text('Move')");
  await page.waitForSelector(".drawer .fund-months tr.move-row select option[value='food']", { state: "attached" });
  await page.selectOption(".drawer .fund-months tr.move-row select", "food");
  await page.click(".drawer .fund-months tr.move-row button:has-text('Move it')");
  await page.waitForSelector(".drawer .fund-working .working-after");
  assert.equal(
    await page.textContent(".drawer .fund-working .working-after"),
    `After the next run, about $${end + 9}.00 (up $9.00), with 1 Transaction moved out of it.`, // leak-guard: allow (made up)
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a budget set per year is judged on its year: a month a payment lands in isn't over", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { kids: 'family', family: 'family', hobby: 'fun', media: 'fun' }," +
      "    recurring: [], days: [[d, 'kids', 1200], [d, 'family', 150], [d, 'hobby', 50], [d, 'media', 9]]," +
      "    targets: [{ month: m, line_item: 'kids', priority: 'high', target: 100 }, { month: m, line_item: 'family', priority: 'high', target: 10 }," +
      "      { month: m, line_item: 'hobby', priority: 'low', target: 20 }, { month: m, line_item: 'media', priority: 'low', target: 10 }] } };" +
      "  var bl = function (line, line_item, rule, amount, per) { return { line: line, effective: '2001-01-01', line_item: line_item, account: ''," +
      "    priority: 'high', rule: rule, amount: amount, per: per, note: '', in_force: 'yes', in_words: 'x', this_month: ''," +
      "    last_12_months: '0', scheduled: '', spends_from: line_item }; };" +
      "  window.__answers.getEditor.budgetLines = [bl('kids', 'kids', 'fixed', '1200', 'annually'), bl('family', 'family', 'fixed', '120', 'annually')," +
      "    bl('hobby', 'hobby', 'fixed', '20', 'monthly'), bl('media', 'media', 'sinking_fund', '10', 'monthly')];" +
      "})();",
  );
  await page.waitForSelector("table.bv tr.line:has-text('Kids')");
  const row = (name) => `table.bv tr.line:has-text('${name}')`;
  // the year's payment, landed this month: the year's budget, spent, not 12 times the month's
  assert.equal(await page.textContent(`${row("Kids")} td.status .st`), "100% of the year's $1,200"); // leak-guard: allow (made up)
  assert.equal(await page.getAttribute(`${row("Kids")} td.status .st`, "class"), "st st-ok");
  assert.equal(await page.locator(`${row("Kids")} td.over`).count(), 0);
  assert.equal(await page.getAttribute(`${row("Kids")} .spent-bar`, "title"), "This year: $1,200 of $1,200"); // leak-guard: allow (made up)
  // past the year's budget is still over
  assert.equal(await page.textContent(`${row("Family")} td.status .st`), "1.3 times the year's $120"); // leak-guard: allow (made up)
  // the period's plan judges each line by its own measure: the yearly ones apart, one past its year by name
  assert.match(
    await page.textContent(".a2-card:has-text('Went out') .a2-small"),
    /^\$30 more than planned, besides \$1,359 on budgets judged on their year \(Family is past its year\); /, // leak-guard: allow (made up)
  );
  assert.equal(await page.locator(`${row("Family")} td.over`).count(), 1);
  // a monthly line is judged on its month as before, and an annual fund's bar marks its even pace
  assert.equal(await page.textContent(`${row("Hobby")} td.status .st`), "Over by $30"); // leak-guard: allow (made up)
  assert.equal(await page.locator(`${row("Media")} .spent-bar.of-year b.pace`).count(), 1);
  assert.equal(await page.locator(`${row("Hobby")} .spent-bar.of-year`).count(), 0);
  // its drawer says why, and its months aren't marked over
  await page.click(`${row("Kids")} td:nth-child(2)`);
  await page.waitForSelector(".drawer p.year-pace");
  assert.match(
    await page.textContent(".drawer p.year-pace"),
    /^\$1,200 of the year's \$1,200 spent from January 1 to .+\. It is paid when it comes, so it is judged on its year/, // leak-guard: allow (made up)
  );
  assert.equal(await page.locator(".drawer svg.history rect.over").count(), 0);
  // the other views say the same
  await page.keyboard.press("Escape");
  await page.click(".layout-switch button:has-text('By kind')");
  await page.waitForSelector(".kind-view");
  assert.match(await page.textContent(".kind-panel-fixed"), /100% of the year's \$1,200/); // leak-guard: allow (made up)
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("giving is on Taxes: each recipient under its Line Item, marked deductible there, and the year's deductible gifts", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'taxes', tab: 'giving' } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { gifts: 'giving', food: 'living' }, recurring: []," +
      "    days: [[d, 'gifts', 70], [d, 'food', 20]]," +
      "    targets: [{ month: m, line_item: 'gifts', priority: 'low', target: 100 }, { month: m, line_item: 'food', priority: 'high', target: 60 }]," +
      "    giving: [{ month: m, key: 'QUILL & INK', name: 'Quill & Ink', line_item: 'gifts', given: 40, gifts: 2, deductible: 'yes' }," +
      "      { month: m, key: 'WILLOW ST', name: 'WILLOW ST', line_item: 'gifts', given: 30, gifts: 1, deductible: '' }] } };" +
      "})();",
  );
  // who was given what is a question of the tax year: it is on Taxes, beside Medical, under each giving Line Item
  await page.waitForSelector("#taxes-body table.giving tr.recipient");
  assert.match(await page.textContent("#taxes-body h2"), /^Giving in \d{4}$/);
  assert.deepEqual(
    await page.$$eval("#taxes-body table.giving tr.group td", (tds) => tds.map((td) => td.textContent).slice(0, 3)),
    ["Gifts", "2 recipients", "$70"], // leak-guard: allow (made up)
  );
  const rows = await page.$$eval("table.bv tr.recipient", (rs) =>
    rs.map((r) => {
      const td = Array.from(r.querySelectorAll("td")).map((c) => c.textContent);
      return [td[0], td[1], td[2], r.querySelector("select").value];
    }),
  );
  assert.deepEqual(rows, [
    ["Quill & Ink", "2 gifts in " + new Date().getFullYear(), "$40", "yes"], // leak-guard: allow (made up)
    ["WILLOW ST", "1 gift in " + new Date().getFullYear(), "$30", ""], // leak-guard: allow (made up)
  ]);
  // the year's deductible gifts head the page
  assert.match(
    await page.textContent("#taxes-body .giving-deductible"),
    /^\$40 given in \d{4} so far to recipients marked deductible; 1 recipient not marked yet\.$/, // leak-guard: allow (made up)
  );
  await page.selectOption("table.bv tr.recipient:has-text('WILLOW ST') select", "no");
  assert.deepEqual(await staged(page), ["WILLOW ST: not deductible"]);
  await page.waitForSelector("table.bv tr.recipient:has-text('WILLOW ST') .tag.warn");
  assert.equal(await page.$eval("table.bv tr.recipient:has-text('WILLOW ST') select", (s) => s.value), "no");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("giving: a recipient opens to its gifts, each with the fixes a Transaction takes", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'taxes', tab: 'giving' } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  window.__day = d;" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { gifts: 'giving' }, recurring: []," +
      "    days: [[d, 'gifts', 70]], targets: [{ month: m, line_item: 'gifts', priority: 'low', target: 100 }]," +
      "    giving: [{ month: m, key: 'QUILL & INK', name: 'Quill & Ink', line_item: 'gifts', given: 40, gifts: 2, deductible: 'yes' }," +
      "      { month: m, key: 'WILLOW ST', name: 'WILLOW ST', line_item: 'gifts', given: 30, gifts: 1, deductible: '' }] }," +
      "    gifts: [{ txn_id: 'g1', month: m, key: 'QUILL & INK', line_item: 'gifts', from_key: '' }," +
      "      { txn_id: 'g2', month: m, key: 'QUILL & INK', line_item: 'gifts', from_key: 'ACME GROCER' }," +
      "      { txn_id: 'g3', month: m, key: 'WILLOW ST', line_item: 'gifts' }] };" +
      "  var t = function (id, payee, amount) { return { id: id, date: d, account: 'a1', payee: payee, line_item: 'gifts', amount: -amount," +
      "    split: '', items: [], key: payee, note: '', one_off: false }; };" +
      "  window.__answers.getLines = [t('g1', 'QUILL & INK', 25), t('g2', 'QUILL & INK', 15), t('g3', 'WILLOW ST', 30)," +
      "    t('x1', 'ACME GROCER', 5)];" +
      "})();",
  );
  const quill = "table.bv tr.recipient:has-text('Quill & Ink') button.fold-name";
  await page.waitForSelector(quill);
  assert.equal(await page.getAttribute(quill, "aria-expanded"), "false");
  await page.click(quill);
  await page.waitForSelector("table.bv tr.gift-lines tr[data-txn]");
  assert.equal(await page.getAttribute(quill, "aria-expanded"), "true");
  // only this recipient's gifts: not another recipient's, and not a line in the Line Item that isn't a gift
  const ids = () => page.$$eval("table.bv tr.gift-lines tr[data-txn]", (rs) => rs.map((r) => r.dataset.txn));
  assert.deepEqual(await ids(), ["g1", "g2"]);
  assert.equal(await page.locator(".drawer").count(), 0);
  // the other recipient opens from the same read
  await page.click("table.bv tr.recipient:has-text('WILLOW ST') button.fold-name");
  await page.waitForFunction(() => document.querySelectorAll("table.bv tr.gift-lines").length === 2);
  assert.deepEqual(await ids(), ["g1", "g2", "g3"]);
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "getLines").length), 1);
  // a gift listed under the wrong line item moves, staged like any change
  await page.click("table.bv tr.gift-lines tr[data-txn='g1'] button:has-text('Move')");
  await page.waitForSelector("table.bv tr.move-row select option[value='food']", { state: "attached" });
  await page.selectOption("table.bv tr.move-row select", "food");
  await page.click("table.bv tr.move-row button:has-text('Move it')");
  const day = await page.evaluate(() => window.__day);
  assert.deepEqual(await staged(page), [`Gifts: the $25.00 Transaction of ${day} moves to Food`]); // leak-guard: allow (made up)
  await page.waitForSelector("table.bv tr.gift-lines tr[data-txn='g1']:has-text('Moves to Food after the next run')");
  await page.click("table.bv tr.gift-lines tr[data-txn='g1'] button:has-text('Undo move')");
  assert.deepEqual(await staged(page), []);
  // a recipient that is another under a second key: said once, counted as one after the next run
  const quillPanel = "table.bv tr.gift-lines >> nth=0";
  await page.selectOption(`${quillPanel} >> .same-recipient select`, "WILLOW ST");
  await page.click(`${quillPanel} >> .same-recipient button:has-text('Count as one')`);
  assert.deepEqual(await staged(page), ["Quill & Ink is the same recipient as WILLOW ST"]);
  await page.waitForSelector("table.bv tr.gift-lines .same-recipient .tag:has-text('Counts as WILLOW ST after the next run')");
  // Quill & Ink's gifts are deductible and WILLOW ST's not said: counted as WILLOW ST's, they no longer are
  assert.equal(
    await page.textContent(`${quillPanel} >> .merge-after`),
    "The year's deductible gifts under it go from $40 to about $0.", // leak-guard: allow (made up)
  );
  await page.click(`${quillPanel} >> .same-recipient button:has-text('Undo')`);
  assert.deepEqual(await staged(page), []);
  // a key already counted with it is named, with the way back out
  await page.click(`${quillPanel} >> .joined-key button:has-text('Separate')`);
  assert.deepEqual(await staged(page), ["ACME GROCER is a recipient of its own"]);
  await page.click(`${quillPanel} >> .joined-key button:has-text('Undo')`);
  assert.deepEqual(await staged(page), []);
  // and closing it puts the gifts away
  await page.click(quill);
  await page.waitForFunction(() => document.querySelectorAll("table.bv tr.gift-lines").length === 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("jobs: choosing a stretch of a pay line shows it, and a correction is staged like any change", async () => {
  const j = (effective, employer, salary, fte) => ({
    effective,
    person: "alex",
    employer,
    salary: String(salary),
    band: "",
    rating: "",
    fte: fte ? String(fte) : "",
    note: "",
    stubs: effective === "2020-01-15" ? "agrees" : "",
  });
  const page = await open(
    "window.__location = { parameter: { view: 'jobs' } };" +
      "window.__answers.getEditor.jobs = " +
      JSON.stringify([
        j("2016-04-01", "Acme Widgets", 80000),
        j("2020-01-15", "Quill & Ink", 90000),
        j("2022-05-01", "Quill & Ink", 90000, 0.6),
      ]) +
      "; window.__answers.getEditor.payCheck = [];" +
      // the job's own record, under the employer's name as it was written there
      "window.__answers.getEditor.records = { job_terms: { 'alex|Quill and Ink, LLC':" +
      " { person: 'alex', employer: 'Quill and Ink, LLC', match_rate: '50%' } } };",
  );
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.waitForSelector(".pay-chart svg");
  assert.equal(await page.isVisible("#edit-tabs button[data-tab=jobs]"), false);
  await page.focus(".seg-hit[aria-label^='Quill & Ink from 2020-01-15']");
  await page.keyboard.press("Enter");
  assert.match(await page.textContent(".job-detail"), /Quill & Ink, 2020-01-15 to 2022-05-01.*\$90,000.*agree with it/s); // leak-guard: allow (made up)
  await page.click(".job-detail button:has-text('Correct this')");
  await page.fill("dialog.job-dialog label:has-text('Band') input", "L4");
  await page.click("dialog.job-dialog button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["job: alex at Quill & Ink at 90000 from 2020-01-15"]);
  // the job itself: what no stub says of it is on its own record, found however the employer is spelled there
  await page.focus(".seg-hit[aria-label^='Quill & Ink from 2020-01-15']");
  await page.keyboard.press("Enter");
  const record = ".job-detail .job-record";
  assert.match(await page.textContent(record), /Alex's job at Quill and Ink, LLC\. With no end here it goes on/);
  const ended = `${record} [data-record='job_terms|alex|Quill and Ink, LLC|ended']`;
  assert.match(await page.textContent(ended), /not set.*ended/);
  await page.click(`${ended} button:has-text('Change')`);
  assert.equal(await page.getAttribute(`${ended} input`, "type"), "date"); // a day is picked, not typed
  await page.fill(`${ended} input`, "2026-06-30");
  await page.click(`${ended} button:text-is('Keep')`);
  assert.equal((await staged(page)).at(-1), "job alex, Quill and Ink, LLC: ended 2026-06-30");
  // the whole record goes, with the one it replaces: its match stays as it was
  const kept = await page.evaluate(() => staged["job_terms|alex|Quill and Ink, LLC"].edit);
  assert.deepEqual([kept.ended, kept.match_rate, kept.was.match_rate, kept.was.ended], ["2026-06-30", "50%", "50%", ""]);
  // what its plan allows is there to see and to change, closed until asked for
  await page.click(`${record} details summary`);
  assert.match(await page.textContent(`${record} [data-record$='|match_rate']`), /50%.*match for each dollar deferred/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a saved order of pages from before they were grouped is read under the pages' new names", async () => {
  const page = await open(
    "window.__answers.getNavOrder = { page_order: 'equity, taxes, jobs, retirement, status, investments' };",
  );
  await page.waitForFunction(() => document.querySelector("nav.tabs button").textContent === "Pay");
  // Equity and Jobs are Pay, where the first of them stood; Retirement and Investments are Wealth
  assert.deepEqual((await page.$$eval("nav.tabs button", (b) => b.map((x) => x.textContent))).slice(0, 4), [
    "Pay",
    "Taxes",
    "Wealth",
    "Status",
  ]);
  // Pay is a row of whole views, opened on its first; an older link to one of them still opens it, under Pay
  await page.click("#view-pay");
  assert.deepEqual(await page.$$eval("#group-tabs button", (b) => b.map((x) => x.textContent)), [
    "Jobs",
    "Equity",
    "Withholding",
    "Next year",
  ]);
  assert.equal(await page.getAttribute("#group-tabs button[data-tab='jobs']", "aria-pressed"), "true");
  await page.click("#view-budget");
  assert.equal(await page.isHidden("#group-tabs"), true); // a page with parts of its own has no row of views
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("tabs are dragged into an order that shows at once and is kept as a setting; a saved order is read at start", async () => {
  const page = await open(
    "window.__answers.getNavOrder = { page_order: 'taxes, status', 'part_order:books': 'edit:merchants, search, nonsense' };",
  );
  const pages = () => page.$$eval("nav.tabs button", (b) => b.map((x) => x.textContent));
  const parts = (bar) => page.$$eval(bar + " button", (b) => b.map((x) => x.textContent));
  // the saved order first, then whatever it does not name, as built; a name it does not know is passed over
  await page.waitForFunction(() => document.querySelector("nav.tabs button").textContent === "Taxes");
  assert.deepEqual((await pages()).slice(0, 4), ["Taxes", "Status", "Budget", "Cashflow"]);
  await page.click("#view-books"); // Books opens on the part that is first now
  await page.waitForSelector("#edit:not([hidden])");
  assert.deepEqual(await parts("#edit-tabs"), [
    "Merchants",
    "Search",
    "Review",
    "Events",
    "Payee rules",
    "Line Items",
    "Duplicates",
  ]);
  assert.equal(await page.getAttribute("#edit-tabs button[data-tab='edit:merchants']", "aria-pressed"), "true");
  // drag Review to the front: past the middle of the first tab
  const from = await page.locator("#edit-tabs button[data-tab='edit:review']").boundingBox();
  const to = await page.locator("#edit-tabs button[data-tab='edit:merchants']").boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.move(to.x + 4, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.deepEqual((await parts("#edit-tabs")).slice(0, 3), ["Review", "Merchants", "Search"]);
  assert.equal(await page.getAttribute("#edit-tabs button[data-tab='edit:merchants']", "aria-pressed"), "true"); // the drag opened nothing
  assert.deepEqual(await staged(page), [
    "Books's parts in the order: Review, Merchants, Search, Events, Payee rules, Line Items, Duplicates",
  ]);
  // a page, moved with the keyboard: Alt and an arrow
  await page.focus("#view-budget");
  await page.keyboard.press("Alt+ArrowLeft");
  assert.deepEqual((await pages()).slice(0, 4), ["Taxes", "Budget", "Status", "Cashflow"]);
  const edits = await page.evaluate(() => Object.values(window.staged).map((s) => s.edit));
  assert.deepEqual(edits, [
    {
      kind: "parameter",
      key: "part_order:books",
      value: "edit:review, edit:merchants, search, edit:events, edit:rules, edit:line_items, edit:duplicates",
      was: { value: "edit:merchants, search, nonsense" }, // what the engine last read, so a stale change is caught
    },
    {
      kind: "parameter",
      key: "page_order",
      value: "taxes, budget, status, flows, books, pay, home, wealth",
      was: { value: "taxes, status" },
    },
  ]);
  // on a touch screen: a tab held a moment and then dragged moves; a swipe without the hold is a scroll and moves nothing
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const touch = (type, x, y) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const mid = async (tab) => {
    const box = await page.locator(`#edit-tabs button[data-tab='${tab}']`).boundingBox();
    return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), box];
  };
  let [sx, sy] = await mid("edit:duplicates");
  let [tx, ty, target] = await mid("edit:line_items");
  await touch("touchStart", sx, sy);
  await touch("touchMove", tx, ty); // at once: a swipe
  await touch("touchEnd");
  assert.deepEqual((await parts("#edit-tabs")).slice(-2), ["Line Items", "Duplicates"]);
  await touch("touchStart", sx, sy);
  await page.waitForTimeout(450); // held
  await touch("touchMove", tx, ty);
  await touch("touchMove", Math.round(target.x + 4), ty);
  await touch("touchEnd");
  assert.deepEqual((await parts("#edit-tabs")).slice(-2), ["Duplicates", "Line Items"]);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  // the order holds when the bar is drawn again, and a plain click still opens a part
  await page.click("#edit-tabs button[data-tab='edit:review']");
  assert.deepEqual((await parts("#edit-tabs")).slice(0, 3), ["Review", "Merchants", "Search"]);
  assert.equal(await page.getAttribute("#edit-tabs button[data-tab='edit:review']", "aria-pressed"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("each editor part lives on the page it is about, in that page's submenu", async () => {
  const page = await open("window.__location = { parameter: { view: 'edit', tab: 'withholding' } };");
  await page.waitForSelector("#edit:not([hidden])");
  assert.equal(await page.getAttribute("#view-pay", "aria-pressed"), "true");
  assert.deepEqual(await page.$$eval("#edit-tabs button", (b) => b.map((x) => x.textContent)), [
    "Jobs",
    "Equity",
    "Withholding",
    "Next year",
  ]);
  await page.click("#view-budget");
  assert.deepEqual(await page.$$eval("#budget-tabs button", (b) => b.map((x) => x.textContent)), ["Budgets", "Recurring"]);
  assert.deepEqual(await page.$$eval("nav.tabs button", (b) => b.map((x) => x.textContent)), [
    "Status",
    "Budget",
    "Cashflow",
    "Books",
    "Pay",
    "Taxes",
    "Home",
    "Wealth",
  ]);
  // how the household is set up is out of the row of pages, behind Setup in the header
  await page.click("#view-setup");
  assert.deepEqual(await page.$$eval("#edit-tabs button", (b) => b.map((x) => x.textContent)), [
    "Household",
    "Accounts",
    "Settings",
    "Who can use it",
  ]);
  assert.equal(await page.getAttribute("#view-setup", "aria-pressed"), "true");
  // Cashflow is for looking: its three views. Books is the lines and how each is filed, Review first
  await page.click("#view-flows");
  assert.deepEqual(await page.$$eval("#flows-tabs button", (b) => b.map((x) => x.textContent)), ["Sankey", "Table", "Over time"]);
  await openReview(page);
  assert.equal(await page.getAttribute("#view-books", "aria-pressed"), "true");
  const books = ["Review", "Search", "Events", "Merchants", "Payee rules", "Line Items", "Duplicates"];
  assert.deepEqual(await page.$$eval("#edit-tabs button", (b) => b.map((x) => x.textContent)), books);
  assert.equal(await page.getAttribute("#edit-tabs button[data-tab='edit:review']", "aria-pressed"), "true");
  await page.click("#edit-tabs button[data-tab='edit:line_items']");
  assert.equal(await page.getAttribute("#view-books", "aria-pressed"), "true");
  // Search is drawn by the Cashflow view, but it is a part of Books: Books stays lit and its parts stay beside it
  await page.click("#edit-tabs button[data-tab=search]");
  await page.waitForSelector("#flows:not([hidden]) #flows-search:not([hidden])");
  assert.equal(await page.getAttribute("#view-books", "aria-pressed"), "true");
  assert.deepEqual(await page.$$eval("#flows-tabs button", (b) => b.map((x) => x.textContent)), books);
  await page.click("#flows-tabs button[data-tab='edit:review']");
  await page.waitForSelector("#edit:not([hidden])");
  await page.click("#view-flows"); // and Cashflow opens on a view of its own, not on Search
  assert.equal(await page.getAttribute("#view-flows", "aria-pressed"), "true");
  assert.equal(await page.getAttribute("#flows-tabs button[data-tab=sankey]", "aria-pressed"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

const RETIREMENT = {
  chosenYear: 2031,
  chosenStrategy: "bracket/to22/constant",
  notes: ["2031 (51/49) with the plan", "no Social Security statement for sam"],
  years: [2030, 2031, 2032].map((y, i) => ({
    year: y,
    ages: 50 + i + "/" + (48 + i),
    chosen: y === 2031,
    monteCarlo: 0.85 + i * 0.04,
    historical: 0.8 + i * 0.05,
    fixed: [
      { scenario: "5%", success: false, shortFrom: 2060, end: 0 },
      { scenario: "9%", success: true, shortFrom: null, end: 90 },
    ],
    atRetirement: 40 + i * 5,
    firstSpending: 4,
    withdrawalRate: 0.05,
    medianEnd: 60,
    p10End: 1,
  })),
  strategies: [
    {
      key: "bracket/to22/constant",
      label: "Pre-tax to the 12% bracket, then taxable; convert to the top of 22%; constant real spending",
      order: "bracket",
      convertTo: 0.22,
      rule: "constant",
      sepp: false,
      claims: "",
      chosen: true,
      historical: 0.9,
      monteCarlo: 0.89,
      afterTax: 70,
      afterTaxP10: 4,
      tax: 8,
      irmaa: 1,
      penalty: 0,
      converted: 30,
      spent: 90,
      lowestSpending: 1,
    },
    {
      key: "bracket/to22/vpw",
      label: "Variable percentage withdrawal",
      order: "bracket",
      convertTo: 0.22,
      rule: "vpw",
      sepp: false,
      claims: "",
      chosen: false,
      historical: 1,
      monteCarlo: 1,
      afterTax: 20,
      afterTaxP10: 0,
      tax: 5,
      irmaa: 0,
      penalty: 0,
      converted: 10,
      spent: 95,
      lowestSpending: 0.4,
    },
    {
      key: "bracket/to22/constant/alex70/sam67",
      label: "Claiming later",
      order: "bracket",
      convertTo: 0.22,
      rule: "constant",
      sepp: false,
      claims: "alex 70, sam 67",
      chosen: false,
      historical: 0.92,
      monteCarlo: 0.9,
      afterTax: 72,
      afterTaxP10: 4,
      tax: 8,
      irmaa: 1,
      penalty: 0,
      converted: 30,
      spent: 90,
      lowestSpending: 1,
    },
  ],
  plans: {
    "bracket/to22/constant": [2030, 2031, 2032].map((y, i) => ({
      year: y,
      ages: 50 + i + "/" + (48 + i),
      phase: y < 2031 ? "working" : "retired",
      contributions: 7,
      spending: 4,
      health: 1,
      socialSecurity: 0,
      rmd: 0,
      fromTaxable: 2,
      fromPreTax: 3,
      fromRoth: 0,
      fromHsa: 0,
      converted: 5,
      ordinaryIncome: 8,
      capitalGains: 1,
      federalTax: 1,
      stateTax: 0.5,
      irmaa: 0,
      penalty: 0,
      short: y === 2032 ? 3 : 0,
      taxable: 10,
      preTax: 20,
      roth: 5,
      hsa: 1,
      total: 36 - i,
      p10: 20,
      p50: 36,
      p90: 60,
    })),
  },
  benefits: [
    {
      person: "alex",
      claimAge: 67,
      claimYear: 2047,
      statement: 27,
      computed: 27,
      plan: 24,
      planYearly: 288,
      aime: 50,
      pia: 24,
      note: "",
    },
    {
      person: "sam",
      claimAge: 67,
      claimYear: 2049,
      statement: null,
      computed: 0,
      plan: 0,
      planYearly: 144,
      aime: 0,
      pia: 0,
      note: "no statement: set social_security_monthly:sam",
    },
  ],
  earnings: [
    { person: "alex", year: 2001, earnings: 10, indexed: 20, counted: true, projected: false },
    { person: "alex", year: 2027, earnings: 10, indexed: 10, counted: true, projected: true },
  ],
  assumptions: [
    { section: "today", key: "taxable", label: "Taxable accounts", value: "90", source: "investment values today", setting: "" },
    {
      section: "changes",
      key: "kids",
      label: "kids (a Group)",
      value: "0 from 2032",
      source: "now 20 a year",
      setting: "retirement_spending:kids",
    },
  ],
  budget: [
    {
      line: "home",
      group: "home",
      kind: "group",
      now: 30,
      firstYear: 30,
      atRetirement: 30,
      retireYear: 2031,
      setting: "",
      isSet: false,
      lumpy: null,
      note: "",
    },
    {
      line: "household",
      group: "home",
      kind: "line_item",
      now: 10,
      firstYear: 10,
      atRetirement: 10,
      retireYear: 2031,
      setting: "",
      isSet: false,
      lumpy: null,
      note: "from the budget",
    },
    {
      line: "hobby",
      group: "home",
      kind: "line_item",
      now: 20,
      firstYear: 20,
      atRetirement: 20,
      retireYear: 2031,
      setting: "",
      isSet: false,
      lumpy: 0.9,
      note: "from the last 12 months",
    },
    {
      line: "kids",
      group: "kids",
      kind: "group",
      now: 20,
      firstYear: 20,
      atRetirement: 0,
      retireYear: 2031,
      setting: "0 from 2031",
      isSet: true,
      lumpy: null,
      note: "",
    },
    {
      line: "gifts",
      group: "",
      kind: "added",
      now: 0,
      firstYear: 0,
      atRetirement: 5,
      retireYear: 2031,
      setting: "5 from 2031",
      isSet: true,
      lumpy: null,
      note: "",
    },
  ],
};

test("retirement: the plan, each year, the strategies, Social Security and the assumptions, each in its own part", async () => {
  const page = await open(`window.__answers.getRetirement = ${JSON.stringify(RETIREMENT)};
                           window.__location = { parameter: { view: 'retirement' } };`);
  await page.waitForSelector("#retirement-body h2");
  assert.equal(await page.getAttribute("#view-wealth", "aria-pressed"), "true");
  // it opens on how to read it: the plan in a sentence, where to look, and the numbers it leans on
  assert.equal(await page.textContent("#retirement-body h2"), "How to read this page");
  assert.deepEqual(await page.$$eval("#retirement-body .subtabs button", (b) => b.map((x) => x.textContent)), [
    "Start here",
    "Plan",
    "Budget",
    "Year by year",
    "Taking money out",
    "Social Security",
    "Assumptions",
  ]);
  assert.match(
    await page.textContent("#retirement-body .retire-answer"),
    /^The plan: retire in 2031 \(at 51 and 49\), spending \$4 the first year\. The money lasts in 89% of simulated futures, taking money out by taking 401\(k\) and IRA money to the top of the 12% bracket first, converting to Roth up to the top of the 22% bracket, with the same spending each year\.$/, // leak-guard: allow (made up)
  );
  assert.equal(await page.locator("#retirement-body .retire-parts li").count(), 6);
  await page.click("#retirement-body .retire-term summary:has-text('Lasts (Monte Carlo)')");
  assert.match(await page.textContent("#retirement-body .retire-term[open]"), /1,000 made-up futures.*Source: Kitces/s);
  assert.equal(
    await page.getAttribute("#retirement-body .retire-term[open] a >> nth=1", "href"),
    "https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/histretSP.html",
  );
  await page.click("#retirement-body .retire-parts button:has-text('Plan')");
  assert.equal(await page.textContent("#retirement-body h2"), "Retire in 2031, at 51 and 49");
  assert.equal(await page.textContent("#retirement-body tr.picked td"), "2031");
  assert.match(await page.textContent("#retirement-body table"), /short at 80\/78/); // at 5% the money runs out in 2060
  await page.click("#retirement-body .subtabs button:has-text('Year by year')");
  assert.equal(await page.$$eval("#retirement-body tr.short", (r) => r.length), 1);
  await page.click("#retirement-body .subtabs button:has-text('Taking money out')");
  assert.match(await page.textContent("#retirement-body"), /alex 70, sam 67/);
  assert.match(await page.textContent("#retirement-body .retire-answer"), /^The plan takes money out by taking 401\(k\)/);
  // a few measures first, every one on asking; each method explained with its sources
  const heads = () => page.$$eval("#retirement-body .w-table >> nth=0", (t) => t.length);
  assert.ok(await heads());
  assert.equal(await page.locator("#retirement-body th:has-text('IRMAA')").count(), 0);
  await page.click("#retirement-body button:has-text('Show every measure')");
  assert.equal(await page.locator("#retirement-body th:has-text('IRMAA')").count(), 1);
  assert.ok((await page.locator("#retirement-body .retire-term").count()) >= 10);
  // another way made the plan, as the retirement_strategy setting
  assert.equal((await page.locator("#retirement-body .tag.ok:has-text('The plan')").count()) >= 1, true);
  await page.click("#retirement-body button[aria-label='Make it the plan: Variable percentage withdrawal']");
  await page.waitForSelector("#retirement-body .tag:has-text('the plan once saved')");
  assert.deepEqual(await staged(page), ["retirement plan: Variable percentage withdrawal"]);
  await page.click("#retirement-body button:has-text('Undo')");
  assert.deepEqual(await staged(page), []);
  await page.click("#retirement-body .subtabs button:has-text('Social Security')");
  assert.match(await page.textContent("#retirement-body"), /set social_security_monthly:sam/);
  await page.click("#retirement-body .subtabs button:has-text('Assumptions')");
  assert.match(await page.textContent("#retirement-body"), /retirement_spending:kids/);
  await page.click("#retirement-body button:has-text('Open Settings')");
  await page.waitForSelector("#edit:not([hidden])");
  assert.equal(await page.getAttribute("#view-setup", "aria-pressed"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("retirement budget: each line from the budget or the last 12 months, changed, left out or added as a staged setting", async () => {
  const page = await open(`window.__answers.getRetirement = ${JSON.stringify(RETIREMENT)};
                           window.__location = { parameter: { view: 'retirement', tab: 'budget' } };`);
  await page.waitForSelector("#retirement-body h2");
  assert.equal(await page.textContent("#retirement-body h2"), "Spending in retirement");
  const figures = await page.$$eval("#retirement-body .w-figure .num", (n) => n.map((x) => x.textContent));
  assert.deepEqual(
    figures.map((f) => f.replace("\u0024", "")),
    ["50", "50", "35"],
  ); // Groups now; Groups and added lines in 2030 and 2031
  assert.match(await page.textContent("#retirement-body tr:has-text('hobby')"), /one-off\?/);
  // where a line's spending now comes from is said: the budget's target, or the last 12 months
  assert.equal(await page.textContent("#retirement-body table th >> nth=1"), "Now");
  assert.match(await page.textContent("#retirement-body tr:has-text('hobby')"), /from the last 12 months/);
  assert.match(
    await page.textContent("#retirement-body p.support"),
    /starts at the budget's target for the year, or at what the last 12 months spent/,
  );
  await page.click("#retirement-body tr:has-text('hobby') button:has-text('Change')");
  await page.click("#retirement-body .budget-edit button:has-text('Leave out')");
  await page.click("#retirement-body tr:has-text('kids') button:has-text('Change')");
  assert.equal(await page.inputValue("#retirement-body .budget-edit input >> nth=0"), "0");
  assert.equal(await page.inputValue("#retirement-body .budget-edit input >> nth=1"), "2031");
  await page.fill("#retirement-body .budget-edit input >> nth=2", "4");
  await page.fill("#retirement-body .budget-edit input >> nth=3", "2029");
  await page.click("#retirement-body .budget-edit button:text-is('Keep')");
  assert.match(await page.textContent("#retirement-body .budget-edit .error"), /starts after/);
  await page.fill("#retirement-body .budget-edit input >> nth=3", "2040");
  await page.click("#retirement-body .budget-edit button:text-is('Keep')");
  await page.click("#retirement-body button:has-text('Add a line')");
  await page.fill("#retirement-body .budget-edit input >> nth=0", "Hobby Fund");
  await page.fill("#retirement-body .budget-edit input >> nth=1", "6");
  await page.click("#retirement-body .budget-edit button:text-is('Keep')");
  assert.deepEqual(await staged(page), [
    "retirement budget: hobby left out (0)",
    "retirement budget: kids = 0 from 2031; 4 from 2040",
    "retirement budget: hobby_fund = 6",
  ]);
  assert.match(await page.textContent("#retirement-body tr:has-text('hobby')"), /edited/);
  await page.click("#pending-save");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(
    sent.map((e) => [e.key, e.value, e.was]),
    [
      ["retirement_spending:hobby", "0", null],
      ["retirement_spending:kids", "0 from 2031; 4 from 2040", { value: "0 from 2031" }],
      ["retirement_spending:hobby_fund", "6", null],
    ],
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

const FORM_8949 = {
  years: [
    {
      year: "2002",
      filedOnFile: false,
      disallowed: 0,
      parts: [
        {
          term: "long_term",
          proceeds: 50,
          basis: 60,
          adjustment: 0,
          gain: -10,
          filed: null,
          rows: [
            {
              saleDate: "2002-05-01",
              acquired: "2001-07-01",
              holdingFrom: "2001-05-01",
              account: "alex_brokerage",
              symbol: "ACMEX",
              shares: 1,
              proceeds: 50,
              basis: 60,
              code: "",
              adjustment: 0,
              gain: -10,
              washCarried: 10,
              reportedBasis: null,
              note: "",
            },
          ],
        },
      ],
    },
    {
      year: "2001",
      filedOnFile: true,
      disallowed: 10,
      parts: [
        {
          term: "short_term",
          proceeds: 40,
          basis: 50,
          adjustment: 10,
          gain: 0,
          filed: 5,
          rows: [
            {
              saleDate: "2001-06-01",
              acquired: "2001-02-01",
              holdingFrom: "2001-02-01",
              account: "alex_brokerage",
              symbol: "ACMEX",
              shares: 2,
              proceeds: 40,
              basis: 50,
              code: "W",
              adjustment: 10,
              gain: 0,
              washCarried: 0,
              reportedBasis: 45,
              note: "",
            },
          ],
        },
      ],
    },
  ],
};

test("taxes, Form 8949: each year's sales by part, a wash sale's code and adjustment, and the filed line beside the totals", async () => {
  const page = await open(`window.__answers.getForm8949 = ${JSON.stringify(FORM_8949)};
                           window.__answers.getTaxes = { history: [], filed: {}, years: [], totals: [], plan: [], accounts: [], notes: [] };
                           window.__location = { parameter: { view: 'taxes', tab: '8949' } };`);
  await page.waitForSelector("#taxes-body h2");
  assert.equal(await page.textContent("#taxes-body h2"), "Form 8949 for 2002");
  assert.match(await page.textContent(".f8949-part[data-term=long_term]"), /held from 2001-05-01/);
  assert.match(await page.textContent(".f8949-filed"), /not filed yet/);
  await page.click("#taxes-body .segmented button:has-text('2001')");
  const part = ".f8949-part[data-term=short_term]";
  assert.equal(await page.textContent(`${part} h3`), "Part I, short-term");
  const row = await page.$$eval(`${part} tr`, (rows) => rows[1].textContent);
  assert.match(row, /W/);
  assert.match(row, /1099-B/); // the plan reported another basis for these shares
  assert.match(await page.textContent(`${part} .f8949-filed`), /line 7 as filed.*more than these sales/);
  assert.deepEqual(await page.$$eval("#taxes-body .subtabs button", (b) => b.map((x) => x.textContent)), [
    "Overview",
    "Return",
    "History",
    "Form 8949",
    "Medical",
    "Giving",
    "Education",
    "DCFSA",
    "LPFSA",
  ]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

const LINE = (key, group, label, owner, values) => ({
  key,
  group,
  label,
  owner,
  points: values.map((v, i) => [`20${String(10 + i).padStart(2, "0")}-12-31`, v]),
});
const INVESTMENTS = {
  asOf: "2025-12-31",
  total: 90,
  buckets: [{ key: "taxable", label: "Taxable", value: 90 }],
  funds: [],
  trades: [],
  allocation: [],
  accounts: [{ account: "a_brokerage", owner: "alex", wrapper: "brokerage", bucket: "taxable", value: 90, carried: false }],
  owners: [{ owner: "alex", parts: { taxable: 90 }, total: 90 }],
  history: [],
  notes: [],
  openLots: [],
  lotSales: [],
  lotYears: [],
  lotNotes: [],
  lines: [
    LINE("net_worth", "total", "Net worth", "", [10, 20, 30]),
    LINE("invested", "total", "Investments", "", [10, 20, 30]),
    LINE("owner:alex", "owner", "alex", "alex", [10, 20, 30]),
    LINE("bucket:taxable", "bucket", "Taxable", "", [10, 20, 30]),
  ].concat(Array.from({ length: 9 }, (_, n) => LINE(`account:acct_${n}`, "account", `acct_${n}`, "alex", [n, n + 1, n + 2]))),
};

test("investments: over time draws any lines chosen, each keeping its color, up to eight", async () => {
  const page = await open(`window.__answers.getInvestments = ${JSON.stringify(INVESTMENTS)};
                           window.__location = { parameter: { view: 'investments', tab: 'history' } };`);
  await page.waitForSelector("#investments-body .line-picks");
  assert.equal(await page.textContent("#investments-body h2"), "Over time");
  assert.deepEqual(await page.$$eval("#investments-body .subtabs button", (b) => b.map((x) => x.textContent)), [
    "Over time",
    "Overview",
    "Allocation",
    "Accounts",
    "Lots",
  ]);
  const pressed = () => page.$$eval("#investments-body .line-pick[aria-pressed='true']", (b) => b.map((x) => x.textContent));
  assert.deepEqual(await pressed(), ["Net worth", "Investments"]); // no home equity line to start with
  const color = (name) => page.$eval(`#investments-body .line-pick:has-text('${name}') .swatch`, (s) => s.style.background);
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.evaluate(() => window.scrollTo(0, 300));
  await page.click("#investments-body .line-pick:has-text('acct_3')");
  assert.equal(await page.evaluate(() => window.scrollY), 300); // choosing a line keeps the page where it was
  assert.equal(await color("acct_3"), "var(--series-3)");
  await page.click("#investments-body .line-pick:has-text('Net worth')");
  assert.equal(await color("acct_3"), "var(--series-3)"); // taking one off doesn't repaint the rest
  assert.equal(await page.$$eval("#investments-body table.w-table tr:has(td)", (r) => r.length), 2);
  for (const n of [0, 1, 2, 4, 5, 6]) await page.click(`#investments-body .line-pick:has-text('acct_${n} ')`);
  assert.equal((await pressed()).length, 8);
  assert.equal(await page.$eval("#investments-body .line-pick:has-text('acct_7')", (b) => b.disabled), true);
  assert.match(await page.textContent("#investments-body .search-datechip"), /^All time/); // where it opens
  await page.click("#investments-body .search-datechip");
  await page.click("#investments-body .search-dmenu button.row:has-text('1 year')");
  await page.click("#investments-body .search-dmenu button:text-is('Apply')");
  assert.match(await page.textContent("#investments-body .search-datechip"), /^1 year ending /);
  await page.click("#investments-body .subtabs button:has-text('Overview')");
  assert.equal(await page.$$eval("#investments-body svg.w-chart, #investments-body .line-picks", (x) => x.length), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("investments: accounts name each account's kind in words", async () => {
  const page = await open(`window.__answers.getInvestments = ${JSON.stringify({
    ...INVESTMENTS,
    accounts: [{ account: "a_plan", owner: "alex", wrapper: "workplace_plan", bucket: "401k_pretax", value: 90, carried: false }],
  })};
                           window.__location = { parameter: { view: 'investments', tab: 'accounts' } };`);
  await page.waitForSelector("#investments-body table.w-table");
  const kinds = await page.$$eval("#investments-body table.w-table tr:has(td) td:nth-child(3)", (c) =>
    c.map((x) => x.textContent),
  );
  assert.equal(kinds[0], "401(k) pre-tax"); // the Form 8949 parts once took this table's names
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("recurring: a tracked charge is given its own Line Item, its merchant filed to it and its budget from its charges", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', tab: 'recurring' } };" +
      "var sub = { key: 'WILLOW ST', marked: 'yes', status: 'active', cadence: 'monthly'," +
      "  charges: '6', last: '2001-06-03', latest: '30', yearly: '360', line_item: 'family', example: 'WILLOW ST', note: ''," +
      "  includes: '', merged: '', name: '', line: '' };" +
      "window.__answers.getEditor.subscriptions = [sub];" +
      "window.__answers.getBudgetBook.tracked = [sub];" +
      "window.__answers.getEditor.line_items = [{ line_item: 'family', group: 'fun', priority: 'high' }];" +
      "window.__answers.getEditor.budgetLines = [{ line: 'family', effective: '2001-01-01', line_item: 'family', account: ''," +
      "  priority: 'high', rule: 'trailing', amount: '25', per: 'monthly', note: '', in_force: 'yes', in_words: '', this_month: '25'," +
      "  last_12_months: '0', scheduled: '', spends_from: 'family' }];",
  );
  await page.waitForSelector("#budget:not([hidden]) tr.charge");
  // a charge is listed under its Line Item, with that Line Item's budget
  assert.match(await page.textContent("table.rec-table tr.group"), /^Family/);
  await page.click("tr.charge[data-key='WILLOW ST']");
  assert.equal(await page.locator(".drawer label:has-text('Pays budget')").count(), 0); // a charge is tied to no budget
  // nothing sits below a Line Item: a charge with a budget of its own is a Line Item of its own
  await page.click(".drawer button:text-is('Give it its own Line Item')");
  assert.equal(await page.inputValue(".drawer label:has-text('Line Item') input"), "willow_st"); // from its name
  assert.equal(await page.inputValue(".drawer label:has-text('Group') input"), "fun"); // its present one's Group
  await page.fill(".drawer label:has-text('Line Item') input", "family");
  await page.click(".drawer button:text-is('Keep')");
  assert.match(await page.textContent(".drawer .error"), /That Line Item exists/);
  await page.fill(".drawer label:has-text('Line Item') input", "lessons");
  await page.click(".drawer button:text-is('Keep')");
  const kept = await staged(page);
  assert.equal(kept[0], "Line Item lessons: Group fun");
  assert.equal(kept[1], "every WILLOW ST Transaction: Lessons");
  assert.match(kept[2], /^budget of lessons: from its recurring charges, from /);
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(
    sent.map((e) => [e.kind, e.line_item, e.line || e.key || "", e.rule || ""]),
    [
      ["line_item", "lessons", "", ""],
      ["payee", "lessons", "WILLOW ST", ""],
      ["budget_line", "lessons", "lessons", "recurring"], // the budget is kept under its Line Item's name
    ],
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("recurring: a charge lists its Transactions, and one that isn't part of it is left out from its drawer", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', tab: 'recurring' } };" +
      "var sub = { key: 'PAGE TURNER BOOKS', marked: 'yes', status: 'price changed', cadence: 'monthly', charges: '3'," +
      "  last: '2001-06-03', latest: '15', previous: '4', yearly: '180', line_item: 'media', example: 'PAGE TURNER BOOKS'," +
      "  note: '', includes: '', merged: '', name: 'Books', line: '' };" +
      "window.__answers.getEditor.subscriptions = [sub];" +
      "window.__answers.getBudgetBook.tracked = [sub];" +
      "var c = function (id, date, spend, counts, why) {" +
      "  return { key: 'PAGE TURNER BOOKS', txn_id: id, date: date, spend: spend, payee: 'PAGE TURNER BOOKS', counts: counts, why: why }; };" +
      "window.__answers.getBudgetBook.charges = [c('t4', '2001-06-03', 15, true, 'sets the latest price')," +
      "  c('t3', '2001-05-20', 4, true, ''), c('t2', '2001-05-03', 15, true, ''), c('t1', '2001-04-03', 9, false, 'marked one-off')," +
      "  { key: 'WILLOW ST', txn_id: 't0', date: '2001-04-01', spend: 5, payee: 'WILLOW ST', counts: true, why: '' }];",
  );
  await page.waitForSelector("#budget:not([hidden]) tr.charge");
  // a price change is a status mark, as on Lines, and leads to the lines behind it
  await page.click("tr.charge[data-key='PAGE TURNER BOOKS'] .st-check");
  assert.match(await page.textContent(".drawer .alert.changed"), /Books went from \$4\.00 to \$15\.00 monthly/); // leak-guard: allow (made up)
  await page.waitForSelector(".drawer table.charge-lines");
  const rows = () =>
    page.$$eval(".drawer table.charge-lines tr", (rs) =>
      rs.map((r) => [
        r.dataset.txn,
        r.className,
        r.querySelector("td.about").textContent,
        r.querySelector("button")?.textContent || "",
      ]),
    );
  assert.deepEqual(await rows(), [
    ["t4", "", "Sets the latest price", "Not part of it"],
    ["t3", "", "", "Not part of it"],
    ["t2", "", "", "Not part of it"],
    ["t1", "left-out", "Marked one-off", "Count it"],
  ]); // only this charge's lines, newest first
  await page.click(".drawer tr[data-txn='t3'] button");
  assert.deepEqual(await staged(page), ["Books: the $4.00 Transaction of 2001-05-20 is not part of it"]); // leak-guard: allow (made up)
  assert.deepEqual((await rows())[1], ["t3", "left-out", "Left out after the next runchanged", "Count it"]);
  // the price the next run will find, by the engine's rule (priceChanged): the one before t4 is now t2, the same
  const after = () => page.$$eval(".drawer .charge-after", (ps) => ps.map((p) => p.textContent));
  assert.deepEqual(await after(), [
    "After the next run: $15.00 a charge, from the Transaction of Jun 3, 2001, about $180 a year. " + // leak-guard: allow (made up)
      "The one before is the same, so the price change clears. 1 change to its Transactions in hand.",
  ]);
  await page.click(".drawer tr[data-txn='t3'] button"); // changed my mind: the staged change goes
  assert.deepEqual(await staged(page), []);
  assert.deepEqual(await after(), []); // nothing in hand, nothing to preview
  await page.click(".drawer tr[data-txn='t1'] button"); // and a line marked before counts again
  assert.deepEqual(await staged(page), ["Books: the $9.00 Transaction of 2001-04-03 counts again"]); // leak-guard: allow (made up)
  assert.deepEqual((await rows())[3], ["t1", "", "Counts again after the next runchanged", "Not part of it"]); // and can go back
  assert.deepEqual(await after(), [
    "After the next run: $15.00 a charge, from the Transaction of Jun 3, 2001. " + // leak-guard: allow (made up)
      // the line counted again breaks its month-apart rhythm: by the engine's rule it no longer has a cadence
      "It comes with no steady cadence (it said every month). " +
      "It still differs from the one before ($4.00), so it still says price changed. 1 change to its Transactions in hand.", // leak-guard: allow (made up)
  ]);
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [{ kind: "line", txn_id: "t1", field: "one_off", value: "FALSE" }]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a budget whose charge changed price says Check, and the check opens the charge's Transactions", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  var sub = { key: 'PAGE TURNER BOOKS', marked: 'yes', status: 'price changed', cadence: 'monthly', charges: '3'," +
      "    last: d, latest: '24', previous: '4', yearly: '288', line_item: 'media', example: 'PAGE TURNER BOOKS'," +
      "    note: '', includes: '', merged: '', name: 'Books', line: '' };" +
      "  window.__answers.getEditor.subscriptions = [sub];" +
      "  window.__answers.getBudgetBook = { tracked: [sub], charges: [{ key: 'PAGE TURNER BOOKS', txn_id: 't1', date: d, spend: 24," +
      "    payee: 'PAGE TURNER BOOKS', counts: true, why: 'sets the latest price' }]," +
      "    book: { groups: { media: 'fun', food: 'living' }, recurring: [], days: [[d, 'media', 24], [d, 'food', 20]]," +
      "      targets: [{ month: m, line_item: 'media', priority: 'low', target: 30 }, { month: m, line_item: 'food', priority: 'high', target: 60 }] } };" +
      "})();",
  );
  await page.waitForSelector("table.bv tr.line:has-text('Media')");
  const check = "table.bv tr.line:has-text('Media') td.status button.st-check";
  assert.equal(await page.textContent(check), "Books $4.00 → $24.00"); // leak-guard: allow (made up)
  assert.equal(await page.getAttribute(check, "aria-label"), "Check: Books $4.00 → $24.00"); // leak-guard: allow (made up)
  assert.equal(await page.locator("table.bv tr.line:has-text('Food') td.status .st-check").count(), 0);
  await page.click(check);
  await page.waitForSelector(".drawer table.charge-lines");
  assert.match(await page.textContent(".drawer h2"), /Books/); // the charge's drawer, not the line's
  await page.keyboard.press("Escape");
  // the line's own drawer says the same first, and leads to the same lines
  await page.click("table.bv tr.line:has-text('Media') td:nth-child(2)");
  await page.waitForSelector(".drawer .alert.check");
  assert.match(await page.textContent(".drawer .alert.check"), /Books went from \$4\.00 → \$24\.00 at its latest charge/); // leak-guard: allow (made up)
  await page.click(".drawer .alert.check button:has-text('See its charges')");
  await page.waitForSelector(".drawer table.charge-lines");
  // and the other views show it too
  await page.keyboard.press("Escape");
  await page.click(".layout-switch button:has-text('Cards')");
  await page.waitForSelector(".group-card button.st-check");
  await page.click(".layout-switch button:has-text('By kind')");
  await page.waitForSelector(".kind-view button.st-check");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("ending a budget asks once in place, and a budget naming no Line Item says so", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  window.__answers.getBudgetBook = { tracked: [], charges: [], book: { groups: { hobby: 'fun' }, recurring: []," +
      "    days: [[d, 'hobby', 20]], targets: [{ month: m, line_item: 'hobby', priority: 'low', target: 40 }] } };" +
      "  window.__answers.getEditor.line_items = [{ line_item: 'food', group: 'living', priority: 'high' }];" +
      "  window.__answers.getEditor.budgetLines = [{ line: 'hobby', effective: '2001-01-01', line_item: 'hobby', account: ''," +
      "    priority: 'low', rule: 'fixed', amount: '40', per: 'monthly', note: '', in_force: 'yes', in_words: '40.00 a month'," +
      "    this_month: '40', last_12_months: '0', scheduled: '', spends_from: 'hobby' }];" +
      "})();",
  );
  await page.click("table.bv tr.line:has-text('Hobby') td:nth-child(2)");
  await page.waitForSelector(".drawer form");
  assert.match(await page.textContent(".drawer .field-note"), /hobby isn't a Line Item: pick one, or add it under Line Items/);
  await page.fill(".drawer label:has-text('From') input", "2001-06-01");
  await page.click(".drawer button:has-text('End budget')");
  assert.deepEqual(await staged(page), []); // the first click only asks
  assert.equal(await page.textContent(".drawer button.danger.asking"), "End it on Jun 1, 2001?");
  await page.click(".drawer button.danger.asking");
  assert.deepEqual(await staged(page), ["budget hobby: ends 2001-06-01"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with no flows yet, coming back to Cashflow says so again and asks for no period", async () => {
  const page = await open("");
  await page.click("#view-flows");
  await page.waitForSelector("#chart:has-text('No flows yet')");
  await page.click("#view-budget");
  await page.click("#view-flows");
  await page.waitForSelector("#chart:has-text('No flows yet')");
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "getFlows").length), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a check compute published: its words on the row, its evidence a click away, and Looks right settles it here", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  window.__answers.getBudgetBook = { tracked: [], charges: [], checks: [{ check: 'target_high|hobby|t9', kind: 'target_high'," +
      "    about: 'hobby', line_item: 'hobby', label: 'Budget $55.00, usually $20.00'," + // leak-guard: allow (made up)
      "    detail: 'Its budget this month is well above a usual month. If that was a one-off, mark it so.', open: 'txn:t9' }]," +
      "    book: { groups: { hobby: 'fun', food: 'living' }, recurring: [], days: [[d, 'hobby', 20], [d, 'food', 20]]," +
      "      targets: [{ month: m, line_item: 'hobby', priority: 'low', target: 55 }, { month: m, line_item: 'food', priority: 'high', target: 60 }] } };" +
      "  window.__answers.getTransaction = null;" +
      "})();",
  );
  const check = "table.bv tr.line:has-text('Hobby') td.status button.st-check";
  await page.waitForSelector(check);
  assert.equal(await page.textContent(check), "Budget $55.00, usually $20.00"); // leak-guard: allow (made up)
  await page.click(check); // opens the line it rests on
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "getTransaction" && c.args[0] === "t9"));
  await page.click("#view-budget");
  await page.click("table.bv tr.line:has-text('Hobby') td:nth-child(2)");
  await page.waitForSelector(".drawer .alert.check");
  assert.match(await page.textContent(".drawer .alert.check"), /well above a usual month/);
  await page.click(".drawer .alert.check button:has-text('Looks right')");
  assert.deepEqual(await staged(page), ["Hobby: Budget $55.00, usually $20.00, looks right"]); // leak-guard: allow (made up)
  await page.waitForSelector(".drawer .alert.check.settled");
  assert.equal(await page.locator(check).count(), 0); // the row no longer asks
  await page.click(".drawer .alert.check button:has-text('Check it again')"); // not saved yet: undone
  assert.deepEqual(await staged(page), []);
  await page.waitForSelector(check);
  await page.click(".drawer .alert.check button:has-text('Looks right')");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [{ kind: "looks_right", check: "target_high|hobby|t9", looks_right: "yes" }]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the status page says what answers a card, lists the warnings no card speaks for, and names both releases", async () => {
  const note =
    "These views are 0.2.0 and the reports were made by engine 0.1.0, so what is new here may be empty. " +
    "Run all in the engine notebook: it installs the newest tagged release.";
  const page = await open(
    `window.__answers.getInvestments = ${JSON.stringify(INVESTMENTS)};` +
      "window.__answers.getTransaction = null;" +
      "window.__answers.getStatus.attention = [" +
      "  { key: 'stubs_missing', label: 'pay deposit has no stub', count: 1, note: '', detail: [], flags: [], action: ''," +
      "    items: [{ title: 'sam, Acme Widgets', date: '2001-02-28', detail: 'paid 90.00 into checking', link: 'txn:t9' }] }," +
      "  { key: 'funds_unclassified', label: 'held fund has no asset class', count: 1, note: '', detail: [], flags: []," +
      "    action: 'view:investments/accounts', items: [{ title: 'WILLX', detail: '30 in a_brokerage' }] }];" +
      "window.__answers.getStatus.warnings = [{ stage: 'compute', level: 'WARN', line: 'lots: a vest is missing' }];" +
      `window.__answers.getStatus.versions = { engine: '0.1.0', views: '0.2.0', note: ${JSON.stringify(note)} };`,
  );
  await page.waitForSelector("#status-attention .attention.warnings");
  assert.equal(await page.textContent("#status-title"), "2 things need you");
  // which release made the reports, which these views are, and what to do about the difference
  const chips = await page.locator("#status-runs .chip").allTextContents();
  assert.deepEqual(chips.slice(-2), ["Engine 0.1.0", "Views 0.2.0"]);
  assert.equal(await page.textContent("#status-versions"), note);
  // each card says what answers it
  const cards = page.locator("#status-attention .attention");
  assert.match(await cards.nth(0).textContent(), /Download each stub from payroll into the inbox, then run\./);
  assert.match(await cards.nth(0).textContent(), /sam, Acme WidgetsFeb 28, 2001: paid 90\.00 into checking/); // the day in words
  assert.match(await cards.nth(1).textContent(), /leave a fund out until it has a class\. Set it under Accounts/);
  // a warning with no card is on the page as the engine said it, with the way to it in the log
  assert.match(await page.textContent(".attention.warnings"), /^1other warning in the last run.*lots: a vest is missingCompute/);
  await page.click(".attention.warnings button:has-text('Open the engine log')");
  assert.equal(await page.isVisible("#status-log"), true);
  await page.click("#status-tabs button[data-tab='overview']");
  // a deposit with no stub opens its own line, where its Line Item is changed
  await page.click(".attention button.thing-link");
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "getTransaction" && c.args[0] === "t9"));
  // and the fund card opens Investments at its accounts, where a class is set
  await page.click("#view-status");
  await page.click(".attention button:has-text('Open Investments')");
  await page.waitForSelector("#investments-body .subtabs");
  assert.equal(await page.getAttribute("#investments-body .subtabs button:has-text('Accounts')", "aria-pressed"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with no card, a warning in the last run is what the status page leads with", async () => {
  const page = await open(
    "window.__answers.getStatus.warnings = [{ stage: 'run', level: 'ERROR', line: 'summary: 1 of 2 stages done' }," +
      "  { stage: 'compute', level: 'WARN', line: 'lots: a vest is missing' }];",
  );
  await page.waitForSelector("#status-attention .attention.warnings");
  assert.equal(await page.textContent("#status-title"), "2 warnings to read");
  assert.equal(await page.locator("#status-attention .attention.clear").count(), 0); // not all clear
  assert.match(await page.textContent(".attention.warnings"), /summary: 1 of 2 stages doneRun, an error/);
  assert.equal(await page.isHidden("#status-versions"), true); // no release known: nothing said
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a check on the Status page opens its Line Item's drawer on the Budget page", async () => {
  const page = await open(
    "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  var c = { check: 'target_high|hobby|t9', kind: 'target_high', about: 'hobby', line_item: 'hobby'," +
      "    label: 'Budget $55.00, usually $20.00', detail: 'Its budget this month is well above a usual month.', open: 'txn:t9' };" + // leak-guard: allow (made up)
      "  window.__answers.getStatus.attention = [{ key: 'budget_checks', label: 'thing to check on the Budget page', count: 1," +
      "    note: '', detail: [], flags: [], action: 'view:budget', items: [{ title: c.label, detail: c.detail, link: 'budget:hobby' }] }];" +
      "  window.__answers.getBudgetBook = { tracked: [], charges: [], checks: [c], book: { groups: { hobby: 'fun' }, recurring: []," +
      "    days: [[d, 'hobby', 20]], targets: [{ month: m, line_item: 'hobby', priority: 'low', target: 55 }] } };" +
      "})();",
  );
  await page.waitForSelector(".attention button.thing-link");
  await page.click(".attention button.thing-link");
  await page.waitForSelector(".drawer .alert.check");
  assert.match(await page.textContent(".drawer h2"), /Hobby/);
  assert.equal(await page.getAttribute("#view-budget", "aria-pressed"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a charge that changed price, on the Status page, opens that charge's drawer and stays open on a redraw", async () => {
  const page = await open(
    "var sub = { key: 'PAGE TURNER BOOKS', marked: 'yes', status: 'price changed', cadence: 'monthly', charges: '3'," +
      "  last: '2001-06-03', latest: '15', previous: '4', yearly: '180', line_item: 'media', example: 'PAGE TURNER BOOKS'," +
      "  note: '', includes: '', merged: '', name: 'Books', line: '' };" +
      "window.__answers.getEditor.subscriptions = [sub];" +
      "window.__answers.getBudgetBook.tracked = [sub];" +
      "window.__answers.getBudgetBook.charges = [{ key: 'PAGE TURNER BOOKS', txn_id: 't4', date: '2001-06-03', spend: 15," +
      "  payee: 'PAGE TURNER BOOKS', counts: true, why: 'sets the latest price' }, { key: 'PAGE TURNER BOOKS', txn_id: 't3'," +
      "  date: '2001-05-03', spend: 4, payee: 'PAGE TURNER BOOKS', counts: true, why: '' }];" +
      "window.__answers.getStatus.attention = [{ key: 'subscription_price_changes', label: 'recurring charge changed price', count: 1," +
      "  note: '', detail: [], flags: [], action: 'view:recurring', items: [{ title: 'PAGE TURNER BOOKS'," +
      "  detail: 'Now 15.00, was 4.00 (+275%) from 2001-06-03', link: 'charge:PAGE TURNER BOOKS' }] }];", // leak-guard: allow (made up)
  );
  await page.waitForSelector(".attention button.thing-link");
  await page.click(".attention button.thing-link");
  await page.waitForSelector(".drawer table.charge-lines");
  assert.equal(await page.textContent(".drawer h2"), "Books");
  assert.equal(await page.getAttribute("#budget-tabs button[data-tab='recurring']", "aria-pressed"), "true");
  // marking the line that set the price redraws the page under it; the charge stays open
  await page.click(".drawer tr[data-txn='t4'] button");
  await page.click(".drawer tr[data-txn='t4'] button"); // and back
  await page.evaluate(() => drawBudgetPage());
  await page.waitForSelector(".drawer table.charge-lines");
  await page.keyboard.press("Escape"); // closed, it stays closed
  await page.evaluate(() => drawBudgetPage());
  assert.equal(await page.locator(".drawer").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a floating line shows its working, a month's lines, and what marking one off will do", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7), d = m + '-01';" +
      "  var back = function (n) { var t = new Date(m + '-15'); t.setMonth(t.getMonth() - n); return t.toISOString().slice(0, 7); };" +
      "  var spends = [40, 90, 50, 0], inputs = [4, 3, 2, 1].map(function (n, i) {" +
      "    return { month: m, line: 'petrol', line_item: 'petrol', rule: 'trailing', input: back(n), spend: spends[i]," +
      "      left_out: i === 0 ? 5 : 0, mean: 45, spread: 37.0, sigma: 0.25, value: 54.25 }; });" +
      "  window.__july = back(3);" +
      "  window.__answers.getBudgetBook = { tracked: [], charges: [], checks: [], inputs: inputs," +
      "    book: { groups: { petrol: 'commute' }, recurring: [], days: [[d, 'petrol', 20]]," +
      "      targets: [{ month: m, line_item: 'petrol', priority: 'high', target: 54.25 }] } };" +
      "  window.__answers.getEditor.budgetLines = [{ line: 'petrol', effective: '2001-01-01', line_item: 'petrol', account: ''," +
      "    priority: 'high', rule: 'trailing', amount: '', per: 'monthly', note: '', in_force: 'yes', in_words: 'from the last 4 months'," +
      "    this_month: '54.25', last_12_months: '0', scheduled: '', spends_from: 'petrol' }];" +
      "  window.__answers.getLines = [" +
      "    { id: 't7', date: back(3) + '-20', account: 'a1', payee: 'BLUE PUMP FUEL', line_item: 'petrol', amount: -60, split: ''," +
      "      items: [], key: 'BLUE PUMP FUEL', note: '', one_off: false }," +
      "    { id: 't6', date: back(3) + '-05', account: 'a1', payee: 'BLUE PUMP FUEL', line_item: 'petrol', amount: -30, split: ''," +
      "      items: [], key: 'BLUE PUMP FUEL', note: '', one_off: false }];" +
      "})();",
  );
  await page.click("table.bv tr.line:has-text('Petrol') td:nth-child(2)");
  await page.waitForSelector(".drawer .working");
  assert.match(await page.textContent(".drawer .working h4"), /^How \w+ \d{4}'s budget was worked out$/);
  const months = () =>
    page.$$eval(".drawer .working-months > tr[data-month]", (rs) =>
      rs.map((r) => [r.querySelector("td.spend").textContent, r.querySelector("td.about").textContent, r.className]),
    );
  assert.deepEqual(await months(), [
    ["$40.00", "$5.00 marked one-off, left out", ""], // leak-guard: allow (made up)
    ["$90.00", "The most of these months", "most"], // leak-guard: allow (made up)
    ["$50.00", "", ""], // leak-guard: allow (made up)
    ["$0.00", "", ""], // leak-guard: allow (made up)
  ]);
  assert.equal(await page.textContent(".drawer .working-sum"), "Average $45.00, plus a quarter of $37.00: $54.25."); // leak-guard: allow (made up)
  // the big month's lines, the most spent first, each with the fix
  const july = await page.evaluate(() => window.__july);
  await page.click(`.drawer .working-months tr[data-month='${july}'] button:has-text('Its Transactions')`);
  await page.waitForSelector(".drawer .working tr.month-lines tr[data-txn='t7']");
  assert.deepEqual(await page.$$eval(".drawer .working tr.month-lines tr[data-txn]", (rs) => rs.map((r) => r.dataset.txn)), [
    "t7",
    "t6",
  ]);
  assert.equal(await page.locator(".drawer .working-after").count(), 0); // nothing in hand, nothing to preview
  await page.click(".drawer .working tr[data-txn='t7'] button:has-text('One-off')");
  assert.deepEqual(await staged(page), [`Petrol: the $60.00 Transaction of ${july}-20 is a one-off`]); // leak-guard: allow (made up)
  // July drops to 30: the average of 40, 30, 50 and 0 is 30, plus a quarter of their spread
  const v = [40, 30, 50, 0],
    mean = 30,
    sd = Math.sqrt(v.reduce((t, x) => t + (x - mean) ** 2, 0) / 3);
  const about = "$" + (mean + 0.25 * sd).toFixed(2);
  assert.equal(
    await page.textContent(".drawer .working-after"),
    `After the next run, about ${about} (down $${(54.25 - mean - 0.25 * sd).toFixed(2)}), with 1 change to its Transactions in hand.`,
  );
  assert.equal(await page.getAttribute(".drawer .working tr[data-txn='t7']", "class"), "left-out");
  await page.click(".drawer .working tr[data-txn='t7'] button:has-text('Count it')"); // changed my mind
  assert.deepEqual(await staged(page), []);
  assert.equal(await page.locator(".drawer .working-after").count(), 0);
  await page.click(".drawer .working tr[data-txn='t7'] button:has-text('One-off')");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [{ kind: "line", txn_id: "t7", field: "one_off", value: "TRUE" }]);
  // saved but not run: still counted as in hand, so the preview stays
  await page.waitForSelector(".drawer .working-after");
  // the whole window came in one read: opening another month asks for nothing more
  await page.click(".drawer .working-months tr[data-month]:first-child button:has-text('Its Transactions')");
  await page.waitForSelector(".drawer .working tr.month-lines .line-list, .drawer .working tr.month-lines .support");
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "getLines").length), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

const SANKEY = // a Sankey that keeps its select handler and selection, so a test can click a node
  "window.google.visualization = { DataTable: function () { this.addColumn = function () {}; this.addRows = function () {}; }," +
  "  Sankey: function () { var me = this; window.__sankey = me; me.draw = function () {}; me.picked = [];" +
  "    me.getSelection = function () { return me.picked; }; }," +
  "  events: { addListener: function (chart, ev, f) { chart.onselect = f; } } };";

const FLOWS =
  "window.__answers.getPeriods = ['2001-10', '2001', '2001 monthly average'];" +
  "window.__answers.getFlows = { rows: [['accounts', 'food', 80], ['accounts', 'hobby', 20]], dropped: []," +
  "  totals: [{ name: 'accounts', into: 0, out: 100, total: 100 }, { name: 'food', into: 80, out: 0, total: 80 }," +
  "    { name: 'hobby', into: 20, out: 0, total: 20 }]," +
  "  summary: { income: [], other: [], taxes: [], benefits: [], savings: [], deductions: [], stock: [], earned: 0, stockTax: 0," +
  "    went: [{ name: 'food', amount: 80 }, { name: 'hobby', amount: 20 }], through: [] } };" +
  "window.__answers.getLines = [{ id: 't1', date: '2001-10-04', account: 'a1', payee: 'ACME GROCER', line_item: 'food', amount: -50," +
  "    split: '', items: [], key: 'ACME GROCER', note: '', one_off: false }," +
  "  { id: 't2', date: '2001-10-09', account: 'a1', payee: 'WILLOW ST', line_item: 'food', amount: -30, split: '', items: []," +
  "    key: 'WILLOW ST', note: '', one_off: false }];" +
  "window.__answers.getEditor.line_items = [{ line_item: 'food', group: 'living', priority: 'high' }," +
  "  { line_item: 'household', group: 'home', priority: 'medium' }];";

test("the table keeps cash and stock apart, and taxes, benefits and savings in cards of their own", async () => {
  const page = await open(
    SANKEY +
      FLOWS +
      "Object.assign(window.__answers.getFlows.summary, {" +
      "  income: [{ name: 'salary and bonus (alex)', amount: 400 }], earned: 1400, stockTax: 320," +
      "  taxes: [{ name: 'federal tax', amount: 50 }]," +
      "  benefits: [{ name: 'Medical', amount: 30, parts: [{ name: 'Medical (alex, pre-tax)', amount: 30 }] }]," +
      "  savings: [{ name: '401(k) pre-tax (alex)', amount: 40, parts: [{ name: 'Bonus 401K Pre (alex, pre-tax)', amount: 25 }," +
      "    { name: '401K Pretax (alex, pre-tax)', amount: 15 }] }]," +
      "  stock: [{ name: 'vested (alex)', amount: 1000 }, { name: 'withheld for taxes, in shares', amount: -320 }," +
      "    { name: 'shares kept', amount: 680 }, { name: 'sold', amount: -900 }, { name: 'gain on sales', amount: 20 }," +
      "    { name: 'shares drawn down', amount: 200 }] });",
  );
  await page.click("#view-flows");
  await page.click("#flows-tabs button[data-tab='table']");
  await page.waitForSelector("#flow-stock");
  const heads = await page.$$eval("#flow-summary .flow-column h2", (hs) => hs.map((h) => h.textContent));
  assert.deepEqual(heads, ["Income, in cash", "Taxes, on cash pay", "Benefits", "Retirement and HSA", "Went to", "Stock"]);
  assert.match(await page.textContent(".flow-column.came"), /With the stock that vested, \$1,400 was earned in all\./); // leak-guard: allow (made up)
  assert.match(await page.textContent(".flow-column.taxes"), /And \$320 was withheld from vests, in shares: see Stock\./); // leak-guard: allow (made up)
  const stock = await page.$$eval("#flow-stock .flow-items li", (ls) => ls.map((l) => l.textContent));
  assert.deepEqual(stock, [
    "vested (alex)$1,000", // leak-guard: allow (made up)
    "withheld for taxes, in shares-$320", // leak-guard: allow (made up)
    "shares kept$680", // leak-guard: allow (made up)
    "sold-$900", // leak-guard: allow (made up)
    "gain on sales$20", // leak-guard: allow (made up)
    "shares drawn down$200", // leak-guard: allow (made up)
  ]);
  // a saving made of two of the stub's lines opens to them; a benefit that is one line of its own name does not
  const saved = page.locator(".flow-column.put-away li.opens");
  assert.equal(await saved.getAttribute("aria-expanded"), "false");
  await saved.click();
  assert.equal(await saved.getAttribute("aria-expanded"), "true");
  assert.deepEqual(await page.$$eval(".flow-column.put-away .flow-parts li", (ls) => ls.map((l) => l.textContent)), [
    "Bonus 401K Pre (alex, pre-tax)$25", // leak-guard: allow (made up)
    "401K Pretax (alex, pre-tax)$15", // leak-guard: allow (made up)
  ]);
  await saved.press("Enter");
  assert.equal(await saved.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(".flow-column.taxes li.opens").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("where money went opens its Transactions, from the table or the chart, each with its fixes", async () => {
  const page = await open(
    SANKEY +
      FLOWS +
      "window.__answers.getSearch = { lines: [], groups: { food: 'food' }, line_items: ['food'], charges: [], ascribed: true };",
  );
  await page.click("#view-flows");
  await page.click("#flows-tabs button[data-tab='table']");
  await page.waitForSelector(".flow-column.went li.opens");
  await page.click(".flow-column.went li.opens:has-text('food')");
  await page.waitForSelector(".drawer .line-list tr[data-txn='t1']");
  assert.match(await page.textContent(".drawer h2"), /Food/);
  const asked = await page.evaluate(() => window.__calls.filter((c) => c.name === "getLines").map((c) => c.args));
  assert.deepEqual(asked, [["2001-10-01", "2001-10-31", [], ["food"], []]]); // the page opens by Group
  // move a line to another Line Item: the Line Items load only now, and the move is undone in place
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "getEditor").length), 0);
  await page.click(".drawer tr[data-txn='t2'] button:has-text('Move')");
  await page.waitForSelector(".drawer tr.move-row select"); // the picker's own row, under the line
  await page.selectOption(".drawer tr.move-row select", "household");
  await page.click(".drawer tr.move-row button:has-text('Move it')");
  assert.deepEqual(await staged(page), ["Food: the $30.00 Transaction of 2001-10-09 moves to Household"]); // leak-guard: allow (made up)
  assert.match(await page.textContent(".drawer tr[data-txn='t2']"), /Moves to Household after the next run/);
  await page.click(".drawer tr[data-txn='t2'] button:has-text('Undo move')");
  assert.deepEqual(await staged(page), []);
  await page.keyboard.press("Escape");
  // the chart: a click on where money went opens the same lines, from the page's copy
  await page.click("#flows-tabs button[data-tab='sankey']");
  await page.evaluate(() => {
    window.__sankey.picked = [{ name: "Food  $80" }]; // leak-guard: allow (made up)
    window.__sankey.onselect();
  });
  await page.waitForSelector(".drawer .line-list tr[data-txn='t1']");
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "getLines").length), 1); // cached
  // the same lines in Search, to group, total or change together: the Group and the month as chips
  await page.click(".drawer button:has-text('Find these Transactions in Search')");
  await page.waitForSelector("#flows-search:not([hidden]) .search-chips .fchip");
  assert.deepEqual(await page.$$eval("#flows-search .search-chips .fchip", (c) => c.map((x) => x.textContent)), ["Group^food$"]);
  assert.match(await page.textContent("#flows-search .search-datechip"), /^October 2001/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a year's monthly average opens the year's Transactions and says so", async () => {
  const page = await open(SANKEY + FLOWS);
  await page.click("#view-flows");
  await page.click("#period .search-datechip"); // the chip, its menu a column per kind of period
  await page.click("#period .search-dmenu button[data-period='2001 monthly average']");
  await page.click("#flows-tabs button[data-tab='table']");
  await page.click(".flow-column.went li.opens:has-text('food')");
  await page.waitForSelector(".drawer .line-list");
  assert.match(await page.textContent(".drawer"), /These are the year's Transactions; the average is a twelfth of them/);
  const asked = await page.evaluate(() => window.__calls.filter((c) => c.name === "getLines").map((c) => c.args));
  assert.deepEqual(asked, [["2001-01-01", "2001-12-31", [], ["food"], []]]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a setting a number uses is changed beside it: the tax plan's target, a retirement assumption", async () => {
  const line = (key, label, value) => ({ form: "Form 1040", line: key, key, label, value, filed: null });
  const plan = {
    year: "2001",
    return: "federal",
    person: "alex",
    employer: "Acme Widgets",
    paychecks_left: "4",
    vest_rate: "0.35",
    projected: "-10",
    target: "50",
    current_extra: "0",
    suggested_extra: "5",
    lands_at: "50",
    penalty_free: "TRUE",
    note: "",
  };
  const law = [
    {
      year: "2001",
      item: "hsa_family",
      value: "8000",
      document: "Rev. Proc. 2000-1",
      page: "2",
      quote: "family coverage is 8,000",
      record: "https://example.test/doc",
    }, // leak-guard: allow (made up)
    {
      year: "2001",
      item: "addl_medicare_rate",
      value: "0.009",
      document: "Instructions for Form 8959",
      page: "1",
      quote: "",
      record: "",
    },
  ];
  const page = await open(
    "window.__answers.getTaxes = " +
      JSON.stringify({
        years: [{ year: "2001", filed: false, forms: { "Form 1040": [line("24", "Total tax", 90)] } }],
        plan: [plan],
        // the stubs show which job withholds from supplemental pay: an election is recorded with that job
        rates: [{ person: "alex", employer: "Acme Widgets", from: "2001-01-10", rate: "0.35", source: "stub" }],
        accounts: [],
        notes: [],
        filed: {},
        history: [],
        totals: [],
        law,
      }) +
      ";" +
      "window.__answers.getEditor.parameters = [{ key: 'target_refund', value: '50', source: 'ledger' }];",
  );
  await page.click("#view-taxes");
  await page.waitForSelector("#taxes-body .plan-settings");
  const refund = "#taxes-body .setting-control[data-setting='target_refund']";
  assert.match(await page.textContent(refund), /target_refund/);
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "getEditor").length), 0); // not until needed
  await page.click(refund + " button:has-text('Change')");
  await page.waitForSelector(refund + " input");
  assert.equal(await page.inputValue(refund + " input"), "50");
  await page.fill(refund + " input", "40");
  await page.click(refund + " button:has-text('Keep')");
  assert.deepEqual(await staged(page), ["setting target_refund = 40"]);
  assert.match(await page.textContent(refund), /set to 40, waiting to be saved/);
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [{ kind: "parameter", key: "target_refund", value: "40", was: { value: "50" } }]);
  // a setting not in the ledger yet is a new one: no was
  // the rate vests are withheld at is an election from a day, kept with its history
  // the editor's data is loaded by now. Recording an election is rare, so its form comes when it is asked for
  await page.waitForSelector("#vest-elections button[data-asks='vest-elections-form']");
  assert.equal(await page.locator("#vest-elections form").count(), 0);
  assert.match(await page.textContent("#vest-elections"), /read from your pay stubs, so there is nothing to keep up/);
  await page.click("#vest-elections button:has-text('Record an election')");
  assert.match(await page.textContent("#vest-elections"), /Recorded with Alex's job at Acme Widgets\./);
  await page.click("#vest-elections button:has-text('Keep')");
  assert.match(await page.textContent("#vest-elections .error"), /Give the day it starts and the rate as a percent/);
  await page.fill("#vest-elections input[type=date]", "2001-02-03");
  await page.fill("#vest-elections input[type=number]", "30");
  await page.click("#vest-elections button:has-text('Keep')");
  assert.deepEqual(await staged(page), ["supplemental pay withheld at 30% from 2001-02-03"]);
  const kept = await page.evaluate(() => Object.values(staged).map((x) => x.edit));
  assert.deepEqual(kept, [
    { kind: "election", person: "alex", employer: "Acme Widgets", effective: "2001-02-03", rate: "0.3", was: null },
  ]);
  assert.match(await page.textContent("#vest-elections .election-list"), /30% from Feb 3, 2001, in force from then on/);
  // the law behind the numbers: closed, drawn only when opened
  assert.equal(await page.locator("#taxes-body details.law table").count(), 0);
  await page.click("#taxes-body details.law summary");
  await page.waitForSelector("#taxes-body details.law table");
  assert.deepEqual(
    await page.$$eval("#taxes-body details.law tr", (rs) => rs.map((r) => [...r.children].slice(0, 2).map((c) => c.textContent))),
    [
      ["addl medicare rate", "0.90%"],
      ["hsa family", "$8,000"], // leak-guard: allow (made up)
    ],
  );
  assert.equal(
    await page.getAttribute("#taxes-body details.law tr[data-item='hsa_family'] a", "href"),
    "https://example.test/doc",
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a retirement assumption's setting is changed beside it", async () => {
  const page = await open(`window.__answers.getRetirement = ${JSON.stringify(RETIREMENT)};
                           window.__answers.getEditor.parameterHistory = [
                             { key: 'retirement_spending:kids', n: '1', value: '0 from 2030', source: 'seed' },
                             { key: 'retirement_spending:kids', n: '2', value: '0 from 2032', source: 'web 2026-10-01' }];
                           window.__location = { parameter: { view: 'retirement', tab: 'assumptions' } };`);
  const kids = "#retirement-body .setting-control[data-setting='retirement_spending:kids']";
  await page.waitForSelector(kids);
  await page.click(kids + " button:has-text('Change')");
  await page.waitForSelector(kids + " input");
  assert.equal(await page.inputValue(kids + " input"), "0 from 2032");
  // what it was before, beside the change: an old value can be checked or put back
  assert.deepEqual(await page.$$eval(kids + " .setting-history li", (lis) => lis.map((li) => li.textContent)), [
    "0 from 2032 from the views, Oct 1, 2026, in force",
    "0 from 2030 when the ledger was set up",
  ]);
  await page.fill(kids + " input", "0 from 2033");
  await page.click(kids + " button:has-text('Keep')");
  assert.deepEqual(await staged(page), ["setting retirement_spending:kids = 0 from 2033"]);
  await page.click(kids + " button:has-text('Change')");
  await page.click(kids + " button:has-text('Undo')");
  assert.deepEqual(await staged(page), []);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("performance: ten years of a household's spending draws and redraws quickly", async () => {
  // about four times the household's real data (daily_actuals, budget targets, two years of floating workings),
  // so a change that makes the page's work grow badly with the data fails here before anyone feels it. Generous
  // limits: a slow CI machine passes, a quadratic loop does not.
  const page = await open(`(function () {
    var cats = [], groups = {}, days = [], targets = [], inputs = [];
    for (var i = 0; i < 60; i++) { cats.push("cat" + i); groups["cat" + i] = "group" + (i % 8); }
    var end = new Date(), d = new Date(Date.UTC(end.getUTCFullYear() - 10, end.getUTCMonth(), 1));
    for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      var day = d.toISOString().slice(0, 10);
      for (var k = 0; k < 15; k++) days.push([day, cats[(d.getUTCDate() * 7 + k * 13) % 60], 5 + ((k * 37) % 90)]);
      if (day.slice(8) === "01") cats.forEach(function (c) { targets.push({ month: day.slice(0, 7), line_item: c, priority: "medium", target: 300 }); });
    }
    // a budget line for each: some set per year and some annual funds, judged on their year, the rest monthly
    window.__answers.getEditor.budgetLines = cats.map(function (c, i) {
      return { line: c, effective: "2001-01-01", line_item: c, account: "", priority: "medium", rule: i < 15 && i >= 10 ? "sinking_fund" : i < 30 && i >= 15 ? "trailing" : "fixed",
        amount: "1200", per: i < 10 ? "annually" : "monthly", note: "", in_force: "yes", in_words: "x", this_month: "", last_12_months: "0", scheduled: "", spends_from: c };
    });
    var grants = [], months = [];
    for (var g = 0; g < 20; g++) {
      grants.push({ grant_id: "g" + g, symbol: "ACME", award_type: g % 5 ? "RSU" : "OPTION", award_date: "2022-01-01", grant_price: g % 5 ? null : 40,
        price_from: "", granted: 480, vested: 240, unvested: 240, next_vest: "2026-12-25", last_vest: "2030-12-25" });
      for (var m = 0; m < 48; m++) {
        var y = 2022 + Math.floor((m + g) / 12), mo = ((m + g) % 12) + 1;
        months.push({ month: y + "-" + (mo < 10 ? "0" : "") + mo, grant_id: "g" + g, symbol: "ACME", shares: 10, price: 50, value: 500, basis: "latest" });
      }
    }
    months.sort(function (a, b) { return a.month < b.month ? -1 : 1; });
    window.__answers.getEquity = { symbols: [{ symbol: "ACME", price: 50, price_date: "2026-11-12", held: 3000, basis: 90000, value: 150000,
      gain: 60000, unvested: 4800, unvested_value: 200000 }], grants: grants, months: months, range: 0.2, rangeSet: null };
    window.__answers.getBudgetBook = { tracked: [], charges: [], checks: [], inputs: inputs, book: { groups: groups, recurring: [], days: days, targets: targets } };
    // ten years of lines to search: about 20,000, each with every field
    var lines = [], payees = ["ACME GROCER", "BLUE PUMP FUEL", "PAGE TURNER BOOKS", "QUILL & INK", "WILLOW ST"];
    for (var n = 0; n < 20000; n++) {
      var when = new Date(end.getTime() - n * 4 * 3600 * 1000).toISOString().slice(0, 10), p = n % 5;
      lines.push({ id: "t" + n, date: when, account: n % 3 ? "card" : "checking", payee: payees[p], raw: payees[p] + " #" + (1000 + (n % 900)),
        amount: -((n * 37) % 90) - 1, line_item: cats[n % 60], split: n % 17 ? "" : "cat1 -5.00; cat2 -1.00", items: "", key: payees[p],
        note: n % 11 ? "" : "made up", oneOff: n % 13 === 0, decidedBy: "rule", status: "decided", recurring: p === 2 ? payees[2] : "",
        recurringName: p === 2 ? "Book club" : "", recurringCounts: true, source: "csv", doc: "d" + (n % 40) });
    }
    window.__answers.getSearch = { lines: lines, groups: groups, line_items: cats, charges: [] };
    window.__location = { parameter: { view: "budget" } };
  })();`);
  await page.waitForSelector("table.bv tr.line");
  const timing = await page.evaluate(() => {
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) drawBudgetPage();
    const draw = (performance.now() - t0) / 10;
    const t1 = performance.now();
    for (let i = 0; i < 10; i++)
      budgetView(budget.data.book, budget.period, budget.compare, budget.sameWeeks, budget.through || "");
    return { draw, view: (performance.now() - t1) / 10, rows: document.querySelectorAll("table.bv tr").length };
  });
  assert.ok(timing.rows > 60, "the table drew its Transactions");
  assert.ok(timing.draw < 250, `a full redraw took ${Math.round(timing.draw)} ms`);
  assert.ok(timing.view < 120, `shaping the period took ${Math.round(timing.view)} ms`);
  // the Equity page with twenty grants vesting over four years each
  await page.click("#view-pay");
  await page.click("#group-tabs button[data-tab='equity']");
  await page.waitForSelector("#equity-body .vesting-chart");
  const equity = await page.evaluate(() => {
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) drawEquity();
    return (performance.now() - t0) / 10;
  });
  assert.ok(equity < 100, `the Equity page took ${Math.round(equity)} ms`);
  // spending over time: ten years of months, all eight Groups, and a Group opened into its Line Items
  await page.click("#view-flows");
  await page.click("#flows-tabs button:has-text('Over time')");
  await page.click("#flows-overtime .search-datechip");
  await page.click("#flows-overtime .search-dmenu button.row:has-text('All time')");
  await page.click("#flows-overtime .search-dmenu button:text-is('Apply')");
  await page.waitForSelector("#flows-overtime .spend-bars");
  const overTime = await page.evaluate(() => {
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) drawSpendOverTime();
    spend.by = "line_item";
    for (let i = 0; i < 10; i++) drawSpendOverTime();
    return { ms: (performance.now() - t0) / 20, bars: document.querySelectorAll("#flows-overtime .spend-month").length };
  });
  assert.ok(overTime.bars > 115, "ten years of months drew");
  assert.ok(overTime.ms < 150, `spending over time took ${Math.round(overTime.ms)} ms`);
  // search: twenty thousand lines filtered by patterns on three fields, sorted and drawn (200 rows at a time)
  await page.click("#view-books");
  await page.click("#edit-tabs button:has-text('Search')");
  await page.waitForSelector("#flows-search .search-table");
  const search = await page.evaluate(() => {
    searchState.range = { unit: "days", days: 4000, end: "today" }; // all ten years
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) {
      searchState.query.text = i % 2 ? { payee: ".*fuel.*", raw: ".*#1\\d{3}", group: "group[0-3]" } : { payee: "acme.*" };
      searchState.sort = i % 2 ? "amount" : "payee";
      drawSearch();
    }
    return { ms: (performance.now() - t0) / 10, rows: document.querySelectorAll("#flows-search .search-row").length };
  });
  assert.equal(search.rows, 200);
  assert.ok(search.ms < 200, `a search took ${Math.round(search.ms)} ms`);
  // what the search bar offers as each letter is typed, over every line
  const typing = await page.evaluate(() => {
    const t0 = performance.now();
    ["a", "ac", "acm", "acme", "Line Item: gro"].forEach((t) => searchSuggest(t, "", searchData.lines, searchData.groups));
    return (performance.now() - t0) / 5;
  });
  assert.ok(typing < 50, `offering what was typed took ${Math.round(typing)} ms`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a projected tax line opens to what it is made of, adding up to it, with the way to each input", async () => {
  const line = (key, label, value) => ({ form: "Form 1040", line: key, key, label, value, filed: null });
  const part = (key, person, employer, kind, amount, detail) => ({ person, employer, part: kind, amount, detail });
  const page = await open(
    "window.__answers.getTaxes = " +
      JSON.stringify({
        years: [
          {
            year: "2001",
            filed: false,
            forms: {
              "Form 1040": [line("1z", "Wages (W-2 box 1)", 90), line("25a", "Withheld, W-2s", 12), line("24", "Total tax", 9)],
            },
          },
        ],
        plan: [],
        accounts: [],
        notes: [],
        filed: {},
        history: [],
        totals: [],
        law: [],
        parts: {
          "2001|1z": [
            part("1z", "alex", "Acme Widgets", "so far", 60, "20 pay stubs through 2001-09-25"),
            part("1z", "alex", "Acme Widgets", "paychecks", 30, "7 more paychecks like the latest"),
          ],
          "2001|25a": [
            part("25a", "alex", "Acme Widgets", "so far", 11.6, "20 pay stubs"),
            part("25a", "alex", "Acme Widgets", "vests", 0.7, "2 vests"),
          ],
        },
      }) +
      ";",
  );
  await page.click("#view-taxes");
  await page.waitForSelector("#taxes-body table.form-lines");
  // a line with parts reads as one that opens; one without stays plain
  assert.equal(await page.locator("#taxes-body button.line-why").count(), 2);
  await page.click("#taxes-body button.line-why:has-text('Wages')");
  await page.waitForSelector("#taxes-body tr.line-parts");
  assert.equal(await page.getAttribute("#taxes-body button.line-why:has-text('Wages')", "aria-expanded"), "true");
  assert.deepEqual(
    await page.$$eval("#taxes-body tr.line-parts table.parts tr", (rs) =>
      rs.map((r) => [r.querySelector(".who div").textContent, r.querySelector(".num").textContent]),
    ),
    [
      ["So far", "$60.00"], // leak-guard: allow (made up)
      ["Paychecks to come", "$30.00"], // leak-guard: allow (made up)
    ],
  );
  assert.equal(await page.textContent("#taxes-body tr.line-parts .parts-sum"), "Adds up to $90.00."); // leak-guard: allow (made up)
  await page.click("#taxes-body button.line-why:has-text('Wages')"); // and closes
  assert.equal(await page.locator("#taxes-body tr.line-parts").count(), 0);
  // a line the return rounds says so
  await page.click("#taxes-body button.line-why:has-text('Withheld')");
  assert.equal(
    await page.textContent("#taxes-body tr.line-parts .parts-sum"),
    "Adds up to $12.30; the return rounds it to $12.00.", // leak-guard: allow (made up)
  );
  // a vest leads to the job behind it
  await page.click("#taxes-body tr.line-parts button:has-text('on Jobs')");
  await page.waitForFunction(() => document.querySelector("#view-pay").getAttribute("aria-pressed") === "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a tax line's estimate is changed where it shows, as the whole figure in place of its parts", async () => {
  const line = (key, label, value) => ({ form: "Form 1040", line: key, key, label, value, filed: null });
  const part = (person, kind, amount, detail) => ({ person, employer: "", part: kind, amount, detail });
  const page = await open(
    "window.__answers.getTaxes = " +
      JSON.stringify({
        years: [
          {
            year: "2001",
            filed: false,
            forms: {
              "Form 1040": [
                line("charity", "Gifts to charity", 50),
                line("mortgage_interest", "mortgage interest", 70),
                line("other_income", "Other income", 30),
              ],
            },
          },
        ],
        plan: [],
        accounts: [],
        notes: [],
        filed: {},
        history: [],
        totals: [],
        law: [],
        parts: {
          "2001|charity": [
            part("", "estimate", 30, "your estimate in return_facts: a"),
            part("", "estimate", 20, "your estimate in return_facts: b"),
          ],
          "2001|mortgage_interest": [
            part("", "loan schedule", 70, "the loan's schedule: the interest in the year's 12 payments"),
          ],
          "2001|other_income": [part("", "last year", 30, "the same as 2000's return, until you change it")],
        },
      }) +
      ";",
  );
  await page.click("#view-taxes");
  await page.click("#taxes-body button.line-why:has-text('Gifts to charity')");
  await page.waitForSelector("#taxes-body tr.line-parts .estimate-control");
  assert.equal(await page.locator("#taxes-body .estimate-control").count(), 1); // one figure, one Change
  await page.click("#taxes-body .estimate-control button:has-text('Change')");
  assert.equal(await page.inputValue("#taxes-body .estimate-control input"), "50"); // its parts added up
  assert.match(await page.textContent("#taxes-body .estimate-control"), /stands in for its 2 parts/);
  await page.fill("#taxes-body .estimate-control input", "words");
  await page.click("#taxes-body .estimate-control button:has-text('Keep')");
  assert.deepEqual(await staged(page), []); // not a number: nothing staged
  await page.fill("#taxes-body .estimate-control input", "$60"); // leak-guard: allow (made up)
  await page.click("#taxes-body .estimate-control button:has-text('Keep')");
  assert.deepEqual(await staged(page), ["your estimate for Gifts to charity, 2001: 60"]);
  const edit = await page.evaluate(() => Object.values(staged)[0].edit);
  assert.deepEqual(edit, { kind: "estimate", year: "2001", key: "charity", value: "60", was: { value: "50" } });
  assert.match(await page.textContent("#taxes-body .estimate-control"), /\$60waiting to be saved/); // leak-guard: allow (made up)
  await page.click("#taxes-body .estimate-control button:has-text('Change')");
  await page.click("#taxes-body .estimate-control button:has-text('Undo')");
  assert.deepEqual(await staged(page), []);
  // a figure the year has no estimate for yet is added below the return, from a form that comes when it is
  // asked for; one it has is changed on its line
  assert.equal(await page.locator("#taxes-body .add-estimate form").count(), 0);
  await page.click("#taxes-body .add-estimate button:has-text('Add your estimate')");
  const offered = await page.$$eval("#taxes-body .add-estimate select option", (os) => os.map((o) => o.value));
  assert.ok(offered.includes("taxable_interest") && !offered.includes("charity"));
  // nor is one a loan's schedule already gives: its line says where it comes from, and has no estimate to change
  assert.ok(!offered.includes("mortgage_interest") && offered.includes("real_estate_tax"));
  await page.click("#taxes-body button.line-why:has-text('mortgage interest')");
  const fromLoan = "#taxes-body tr.line-parts:has-text('loan')";
  const loanRow = await page.textContent(fromLoan);
  assert.match(loanRow, /The loan's schedule\$70\.00the loan's schedule: the interest/); // leak-guard: allow (made up)
  assert.equal(await page.locator(fromLoan + " .estimate-control").count(), 0);
  await page.click("#taxes-body button.line-why:has-text('mortgage interest')");
  // a figure taken from last year's return says so, and is changed on its line: what is kept is the year's
  // first estimate, so it replaces nothing
  assert.ok(!offered.includes("other_income"));
  await page.click("#taxes-body button.line-why:has-text('Other income')");
  const carried = "#taxes-body tr.line-parts:has-text('Last year')";
  assert.match(await page.textContent(carried), /Last year's return\$30\.00the same as 2000's return, until you change it/); // leak-guard: allow (made up)
  await page.click(carried + " .estimate-control button:has-text('Change')");
  await page.fill(carried + " .estimate-control input", "40");
  await page.click(carried + " .estimate-control button:has-text('Keep')");
  assert.deepEqual(await page.evaluate(() => Object.values(staged)[0].edit), {
    kind: "estimate",
    year: "2001",
    key: "other_income",
    value: "40",
    was: null,
  });
  await page.click(carried + " .estimate-control button:has-text('Change')");
  await page.click(carried + " .estimate-control button:has-text('Undo')");
  assert.deepEqual(await staged(page), []);
  await page.click("#taxes-body button.line-why:has-text('Other income')");
  await page.selectOption("#taxes-body .add-estimate select", "taxable_interest");
  await page.fill("#taxes-body .add-estimate input", "25");
  await page.click("#taxes-body .add-estimate button:has-text('Add it')");
  assert.deepEqual(await staged(page), ["your estimate for Taxable interest, 2001: 25"]);
  assert.deepEqual(await page.evaluate(() => Object.values(staged)[0].edit), {
    kind: "estimate",
    year: "2001",
    key: "taxable_interest",
    value: "25",
    was: null,
  });
  assert.match(await page.textContent("#taxes-body .add-estimate"), /Taxable interest: \$25, your estimate waiting to be saved/); // leak-guard: allow (made up)
  assert.equal(await page.locator("#taxes-body .add-estimate form").count(), 0); // kept: the form is put away again
  await page.click("#taxes-body .add-estimate button:has-text('Undo')");
  assert.deepEqual(await staged(page), []);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("equity: shares held and to vest, a range around the last vest's price, each grant's price set in place", async () => {
  const month = (m, grant_id, shares, price, basis) => ({
    month: m,
    grant_id,
    symbol: "ACME",
    shares,
    price,
    value: shares * price,
    basis,
  });
  const page = await open(
    "window.__answers.getEquity = " +
      JSON.stringify({
        symbols: [
          {
            symbol: "ACME",
            price: 50,
            price_date: "2026-11-12",
            held: 30,
            basis: 1200,
            value: 1500,
            gain: 300,
            unvested: 30,
            unvested_value: 1100,
          },
        ],
        grants: [
          {
            grant_id: "g1",
            symbol: "ACME",
            award_type: "RSU",
            award_date: "2025-02-25", // leak-guard: allow (made up)
            grant_price: null,
            price_from: "",
            // a share award with no owner on record is the one job's the stubs show vests at
            person: "alex",
            employer: "Acme Widgets",
            owner_from: "stubs",
          },
          {
            grant_id: "o1",
            symbol: "ACME",
            award_type: "OPTION",
            award_date: "2026-01-10",
            grant_price: 40,
            price_from: "award page",
          },
          // a private company's options: no ticker, and no stub says whose they are
          {
            grant_id: "p1",
            symbol: "",
            award_type: "OPTION",
            award_date: "2026-05-26",
            grant_price: 12,
            price_from: "award page",
          }, // leak-guard: allow (made up)
        ].map((g, i) => ({
          ...g,
          granted: i ? 20 : 80,
          vested: i ? 10 : 60,
          unvested: i ? 10 : 20,
          next_vest: i ? "2027-07-10" : "2026-11-25",
          last_vest: "",
        })),
        months: [
          month("2025-05", "g1", 10, 30, "vested"),
          month("2026-08", "g1", 10, 45, "vested"),
          month("2026-11", "g1", 10, 50, "latest"),
          month("2027-02", "g1", 10, 50, "latest"),
          { ...month("2027-07", "o1", 10, 50, "latest"), value: 100 },
        ],
        range: 0.2,
        rangeSet: null,
      }) +
      "; window.__answers.getEditor.people = [{ person_id: 'sam', name: 'Sam', role: 'adult', birth_date: '', line_items: '' }];" +
      "window.__answers.getEditor.jobs = [" +
      "{ effective: '2026-01-05', person: 'sam', employer: 'Blue Pump Fuel', salary: '90' }," +
      "{ effective: '2020-01-05', person: 'sam', employer: 'Quill & Ink', salary: '80' }," +
      "{ effective: '2019-01-05', person: 'sam', employer: 'QUILL & INK, LLC', salary: '70' }];" +
      "window.__answers.getEditor.recordHistory = [" +
      "{ kind: 'grant_about', id: 'g1', field: 'grant_price', n: '1', value: '25', recorded: '2026-10-01' }," +
      "{ kind: 'grant_about', id: 'g1', field: 'grant_price', n: '2', value: '', recorded: '2026-11-02' }," +
      "{ kind: 'grant_about', id: 'o1', field: 'grant_price', n: '1', value: '9', recorded: '2026-10-01' }];",
  );
  await page.evaluate(() => {
    window.today = () => "2026-11-13"; // the made-up grants' today, so the months vested stay the same
  });
  await page.click("#view-pay");
  await page.click("#group-tabs button[data-tab='equity']");
  await page.waitForSelector("#equity-body .a2-headline");
  assert.equal(await page.textContent("#equity-body .a2-headline"), "30 shares held, 30 shares still to vest");
  assert.match(await page.textContent("#equity-body .a2-eyebrow"), /^ACME at \$50\.00, Nov 12, 2026$/); // leak-guard: allow (made up)
  // one figure and a range in place of a table: what is still to vest at the last vest's price (the latest month
  // valued at its vest's own price), give or take the range, with today's price marked inside it
  const band = "#equity-body .equity-range";
  assert.equal(await page.locator(`${band} table`).count(), 0);
  assert.equal(await page.textContent(`${band} .range-what`), "Still to vest, 30 shares");
  // an option is in the mix, worth nothing under its grant price: the two sides are given apart
  assert.equal(await page.textContent(`${band} .range-figure`), "$950-$230 / +$270"); // leak-guard: allow (made up)
  assert.equal(await page.textContent(`${band} .range-at`), "at the last vest's $45.00 a share (Aug 2026), give or take 20%"); // leak-guard: allow (made up)
  assert.deepEqual(await page.$$eval(`${band} .range-ends > div`, (ds) => ds.map((x) => x.textContent)), [
    "$720at $36.00", // leak-guard: allow (made up)
    "$1,220at $54.00", // leak-guard: allow (made up)
  ]);
  assert.equal(await page.textContent(`${band} .range-today`), "Today, $50.00: $1,100, up 11.1% on the last vest"); // leak-guard: allow (made up)
  assert.equal(await page.$eval(`${band} .range-now`, (x) => x.style.left), "77.8%");
  assert.equal(
    await page.textContent(`${band} .range-held`),
    "Gain on the 30 shares held, over their basis of $1,200: +$150 \u00b1 $270 at the same prices, from -$120 to +$420; today +$300.", // leak-guard: allow (made up)
  );
  // a grant with no price says so; its price is set in place, on the grant's own record
  assert.match(await page.textContent("#equity-body tr[data-grant='g1']"), /No grant price entered/);
  const g1 = "#equity-body .setting-control[data-record='grant_about|g1|grant_price']";
  await page.click(g1 + " button:has-text('Change')");
  await page.waitForSelector(g1 + " input");
  // what the field was before shows where it is changed, newest first, as a setting's history does
  assert.deepEqual(await page.$$eval(g1 + " .setting-history li", (ls) => ls.map((l) => l.textContent)), [
    "(blank) from Nov 2, 2026, in force",
    "25 from Oct 1, 2026",
  ]);
  await page.fill(g1 + " input", "30");
  await page.click(g1 + " button:has-text('Keep')");
  assert.deepEqual(await staged(page), ["grant g1: grant price 30"]);
  // a staged field is undone where it was changed, like a setting, and can be kept again
  await page.click(g1 + " button:has-text('Change')");
  await page.click(g1 + " button:text-is('Undo')");
  assert.deepEqual(await staged(page), []);
  await page.click(g1 + " button:has-text('Change')");
  assert.equal(await page.locator(g1 + " button:text-is('Undo')").count(), 0); // nothing staged: nothing to undo
  await page.fill(g1 + " input", "30");
  await page.click(g1 + " button:has-text('Keep')");
  assert.deepEqual(await staged(page), ["grant g1: grant price 30"]);
  // whose each grant is: the vesting job's as the stubs show, or no one's until it is said
  assert.match(
    await page.textContent("#equity-body tr[data-grant='g1'] .grant-owner"),
    /Alex's, at Acme Widgets, as the pay stubs show/,
  );
  assert.match(await page.textContent("#equity-body tr[data-grant='o1'] .grant-owner"), /No one's yet: say whose it is/);
  // a grant with no ticker has its own section: no price to value it at, its schedule and its owner all the same
  const untraded = "#equity-body .equity-untraded";
  assert.equal(await page.textContent(`${untraded} .a2-headline`), "10 shares still to vest, not publicly traded");
  assert.equal(await page.textContent(`${untraded} .a2-eyebrow`), "No ticker");
  await page.click(`${untraded} tr[data-grant='p1'] .grant-owner summary`);
  // whose it is and the job it came with are one choice, from the jobs the ledger knows: a person's newest
  // first, one entry a job however its employer is spelled
  const whose = `${untraded} [data-record='grant_about|p1|job']`;
  await page.click(`${whose} button:has-text('Change')`);
  const offered = await page.$$eval(`${whose} select option`, (os) => os.map((o) => o.textContent));
  assert.deepEqual(
    offered.filter((o) => !o.startsWith("Alex")),
    ["not set", "Sam at Blue Pump Fuel", "Sam at Quill & Ink"],
  );
  await page.selectOption(`${whose} select`, { label: "Sam at Blue Pump Fuel" });
  await page.click(`${whose} button:text-is('Keep')`);
  assert.deepEqual(await staged(page), ["grant g1: grant price 30", "grant p1: Sam at Blue Pump Fuel"]);
  assert.match(await page.textContent(`${untraded} tr[data-grant='p1'] .grant-owner`), /^Sam's, at Blue Pump Fuel/);
  // the choice is undone where it was made
  await page.click(`${untraded} tr[data-grant='p1'] .grant-owner summary`);
  await page.click(`${whose} button:has-text('Change')`);
  // the job it is set to is the one chosen
  assert.equal(await page.$eval(`${whose} select`, (x) => x.selectedOptions[0].textContent), "Sam at Blue Pump Fuel");
  await page.click(`${whose} button:text-is('Undo')`);
  assert.deepEqual(await staged(page), ["grant g1: grant price 30"]);
  await page.click(`${untraded} tr[data-grant='p1'] .grant-owner summary`);
  await page.click(`${whose} button:has-text('Change')`);
  await page.selectOption(`${whose} select`, { label: "Sam at Blue Pump Fuel" });
  await page.click(`${whose} button:text-is('Keep')`);
  const named = `${untraded} [data-record='grant_about|p1|name']`;
  await page.click(`${untraded} tr[data-grant='p1'] .grant-owner summary`);
  await page.click(`${named} button:has-text('Change')`);
  await page.fill(`${named} input`, "Blue Pump");
  await page.click(`${named} button:text-is('Keep')`);
  assert.equal(await page.textContent(`${untraded} .a2-eyebrow`), "Blue Pump"); // the company's name, once given
  assert.deepEqual(await page.evaluate(() => staged["grant_about|p1"].edit), {
    kind: "grant_about",
    grant_id: "p1",
    person: "sam",
    employer: "Blue Pump Fuel",
    name: "Blue Pump",
    grant_price: "",
    note: "",
    was: null,
  });
  assert.match(await page.textContent("#equity-body tr[data-grant='o1']"), /from the award page.*\$10\.00 a share over it/s); // leak-guard: allow (made up)
  // the range is a setting changed in place, and a change in hand moves the card at once
  const rangeSet = "#equity-body .setting-control[data-setting='equity_price_range']";
  assert.match(await page.textContent(rangeSet), /^20%equity_price_range/);
  await page.click(`${rangeSet} button:has-text('Change')`);
  await page.fill(`${rangeSet} input`, "10%");
  await page.click(`${rangeSet} button:text-is('Keep')`);
  assert.equal(await page.textContent(`${band} .range-at`), "at the last vest's $45.00 a share (Aug 2026), give or take 10%"); // leak-guard: allow (made up)
  assert.match(await page.textContent(`${band} .range-today`), /up 11\.1% on the last vest, outside the range$/);
  assert.equal(await page.$eval(`${band} .range-now`, (x) => x.style.left), "100%");
  assert.match(await page.textContent(rangeSet), /set to 10%, waiting to be saved/);
  await page.click(`${rangeSet} button:has-text('Change')`);
  await page.click(`${rangeSet} button:text-is('Undo')`);
  assert.equal(await page.textContent(`${band} .range-at`), "at the last vest's $45.00 a share (Aug 2026), give or take 20%"); // leak-guard: allow (made up)
  // the months vesting over the grants' lives: a bar a month from the first vest to the last, and as a table
  assert.equal(await page.locator("#equity-body .vesting-chart g.vest-month").count(), 27); // May 2025 to Jul 2027
  await page.hover("#equity-body .vesting-chart g.vest-month >> nth=-1");
  assert.match(await page.textContent("#equity-body .equity-chart .tip"), /^July 2027: \$100o1: 10 shares at \$50\.00$/); // leak-guard: allow (made up)
  await page.click("#equity-body .equity-months summary");
  assert.equal(await page.locator("#equity-body .equity-months tr.past").count(), 2);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("equity: no grants yet says how to add them", async () => {
  const page = await open("window.__answers.getEquity = { symbols: [], grants: [], months: [], range: 0.2, rangeSet: null };");
  await page.click("#view-pay");
  await page.click("#group-tabs button[data-tab='equity']");
  await page.waitForSelector("#equity-body p.support");
  assert.match(await page.textContent("#equity-body"), /No grants yet\. Copy the award page/);
  assert.equal(await page.locator("#grant-forms").count(), 0);
  await page.click("#equity-body button.grant-forms-open");
  assert.equal(await page.textContent("#grant-forms h3"), "Add a grant");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("investments: a fund with no asset class is flagged, and its class is set where it shows", async () => {
  const leaf = (node, label) => ({
    node,
    parent: "",
    depth: 0,
    label,
    leaf: true,
    targetShare: 0.5,
    currentShare: 0.5,
    targetValue: 45,
    currentValue: 45,
    deltaValue: 0,
    proposedValue: null,
    proposedShare: null,
  });
  const page = await open(`window.__answers.getInvestments = ${JSON.stringify({
    ...INVESTMENTS,
    allocation: [leaf("SDT", "US stocks"), leaf("BT", "US bonds")],
    funds: [
      {
        symbol: "ACMEX",
        assetClass: "SDT",
        value: 60,
        accounts: ["a_brokerage"],
        security: {
          symbol: "ACMEX",
          name: "Acme Index",
          asset_class: "SDT",
          expense_ratio: "0.04",
          quote: "ACMEX",
          wash_group: "total",
        },
      },
      {
        symbol: "WILLX",
        assetClass: "",
        value: 30,
        accounts: ["a_brokerage"],
        security: { symbol: "WILLX", name: "Willow Bond", asset_class: "", expense_ratio: "", quote: "WILLX", wash_group: "" },
      },
      { symbol: "(a_plan total)", assetClass: "", value: 5, accounts: ["a_plan"], security: null },
      // a plan's own fund: no quote, so between statements it moves with the public fund its record names
      {
        symbol: "Acme 500 Index",
        assetClass: "SDT",
        value: 4,
        accounts: ["a_plan"],
        security: {
          symbol: "Acme 500 Index",
          name: "",
          asset_class: "SDT",
          expense_ratio: "",
          quote: "",
          wash_group: "",
          proxy: "",
        },
      },
    ],
  })};
                           window.__location = { parameter: { view: 'investments', tab: 'accounts' } };`);
  await page.waitForSelector("#investments-body .st-check");
  assert.match(await page.textContent("#investments-body .st-check"), /1 fund has no asset class.*: WILLX/);
  assert.equal(await page.evaluate(() => document.querySelector("#investments-body details").open), true);
  const willx = "#investments-body tr:has-text('WILLX') .class-control";
  await page.click(willx + " button:has-text('Set')");
  await page.fill(willx + " input", "SDT 60, XX 40");
  await page.click(willx + " button:has-text('Keep')");
  assert.match(await page.textContent(willx + " .error"), /Not a class in the allocation targets: XX/);
  await page.fill(willx + " input", "BT");
  await page.click(willx + " button:has-text('Keep')");
  assert.deepEqual(await staged(page), ["security WILLX: asset class BT"]);
  assert.match(await page.textContent(willx), /BT.*waiting to be saved/);
  assert.equal(await page.locator("#investments-body tr:has-text('(a_plan total)') .class-control").count(), 0); // not a fund
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [
    {
      kind: "security",
      symbol: "WILLX",
      asset_class: "BT",
      proxy: "", // what it stands in for rides with it
      was: { name: "Willow Bond", asset_class: "", expense_ratio: "", quote: "WILLX", wash_group: "", proxy: "" },
    },
  ]);
  // the public fund a plan's fund moves with is the fund's own fact, set where the fund shows; a quoted fund has none
  const plan = "#investments-body tr:has-text('Acme 500 Index') .stand-in";
  assert.equal(await page.locator("#investments-body tr:has-text('ACMEX') .stand-in").count(), 0);
  assert.match(await page.textContent(plan), /moves with no public fund/);
  await page.click(plan + " button:has-text('Set')");
  await page.fill(plan + " input", "not a ticker!");
  await page.click(plan + " button:text-is('Keep')");
  assert.match(await page.textContent(plan + " [role=alert]"), /is not a ticker/);
  await page.fill(plan + " input", "vfiax");
  await page.click(plan + " button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["security Acme 500 Index: moves with VFIAX"]);
  const standIn = await page.evaluate(() => staged["security|Acme 500 Index"].edit);
  assert.equal(standIn.proxy + " " + standIn.asset_class + " " + standIn.was.proxy, "VFIAX SDT ");
  assert.match(await page.textContent(plan), /moves with VFIAX.*waiting to be saved/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("home: the mortgage stacks each month's payment by its parts, loan and escrow shown or hidden; its terms have a tab", async () => {
  const line = (key, label, value) => ({ key, label, value, asOf: "2001-01-01", note: "" });
  const months = ["2001-05", "2001-06", "2001-07", "2001-08"];
  const parts = [];
  const schedule = [];
  months.forEach((m, i) => {
    schedule.push({
      month: m,
      loan: "acme",
      payment: 90,
      interest: 40 - 5 * i,
      principal: 30 + 5 * i,
      escrow: 20,
      extra: 0,
      balance: 900 - 30 * i,
    });
    parts.push({ month: m, loan: "acme", part: "principal", kind: "loan", label: "Principal", amount: 30 + 5 * i });
    parts.push({ month: m, loan: "acme", part: "interest", kind: "loan", label: "Interest", amount: 40 - 5 * i });
    parts.push({ month: m, loan: "acme", part: "misc", kind: "escrow", label: "Mortgage insurance", amount: i < 3 ? 5 : 0 });
    parts.push({ month: m, loan: "acme", part: "tax", kind: "escrow", label: "Tax", amount: 15 });
  });
  const home = {
    loans: [
      { loan: "acme", key: "lender", label: "Lender", value: "Acme Widgets", kind: "text", asOf: "", note: "" },
      {
        loan: "acme",
        key: "mortgage_insurance_last",
        label: "Mortgage insurance's last month",
        value: "2001-07",
        kind: "month",
        asOf: "",
        note: "the rule",
      },
    ],
    estimates: [],
    improvements: [],
    schedule,
    parts,
    years: [],
    taxes: [],
    month: "2001-06",
    notes: [],
    homes: [{ id: "willow", lines: [line("status", "Status", "owned"), line("loan:acme", "Owed", 840)] }],
  };
  const page = await open(`window.__answers.getHome = ${JSON.stringify(home)};`);
  await page.click("#view-home");
  await page.click("#home-body button:has-text('Mortgage')");
  await page.waitForSelector(".mortgage-areas");
  assert.equal(await page.locator("#home-body .loan-facts").count(), 0); // the terms are a tab of their own
  const bands = () => page.$$eval(".mortgage-areas path.band", (ps) => ps.map((p) => p.dataset.part));
  assert.deepEqual(await bands(), ["principal", "interest", "misc", "tax"]); // loan below, escrow above
  assert.match(await page.textContent("#home-body"), /Mortgage insurance is paid through Jul 2001, by the rule/);
  assert.match(
    await page.textContent("#home-body"),
    /From July 2001 \(ahead\), more of each payment pays principal than interest/,
  );
  // a Group's name hides all of it, a part's name itself
  await page.click(".mortgage-picks button:text-is('Escrow')");
  assert.deepEqual(await bands(), ["principal", "interest"]);
  await page.click(".mortgage-picks button:has-text('Tax')");
  assert.deepEqual(await bands(), ["principal", "interest", "tax"]);
  await page.click(".mortgage-picks button:has-text('Interest')");
  assert.deepEqual(await bands(), ["principal", "tax"]);
  assert.equal(await page.getAttribute(".mortgage-picks button:text-is('Loan')", "aria-pressed"), "false");
  // the pointer reads a month: its parts shown and what is owed after it
  const box = await page.locator(".mortgage-areas").boundingBox();
  await page.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
  assert.match(
    await page.textContent(".mortgage-plot .tip"),
    /August 2001 \(ahead\): \$60\.00Owed after it: \$810.*Tax\$15\.00.*Principal\$45\.00/, // leak-guard: allow (made up)
  );
  await page.click("#home-body button:has-text('Loan terms')");
  assert.match(await page.textContent("#home-body .loan-facts"), /LenderAcme Widgets/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("home: the settings its figures rest on are changed beside them, the stored value shown once loaded", async () => {
  const line = (key, label, value, note = "") => ({ key, label, value, asOf: "2001-01-01", note });
  const home = {
    loans: [],
    estimates: [],
    improvements: [],
    schedule: [],
    years: [],
    taxes: [],
    month: "2001-06",
    notes: [],
    homes: [
      {
        id: "willow",
        lines: [line("status", "Status", "owned"), line("value_used", "Value counted in net worth", 90, "purchase price")],
      },
    ],
  };
  const page = await open(
    `window.__answers.getHome = ${JSON.stringify(home)};` +
      "window.__answers.getEditor.parameters = [{ key: 'home_sale_cost_rate', value: '0.05', source: 'ledger' }," +
      "  { key: 'home_value_basis', value: '', source: 'not set' }];",
  );
  await page.click("#view-home");
  const rate = "#home-body .setting-control[data-setting='home_sale_cost_rate']";
  await page.waitForSelector(rate);
  assert.equal(await page.locator(rate + " .setting-value").count(), 0); // the page doesn't have it yet
  await page.click(rate + " button:has-text('Change')");
  await page.waitForSelector(rate + " input");
  assert.equal(await page.inputValue(rate + " input"), "0.05"); // the stored value, once loaded
  await page.fill(rate + " input", "0.04");
  await page.click(rate + " button:has-text('Keep')");
  assert.deepEqual(await staged(page), ["setting home_sale_cost_rate = 0.04"]);
  // a setting not set yet starts blank, and is a new one
  const basis = "#home-body .setting-control[data-setting='home_value_basis']";
  assert.equal(await page.locator(basis + " .setting-value").count(), 0); // nothing stored to show
  await page.click(basis + " button:has-text('Change')");
  assert.equal(await page.inputValue(basis + " input"), "");
  await page.fill(basis + " input", "median");
  await page.click(basis + " button:has-text('Keep')");
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [
    { kind: "parameter", key: "home_sale_cost_rate", value: "0.04", was: { value: "0.05" } },
    { kind: "parameter", key: "home_value_basis", value: "median", was: null },
  ]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the withholding plan offers the vest rate that closes what the extra a paycheck can't", async () => {
  // a refund too big with nothing extra withheld already: only the rate on the vests still to come takes it down
  const row = (ret, target, more) => ({
    year: "2002",
    return: ret,
    person: "alex",
    employer: "Acme Widgets",
    paychecks_left: "5",
    vest_rate: "0.35",
    projected: ret === "federal" ? "9000" : "0",
    target: String(target),
    current_extra: "0",
    suggested_extra: "0",
    lands_at: ret === "federal" ? "9000" : "0",
    penalty_free: ret === "federal" ? "TRUE" : "",
    vest_wages_left: "80000",
    marginal_rate: ret === "federal" ? "0.24" : "0.05",
    withheld: ret === "federal" ? "60000" : "",
    total_tax: ret === "federal" ? "51000" : "",
    safe_harbor: "",
    suggested_rate: "",
    rate_lands_at: "",
    vests_left: "",
    next_vest: "",
    rate_by: "",
    note: "W-4 Step 4(c): extra withholding per paycheck",
    ...more,
  });
  const by = { vests_left: "2", next_vest: "2002-11-25" };
  const plan = [
    row("federal", 2000, { ...by, suggested_rate: "0.2625", rate_lands_at: "2000", rate_by: "2002-11-25" }),
    row("federal", 0, { ...by, suggested_rate: "0.2375", rate_lands_at: "0", rate_by: "2002-11-25" }),
    row("federal", -2000, { ...by, suggested_rate: "0.22", rate_lands_at: "-1400", rate_by: "2002-11-25" }),
  ];
  const page = await open(
    "window.__answers.getTaxes = " +
      JSON.stringify({
        years: [
          {
            year: "2002",
            filed: false,
            forms: { "Form 1040": [{ form: "Form 1040", line: "24", key: "24", label: "Total tax", value: 90, filed: null }] },
          },
        ],
        plan,
        accounts: [],
        notes: [],
        filed: {},
        history: [],
        totals: [],
        // the job the stubs show supplemental pay at: an election is recorded with it
        rates: [{ person: "alex", employer: "Acme Widgets", from: "2002-01-11", rate: "0.35", source: "stub" }],
      }) +
      ";",
  );
  await page.click("#view-taxes");
  await page.waitForSelector("#tax-plan .plan-knobs");
  const note = (goal) => page.textContent(`#tax-plan tr:has-text('${goal}') td.plan-note`);
  // as the plan ran: what the rate has to be, and the vest it has to change before
  assert.match(
    await page.textContent("#tax-plan .plan-by"),
    /The extra a paycheck can't reach a refund of \$2,000 by itself\. Vests at 26\.25% do, if the rate changes before the Nov 25, 2002 vest \(2 vests left this year\)\. Try 26\.25%/, // leak-guard: allow (made up)
  );
  // each goal the extra can't land offers the rate that does; the one out of reach says it is the nearest
  assert.equal(await note("a refund of $2,000"), "gets to a refund of $9,000 at most; vests at 26.25%"); // leak-guard: allow (made up)
  assert.equal(await note("no balance"), "gets to a refund of $9,000 at most; vests at 23.75%"); // leak-guard: allow (made up)
  assert.equal(await note("owing $2,000"), "gets to a refund of $9,000 at most; nearest: vests at 22%"); // leak-guard: allow (made up)
  await page.click("#tax-plan tr:has-text('no balance') td.plan-note button");
  assert.equal(await page.inputValue("#tax-plan input[aria-label^='Rate supplemental pay']"), "23.75");
  assert.match(await page.textContent("#tax-plan .plan-result"), /Federal: no balance \(as things stand, a refund of \$9,000\)/); // leak-guard: allow (made up)
  assert.equal(await note("no balance"), ""); // reached, so nothing more to offer
  assert.equal(await page.locator("#tax-plan .plan-by").count(), 0); // the knob has moved: the plan's own advice steps aside
  // the rate tried is kept as the setting the next run plans with
  await page.click("#tax-plan button:has-text('Keep 23.75% from today')");
  await page.waitForSelector("#pending-list li", { state: "attached" });
  assert.match((await staged(page)).join("|"), /^supplemental pay withheld at 23\.75% from \d{4}-\d{2}-\d{2}$/);
  // kept as the election of the job the stubs show the vests at, from today
  const election = await page.evaluate(() => Object.values(staged)[0].edit);
  assert.deepEqual(
    [election.kind, election.person, election.employer, election.rate, election.was],
    ["election", "alex", "Acme Widgets", "0.2375", null],
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the withholding plan's two knobs preview at once, and a vest rate kept is staged and planned with", async () => {
  const line = (key, label, value) => ({ form: "Form 1040", line: key, key, label, value, filed: null });
  const row = (ret, target, extra, projected, more) => ({
    year: "2002",
    return: ret,
    person: "alex",
    employer: "Acme Widgets",
    paychecks_left: "5",
    vest_rate: "0.35",
    projected: String(projected),
    target: String(target),
    current_extra: ret === "federal" ? "50" : "0",
    suggested_extra: String(extra),
    lands_at: String(target),
    penalty_free: ret === "federal" ? "TRUE" : "",
    vest_wages_left: "20000",
    marginal_rate: ret === "federal" ? "0.22" : "0.05",
    withheld: ret === "federal" ? "20000" : "",
    total_tax: ret === "federal" ? "17000" : "",
    safe_harbor: "",
    note: ret === "federal" ? "W-4 Step 4(c): extra withholding per paycheck" : "WT-4: additional amount per paycheck",
    ...more,
  });
  const plan = [
    row("federal", 2000, 650, -1000),
    row("federal", 0, 250, -1000),
    row("federal", -2000, 0, -1000, { lands_at: "-1250" }),
    row("wisconsin", 2000, 440, -200),
    row("wisconsin", 0, 40, -200),
    row("wisconsin", -2000, 0, -200, { lands_at: "-200" }),
  ];
  const page = await open(
    "window.__answers.getTaxes = " +
      JSON.stringify({
        years: [{ year: "2002", filed: false, forms: { "Form 1040": [line("24", "Total tax", 90)] } }],
        plan,
        accounts: [
          {
            year: "2002",
            person: "alex",
            employer: "",
            plan: "Backdoor Roth IRA",
            ytd: "50",
            projected: "50",
            limit: "70",
            gap: "20",
            status: "room left; not converted to Roth yet",
            detail: "2002-05-01 contribution 50.00 (alex_trad_ira)",
          },
        ],
        notes: [],
        filed: {},
        history: [],
        totals: [],
        // the job the stubs show supplemental pay at: an election is recorded with it
        rates: [{ person: "alex", employer: "Acme Widgets", from: "2002-01-11", rate: "0.35", source: "stub" }],
      }) +
      ";",
  );
  await page.click("#view-taxes");
  await page.waitForSelector("#tax-plan .plan-knobs");
  const noBalance = () => page.textContent("#tax-plan .plan-row:first-of-type tr:has-text('no balance') button");
  // the backdoor Roth IRA, read from the IRA histories: what went in, not a projection to December 31
  assert.match(
    await page.textContent("#taxes-body"),
    /Backdoor Roth IRA\s*room left; not converted to Roth yet\s*\$50 in this year, of \$70; \$20 of room leftWhat this is counted from2002-05-01 contribution 50\.00 \(alex_trad_ira\)/, // leak-guard: allow (made up)
  );
  assert.equal(await noBalance(), "$250.00"); // leak-guard: allow (made up)
  assert.match(await page.textContent("#tax-plan .plan-result"), /Federal: owing \$1,000, as things stand/); // leak-guard: allow (made up)
  assert.match(
    await page.textContent("#tax-plan .plan-result"),
    /Each \$1,000 that vests has \$350 withheld and adds about \$220/, // leak-guard: allow (made up)
  );
  // vests at 22%: 13 points less on 20,000 to come, so the federal return owes 2,600 more and each target
  // takes 2,600 / 5 more a paycheck; Wisconsin is not moved by the federal rate
  await page.fill("#tax-plan input[aria-label^='Rate supplemental pay']", "22");
  assert.equal(await noBalance(), "$770.00"); // leak-guard: allow (made up)
  assert.match(await page.textContent("#tax-plan .plan-result"), /Federal: owing \$3,600 \(as things stand, owing \$1,000\)/); // leak-guard: allow (made up)
  assert.match(await page.textContent("#tax-plan .plan-result"), /Wisconsin: owing \$200, as things stand/); // leak-guard: allow (made up)
  assert.match(await page.textContent("#tax-plan"), /With vests at 22%: owe \$3,600/); // leak-guard: allow (made up)
  // the extra that lands it on no balance, taken from the table into the knob
  await page.click("#tax-plan .plan-row:first-of-type tr:has-text('no balance') button");
  assert.equal(await page.inputValue("#tax-plan input[aria-label^='Federal extra']"), "770");
  assert.match(await page.textContent("#tax-plan .plan-result"), /Federal: no balance/);
  assert.match(await page.textContent("#tax-plan .plan-actions"), /changed at payroll/);
  // keeping the rate stages the setting; the table plans with it after the redraw
  await page.click("#tax-plan button:has-text('Keep 22% from today')");
  await page.waitForSelector("#pending-list li", { state: "attached" });
  assert.match((await staged(page)).join("|"), /^supplemental pay withheld at 22% from \d{4}-\d{2}-\d{2}$/);
  assert.equal(await noBalance(), "$770.00"); // leak-guard: allow (made up)
  assert.equal(await page.inputValue("#tax-plan input[aria-label^='Rate supplemental pay']"), "22");
  assert.match(
    await page.textContent("#vest-elections .election-list"),
    /22% from [A-Z][a-z]{2} \d{1,2}, \d{4}, in force from then on/,
  );
  assert.equal(await page.locator("#tax-plan button:has-text('Keep 22')").count(), 0);
  // taking the election back returns the plan to the rate it ran with
  await page.click("#vest-elections button:has-text('Remove')");
  assert.deepEqual(await staged(page), []);
  assert.equal(await noBalance(), "$250.00"); // leak-guard: allow (made up)
  assert.equal(await page.inputValue("#tax-plan input[aria-label^='Rate supplemental pay']"), "35");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("equity: supplemental withholding is one card, its rate the knob the Taxes plan shares, with this year's vests at it", async () => {
  const month = (m, shares, basis) => ({
    month: m,
    grant_id: "g1",
    symbol: "ACME",
    shares,
    price: 50,
    value: shares * 50,
    basis,
  });
  const plan = ["2000", "0", "-2000"].map((target) => ({
    year: "2026",
    return: "federal",
    person: "alex",
    employer: "Acme Widgets",
    paychecks_left: "4",
    vest_rate: "0.35",
    projected: "-1000",
    target,
    current_extra: "0",
    suggested_extra: "0",
    lands_at: "-1000",
    penalty_free: "TRUE",
    vest_wages_left: "1000",
    marginal_rate: "0.22",
    withheld: "9000",
    total_tax: "10000",
    safe_harbor: "",
    // the one rate in force, and what says so: no election is recorded, so the latest stub's
    supplemental_rate: "0.35",
    supplemental_from: "stub 2026-10-14",
    note: "W-4 Step 4(c): extra withholding per paycheck",
  }));
  const page = await open(
    "window.__answers.getEquity = " +
      JSON.stringify({
        symbols: [
          {
            symbol: "ACME",
            price: 50,
            price_date: "2026-11-12",
            held: 0,
            basis: 0,
            value: 0,
            gain: 0,
            unvested: 30,
            unvested_value: 1500,
          },
        ],
        grants: [
          {
            grant_id: "g1",
            symbol: "ACME",
            award_type: "RSU",
            award_date: "2025-02-25",
            grant_price: 40,
            price_from: "award page", // leak-guard: allow (made up)
            granted: 40,
            vested: 10,
            unvested: 30,
            next_vest: "2026-11-25",
            last_vest: "",
          },
        ],
        months: [
          month("2026-08", 10, "vested"),
          month("2026-11", 10, "latest"),
          month("2026-12", 10, "latest"),
          month("2027-02", 10, "latest"),
        ],
        range: 0.2,
        rangeSet: null,
        plan,
        // the rate over time, as compute read it from the stubs of the job that pays the vests (and another job's)
        rates: [
          { person: "alex", employer: "Acme Widgets", from: "2026-01-14", rate: "0.22", source: "stub" },
          { person: "alex", employer: "Acme Widgets", from: "2026-10-14", rate: "0.35", source: "stub" },
          { person: "sam", employer: "Blue Pump Fuel", from: "2026-03-02", rate: "0.22", source: "stub" },
        ],
      }) +
      "; window.__answers.getTaxes = " +
      JSON.stringify({
        years: [{ year: "2026", filed: false, forms: { "Form 1040": [] } }],
        plan,
        accounts: [],
        notes: [],
        filed: {},
        history: [],
        totals: [],
      }) +
      ";",
  );
  await page.click("#view-pay");
  await page.click("#group-tabs button[data-tab='equity']");
  await page.waitForSelector("#equity-body .equity-tax");
  const cells = () =>
    page.$$eval("#equity-body .equity-tax tbody tr", (rs) =>
      rs.map((r) => Array.from(r.querySelectorAll("td")).map((td) => td.textContent)),
    );
  // this year's two vests to come, not next year's or the one vested: withheld at 35%, adding 22% to the tax
  assert.deepEqual(await cells(), [
    ["November 2026", "$500", "$175", "$110", "+$65"], // leak-guard: allow (made up)
    ["December 2026", "$500", "$175", "$110", "+$65"], // leak-guard: allow (made up)
    ["This year", "$1,000", "$350", "$220", "+$130"], // leak-guard: allow (made up)
  ]);
  assert.match(await page.textContent("#equity-body .equity-tax"), /withhold about \$130 more than they add: a bigger refund/); // leak-guard: allow (made up)
  // one card holds it all: the rate, the vests at it, and the elections it comes from; no second card below
  assert.equal(await page.textContent("#equity-body .equity-tax h2"), "Supplemental withholding");
  assert.match(
    await page.textContent("#equity-body .equity-tax > p"),
    /^Vests and bonuses are supplemental pay\. Federal tax is withheld from both at one rate/,
  );
  assert.equal(await page.textContent("#equity-body .equity-tax .plan-knob span"), "Withheld at");
  assert.equal(await page.inputValue("#equity-body .equity-tax .plan-knob input"), "35");
  assert.equal(await page.textContent("#equity-body .equity-tax .knob-from"), "on your pay stubs since Oct 14, 2026");
  assert.equal(await page.locator("#equity-body .equity-tax #vest-elections-pay").count(), 1);
  // its history is read from the pay stubs, for the job whose stubs are the latest: nothing to keep up
  if (await page.locator("#vest-elections-pay button:has-text('Elections and their history')").count())
    await page.click("#vest-elections-pay button:has-text('Elections and their history')");
  await page.waitForSelector("#vest-elections-pay .stub-rates");
  assert.deepEqual(await page.$$eval("#vest-elections-pay .stub-rates li", (l) => l.map((x) => x.textContent)), [
    "22% from Jan 14, 2026 on your pay stubs",
    "35% from Oct 14, 2026, to now on your pay stubs",
  ]);
  assert.match(
    await page.textContent("#vest-elections-pay"),
    /The history above is read from your pay stubs, so there is nothing to keep up\./,
  );
  assert.equal(await page.locator("#vest-elections-pay .stub-rates button").count(), 0); // a stub's rate is not removed
  assert.equal(await page.locator("#equity-body .vest-elections").count(), 1);
  assert.equal(await page.locator("#equity-supplemental").count(), 0);
  assert.equal(await page.locator("#equity-body .plan-knob").count(), 1);
  await page.fill("#equity-body .equity-tax .plan-knob input", "22");
  assert.deepEqual((await cells())[2], ["This year", "$1,000", "$220", "$220", "$0"]); // leak-guard: allow (made up)
  assert.match(await page.textContent("#equity-body .equity-tax"), /withhold about what they add to the tax/);
  // the rate tried here is the Taxes plan's knob too
  await page.click("#equity-body .equity-tax button:has-text('Open the Taxes plan')");
  await page.waitForSelector("#tax-plan .plan-knobs");
  // the same rate under the same name, and the same word on where it comes from
  assert.equal(await page.textContent("#tax-plan .plan-knob span"), "Supplemental pay withheld at");
  assert.match(await page.textContent("#tax-plan .knob-from"), /^on your pay stubs since Oct 14, 2026$/);
  assert.equal(await page.inputValue("#tax-plan input[aria-label^='Rate supplemental pay']"), "22");
  assert.match(await page.textContent("#tax-plan .plan-result"), /Federal: owing \$1,130 \(as things stand, owing \$1,000\)/); // leak-guard: allow (made up)
  // kept on the Taxes page, it is the rate the Equity page shows from then on
  await page.click("#tax-plan button:has-text('Keep 22% from today')");
  await page.waitForSelector("#pending-list li", { state: "attached" });
  assert.match((await staged(page)).join("|"), /^supplemental pay withheld at 22% from \d{4}-\d{2}-\d{2}$/);
  await page.click("#view-pay");
  await page.click("#group-tabs button[data-tab='equity']");
  assert.equal(await page.inputValue("#equity-body .equity-tax .plan-knob input"), "22");
  assert.equal(await page.locator("#equity-body .equity-tax .plan-actions button:has-text('Keep')").count(), 0);
  // and the card says where the rate comes from, and lists the election beside it
  assert.match(await page.textContent("#equity-body .equity-tax .knob-from"), /^your election from .*, not yet run$/);
  assert.match(
    await page.textContent("#vest-elections-pay .election-list"),
    /22% from [A-Z][a-z]{2} \d{1,2}, \d{4}, in force from then on/,
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("equity: with no vests left this year the rate and its elections still show, once; a grant says which price it lacks", async () => {
  const plan = [
    {
      year: "2026",
      return: "federal",
      vest_rate: "",
      vest_wages_left: "0",
      marginal_rate: "0.22",
      target: "2000",
      projected: "500",
      supplemental_rate: "0.3125",
      supplemental_from: "election 2026-11-03",
      note: "no paychecks left this year to change",
    },
  ];
  const grant = (id, price) => ({
    grant_id: id,
    symbol: "ACME",
    award_type: "RSU",
    award_date: "2025-02-25",
    grant_price: price,
    price_from: price == null ? "" : "award page",
    granted: 40,
    vested: 40,
    unvested: 0,
    next_vest: "",
    last_vest: "2026-11-25",
  });
  const page = await open(
    "window.__answers.getEquity = " +
      JSON.stringify({
        symbols: [
          {
            symbol: "ACME",
            price: 50,
            price_date: "2026-11-12",
            held: 0,
            basis: 0,
            value: 0,
            gain: 0,
            unvested: 0,
            unvested_value: 0,
          },
        ],
        grants: [grant("g1", null), grant("g2", 40)],
        months: [{ month: "2026-11", grant_id: "g1", symbol: "ACME", shares: 10, price: 50, value: 500, basis: "vested" }],
        range: 0.2,
        rangeSet: null,
        plan,
      }) +
      ";",
  );
  await page.click("#view-pay");
  await page.click("#group-tabs button[data-tab='equity']");
  await page.waitForSelector("#equity-supplemental");
  assert.equal(await page.locator("#equity-body .equity-tax").count(), 0); // no vests to come: no table
  assert.equal(await page.textContent("#equity-supplemental h2"), "Supplemental withholding");
  assert.match(await page.textContent("#equity-supplemental > p"), /at one rate, the one you elect at payroll\.$/);
  assert.equal(await page.textContent("#equity-supplemental .supplemental-now"), "31.25% your election from Nov 3, 2026");
  assert.equal(await page.locator("#equity-body .vest-elections").count(), 1);
  // a grant with no price of its own says that, and one with a price is compared with today's
  assert.match(await page.textContent("#equity-body tr[data-grant='g1']"), /No grant price entered/);
  assert.match(await page.textContent("#equity-body tr[data-grant='g2']"), /\+\$10\.00 a share/); // leak-guard: allow (made up)
  assert.deepEqual(page.errors, []);
  await page.close();
});

// A made-up plan as payplan.py works it out (tests/fixtures/payplan_tabs.json), shaped as the server shapes it.
const PAY_PLAN = new Function(
  fs.readFileSync(path.join(__dirname, "..", "..", "dist", "payplan.js"), "utf8") + "\nreturn payPlanPage;",
)()(JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "tests", "fixtures", "payplan_tabs.json"), "utf8")));

test("pay, Next year: the two ways to the 401(k) limit side by side, the difference in dollars and months, all it assumes", async () => {
  const page = await open(`window.__answers.getPayPlan = ${JSON.stringify(PAY_PLAN)};
    window.__answers.getTaxes = { history: [], filed: {}, years: [], totals: [], plan: [], accounts: [], notes: [] };
    window.__location = { parameter: { view: 'taxes', tab: 'nextyear' } };`);
  await page.waitForSelector(".pp-card"); // a link opens the part
  // the part is drawn by Taxes and found under Pay: Pay's row of parts above it, and none of Taxes' own
  assert.equal(await page.getAttribute("#view-pay", "aria-pressed"), "true");
  assert.equal(await page.getAttribute("#group-tabs button[data-tab='nextyear']", "aria-pressed"), "true");
  assert.equal(await page.locator("#taxes-body .subtabs").count(), 0);
  assert.equal(await page.textContent("#taxes-body h2"), "Paychecks in 2027: two ways to the 401(k) limit");
  assert.match(await page.textContent(".pp-law"), /worked out under 2026's law/); // said, not hidden
  const front = ".pp-card[data-scenario=front]",
    level = ".pp-card[data-scenario=level]";
  const facts = (card) =>
    page.$$eval(`${card} .pp-facts > div`, (ds) =>
      ds.map((d) => d.querySelector("dt").textContent + ": " + d.querySelector("dd").firstChild.textContent),
    );
  // each adult's limit and the day it is reached, the smallest paycheck, the match and where it comes from
  assert.deepEqual((await facts(front)).slice(0, 3), [
    "Alex reaches $14,300: Mar 5, 2027", // leak-guard: allow (made up)
    "Alex's smallest paycheck: $409.30", // leak-guard: allow (made up)
    "Alex's match: $7,150", // leak-guard: allow (made up)
  ]);
  assert.match(
    await page.textContent(`${front} .pp-facts`),
    /Sam's match\$1,050and \$2,850 the year after, when the plan trues up/, // leak-guard: allow (made up)
  ); // leak-guard: allow (made up)
  assert.match(await page.textContent(`${level} .pp-facts`), /Sam reaches \$14,300Dec 24, 2027/); // leak-guard: allow (made up)
  // living on shares while the paychecks are small, and what the sales realize, the wash sale's part said
  assert.match(await page.textContent(`${front} .pp-facts`), /From shares sold\$9,05090\.5 shares, in Jan 2027, Feb 2027/); // leak-guard: allow (made up)
  assert.match(
    await page.textContent(`${front} .pp-facts`),
    /Loss realized\$1,317\$563 of the loss is disallowed as a wash sale/, // leak-guard: allow (made up)
  ); // leak-guard: allow (made up)
  assert.match(await page.textContent(`${level} .pp-facts`), /From shares sold\$0the paychecks cover every month/); // leak-guard: allow (made up)
  // the difference is dollars sooner, never a return
  const diff = await page.textContent(".pp-diff");
  assert.match(diff, /Front-loaded puts the same \$36,800 in about [3-4]\.[0-9] months sooner on average/); // leak-guard: allow (made up)
  assert.match(diff, /\$2,850 of its match comes the year after, as a true-up/); // leak-guard: allow (made up)
  assert.match(diff, /which this does not guess/);
  // the same pay bunched differently has a different total withheld, which filing settles
  assert.match(diff, /Payroll withholds \$1,127 more income tax over the year front-loaded.*refunded at filing/); // leak-guard: allow (made up)
  // month by month, and every paycheck behind it
  assert.equal(await page.locator(".pp-months .w-table tr").count(), 13);
  assert.match(await page.textContent(".pp-months .w-table tr:nth-child(2)"), /^Jan 2027\$6,000\$1,475\$4,525/); // leak-guard: allow (made up)
  await page.click(".pp-checks[data-person=alex] summary");
  await page.waitForSelector(".pp-checks[data-person=alex] .w-table tr"); // drawn when it opens
  assert.equal(await page.locator(".pp-checks[data-person=alex] .w-table tr").count(), 28); // 26 paychecks and a bonus
  assert.match(await page.textContent(".pp-checks[data-person=alex] .w-table"), /Mar 15, 2027 \(bonus\)/);
  // what it assumes, each with the setting that changes it, changed here for the next run
  assert.match(
    await page.textContent(".pp-assume[data-key='max_share:alex']"),
    /Alex at Acme Widgets: Most of a paycheck deferred 75%/,
  );
  await page.click(".pp-assume[data-key='max_share:alex'] button:has-text('Change')");
  await page.fill(".pp-assume[data-key='max_share:alex'] input", "0.5");
  await page.click(".pp-assume[data-key='max_share:alex'] button:text-is('Keep')");
  // a fact about the job is kept on the job's own record: the whole record goes, with nothing before it
  assert.deepEqual(await staged(page), ["job alex, Acme Widgets: most of a paycheck the plan lets be deferred 0.5"]);
  const sent = await page.evaluate(() => staged["job_terms|alex|Acme Widgets"].edit);
  assert.equal(sent.kind + " " + sent.person + " " + sent.employer + " " + sent.max_deferral, "job_terms alex Acme Widgets 0.5");
  assert.equal(sent.was, null);
  assert.equal(sent.match_rate, ""); // every field of the record, as it will stand
  // a value that is not a share is said where it is typed, and nothing more is staged
  const target = ".pp-assume[data-key='bonus:alex'] [data-record$='|bonus_target']";
  await page.click(`${target} button:has-text('Change')`);
  await page.fill(`${target} input`, "a fifth");
  await page.click(`${target} button:text-is('Keep')`);
  assert.match(await page.textContent(`${target} [role=alert]`), /is not a share \(0\.5, or 50%\)/);
  assert.equal((await staged(page)).length, 1);
  await page.fill(`${target} input`, "20%");
  await page.click(`${target} button:text-is('Keep')`);
  // a second field of the same record joins the first in one edit
  const edit = await page.evaluate(() => staged["job_terms|alex|Acme Widgets"].edit);
  assert.equal(edit.bonus_target + " " + edit.max_deferral, "20% 0.5");
  assert.equal((await staged(page)).length, 1);
  assert.match(await page.textContent(target), /20%.*set to 20%, waiting to be saved/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

const medLine = (txn, date, payee, paid, stands, more) =>
  Object.assign(
    {
      txn,
      date,
      serviceDate: "",
      year: date.slice(0, 4),
      account: "checking",
      payee,
      line_item: "medical",
      paid,
      status: "open",
      stands,
      person: "",
      insurance: "",
      documented: stands === "documented",
      reimbursedOn: "",
      note: "",
      split: false,
      papers: [],
    },
    more || {},
  );
const medYear = (year, more) =>
  Object.assign(
    { year, paid: 0, refunds: 0, fsaReimbursed: 0, fsaMarked: 0, fsaUnmatched: 0, hsaMarked: 0, hsaWithdrawn: 0 },
    { other: 0, out: 0, needsPapers: 0, documented: 0, withdrawable: 0, oopPaid: 0, oopMax: 0 },
    more || {},
  );
const MEDICAL = {
  lines: [
    medLine("t5", "2001-05-02", "WILLOW ST", 80, "needs papers", {
      person: "alex",
      papers: [{ kind: "bill", link: "https://example.test/bill5", date: "2001-05-03" }],
    }),
    medLine("t4", "2001-03-10", "Acme Widgets", 200, "documented", {
      person: "sam",
      papers: [
        { kind: "bill", link: "https://example.test/bill4", date: "" },
        { kind: "eob", link: "https://example.test/eob4", date: "" },
      ],
    }),
    medLine("t3", "2001-02-01", "QUILL & INK", 40, "needs papers"),
    medLine("t2", "2000-09-09", "WILLOW ST", 300, "paid back from the HSA", {
      status: "hsa",
      reimbursedOn: "2001-01-15",
      person: "alex",
      papers: [{ kind: "receipt", link: "https://example.test/r2", date: "" }],
    }),
    medLine("t1", "2000-01-05", "Acme Widgets", 60, "before the HSA was established"),
  ],
  years: [
    medYear("2001", {
      paid: 320,
      needsPapers: 120,
      documented: 200,
      hsaMarked: 300,
      hsaWithdrawn: 400,
      oopPaid: 320,
      oopMax: 1000,
    }),
    medYear("2000", { paid: 360, out: 60, refunds: 20 }),
  ],
  total: medYear("all", {
    paid: 680,
    needsPapers: 120,
    documented: 200,
    hsaMarked: 300,
    hsaWithdrawn: 400,
    out: 60,
    refunds: 20,
    withdrawable: 180,
    oopPaid: 320,
    oopMax: 1000,
  }),
  established: "2000-06-01",
  people: ["alex", "sam"],
  back: [{ txn: "t9", date: "2000-10-01", year: "2000", payee: "WILLOW ST", amount: 20, kind: "refund" }],
  history: { t2: [{ at: "2001-01-16T10:00:00Z", what: "paid back from the HSA on 2001-01-15; for alex" }] },
  deducted: [],
  line_items: ["dental", "medical", "vision"],
  oopLineItems: ["medical"],
  year: "2001",
};

test("taxes, Medical: Transactions with their papers and where they stand, each change shown at once in what follows from it", async () => {
  const page = await open(`window.__answers.getMedical = ${JSON.stringify(MEDICAL)};
    window.__answers.getTaxes = { history: [], filed: {}, years: [], totals: [], plan: [], accounts: [], notes: [] };
    window.__answers.uploadDocument = { id: 'd1', name: 'eob.pdf', link: 'https://example.test/kept/d1', madeFolder: false };
    window.__location = { parameter: { view: 'taxes', tab: 'medical' } };`);
  await page.waitForSelector(".med-list"); // a link opens the part
  const cards = () =>
    page.$$eval(".med-summary .card", (cs) =>
      cs.map((c) => c.querySelector(".support").textContent + " " + c.querySelector(".big").textContent),
    );
  // what could be paid back, what needs papers, and the year against the plan's maximum
  assert.deepEqual(await cards(), ["Could be paid back today $180", "Needs papers $120", "Paid in 2001 $320"]); // leak-guard: allow (made up)
  assert.match(await page.textContent(".med-summary .card:nth-child(3)"), /\$680 to the \$1,000 out-of-pocket maximum/); // leak-guard: allow (made up)
  assert.equal(await page.getAttribute(".med-rule a", "href"), "https://www.irs.gov/pub/irs-drop/n-04-50.pdf");
  assert.equal(await page.locator(".unrun").count(), 0); // nothing in hand, nothing marked
  // the total shows its work: the ready lines, less the money that came back, each refund opening its line
  await page.click(".med-working summary");
  assert.deepEqual(await page.$$eval(".med-sum tr", (rs) => rs.map((r) => r.textContent)), [
    "Transactions with their papers, still open$200.00", // leak-guard: allow (made up)
    "Refunds in the medical Line Items−$20.00", // leak-guard: allow (made up)
    "FSA deposits no Transaction marked as claimed accounts for$0.00", // leak-guard: allow (made up)
    "Could be paid back$180.00", // leak-guard: allow (made up)
  ]);
  assert.match(await page.textContent(".med-back li"), /Oct 1, 2000WILLOW ST\$20\.00/); // leak-guard: allow (made up)
  // an HSA withdrawal no line accounts for is said
  assert.deepEqual(await page.$$eval(".med-guards li", (ls) => ls.map((l) => l.textContent.slice(0, 32))), [
    "In 2001 the HSA paid out $400.00", // leak-guard: allow (made up)
  ]);
  const line = (txn) => `.med-line[data-txn=${txn}]`;
  const statuses = () => page.$$eval(".med-line[data-txn] .ml-status", (ss) => ss.map((s) => s.textContent));
  // each line says where it stands, what it lacks, and what rules it out
  assert.deepEqual(await statuses(), [
    "Needs an EOB",
    "Ready to pay back",
    "Needs a bill and an EOB",
    "Paid back from the HSA on Jan 15, 2001",
    "Before the HSA (established Jun 1, 2000)",
  ]);
  assert.equal(await page.getAttribute(`${line("t4")} .ml-papers a:has-text('EOB')`, "href"), "https://example.test/eob4");
  // headings sort, as every table's do
  await page.click(".med-head .ml-paid button.sort");
  assert.deepEqual(await page.$$eval(".med-line[data-txn]", (ls) => ls.map((l) => l.dataset.txn)), [
    "t2",
    "t4",
    "t5",
    "t1",
    "t3",
  ]);
  assert.equal(await page.getAttribute(".med-head .ml-paid", "aria-sort"), "descending");
  await page.click(".med-head button.sort:has-text('Date')");
  // by year, and a card's lines found with the bar's chip
  await page.click(".med-controls .segmented button:has-text('2000')");
  assert.equal(await page.textContent(".med-count"), "2 Transactions, $360.00"); // leak-guard: allow (made up)
  await page.click(".med-summary .card:nth-child(2) button:has-text('Show these Transactions')");
  assert.deepEqual(await page.$$eval(".med-line[data-txn]", (ls) => ls.map((l) => l.dataset.txn)), ["t5", "t3"]);
  assert.match(await page.textContent(".med-bar .fchip"), /Where it standsneeds papers/);
  await page.click(".med-bar .fchip button.x");
  assert.equal(await page.locator(".med-line[data-txn]").count(), 5);
  // lines ticked are marked together: one withdrawal pays back many. A tick keeps the keyboard's place.
  await page.focus(`${line("t4")} input[type=checkbox]`);
  await page.keyboard.press("Space");
  assert.match(await page.textContent(".med-bulk"), /1 Transaction, \$200\.00/); // leak-guard: allow (made up)
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Choose Acme Widgets of 2001-03-10");
  await page.fill(".med-bulk input", "soon");
  await page.click(".med-bulk button:has-text('Paid back from the HSA')");
  assert.match(await page.textContent(".med-bulk"), /Needs the day of the withdrawal/);
  await page.fill(".med-bulk input", "2001-06-01");
  await page.click(".med-bulk button:has-text('Paid back from the HSA')");
  // the change shows at once in everything that follows from it, each figure marked as not yet run
  const unsaved = " (includes a change not saved yet)";
  assert.equal(await page.textContent(`${line("t4")} .ml-status`), "Paid back from the HSA on Jun 1, 2001" + unsaved);
  assert.deepEqual(await cards(), ["Could be paid back today $0" + unsaved, "Needs papers $120", "Paid in 2001 $320"]); // leak-guard: allow (made up)
  assert.equal(await page.locator(".med-guards li").count(), 0); // the lines marked now cover the withdrawal
  assert.match(await page.textContent(".unrun-key"), /Dotted figures include changes not saved yet/);
  // a paper is attached as a file kept in the medical folder, or a link; with its EOB the line is ready
  await page.click(`${line("t5")} button:has-text('Papers and status')`);
  assert.equal(await page.inputValue(".med-editor label:has(span:text-is('Add a paper')) select"), "eob"); // it has its bill
  await page.click(".med-editor button:has-text('Attach')");
  assert.match(await page.textContent(".med-editor"), /Needs a file \(a PDF or an image, up to 10 MB\), or an https link/);
  await page.setInputFiles(".med-editor input[type=file]", {
    name: "eob.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7 made up"),
  });
  await page.click(".med-editor button:has-text('Attach')");
  await page.waitForSelector(`${line("t5")} .ml-papers a:has-text('EOB')`);
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "uploadDocument")[0].args[3]), "medical");
  assert.equal(await page.textContent(`${line("t5")} .ml-status`), "Ready to pay back" + unsaved);
  assert.deepEqual(await cards(), ["Could be paid back today $60" + unsaved, "Needs papers $40" + unsaved, "Paid in 2001 $320"]); // leak-guard: allow (made up)
  // one is removed, struck until the run, and put back where it shows
  await page.click(".med-editor .med-paper-list li:has-text('Bill') button:has-text('Remove')");
  assert.equal(await page.locator(`${line("t5")} .ml-papers .struck`).count(), 1);
  assert.equal(await page.textContent(`${line("t5")} .ml-status`), "Needs a bill" + unsaved);
  await page.click(".med-editor .med-paper-list li:has-text('Bill') button:has-text('Undo')");
  assert.equal(await page.locator(`${line("t5")} .ml-papers .struck`).count(), 0);
  // where it stands: whose care, its date of service, a plan that was not billed, a note; a bad date is refused
  await page.click(`${line("t3")} button:has-text('Papers and status')`);
  const field = (label) => `.med-editor label:has(span:text-is('${label}'))`;
  assert.equal(await page.isHidden(field("Paid back on")), true);
  await page.fill(`${field("Date of service")} input`, "January");
  await page.click(".med-editor button:text-is('Keep')");
  assert.match(await page.textContent(".med-editor"), /Needs a date of service as YYYY-MM-DD/);
  await page.fill(`${field("Date of service")} input`, "2001-01-20");
  await page.fill(`${field("For")} input`, "sam");
  await page.selectOption(`${field("Was the plan billed?")} select`, "none");
  await page.fill(`${field("Note")} input`, "paid at the desk");
  await page.click(".med-editor button:text-is('Keep')");
  assert.equal(await page.textContent(`${line("t3")} .ml-who`), "sam");
  assert.equal(await page.textContent(`${line("t3")} .ml-status`), "Needs a bill" + unsaved); // no EOB to get
  // a line already paid back keeps its day when it is changed, and shows what was said of it and when
  await page.click(`${line("t2")} button:has-text('Papers and status')`);
  assert.equal(await page.inputValue(`${field("Paid back on")} input`), "2001-01-15");
  assert.match(await page.textContent(".med-history"), /Jan 16, 2001paid back from the HSA on 2001-01-15; for alex/);
  await page.selectOption(`${field("Status")} select`, "other");
  await page.click(".med-editor button:text-is('Keep')");
  // the day the HSA was established is changed where it is used, and the line it ruled out follows
  await page.click("[data-setting='hsa_established'] button:has-text('Change')");
  await page.fill("[data-setting='hsa_established'] input", "1999-01-01");
  await page.click("[data-setting='hsa_established'] button:text-is('Keep')");
  assert.equal(await page.textContent(`${line("t1")} .ml-status`), "Needs a bill and an EOB" + unsaved);
  // not medical after all: moved from its own row, it leaves the lines and the sums
  await page.click(`${line("t1")} button:has-text('Papers and status')`);
  await page.click(".med-editor .line-list button:has-text('Move')");
  await page.waitForSelector(".med-editor tr.move-row select option[value='food']", { state: "attached" });
  await page.selectOption(".med-editor tr.move-row select", "food");
  await page.click(".med-editor tr.move-row button:has-text('Move it')");
  assert.equal(await page.textContent(`${line("t1")} .ml-status`), "Moves to Food" + unsaved);
  assert.deepEqual(await cards(), ["Could be paid back today $60" + unsaved, "Needs papers $40" + unsaved, "Paid in 2001 $320"]); // leak-guard: allow (made up)
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [
    { kind: "medical_line", txn_id: "t4", status: "hsa", person: "sam", reimbursed_on: "2001-06-01" },
    { kind: "medical_document", txn_id: "t5", document: "eob", link: "https://example.test/kept/d1" },
    {
      kind: "medical_line",
      txn_id: "t3",
      status: "open",
      service_date: "2001-01-20",
      person: "sam",
      insurance: "none",
      note: "paid at the desk",
    },
    { kind: "medical_line", txn_id: "t2", status: "other", person: "alex" },
    { kind: "parameter", key: "hsa_established", value: "1999-01-01", was: null },
    { kind: "line", txn_id: "t1", field: "line_item", value: "food" },
  ]);
  // saved, everything still shows as the next run will have it, marked as waiting for that run
  const waiting = " (includes a saved change the next run will apply)";
  assert.equal(await page.textContent(`${line("t5")} .ml-status`), "Ready to pay back" + waiting);
  assert.deepEqual(await cards(), ["Could be paid back today $60" + waiting, "Needs papers $40" + waiting, "Paid in 2001 $320"]); // leak-guard: allow (made up)
  assert.match(await page.textContent(".unrun-key"), /Dotted figures include saved changes/);
  await page.click(`${line("t5")} button:has-text('Papers and status')`);
  assert.match(await page.textContent(".med-editor .med-paper-list"), /EOB.*added, applies at the next run/);
  assert.equal(await page.locator(".med-editor .med-paper-list button:has-text('Undo')").count(), 0);
  // a saved setting changed again replaces the saved value: ingest applies the change sets in order
  await page.click("[data-setting='hsa_established'] button:has-text('Change')");
  await page.fill("[data-setting='hsa_established'] input", "1998-01-01");
  await page.click("[data-setting='hsa_established'] button:text-is('Keep')");
  assert.deepEqual(await page.evaluate(() => Object.values(staged).map((x) => x.edit)), [
    { kind: "parameter", key: "hsa_established", value: "1998-01-01", was: { value: "1999-01-01" } },
  ]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

const TEST_KINDS = [
  {
    test: "radon",
    name: "Radon",
    unit: "pCi/L",
    found: false,
    level: 4,
    inclusive: true,
    watch: 2,
    every: 24,
    says: "EPA: fix a home at 4 pCi/L or more",
    source: "https://example.test/radon https://example.test/more",
    own: false,
    checked: "2000-12-13",
    defaultLevel: 4,
    defaultEvery: 24,
  },
  {
    test: "water_coliform",
    name: "Well water: coliform bacteria",
    unit: "",
    found: true,
    level: null,
    inclusive: false,
    watch: null,
    every: 12,
    says: "Test once a year; none should be found",
    source: "https://example.test/wells",
    own: false,
  },
  {
    test: "water_nitrate",
    name: "Well water: nitrate",
    unit: "mg/L",
    found: false,
    level: 10,
    inclusive: false,
    watch: null,
    every: 12,
    says: "Test once a year",
    source: "",
    own: false,
  },
  {
    test: "bedroom_co2",
    name: "Bedroom co2",
    unit: "",
    found: false,
    level: null,
    inclusive: false,
    watch: null,
    every: null,
    says: "",
    source: "",
    own: true,
  },
];
const homeTest = (test, name, location, date, result, unit, verdict, more) =>
  Object.assign(
    {
      property: "willow",
      test,
      name,
      location,
      date,
      result,
      unit,
      verdict,
      level: null,
      by: "",
      link: "",
      note: "",
      latest: false,
      nextDue: "",
      due: false,
    },
    more || {},
  );

test("home: tests show each reading against its level and when it is due, added, corrected and removed in place", async () => {
  const home = {
    loans: [],
    estimates: [],
    improvements: [],
    projects: [],
    projectEvents: [],
    testKinds: TEST_KINDS,
    tests: [
      homeTest("radon", "Radon", "basement", "2000-01-10", "5.2", "pCi/L", "act", {
        by: "Acme Widgets",
        link: "https://example.test/report",
      }),
      homeTest("radon", "Radon", "basement", "2001-02-03", "2.4", "pCi/L", "watch", { latest: true, nextDue: "2003-02-03" }),
      homeTest("water_coliform", "Well water: coliform bacteria", "", "2000-05-01", "absent", "", "ok", {
        latest: true,
        nextDue: "2001-05-01",
        due: true,
      }),
      homeTest("bedroom_co2", "Bedroom co2", "", "2001-05-20", "900", "ppm", "no level", { latest: true }),
    ],
    schedule: [],
    parts: [],
    years: [],
    taxes: [],
    month: "2001-06",
    notes: [],
    homes: [{ id: "willow", lines: [{ key: "status", label: "Status", value: "owned", asOf: "", note: "" }] }],
  };
  const page = await open(
    `window.__location = { parameter: { view: 'home', tab: 'tests' } }; window.__answers.getHome = ${JSON.stringify(home)};` +
      "window.__answers.uploadDocument = { id: 'd1', name: 'report.pdf', link: 'https://example.test/kept/d1', madeFolder: false };",
    { now: "2001-06-10T12:00:00Z" }, // a reading added is due, or not, by the page's day
  );
  const at = "#tests-willow";
  await page.waitForSelector(`${at} .home-test`); // a link opens the part
  // what is due leads, then what is worth watching, then the rest; each with its status in words
  assert.deepEqual(
    await page.$$eval(`${at} .home-test`, (cs) =>
      cs.map((c) => c.querySelector("h4").textContent + ": " + c.querySelector(".st").textContent),
    ),
    [
      "Well water: coliform bacteria: Due again since May 1, 2001",
      "Radon, basement: Worth watching",
      "Bedroom co2: No level set",
    ],
  );
  const radon = `${at} .home-test[data-test='radon']`;
  assert.match(
    await page.textContent(`${radon} .project-sums`),
    /Latest2\.4 pCi\/L on Feb 3, 2001Levelact at 4 pCi\/LDue againFeb 3, 2003/,
  );
  assert.match(await page.textContent(`${radon} .test-says`), /EPA: fix a home at 4 pCi\/L or more\. Source More/);
  assert.equal(await page.getAttribute(`${radon} .test-says a`, "href"), "https://example.test/radon");
  // the readings newest first, the one over its level marked, its report a link
  assert.deepEqual(
    await page.$$eval(`${radon} .tl-item`, (ls) =>
      ls.map((l) => l.querySelector(".tag").textContent + " " + l.querySelector(".tl-amount").textContent),
    ),
    ["Watch 2.4 pCi/L", "Over 5.2 pCi/L"],
  );
  assert.equal(await page.getAttribute(`${radon} .tl-item:has-text('Over') a`, "href"), "https://example.test/report");
  // a kind says when its figures were last read against its source
  assert.match(await page.textContent(`${radon} .test-says`), /Read against its source Dec 13, 2000\./);
  // a test of the household's own gets its level here, on the kind's own record, and its readings are judged by it at once
  const co2 = `${at} .home-test[data-test='bedroom_co2']`;
  await page.click(`${co2} .test-settings summary:has-text('Give it a level and an interval')`);
  await page.click(`${co2} [data-record='home_test_kind|bedroom_co2|level'] button:has-text('Change')`);
  await page.fill(`${co2} [data-record='home_test_kind|bedroom_co2|level'] input`, "800");
  await page.click(`${co2} [data-record='home_test_kind|bedroom_co2|level'] button:text-is('Keep')`);
  const unsaved = " (includes a change not saved yet)";
  assert.equal(await page.textContent(`${co2} .project-head .st`), "Over its level" + unsaved);
  assert.match(
    await page.textContent(`${co2} .project-sums`),
    /Levelact above 800 \(your own\) \(includes a change not saved yet\)/,
  );
  assert.match(await page.textContent(`${at} .unrun-key`), /Dotted figures include changes not saved yet/);
  // a kind with no reading yet is offered
  assert.match(await page.textContent(`${at} .untested`), /No reading yetWell water: nitrate: Test once a year Add a reading/);
  const field = (label) => `${at} .improvement-form label:has(span:text-is('${label}'))`;
  // a new reading of a series: its test and place carried over; a result that is no number is refused
  await page.click(`${radon} .project-head button:has-text('Add a reading')`);
  assert.deepEqual(
    [await page.inputValue(`${field("Test")} select`), await page.inputValue(`${field("Where")} input`)],
    ["radon", "basement"],
  );
  assert.equal(await page.isHidden(`${field("Unit")}`), true); // a kind's unit is its own
  await page.fill(`${field("Date tested")} input`, "2001-06-01");
  await page.fill(`${field("Result")} input`, "low");
  await page.click(`${at} button:has-text('Add reading')`);
  assert.match(await page.textContent(`${at} .improvement-form`), /Needs a result that is a number/);
  await page.fill(`${field("Result")} input`, "< 0.5");
  await page.fill(`${field("Note")} input`, "after the fan went in");
  await page.setInputFiles(`${at} .improvement-form input[type=file]`, {
    name: "report.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7 made up"),
  });
  await page.click(`${at} button:has-text('Add reading')`);
  await page.waitForSelector(`${radon} .tl-item:has-text('Jun 1, 2001')`);
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "uploadDocument")[0].args[3]), "home");
  // it is judged at once by the engine's rule, and the series' status and next day follow, each marked
  assert.equal(await page.textContent(`${radon} .project-head .st`), "Under its level" + unsaved);
  assert.match(
    await page.textContent(`${radon} .project-sums`),
    /Latest<0\.5 pCi\/L on Jun 1, 2001 \(includes a change not saved yet\)Levelact at 4 pCi\/LDue againJun 1, 2003 \(/,
  );
  assert.match(await page.textContent(`${radon} .tl-item:has-text('Jun 1, 2001')`), /OK.*after the fan went in.*Undo/);
  // a kind that is found or not is chosen, not typed
  await page.click(`${at} .untested button:has-text('Add a reading')`);
  await page.selectOption(`${field("Test")} select`, "water_coliform");
  assert.equal(await page.isHidden(`${field("Result")} input`), true);
  await page.fill(`${field("Date tested")} input`, "2001-06-02");
  await page.selectOption(`${field("Result")} select`, "present");
  await page.click(`${at} button:has-text('Add reading')`);
  assert.equal(await page.textContent(`${at} .home-test[data-test='water_coliform'] .project-head .st`), "Found" + unsaved);
  assert.deepEqual(
    await page.$$eval(`${at} .home-test`, (cs) => cs.slice(0, 2).map((c) => c.dataset.test)),
    ["bedroom_co2", "water_coliform"], // what is over its level leads
  );
  // a test of the household's own keeps its name as it was written
  await page.click(`${at} .project-actions button:has-text('Add a reading')`);
  await page.selectOption(`${field("Test")} select`, "(another test)");
  await page.fill(`${field("Its name")} input`, "Kitchen PM 2.5");
  await page.fill(`${field("Date tested")} input`, "2001-06-03");
  await page.fill(`${field("Result")} input`, "12");
  await page.fill(`${field("Unit")} input`, "ug/m3");
  await page.click(`${at} button:has-text('Add reading')`);
  assert.match(
    await page.textContent(`${at} .home-test[data-test='kitchen_pm_2_5'] .project-head`),
    /^Kitchen PM 2\.5No level set/,
  );
  // corrected in place; removed, struck until the run, and the pending bar's undo puts a reading back here too
  await page.click(`${radon} .tl-item:has-text('Watch') button:has-text('Change')`);
  await page.fill(`${field("Result")} input`, "2.6");
  await page.click(`${at} button:text-is('Keep')`);
  await page.click(`${radon} .tl-item:has-text('Over') button:has-text('Remove')`);
  assert.equal(await page.locator(`${radon} .tl-item.struck`).count(), 1);
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [
    { kind: "home_test_kind", test: "bedroom_co2", name: "", level: "800", every: "", was: null },
    {
      kind: "home_test",
      property_id: "willow",
      test: "radon",
      date: "2001-06-01",
      result: "<0.5",
      location: "basement",
      note: "after the fan went in",
      link: "https://example.test/kept/d1",
    },
    { kind: "home_test", property_id: "willow", test: "water_coliform", date: "2001-06-02", result: "present" },
    { kind: "home_test_kind", test: "kitchen_pm_2_5", name: "Kitchen PM 2.5", level: "", every: "", was: null },
    { kind: "home_test", property_id: "willow", test: "kitchen_pm_2_5", date: "2001-06-03", result: "12", unit: "ug/m3" },
    { kind: "home_test", property_id: "willow", test: "radon", date: "2001-02-03", result: "2.6", location: "basement" },
    {
      kind: "home_test",
      property_id: "willow",
      test: "radon",
      date: "2000-01-10",
      result: "5.2",
      location: "basement",
      remove: "yes",
    },
  ]);
  // saved, everything still shows as the next run will have it, marked as waiting for that run
  const waiting = " (includes a saved change the next run will apply)";
  assert.equal(await page.textContent(`${radon} .project-head .st`), "Under its level" + waiting);
  assert.equal(await page.textContent(`${co2} .project-head .st`), "Over its level" + waiting);
  assert.match(await page.textContent(`${radon} .tl-item.struck`), /removed at the next run/);
  assert.equal(await page.locator(`${at} .tl-item button:has-text('Undo')`).count(), 0);
  assert.match(await page.textContent(`${at} .unrun-key`), /Dotted figures include saved changes/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("home: a project's papers and payments hang on one timeline, added, corrected and removed in place", async () => {
  const event = (project, date, event, kind, description, amount, link) => ({
    property: "willow",
    project,
    date,
    event,
    kind,
    description,
    amount,
    credit: 0,
    basisAdded: event === "payment" && kind === "capital" ? amount : 0,
    link,
    note: "",
  });
  const home = {
    loans: [],
    estimates: [],
    improvements: [],
    projects: [
      {
        property: "willow",
        project: "Deck",
        status: "under way",
        first: "2001-02-01",
        last: "2001-03-01",
        quotedLow: 100,
        quotedHigh: 100,
        agreed: null,
        invoiced: 100,
        paid: 90,
        basisAdded: 90,
      },
      {
        property: "willow",
        project: "Gutters",
        status: "paid",
        first: "2001-04-01",
        last: "2001-04-01",
        quotedLow: null,
        quotedHigh: null,
        agreed: null,
        invoiced: null,
        paid: 40,
        basisAdded: 0,
      },
    ],
    projectEvents: [
      event("Deck", "2001-02-01", "document", "quote", "Acme Widgets", 100, "https://example.test/quote"),
      event("Deck", "2001-02-20", "document", "invoice", "Acme Widgets", 100, "https://example.test/invoice"),
      event("Deck", "2001-03-01", "payment", "capital", "Deposit", 90, "t7"),
      event("Gutters", "2001-04-01", "payment", "repair", "Gutters", 40, "https://example.test/r"),
    ],
    schedule: [],
    years: [],
    taxes: [],
    month: "2001-06",
    notes: [],
    homes: [
      {
        id: "willow",
        lines: [
          { key: "status", label: "Status", value: "owned", asOf: "", note: "" },
          { key: "capital_improvements", label: "Capital improvements", value: 90, asOf: "", note: "" },
          { key: "repairs", label: "Repairs (not in basis)", value: 40, asOf: "", note: "" },
          { key: "basis", label: "Adjusted basis", value: 1090, asOf: "", note: "" },
        ],
      },
    ],
  };
  const line = {
    id: "t8",
    date: "2001-05-02",
    account: "checking",
    payee: "WILLOW ST",
    payeeRaw: "WILLOW ST",
    amount: -60,
    line_item: "household",
    parts: [],
    items: [],
    decidedBy: "rule",
    status: "",
    note: "",
    key: "WILLOW ST",
    oneOff: false,
  };
  const page = await open(
    `window.__answers.getHome = ${JSON.stringify(home)}; window.__answers.getTransaction = ${JSON.stringify(line)};` +
      "window.__answers.uploadDocument = { id: 'd1', name: 'second quote.pdf', link: 'https://example.test/kept/d1', madeFolder: true };",
  );
  await page.click("#view-home");
  await page.click("#home-body button:has-text('Projects')");
  const at = "#improvements-willow";
  const deck = `${at} .project[data-project='Deck']`;
  await page.waitForSelector(deck);
  // the newest project first; each with where it stands and its sums; its papers and payments by date
  assert.deepEqual(await page.$$eval(`${at} .project h4`, (hs) => hs.map((h) => h.textContent)), ["Gutters", "Deck"]);
  assert.match(await page.textContent(`${deck} .project-head`), /DeckUnder way/);
  assert.match(await page.textContent(`${deck} .project-sums`), /Quoted\$100Invoiced\$100Paid\$90Adds to basis\$90/); // leak-guard: allow (made up)
  assert.deepEqual(
    await page.$$eval(`${deck} .tl-item`, (ls) =>
      ls.map((l) => l.querySelector(".tag").textContent + " " + l.querySelector(".tl-date").textContent),
    ),
    ["Quote Feb 1, 2001", "Invoice Feb 20, 2001", "Paid Mar 1, 2001"],
  );
  assert.match(await page.textContent(`${at} .project-total`), /\$130 paid, \$90 added to basis/); // leak-guard: allow (made up)
  // each opens: a paper by its link, a payment by the line that paid it or the link kept as its receipt
  assert.equal(await page.getAttribute(`${deck} .tl-item:has-text('Quote') a`, "href"), "https://example.test/quote");
  assert.equal(await page.getAttribute(`${deck} .tl-item:has-text('Quote') a`, "rel"), "noopener noreferrer");
  assert.equal(await page.locator(`${deck} .tl-item.pay button:has-text('Payment')`).count(), 1);
  assert.match(
    await page.textContent(`${at} .project[data-project='Gutters'] .tl-item`),
    /Gutters \(repair\) adds nothing to basis/,
  );
  // corrected: the same payment, as a repair now
  await page.click(`${deck} .tl-item.pay button:has-text('Change')`);
  await page.selectOption(`${at} .improvement-form select`, "repair");
  await page.click(`${at} button:text-is('Keep')`);
  // the change shows at once in everything that follows from it, each figure marked as not yet run
  assert.match(await page.textContent(`${deck} .tl-item.pay`), /Deposit \(repair\) adds nothing to basis.*not savedUndo/);
  assert.match(await page.textContent(`${deck} .project-sums`), /Adds to basis\$0 \(includes a change not saved yet\)/); // leak-guard: allow (made up)
  assert.match(await page.textContent(`${at} .unrun-key`), /Dotted figures include changes not saved yet/);
  assert.match(await page.textContent(`${at} .project-total`), /\$130 paid, \$0 added to basis/); // leak-guard: allow (made up)
  // removed: struck through until saved, and Undo puts it back
  await page.click(`${deck} .tl-item:has-text('Invoice') button:has-text('Remove')`);
  assert.equal(await page.locator(`${deck} .tl-item.struck:has-text('Invoice')`).count(), 1);
  await page.click(`${deck} .tl-item:has-text('Invoice') button:has-text('Undo')`);
  assert.equal(await page.locator(`${deck} .tl-item.struck`).count(), 0);
  await page.click(`${at} .project[data-project='Gutters'] button:has-text('Remove')`);
  // a payment added from the line that paid it: its date, payee and amount carried over, the line its receipt
  await page.evaluate(() => openTransaction("t8"));
  await page.click('button:has-text("Add to a home\'s project")');
  await page.waitForSelector(`${at} .improvement-form`);
  const field = (label) => page.inputValue(`${at} .improvement-form label:has(span:text-is('${label}')) input`);
  assert.deepEqual(
    [await field("Date paid"), await field("What was paid for"), await field("Paid"), await field("Receipt")],
    ["2001-05-02", "WILLOW ST", "60.00", "t8"],
  );
  await page.fill(`${at} .improvement-form label:has(span:text-is('Project')) input`, "deck");
  await page.fill(`${at} .improvement-form label:has(span:text-is('What was paid for')) input`, "Final payment");
  await page.click(`${at} button:has-text('Add payment')`);
  assert.match(await page.textContent(`${deck} .tl-item:has-text('Final payment')`), /May 2, 2001Paid.*not savedUndo/); // "deck" is Deck
  // a paper from a file: it goes to Drive, and its edit waits with the rest
  await page.click(`${deck} .project-head button:has-text('Add a document')`);
  assert.equal(await field("Project"), "Deck");
  await page.fill(`${at} .improvement-form label:has(span:text-is('Its date')) input`, "2001-02-10");
  await page.fill(`${at} .improvement-form label:has(span:text-is('From')) input`, "QUILL & INK");
  await page.fill(`${at} .improvement-form label:has(span:text-is('Amount')) input`, "80");
  await page.click(`${at} button:has-text('Add document')`);
  assert.match(
    await page.textContent(`${at} .improvement-form`),
    /Needs a file \(a PDF or an image, up to 10 MB\), or an https link/,
  );
  await page.setInputFiles(`${at} .improvement-form input[type=file]`, {
    name: "second quote.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7 made up"),
  });
  await page.click(`${at} button:has-text('Add document')`);
  await page.waitForSelector(`${deck} .tl-item:has-text('QUILL & INK')`);
  const upload = await page.evaluate(() => window.__calls.filter((c) => c.name === "uploadDocument")[0].args);
  assert.deepEqual(upload, ["second quote.pdf", "application/pdf", Buffer.from("%PDF-1.7 made up").toString("base64")]);
  assert.match(
    await page.textContent(`${deck} .tl-item:has-text('QUILL & INK')`),
    /Feb 10, 2001Quotefrom QUILL & INK\$80 \(includes a change not saved yet\)Open/, // leak-guard: allow (made up)
  ); // leak-guard: allow (made up)
  // a paper by its link starts a project
  await page.click(`${at} .project-actions button:has-text('Add a document')`);
  await page.fill(`${at} .improvement-form label:has(span:text-is('Project')) input`, "Porch");
  await page.selectOption(`${at} .improvement-form select`, "contract");
  await page.fill(`${at} .improvement-form label:has(span:text-is('Its date')) input`, "2001-06-01");
  await page.fill(`${at} .improvement-form label:has(span:text-is('or its link')) input`, "https://example.test/porch");
  await page.click(`${at} button:has-text('Add document')`);
  assert.match(
    await page.textContent(`${at} .project[data-project='Porch'] .project-head`),
    /PorchPlanned \(includes a change not saved yet\)/,
  );
  assert.deepEqual((await page.$$eval(`${at} .project h4`, (hs) => hs.map((h) => h.textContent)))[0], "Porch"); // a new one leads
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent, [
    {
      kind: "improvement",
      property_id: "willow",
      date: "2001-03-01",
      description: "Deposit",
      work: "repair",
      cost: "90",
      receipt: "t7",
      project: "Deck",
    },
    { kind: "improvement", property_id: "willow", date: "2001-04-01", description: "Gutters", work: "removed" },
    {
      kind: "improvement",
      property_id: "willow",
      date: "2001-05-02",
      description: "Final payment",
      work: "capital",
      cost: "60.00",
      receipt: "t8",
      project: "deck",
    },
    {
      kind: "project_document",
      property_id: "willow",
      project: "Deck",
      date: "2001-02-10",
      document: "quote",
      link: "https://example.test/kept/d1",
      vendor: "QUILL & INK",
      amount: "80",
    },
    {
      kind: "project_document",
      property_id: "willow",
      project: "Porch",
      date: "2001-06-01",
      document: "contract",
      link: "https://example.test/porch",
    },
  ]);
  // saved, the changes still show as the next run will have them, marked as waiting for it
  const saved = "\\(includes a saved change the next run will apply\\)";
  assert.match(
    await page.textContent(`${deck} .project-sums`),
    new RegExp(`Quoted\\$80 to \\$100 ${saved}Invoiced\\$100 ${saved}Paid\\$150 ${saved}Adds to basis\\$60 ${saved}`), // leak-guard: allow (made up)
  );
  assert.match(await page.textContent(`${deck} .project-head`), new RegExp(`DeckPaid ${saved}`));
  assert.match(await page.textContent(`${at} .project[data-project='Gutters'] .tl-item`), /removed at the next run/);
  assert.equal(await page.locator(`${at} .tl-item button:has-text('Undo')`).count(), 0); // a saved change is discarded on Status
  assert.match(await page.textContent(`${at} .project-total`), /\$150 paid, \$60 added to basis/); // leak-guard: allow (made up)
  // and the home's basis follows on its overview
  await page.click("#home-body .subtabs button:has-text('Overview')");
  assert.match(await page.textContent("#home-body .unrun-key"), /Dotted figures include saved changes/);
  // the deposit became a repair, the gutters went, a capital payment came: 90 of capital work is now 60
  assert.deepEqual(
    await page.$$eval("#home-body .w-table tr", (rs) => rs.slice(1).map((r) => r.textContent.replace(/ \(includes.*\)/, " *"))),
    ["Capital improvements$60 *", "Repairs (not in basis)$90 *", "Adjusted basis$1,060 *"], // leak-guard: allow (made up)
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("over time: each month's spending stacked by Group, as dollars or shares, one-offs out, Groups opened and picked", async () => {
  // 14 months to today, made up: food and petrol every month, a hobby once with a one-off
  const months = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.UTC(2026, 10 - i, 3));
    months.push(d.toISOString().slice(0, 10));
  }
  const days = [];
  months.forEach((d) => {
    days.push([d, "food", 60], [d, "petrol", 20], [d, "media", 10]);
  });
  days.push([months[12], "hobby", 90]);
  const book = {
    groups: { food: "living", media: "living", petrol: "commute", hobby: "fun" },
    recurring: [],
    targets: [],
    days,
    oneOffs: [[months[12], "hobby", 90]],
  };
  const page = await open(
    `window.today = () => "2026-11-13"; window.__answers.getLines = []; window.__answers.getBudgetBook = ${JSON.stringify({ tracked: [], charges: [], book })};`,
    { now: "2026-11-13T12:00:00Z" }, // the chart's own "so far" reads the clock, so the test holds it in its month
  );
  await page.click("#view-flows");
  await page.click("#flows-tabs button:has-text('Over time')");
  await page.waitForSelector("#flows-overtime .spend-bars");
  assert.equal(await page.isHidden("#controls"), true); // one period's controls give way to the range
  const legend = () => page.$$eval("#flows-overtime .legend span", (s) => s.map((x) => x.textContent));
  assert.deepEqual(await legend(), ["Living", "Commute", "Fun"]); // most spent first
  // the last two years: every month from the first spending to this one, a bar each
  assert.equal(await page.locator("#flows-overtime .spend-month").count(), 14);
  // a bar's lowest part: near the foot of its column
  const foot = async (n) => {
    const box = await page.locator(`#flows-overtime .spend-month:nth-of-type(${n}) .hit`).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 3);
  };
  const tip = async (n) => {
    await page.hover(`#flows-overtime .spend-month:nth-of-type(${n}) .hit`);
    return page.textContent("#flows-overtime .tip");
  };
  assert.match(await tip(13), /October 2026: \$180Fun\$9050%Commute\$2011%Living\$7039%/); // leak-guard: allow (made up)
  assert.match(await tip(14), /November 2026, so far: \$90/); // leak-guard: allow (made up)
  // one-offs out: October is its usual self
  await page.check("#flows-overtime .spend-oneoff input");
  assert.match(await tip(13), /October 2026: \$90Commute/); // leak-guard: allow (made up)
  assert.deepEqual(await legend(), ["Living", "Commute"]); // the hobby's only spending was a one-off
  // shares: every bar reaches 100%, and the axis says so
  await page.click("#flows-overtime button:has-text('Percent')");
  assert.match(await page.textContent("#flows-overtime .spend-plot svg"), /100%/);
  // a Group's bar opens its Line Items; picking draws them, the rest folding into Other
  await foot(5);
  assert.equal(await page.inputValue('#flows-overtime select[aria-label="Which Group\'s Line Items"]'), "living");
  assert.deepEqual(await legend(), ["Food", "Media"]);
  await page.click("#flows-overtime .line-pick:has-text('Media')");
  assert.deepEqual(await legend(), ["Food", "Other"]);
  assert.equal(
    await page.getAttribute("#flows-overtime .line-pick:has-text('Food') .swatch", "style"),
    "background: var(--series-1);",
  );
  // the numbers as a table, newest first
  await page.click("#flows-overtime .spend-table summary");
  assert.deepEqual(
    await page.$$eval("#flows-overtime .spend-table tbody tr:first-child td", (t) => t.map((x) => x.textContent)),
    ["November 2026", "86%", "14%", "$70"], // leak-guard: allow (made up)
  );
  // a Line Item's bar opens its lines for that month
  await page.click("#flows-overtime button:has-text('Dollars')");
  await foot(14);
  await page.waitForSelector("aside.drawer");
  assert.match(await page.textContent("aside.drawer"), /Food.*November 2026: \$60 spent, one-offs left out\./s); // leak-guard: allow (made up)
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("over time: a month comes to the same by Group and by Line Item, money back drawn under the line", async () => {
  // made up: a month where one Line Item of a Group got more back than it spent
  const book = {
    groups: { food: "living", household: "living", petrol: "commute" },
    recurring: [],
    targets: [],
    days: [
      ["2026-09-03", "food", 60],
      ["2026-10-03", "food", 60],
      ["2026-10-05", "household", -25],
      ["2026-10-06", "petrol", 20],
    ],
    oneOffs: [],
  };
  const page = await open(
    `window.today = () => "2026-11-13"; window.__answers.getLines = []; window.__answers.getBudgetBook = ${JSON.stringify({ tracked: [], charges: [], book })};`,
    { now: "2026-11-13T12:00:00Z" },
  );
  await page.click("#view-flows");
  await page.click("#flows-tabs button:has-text('Over time')");
  await page.waitForSelector("#flows-overtime .spend-bars");
  const tip = async () => {
    await page.hover("#flows-overtime .spend-month:nth-of-type(2) .hit");
    return page.textContent("#flows-overtime .tip");
  };
  // by group the money back comes off its Group, so nothing is under the line
  assert.match(await tip(), /^October 2026: \$55Commute\$20/); // leak-guard: allow (made up)
  assert.equal(await page.locator("#flows-overtime .spend-bars rect.back").count(), 0);
  // by Line Item the month still comes to the same, with the money back under the line and said
  await page.selectOption("#flows-overtime select[aria-label='Add up by']", "line_item");
  assert.match(await tip(), /^October 2026: \$55, after \$25 back/); // leak-guard: allow (made up)
  assert.match(await tip(), /Household: \$25 more back than spent/); // leak-guard: allow (made up)
  assert.equal(await page.locator("#flows-overtime .spend-bars rect.back").count(), 1);
  assert.match(
    await page.textContent("#flows-overtime .spend-chart .support"),
    /less what came back, which is drawn under the line/,
  );
  assert.match(await page.textContent("#flows-overtime .spend-plot svg"), /-\$/); // the axis runs under zero
  // the table's row adds up to its total, and the list beside it nets the money back too
  await page.click("#flows-overtime .spend-table summary");
  assert.deepEqual(
    await page.$$eval("#flows-overtime .spend-table tbody tr:nth-child(1) td", (t) => t.map((x) => x.textContent.trim())),
    ["October 2026", "$60", "$20", "-$25", "$55"], // leak-guard: allow (made up)
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("search: Transactions found by patterns on any field, sorted by any column, moved together, opened to correct", async () => {
  const L = (id, date, account, amount, payee, line_item, more = {}) => ({
    id,
    date,
    account,
    payee,
    raw: payee,
    amount,
    line_item,
    split: "",
    items: "",
    key: payee.toUpperCase(),
    note: "",
    oneOff: false,
    decidedBy: "rule",
    status: "decided",
    recurring: "",
    recurringName: "",
    recurringCounts: false,
    source: "csv",
    doc: "d1",
    ...more,
  });
  const search = {
    lines: [
      L("t1", "2026-03-04", "card", -12, "Page Turner Books", "media", {
        raw: "PAGE TURNER BOOKS 0042",
        recurring: "PAGE TURNER BOOKS",
        recurringName: "Book club",
        recurringCounts: true,
      }),
      L("t2", "2026-03-02", "card", -50, "ACME GROCER", "food", { split: "food -30.00; household -20.00" }),
      L("t3", "2026-02-10", "checking", -30, "BLUE PUMP FUEL", "misc"),
      L("t4", "2026-01-15", "checking", 80, "WILLOW ST", "family", { status: "open" }),
      L("t5", "2025-12-20", "card", -9, "ACME GROCER", "misc", { note: "party ice" }),
    ],
    groups: { media: "fun", food: "living", household: "living", misc: "other", family: "family", petrol: "commute" },
    line_items: ["family", "food", "household", "media", "misc", "petrol"],
    charges: [{ key: "PAGE TURNER BOOKS", name: "Book club" }],
    ascribed: true,
  };
  const t3 = {
    id: "t3",
    date: "2026-02-10",
    account: "checking",
    payee: "BLUE PUMP FUEL",
    payeeRaw: "BLUE PUMP FUEL",
    amount: -30,
    line_item: "misc",
    parts: [],
    items: [],
    decidedBy: "rule",
    status: "decided",
    note: "",
    key: "BLUE PUMP FUEL",
    oneOff: false,
    recurring: "",
    recurringName: "",
    recurringCounts: false,
    source: "csv",
    doc: "d1",
  };
  const page = await open(
    `window.__answers.getSearch = ${JSON.stringify(search)}; window.__answers.getTransaction = ${JSON.stringify(t3)};`,
    { now: "2026-03-15T12:00:00" },
  );
  await page.click("#view-flows");
  await page.click("#view-books");
  await page.click("#edit-tabs button:has-text('Search')");
  await page.waitForSelector("#flows-search .search-table");
  assert.equal(await page.isHidden("#controls"), true);
  const ids = () => page.$$eval("#flows-search .search-row td:nth-child(3) div:first-child", (d) => d.map((x) => x.textContent));
  const count = () => page.textContent("#flows-search .search-count");
  const rows = (n) => page.waitForFunction((n) => document.querySelectorAll("#flows-search .search-row").length === n, n);
  const chips = () => page.$$eval("#flows-search .search-chips .fchip", (c) => c.map((x) => x.textContent));
  const bar = "#flows-search input.search-input";
  const options = () => page.$$eval("#search-menu .opt .what span:first-child", (o) => o.map((x) => x.textContent));
  // 90 days ending today to start: every line here
  assert.match(await page.textContent("#flows-search .search-datechip"), /^90 days ending todayDec 16, 2025 to Mar 15, 2026$/);
  assert.match(await count(), /^5 of 5 Transactions in these dates: \$101\.00 out, \$80\.00 in\./); // leak-guard: allow (made up)
  // a word typed is found in any text; it becomes a chip
  await page.click(bar);
  await page.keyboard.type("grocer");
  assert.equal((await options())[0], "Any text holds grocer");
  await page.keyboard.press("Enter");
  await rows(2);
  assert.deepEqual(await chips(), ["Any textgrocer"]);
  assert.equal(await page.inputValue(bar), "");
  // Backspace in the empty box takes the last chip off
  await page.keyboard.press("Backspace");
  await rows(5);
  assert.deepEqual(await chips(), []);
  // a field named is offered, with Filter and Group by on the one highlighted
  await page.keyboard.type("pay");
  assert.deepEqual((await options()).slice(0, 2), ["Any text holds pay", "Payee"]);
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator("#search-menu .opt.hi button").count(), 2);
  await page.keyboard.press("Enter"); // the field waits for its value
  assert.equal(await page.textContent("#flows-search .fchip.draft"), "Payee");
  await page.keyboard.type("^grocer");
  await page.keyboard.press("Enter"); // a pattern: ^ anchors it
  await rows(0);
  assert.deepEqual(await chips(), ["Payee^grocer"]);
  // its details in the card, changed in place; a broken pattern says why and filters nothing
  await page.fill("#flows-search .search-card input[data-field='payee']", "(acme");
  await page.waitForSelector("#flows-search .search-error:not(:empty)");
  assert.match(await page.textContent("#flows-search [data-filter='payee'] .search-error"), /Not a pattern/);
  assert.equal(await page.getAttribute("#flows-search input[data-field='payee']", "aria-invalid"), "true");
  assert.match(await count(), /^5 of 5/);
  assert.deepEqual(await chips(), ["Payee(acme"]);
  await page.click("#flows-search [data-filter='payee'] button.x");
  assert.deepEqual(await chips(), []);
  // "field: text" names the field as it is typed: the bank's text, a split's part
  await page.click(bar);
  await page.keyboard.type("bank's text: \\d{4}");
  await page.keyboard.press("Enter");
  await rows(1);
  assert.match(await page.textContent("#flows-search .search-row"), /Book club/);
  await page.keyboard.press("Backspace");
  await page.keyboard.type("Line Item: house");
  assert.equal((await options())[0], "Line Item holds house");
  await page.keyboard.press("Enter");
  await rows(1);
  await page.keyboard.press("Backspace");
  // a value the lines hold, chosen from the list, is found exactly
  await page.keyboard.type("line_item:");
  assert.deepEqual((await options()).slice(0, 2), ["Misc", "Family"]); // the commonest first
  await page.keyboard.press("Enter");
  await rows(2);
  assert.deepEqual(await chips(), ["Line Item^misc$"]);
  await page.keyboard.press("Backspace");
  // an amount, and the dates: a year ending today is this year so far, stepped back a year at a time
  await page.keyboard.type("amount: <40");
  await page.keyboard.press("Enter");
  await rows(3);
  await page.click("#flows-search .search-datechip");
  await page.click(".search-dmenu button.row:has-text('A year')");
  assert.match(await page.textContent(".search-dmenu .dfoot"), /^2026 so far: Jan 1 to Mar 15, 2026/);
  await page.click(".search-dmenu button:has-text('Apply')");
  await rows(2);
  assert.deepEqual(await ids(), ["Page Turner Books", "BLUE PUMP FUEL"]);
  assert.match(await count(), /^2 of 4 Transactions in these dates/);
  assert.equal(await page.isDisabled("#flows-search .search-dates button.step[aria-label^='On']"), true);
  await page.click("#flows-search .search-dates button.step[aria-label^='Back']");
  await rows(1);
  assert.match(await page.textContent("#flows-search .search-datechip"), /^2025Jan 1 to Dec 31, 2025/);
  // a custom length: an end and days back
  await page.click("#flows-search .search-datechip");
  await page.fill(".search-dmenu input[aria-label='Days']", "45");
  await page.click(".search-dmenu button.row:has-text('Today')");
  assert.match(await page.textContent(".search-dmenu .dfoot"), /^45 days ending today: Jan 30 to Mar 15, 2026/);
  await page.click(".search-dmenu button:has-text('Apply')");
  await rows(2); // Feb 10 and Mar 4, both under 40
  await page.click("#flows-search .search-datechip");
  await page.click(".search-dmenu button.row:has-text('90 days')");
  await page.click(".search-dmenu button:has-text('Apply')");
  await page.click("#flows-search .search-chips .fchip:has-text('Amount') button.x");
  await rows(5);
  // a yes-or-no field offers its choices
  await page.click(bar);
  await page.keyboard.type("in a rec");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.deepEqual(await options(), ["In a recurring charge: Yes", "In a recurring charge: No"]);
  await page.keyboard.press("Enter");
  await rows(1);
  assert.deepEqual(await ids(), ["Page Turner Books"]);
  await page.keyboard.press("Backspace");
  await rows(5);
  // sorted by any column: amount, smallest first, then back
  await page.click("#flows-search th button:has-text('Amount')");
  assert.deepEqual(await ids(), ["ACME GROCER", "BLUE PUMP FUEL", "Page Turner Books", "ACME GROCER", "WILLOW ST"]);
  assert.equal(await page.getAttribute("#flows-search th:has(button:has-text('Amount'))", "aria-sort"), "ascending");
  await page.click("#flows-search th button:has-text('Account')");
  assert.deepEqual((await ids()).slice(0, 3), ["Page Turner Books", "ACME GROCER", "ACME GROCER"]); // card, newest first
  // any field sorts, the ones with no column from the menu
  await page.selectOption("#flows-search select[aria-label='Sort by']", "status");
  assert.deepEqual((await ids()).slice(-1), ["WILLOW ST"]); // decided before open
  assert.match(await page.textContent("#flows-search .search-row"), /by rule/); // why it has its Line Item
  // the sum of what was found, at the head and the table's foot
  assert.equal(await page.textContent("#flows-search .search-total"), "Total -$21.00"); // leak-guard: allow (made up)
  assert.match(await page.textContent("#flows-search tfoot"), /Total 5 Transactions-\$21\.00/); // leak-guard: allow (made up)
  // grouped: a row per Group with its lines and sum, shut until opened; the biggest first
  await page.click(bar);
  await page.keyboard.type("payee");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Enter"); // Groups by the field
  await page.waitForSelector("#flows-search tr.search-group");
  assert.deepEqual(await chips(), ["Grouped by payee"]);
  const heads = await page.locator("#flows-search tr.search-group").allTextContents();
  assert.equal(heads.length, 4);
  assert.match(heads[0], /^WILLOW ST 1 Transaction\$80\.00$/); // the biggest sum first, in or out // leak-guard: allow (made up)
  assert.ok(heads.some((h) => /^ACME GROCER 2 Transactions-\$/.test(h)));
  assert.equal(await page.locator("#flows-search .search-row").count(), 0);
  await page.click("#flows-search tr.search-group:has-text('ACME GROCER')");
  assert.equal(await page.locator("#flows-search .search-row").count(), 2);
  assert.equal(await page.getAttribute("#flows-search tr.search-group:has-text('ACME GROCER')", "aria-expanded"), "true");
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains("search-group")), true); // focus kept
  await page.keyboard.press("Enter"); // and shut again
  assert.equal(await page.locator("#flows-search .search-row").count(), 0);
  assert.match(await page.textContent("#flows-search tfoot"), /Total 5 Transactions/);
  await page.selectOption("#flows-search .search-card select[aria-label='Group by']", "");
  assert.deepEqual(await chips(), []);
  // changing every line found waits behind Bulk edit
  assert.equal(await page.locator("#flows-search .search-bulk").count(), 0);
  await page.click("#flows-search button:has-text('Bulk edit')");
  assert.equal(await page.getAttribute("#flows-search button:has-text('Close bulk edit')", "aria-expanded"), "true");
  // the misc lines moved together; each its own change, shown at once
  await page.click(bar);
  await page.keyboard.type("Line Item: misc");
  await page.keyboard.press("Enter");
  await rows(2);
  await page.selectOption("#flows-search .search-bulk select", "petrol");
  await page.click("#flows-search .search-bulk button:has-text('Move 2 Transactions')");
  assert.match(await page.textContent("#flows-search .search-flash"), /2 moved to Petrol\. Not saved yet\./);
  assert.equal(await page.locator("#flows-search .search-row.changed").count(), 2);
  assert.match(await page.textContent("#flows-search .search-row"), /Petrol.*Commute.*changed, not saved/); // in the order shown
  // undone in one step, and done again
  await page.click("#flows-search .search-flash button:has-text('Undo')");
  assert.deepEqual(await staged(page), []);
  assert.equal(await page.locator("#flows-search .search-row.changed").count(), 0);
  await page.selectOption("#flows-search .search-bulk select", "petrol");
  await page.click("#flows-search .search-bulk button:has-text('Move 2 Transactions')");
  assert.deepEqual((await staged(page)).sort(), [
    "2025-12-20 ACME GROCER -$9.00: Petrol", // leak-guard: allow (made up)
    "2026-02-10 BLUE PUMP FUEL -$30.00: Petrol", // leak-guard: allow (made up)
  ]);
  // a line opens on its page: the bank's fields as they came, and its recurring charge to set
  await page.click("#flows-search .search-row:has-text('BLUE PUMP FUEL')");
  await page.waitForSelector('dl.facts dt:has-text("Bank\'s text")');
  assert.match(await page.textContent("dl.facts"), /Read fromcsv \(file d1\)/);
  // the line's page keeps the whole tab bar, and Back says where it goes: the search as it was left
  assert.equal(await page.locator("#edit-tabs button:has-text('Search')").count(), 1);
  await page.click("button:has-text('Back to Search')");
  await page.waitForSelector("#flows-search .search-table");
  assert.deepEqual(await chips(), ["Line Itemmisc"]); // the search as it was left
  assert.match(await page.textContent("#flows-search .search-datechip"), /^90 days ending today/);
  await page.click("#flows-search .search-row:has-text('BLUE PUMP FUEL')");
  await page.click("button:has-text('Count it with another charge')");
  await page.selectOption("[aria-label='The recurring charge BLUE PUMP FUEL is part of']", "PAGE TURNER BOOKS");
  await page.click("button:has-text('Count it')");
  assert.ok((await staged(page)).includes("BLUE PUMP FUEL: part of Book club"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("search says when the last run was before Transactions carried their recurring charge; a link opens it", async () => {
  const page = await open(
    `window.__answers.getSearch = ${JSON.stringify({ lines: [], groups: {}, line_items: [], charges: [], ascribed: false })}; window.__location = { parameter: { view: "flows", tab: "search" } };`,
  );
  await page.waitForSelector("#flows-search .search-results");
  assert.match(await page.textContent("#flows-search .search-results"), /show after the next run/);
  assert.equal(await page.getAttribute("#flows-tabs button[data-tab='search']", "aria-pressed"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("alerts: each Line Item is set for people or for no one, and a person's address is kept on the person", async () => {
  const row = (key, section, name, detail, from = "", until = "") => ({
    key,
    section,
    name,
    group: "",
    item: name,
    detail,
    show_from: from,
    show_until: until,
    link: "",
    to: "",
    routing: "unassigned",
  });
  const alerts = [
    row("tax_federal", "Taxes and benefits", "Federal withholding", "within 500 of the target refund"),
    row("download_paystubs_sam", "Books upkeep", "Paystubs (sam)", "has everything through October 30, 2001", "2001-02-01"), // due now: the page's clock is 2001-03-02
    row("review", "Books upkeep", "Review questions", "no questions"),
    row("budget_checks", "Spending", "Budgets to check", "no budget well above usual"),
    row("email", "System", "The weekly email's own trouble", "checked live: Reports or the inbox it can't read"),
  ];
  const person = (id, name, email) => ({ person_id: id, name, role: "adult", birth_date: "", line_items: "", email });
  const page = await open(
    `window.__answers.getEditor.alerts = ${JSON.stringify(alerts)};` +
      // the people are the household's: one with an address can be emailed
      `window.__answers.getEditor.people = ${JSON.stringify([person("alex", "Alex", "alex@example.com"), person("sam", "Sam", "")])};` +
      "window.__answers.getEditor.parameters.push({ key: 'alert_to:review', value: 'alex', source: 'web' });",
  );
  await page.click("#view-status");
  await page.click("#status-tabs button[data-tab='edit:alerts']");
  await page.waitForSelector(".alerts .alert-section");
  assert.deepEqual(await page.$$eval(".alert-section h3", (h) => h.map((x) => x.textContent)), [
    "Taxes and benefits",
    "Books upkeep",
    "Spending",
    "System",
  ]);
  const rowOf = (key) => `.alert-row[data-alert='${key}']`;
  // what each is doing now, and who is chosen: the review goes to alex, four have no one
  assert.match(await page.textContent(`${rowOf("download_paystubs_sam")} .alert-what`), /Due now: has everything/);
  assert.match(await page.textContent(`${rowOf("email")} .alert-what`), /Checked when the weekly email runs/);
  assert.equal(await page.getAttribute(`${rowOf("review")} button.person`, "aria-pressed"), "true");
  assert.match(await page.textContent(".alerts-unchosen"), /^4 alerts have no one chosen/);
  // everyone in the household is listed, with their address or none; who is in it is kept under Setup, Household
  const sam = ".alert-row[data-person='sam']";
  assert.match(await page.textContent(sam), /Sam.*No address: not emailed/);
  assert.equal(await page.locator(".alert-people button:text-is('Setup, Household')").count(), 1);
  // an address for Sam, kept on the person, then the paystubs alert set for them alone
  await page.click(`${sam} button:text-is('Add an address')`);
  await page.fill(".person-form input", "not an address");
  await page.click(".person-form button:text-is('Keep')");
  assert.equal(await page.textContent(".person-form .error"), "That is not one email address.");
  await page.fill(".person-form input", "sam@example.com");
  await page.click(".person-form button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["email Sam at sam@example.com"]);
  await page.click(`${rowOf("download_paystubs_sam")} button.person:has-text('Sam')`);
  // the tax alert to both, the budget checks to no one
  await page.click(`${rowOf("tax_federal")} button.person:has-text('Alex')`);
  await page.click(`${rowOf("tax_federal")} button.person:has-text('Sam')`);
  await page.check(`${rowOf("budget_checks")} .alert-off input`);
  assert.equal(await page.isDisabled(`${rowOf("budget_checks")} button.person:has-text('Alex')`), true);
  assert.match(await page.textContent(".alerts-unchosen"), /^1 alert has no one chosen/); // the script's trouble
  // alex is no longer emailed: still one of the household, their alerts lose them, and the review then has no one
  await page.click(".alert-row[data-person='alex'] button:text-is('Stop emailing')");
  assert.match(await page.textContent(".alert-row[data-person='alex']"), /Alex.*No address: not emailed/);
  assert.equal(await page.locator(`${rowOf("review")} .tag.warn`).count(), 1);
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  const blank = { name: "Sam", role: "adult", birth_date: "", line_items: "", email: "" };
  assert.deepEqual(
    sent.filter((e) => e.kind === "person"),
    [
      { kind: "person", person_id: "sam", name: "Sam", role: "adult", email: "sam@example.com", was: blank },
      {
        kind: "person",
        person_id: "alex",
        name: "Alex",
        role: "adult",
        email: "",
        was: { ...blank, name: "Alex", email: "alex@example.com" },
      },
    ],
  );
  assert.deepEqual(Object.fromEntries(sent.filter((e) => e.kind === "parameter").map((e) => [e.key, [e.value, e.was]])), {
    "alert_to:download_paystubs_sam": ["sam", null],
    "alert_to:tax_federal": ["sam", null], // alex's part went with alex
    "alert_to:budget_checks": ["none", null],
    "alert_to:review": ["", { value: "alex" }],
  });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("merchants: how each is decided; one switched to Transaction by Transaction and back over its Transactions, an answer taken back, keys merged and split", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'merchants' } };" +
      OWNERS +
      "window.__answers.getMerchants = [" +
      "{ key: 'ACME GROCER', answer: 'every', line_item: 'food', filed: 'food', owner: '', lines: '40', total: '-900', first: '2001-01-05'," +
      "  last: '2001-06-01', open: '0', by_hand: '3', by_answer: '37', decided: 'your decision', merged: '', example: 'ACME GROCER 12', swept: '' }," +
      "{ key: 'QUILL & INK', answer: 'ask', line_item: 'hobby', filed: 'hobby', owner: 'kids', lines: '6', total: '-60', first: '2001-02-01'," +
      "  last: '2001-03-01', open: '2', by_hand: '4', decided: 'you', merged: 'QUILLINK ONLINE', example: 'QUILL & INK 3', swept: '' }," +
      "{ key: 'WILLOW ST', answer: '', line_item: '', filed: 'household', owner: '', lines: '2', total: '-20', first: '2001-01-01'," +
      "  last: '2001-01-09', open: '0', by_hand: '0', decided: 'model', merged: '', example: 'WILLOW ST CAFE', swept: '' }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list .md-row");
  assert.ok((await page.$$eval("#edit-tabs button", (b) => b.map((x) => x.textContent))).includes("Merchants"));
  assert.deepEqual(await page.$$eval(".md-row", (r) => r.map((x) => x.textContent)), [
    "ACME GROCEREvery Transaction: Food · 40 Transactions, -$900.00", // leak-guard: allow (made up)
    "QUILL & INKAsked Transaction by Transaction · 6 Transactions, -$60.00", // leak-guard: allow (made up)
    "WILLOW STMostly Household · 2 Transactions, -$20.00", // leak-guard: allow (made up)
  ]);
  const its = "section.editor-section:has(> h3:text-is('How its Transactions are decided'))";
  // one Line Item to line by line: the page says how many lines are asked about again
  await page.click(".md-row:has-text('ACME GROCER')");
  await page.selectOption(its + " label:has-text('Its Transactions') select", "ask");
  assert.match(await page.textContent(its), /The 37 Transactions its answer decides will each be asked about in Review/);
  await page.click(its + " button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["merchant ACME GROCER: asked Transaction by Transaction"]);
  assert.match(await page.textContent(".md-detail .facts"), /Asked Transaction by Transaction/); // shows at once
  // line by line to one Line Item: given over the lines answered one by one unless that is unticked
  await page.click(".md-row:has-text('QUILL & INK')");
  await page.selectOption(its + " label:has-text('Its Transactions') select", "every");
  assert.match(await page.textContent(its), /Also the 4 Transactions answered one by one/);
  assert.equal(await page.isChecked(its + " input[type=checkbox]"), true);
  await page.click(its + " button:text-is('Keep')");
  // a merchant's answer taken back
  await page.click(".md-row:has-text('ACME GROCER')");
  await page.selectOption(its + " label:has-text('Its Transactions') select", "none");
  await page.click(its + " button:text-is('Keep')");
  assert.deepEqual(await page.evaluate(() => Object.values(window.staged).map((s) => s.edit)), [
    { kind: "merchant", key: "ACME GROCER", answer: "none" },
    { kind: "merchant", key: "QUILL & INK", answer: "every", line_item: "hobby", sweep: "TRUE" },
  ]);
  // two keys that are one merchant: merged, the lines count under the other at once; a merged key split off again
  const same = "section.editor-section:has(> h3:text-is('The same merchant'))";
  await page.click(".md-row:has-text('WILLOW ST')");
  await page.click(same + " button:text-is('Merge')");
  assert.equal(await page.textContent(same + " .error"), "Choose the merchant it is the same as.");
  await page.selectOption(same + " select", "QUILL & INK");
  await page.click(same + " button:text-is('Merge')");
  const rows = await page.$$eval(".md-row", (r) => r.map((x) => x.textContent));
  assert.equal(rows.length, 2);
  assert.match(rows.join("|"), /QUILL & INKEvery Transaction: Hobby · 8 Transactions, -\$80\.00/); // leak-guard: allow (made up)
  assert.match(await page.textContent(".md-detail .facts"), /Also countsQUILLINK ONLINE, WILLOW ST/);
  await page.click(same + " .merged-keys li:has-text('QUILLINK ONLINE') button");
  assert.deepEqual((await staged(page)).slice(2), [
    "merchant WILLOW ST: the same as QUILL & INK",
    "merchant QUILLINK ONLINE: on its own",
  ]);
  await page.close();
});

test("taxes open on the overview: the pay that moved the bottom line and what is still decided, the return a tab away; care merchants are marked tax eligible", async () => {
  const line = (key, label, value) => ({ line: key, key, label, value, filed: null });
  const figure = (section, key, label, amountLabel, amount, effectLabel, effect, note) => ({
    year: "2001",
    section,
    key,
    label,
    amountLabel,
    amount,
    effectLabel,
    effect,
    note,
  });
  const page = await open(
    "window.__answers.getTaxes = " +
      JSON.stringify({
        years: [
          { year: "2001", filed: false, forms: { "Form 1040": [line("1z", "Wages (W-2 box 1)", 90), line("37", "Refund", 5)] } },
        ],
        plan: [],
        accounts: [],
        notes: [],
        filed: {},
        history: [],
        totals: [],
        law: [],
        parts: {},
        overview: [
          figure("moved", "vests", "Vests", "Pay this year", 9000, "Moved the bottom line", 70, "It adds about 2,050 of tax."),
          figure("decide", "capital_gains", "Capital gains", "Sold so far, net", -90, "Each 1,000 of long-term gain", 20, ""),
          figure("decide", "charity", "Giving", "Given so far", 500, "Each 1,000 more", -40, "All of it counts."),
          figure("decide", "pre_tax", "Put away before tax", "On course for", 7000, "Each 1,000 more", 0, ""),
          figure(
            "also",
            "care",
            "Dependent care",
            "Credit",
            40,
            "",
            null,
            "500 of 600 paid counts as care for 1 under 13; 100 is not marked tax eligible yet.",
          ),
        ],
      }) +
      ";" +
      OWNERS +
      "window.__answers.getMerchants = [" +
      "{ key: 'WILLOW ST', answer: 'every', line_item: 'kids', filed: 'kids', owner: '', lines: '4', total: '-600', first: '2001-01-01'," +
      "  last: '2001-06-09', open: '0', by_hand: '0', by_answer: '4', decided: 'your decision', merged: '', example: 'WILLOW ST CAMP', swept: ''," +
      "  tax_use: 'care', tax_eligible: '', tax_waiting: '3' }," +
      "{ key: 'ACME GROCER', answer: 'every', line_item: 'food', filed: 'food', owner: '', lines: '9', total: '-90', first: '2001-01-01'," +
      "  last: '2001-06-09', open: '0', by_hand: '0', by_answer: '9', decided: 'your decision', merged: '', example: 'ACME GROCER 12', swept: ''," +
      "  tax_use: '', tax_eligible: '', tax_waiting: '0' }];",
  );
  await page.click("#view-taxes");
  await page.waitForSelector("#taxes-body .tax-figure");
  assert.equal(await page.getAttribute("#taxes-body .subtabs button:text-is('Overview')", "aria-pressed"), "true");
  // the pay that moved the bottom line, then what is still decided; nothing fixed or capped
  assert.deepEqual(await page.$$eval("#taxes-body .tax-figures", (p) => p.map((x) => x.querySelector("h2").textContent)), [
    "What moved it",
    "Yours to decide",
  ]);
  assert.deepEqual(await page.$$eval("#taxes-body .tax-figure", (r) => r.map((x) => x.querySelector("h3").textContent)), [
    "Vests",
    "Capital gains",
    "Giving",
    "Put away before tax",
  ]);
  const figureText = (label) => page.textContent(`#taxes-body .tax-figure:has(h3:text-is('${label}'))`);
  assert.match(await figureText("Vests"), /Pay this year\$9,000Moved the bottom line\$70 more owedIt adds about/); // leak-guard: allow (made up)
  assert.match(await figureText("Giving"), /Given so far\$500Each 1,000 more\$40 less owed/); // leak-guard: allow (made up)
  assert.match(await figureText("Capital gains"), /Sold so far, net-\$90Each 1,000 of long-term gain\$20 more owed/); // leak-guard: allow (made up)
  assert.match(await figureText("Put away before tax"), /Each 1,000 moreNo change/);
  assert.equal(await page.getAttribute("#taxes-body .tax-figure:has(h3:text-is('Giving')) dd.refund", "class"), "refund");
  assert.match(await page.textContent("#taxes-body .tax-also"), /^Dependent care: 500 of 600 paid counts as care/);
  await page.click("#taxes-body .subtabs button:text-is('Return')");
  assert.match(await page.textContent("#taxes-body"), /Federal, Form 1040/);
  await page.click("#taxes-body .subtabs button:text-is('Overview')");
  // from the care row to the merchants whose care lines wait, not to every merchant; a grocer is not asked
  await page.click("#taxes-body button:has-text('Mark care merchants tax eligible')");
  await page.waitForSelector("#edit:not([hidden]) .md-list li:not([hidden]) .md-row");
  const listed = () => page.$$eval(".md-list .md-row", (r) => r.filter((x) => x.offsetParent).map((x) => x.textContent));
  assert.deepEqual(await page.$$eval(".md-head .search-chips .fchip", (c) => c.map((x) => x.textContent)), [
    "Transactions waitingTo mark for taxes",
  ]);
  assert.equal((await listed()).length, 1);
  assert.match((await listed())[0], /^WILLOW ST.*3 Transactions to mark for taxes/);
  await page.click(".md-head .search-chips .fchip button.x"); // every merchant again
  assert.equal((await listed()).length, 2);
  await page.click(".md-row:has-text('ACME GROCER')");
  assert.equal(await page.$$eval(".md-detail h3", (h) => h.map((x) => x.textContent).includes("Tax eligible")), false);
  await page.click(".md-row:has-text('WILLOW ST')");
  const tax = "section.editor-section:has(> h3:text-is('Tax eligible'))";
  await page.click(tax + " button:text-is('Keep')");
  assert.equal(await page.textContent(tax + " .error"), "Nothing changed.");
  await page.selectOption(tax + " select", "yes");
  await page.click(tax + " button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["merchant WILLOW ST: tax eligible"]);
  assert.deepEqual(await page.evaluate(() => Object.values(window.staged).map((s) => s.edit)), [
    { kind: "tax_eligible", key: "WILLOW ST", eligible: "yes" },
  ]);
  assert.match(await page.textContent(".md-detail .facts"), /Tax eligibleYes/); // shows at once
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Line Items, types and Groups: a Line Item renamed, typed, merged and ended; a type added, renamed and removed; a Group renamed", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'line_items' } };" +
      "window.__answers.getNavOrder = { review: '7' };" +
      "window.__answers.getEditor.line_items = [" +
      "{ line_item: 'family', group: 'home', priority: '', use: '', type: '', same_as: '' }," +
      "{ line_item: 'food', group: 'living', priority: 'high', use: '', type: '', same_as: '' }," +
      "{ line_item: 'hobby', group: 'fun', priority: '', use: 'owned', type: '', same_as: '' }," +
      "{ line_item: 'household', group: 'living', priority: '', use: '', type: 'media', same_as: '' }," +
      "{ line_item: 'misc', group: 'other', priority: '', use: '', type: '', same_as: 'household' }];" +
      "window.__answers.getEditor.aliases = [{ alias: 'misc', line_item: 'household', note: 'merged' }];" +
      "window.__answers.getEditor.types = [{ type: 'media', asks: '', lines: '4', total: '-40', line_items: '1', merchants: '2' }];" +
      // each type is a record of its own, and says whether it asks
      "window.__answers.getEditor.records = { type: { media: { type: 'media', asks: 'no' }," +
      " petrol: { type: 'petrol', asks: 'no' }, hobby: { type: 'hobby', asks: 'yes' } } };" +
      "window.__answers.getEditor.parameters = [{ key: 'owned_from', value: '2001-01-01', source: 'web' }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list .md-row");
  // the questions waiting in Review are marked on the Books tab
  await page.waitForSelector("#view-books .count");
  assert.equal(await page.textContent("#view-books .count"), "7");
  const rows = () => page.$$eval(".md-row", (r) => r.map((x) => x.textContent));
  // by Group; a Line Item counted under another is not a budget line and is not listed
  assert.deepEqual(await rows(), ["hobbyasks which Line Item", "family", "foodhigh", "householdusually Media"]);
  const line = "section.editor-section:has(> h3:text-is('The Line Item'))";
  // what its lines usually are, and its Group
  await page.click(".md-row:has-text('food')");
  await page.selectOption(line + " label:has-text('Its Transactions are usually') select", "petrol");
  await page.fill(line + " label:has-text('Group') input", "home");
  await page.click(line + " button:text-is('Keep')");
  assert.deepEqual(await staged(page), [
    "Line Item food: Group home, priority high",
    "Line Item food: its Transactions are usually Petrol",
  ]);
  // a new name: the Line Item under it, and the old name kept as one that counts as it
  await page.fill(line + " label:has-text('Name') input", "family");
  await page.click(line + " button:text-is('Keep')");
  assert.match(await page.textContent(line + " .error"), /That Line Item exists/);
  // a Line Item and a Group may not share a name
  await page.fill(line + " label:has-text('Name') input", "fun");
  await page.click(line + " button:text-is('Keep')");
  assert.equal(await page.textContent(line + " .error"), "Fun is a Group. A Line Item needs a name no Group has.");
  await page.fill(line + " label:has-text('Name') input", "groceries");
  await page.click(line + " button:text-is('Keep')");
  const edits = () => page.evaluate(() => Object.values(window.staged).map((s) => s.edit));
  assert.deepEqual((await edits()).slice(2), [
    { kind: "line_item", line_item: "groceries", group: "home", priority: "high", was: null },
    { kind: "alias", alias: "food", line_item: "groceries", note: "renamed", was: null },
    { kind: "line_item_type", line_item: "groceries", type: "petrol" },
  ]);
  assert.ok((await rows()).some((r) => r.startsWith("groceries")) && !(await rows()).some((r) => r.startsWith("food"))); // at once
  // counted under another, and ended from its own day (the household's cutover day is only what the form starts at)
  await page.click(".md-row:has-text('family')");
  const merge = "section.editor-section:has(> h3:text-is('Count it under another'))";
  await page.selectOption(merge + " select", "household");
  await page.click(merge + " button:text-is('Merge')");
  assert.deepEqual((await edits()).slice(-1), [
    { kind: "alias", alias: "family", line_item: "household", note: "merged", was: null },
  ]);
  await page.click(".md-row:has-text('household')");
  const end = "section.editor-section:has(> h3:text-is('End it'))";
  assert.equal(await page.inputValue(end + " input[type=date]"), "2001-01-01");
  await page.fill(end + " input[type=date]", "2001-03-01");
  await page.click(end + " button:text-is('End it')");
  // the day it ended is the Line Item's own fact: its whole record goes, with the one it replaces
  const asRead = { group: "living", priority: "", counts_as: "", offered: "", retired: "" };
  assert.deepEqual((await edits()).slice(-1), [
    { kind: "line_item", line_item: "household", ...asRead, retired: "2001-03-01", was: asRead },
  ]);
  assert.match(
    await page.textContent("section.editor-section:has(> h3:text-is('Ended'))"),
    /No longer a Line Item from 2001-03-01/,
  );
  // types: the asking ones first, then the ones that only describe; one added, renamed, and one removed
  await page.click(".segmented button[data-view=types]");
  assert.deepEqual(await rows(), ["Hobbyasks which Line Item", "Media4 Transactions, -$40.00", "Petrol"]); // leak-guard: allow (made up)
  await page.click("button:has-text('New type')");
  await page.fill(".md-detail label:has-text('Type') input", "gifts");
  await page.click(".md-detail button:text-is('Add type')");
  assert.ok((await rows()).includes("Gifts")); // at once, in its place by name
  const change = "section.editor-section:has(> h3:text-is('Rename, merge or remove'))";
  await page.click(".md-row:has-text('Petrol')");
  await page.fill(change + " label:has-text('Name') input", "fuel");
  await page.click(change + " button:text-is('Keep')");
  await page.click(".md-row:has-text('Media')");
  await page.click(change + " button:has-text('Remove type')");
  // each type is its own record: one added, one taken out under its old name and added under its new, one removed
  const types = (await edits()).filter((e) => e.kind === "type" || e.kind === "type_merge");
  assert.deepEqual(types, [
    { kind: "type", type: "gifts", asks: "no", was: null },
    { kind: "type", type: "fuel", asks: "no", was: null },
    { kind: "type", type: "petrol", remove: "yes", was: { asks: "no" } },
    { kind: "type_merge", type: "petrol", same_as: "fuel" },
    { kind: "type", type: "media", remove: "yes", was: { asks: "no" } },
  ]);
  // a type that asks must be a Line Item
  await page.click(".md-row:has-text('Gifts')");
  const ask = "section.editor-section:has(> h3:text-is('Which Line Item'))";
  await page.check(ask + " input[type=checkbox]");
  await page.click(ask + " button:text-is('Keep')");
  assert.match(await page.textContent(ask + " .error"), /Add gifts as a Line Item first/);
  // Groups: one renamed moves each of its Line Items
  await page.click(".segmented button[data-view=groups]");
  await page.click(".md-row:has-text('fun')");
  await page.fill(".md-detail label:has-text('Name') input", "hobby"); // a Line Item's name is not a Group's to take
  await page.click(".md-detail button:text-is('Keep')");
  assert.equal(await page.textContent(".md-detail .error"), "Hobby is a Line Item. A Group needs a name no Line Item has.");
  await page.fill(".md-detail label:has-text('Name') input", "play");
  await page.click(".md-detail button:text-is('Keep')");
  assert.deepEqual((await edits()).slice(-1), [
    {
      kind: "line_item",
      line_item: "hobby",
      group: "play",
      priority: "",
      counts_as: "",
      offered: "",
      retired: "",
      was: { group: "fun", priority: "", counts_as: "", offered: "", retired: "" },
    },
  ]);
  // the Groups are put in an order, by dragging or with Alt and an arrow: the list and Budget follow it
  const chips = () => page.$$eval(".group-order button", (b) => b.map((x) => x.textContent));
  assert.deepEqual(await chips(), ["home", "living", "play"]);
  await page.focus(".group-order button:text-is('play')");
  await page.keyboard.press("Alt+ArrowLeft");
  await page.focus(".group-order button:text-is('play')");
  await page.keyboard.press("Alt+ArrowLeft");
  assert.deepEqual(await chips(), ["play", "home", "living"]);
  assert.deepEqual((await edits()).slice(-1), [
    { kind: "parameter", key: "group_order", value: "play, home, living", was: null },
  ]);
  const listed = await page.$$eval(".md-row .md-title", (r) => r.map((x) => x.textContent));
  assert.deepEqual(listed, ["play", "home", "living"]);
  // a Group renamed keeps its place under the new name
  await page.click(".md-row:has-text('living')");
  await page.fill(".md-detail label:has-text('Name') input", "daily");
  await page.click(".md-detail button:text-is('Keep')");
  assert.deepEqual(await chips(), ["play", "home", "daily"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a merchant is said to be of a type, one of those that only describe", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'merchants' } };" +
      OWNERS +
      "window.__answers.getEditor.records = { type: { media: { type: 'media', asks: 'no' }," +
      " petrol: { type: 'petrol', asks: 'no' }, hobby: { type: 'hobby', asks: 'yes' } } };" +
      "window.__answers.getMerchants = [" +
      "{ key: 'BLUE PUMP FUEL', answer: 'every', line_item: 'household', filed: 'household', owner: '', lines: '4', total: '-80'," +
      "  first: '2001-01-01', last: '2001-06-09', open: '0', by_hand: '0', by_answer: '4', decided: 'your decision', merged: ''," +
      "  example: 'BLUE PUMP FUEL 44', swept: '', tax_use: '', tax_eligible: '', type: '' }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list .md-row");
  await page.click(".md-row:has-text('BLUE PUMP FUEL')");
  const what = "section.editor-section:has(> h3:text-is('What its Transactions are'))";
  // the asking type is not offered: a merchant comes to be of it by how it is categorized
  assert.deepEqual(await page.$$eval(what + " select option", (o) => o.map((x) => x.value)), ["", "media", "petrol"]);
  await page.selectOption(what + " select", "petrol");
  await page.click(what + " button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["merchant BLUE PUMP FUEL: its Transactions are Petrol"]);
  assert.deepEqual(await page.evaluate(() => Object.values(window.staged).map((s) => s.edit)), [
    { kind: "merchant_type", key: "BLUE PUMP FUEL", type: "petrol" },
  ]);
  assert.match(await page.textContent(".md-detail .facts"), /TypePetrol/); // shows at once
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a list's card shows its facts with its forms behind their headings: an event, a person", async () => {
  // an event: what it cost stays in view, and its name and days are one heading away
  let page = await open("window.__fold = true; window.__location = { parameter: { view: 'edit', tab: 'events' } };" + OWNERS);
  await page.waitForSelector("#edit:not([hidden]) .md-list .md-row");
  await page.click(".md-row:has-text('The lake')");
  await page.waitForSelector(".md-detail .facts");
  const heads = () => page.$$eval(".md-detail .fold-head", (b) => b.map((x) => [x.textContent, x.getAttribute("aria-expanded")]));
  const open_ = ".md-detail form:visible, .md-detail input:visible, .md-detail select:visible";
  assert.deepEqual(await heads(), [["Change or remove it", "false"]]);
  assert.equal(await page.locator(open_).count(), 0);
  assert.equal(await page.isVisible(".md-detail table.event-sums"), true);
  await page.click(".md-detail .fold-head:text-is('Change or remove it')");
  assert.equal(await page.isVisible(".md-detail label:has-text('Last day') input"), true);
  assert.equal(await page.isVisible(".md-detail button:has-text('Remove event')"), true);
  assert.deepEqual(page.errors, []);
  await page.close();
  // a person: everything the form holds is among the facts, so folding it hides nothing
  page = await open(
    "window.__fold = true; window.__location = { parameter: { view: 'edit', tab: 'people' } };" +
      OWNERS +
      "window.__answers.getEditor.people = [" +
      "{ person_id: 'sam', name: 'Sam', role: 'child', birth_date: '2001-02-03', line_items: 'kids', email: 'sam@example.com' }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list .md-row");
  await page.click(".md-row:has-text('Sam')");
  await page.waitForSelector(".md-detail .facts");
  assert.match(await page.textContent(".md-detail .facts"), /RoleChild.*Emailsam@example\.com.*Their own Line ItemsKids/);
  assert.deepEqual(await heads(), [["Change what is recorded", "false"]]);
  assert.equal(await page.locator(open_).count(), 0);
  await page.click(".md-detail .fold-head:text-is('Change what is recorded')");
  assert.equal(await page.inputValue(".md-detail label:has-text('Email') input"), "sam@example.com");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("household: the people listed, adults first; one added with a birth date and their own Line Items, changed and removed", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'people' } };" +
      OWNERS +
      "window.__answers.getEditor.people = [" +
      "{ person_id: 'sam', name: 'Sam', role: 'child', birth_date: '2001-02-03', line_items: 'kids' }," +
      "{ person_id: 'alex', name: 'Alex', role: 'adult', birth_date: '', line_items: '' }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  assert.ok((await page.$$eval("#edit-tabs button", (b) => b.map((x) => x.textContent))).includes("Household"));
  const rows = await page.$$eval(".md-row", (r) => r.map((x) => x.textContent));
  assert.equal(rows[0], "AlexAdult");
  assert.match(rows[1], /^SamChild, \d+ · Kids$/);
  await page.click("button:has-text('Add a person')");
  await page.fill(".md-detail label:has-text('Name') input", "Partner");
  await page.selectOption(".md-detail label:has-text('Role') select", "child");
  await page.click(".md-detail button:text-is('Add person')");
  assert.equal(await page.textContent(".md-detail .error"), "Give the child's birth date.");
  await page.fill(".md-detail label:has-text('Birth date') input", "2002-03-04");
  // a line item someone else has is not offered; a chosen one is a chip that can be taken off again
  const offered = await page.$$eval(".md-detail .line-items-pick select option", (o) => o.map((x) => x.value));
  assert.ok(offered.includes("family") && !offered.includes("kids") && !offered.includes("misc"));
  await page.selectOption(".md-detail .line-items-pick select", "family");
  await page.selectOption(".md-detail .line-items-pick select", "food");
  await page.click(".md-detail .line-items-pick button[aria-label='Remove Food']");
  await page.click(".md-detail button:text-is('Add person')");
  assert.deepEqual(await staged(page), ["person Partner: child, born 2002-03-04"]);
  assert.deepEqual(await page.evaluate(() => Object.values(window.staged).map((s) => s.edit)), [
    {
      kind: "person",
      person_id: "partner",
      name: "Partner",
      role: "child",
      email: "", // where the emails reach them: none given
      was: null,
      birth_date: "2002-03-04",
      line_items: "family",
    },
  ]); // new, so nothing it replaces
  assert.equal((await page.$$eval(".md-row", (r) => r.map((x) => x.textContent))).length, 3); // shows at once
  await page.click(".md-row:has-text('Alex')");
  await page.click(".md-detail button:text-is('Keep')");
  assert.equal(await page.textContent(".md-detail .error"), "Nothing changed.");
  await page.click(".md-detail button:has-text('Remove person')");
  assert.deepEqual(await staged(page), ["person Partner: child, born 2002-03-04", "person Alex: removed"]);
  assert.equal(
    (await page.$$eval(".md-row", (r) => r.map((x) => x.textContent))).some((t) => t.startsWith("Alex")),
    false,
  );
  await page.close();
});

// Owners and events (owners.py): hobby is a type asks which line item, kids and family the usual owners,
// misc a Line Item no longer used.
const OWNERS =
  "window.__answers.getEditor.line_items = [" +
  "{ line_item: 'family', group: 'family', priority: '', use: 'owner' }, { line_item: 'food', group: 'living', priority: '', use: '' }," +
  "{ line_item: 'hobby', group: 'fun', priority: '', use: 'owned' }, { line_item: 'household', group: 'living', priority: '', use: '' }," +
  "{ line_item: 'kids', group: 'family', priority: '', use: 'owner' }, { line_item: 'misc', group: 'other', priority: '', use: 'retired' }];" +
  "window.__answers.getEditor.events = [" +
  "{ event_id: 'lake', name: 'The lake', date: '2001-03-02', lines: '2', total: '90', by_type: '{\"hobby\": 70, \"household\": 20}'," +
  '  by_line_item: \'{"kids": 60, "household": 20, "family": 10}\' },' +
  "{ event_id: 'fair', name: 'Fair', date: '2001-08-01', lines: '0', total: '0', by_type: '{}', by_line_item: '{}' }];";

test("review asks who a Transaction of an owned type was for: a tap for the merchant, its Transactions only, or each Transaction", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'review' } };" +
      OWNERS +
      "window.__answers.getEditor.review = [" +
      "{ key: 'ACME GROCER', kind: 'payee', lines: '1', total: '-60', first: '2001-02-01', last: '2001-02-01', accounts: 'checking', " +
      "example: 'ACME GROCER 12', guess: 'food', guessed_by: 'model', confidence: '0.9', note: '' }," +
      "{ key: 'who:QUILL & INK', kind: 'owner', lines: '2', total: '-50', first: '2001-03-01', last: '2001-03-05', accounts: 'card', " +
      "example: 'QUILL & INK 7', guess: '', guessed_by: 'hobby', confidence: '', note: '' }," +
      "{ key: 'who:WILLOW ST', kind: 'owner', lines: '1', total: '-10', first: '2001-03-03', last: '2001-03-03', accounts: 'card', " +
      "example: 'WILLOW ST', guess: '', guessed_by: 'hobby', confidence: '', note: '' }," +
      "{ key: 'who:t9', kind: 'owner_line', lines: '1', total: '-5', first: '2001-03-04', last: '2001-03-04', accounts: 'card', " +
      "example: '0042', guess: '', guessed_by: 'hobby', confidence: '', note: '' }];" +
      "window.__answers.getReviewLines = [{ id: 't7', date: '2001-03-05', payee: 'QUILL & INK 7', account: 'card', amount: -20 }," +
      " { id: 't8', date: '2001-03-01', payee: 'QUILL & INK 7', account: 'card', amount: -30 }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  assert.deepEqual(await page.$$eval(".md-section", (s) => s.map((x) => x.textContent)), ["Merchants", "Which Line Item"]);
  assert.match(await page.textContent(".md-row:has-text('QUILL & INK')"), /QUILL & INK2 Transactions, -\$50\.00, Hobby/); // leak-guard: allow (made up)
  // what a line is: a Line Item no longer used is not offered
  await page.click(".md-row:has-text('ACME GROCER')");
  assert.deepEqual(await page.$$eval(".md-detail select option", (o) => o.map((x) => x.value)), [
    "",
    "family",
    "food",
    "hobby",
    "household",
    "kids",
  ]);
  // who it was for: the usual owners one tap each, then every line item but the owned types and the retired
  await page.click(".md-row:has-text('QUILL & INK')");
  assert.match(await page.textContent(".md-detail .facts"), /What it isHobby/);
  assert.deepEqual(await page.$$eval(".md-detail .owner-chips button", (b) => b.map((x) => x.textContent)), ["Family", "Kids"]);
  assert.deepEqual(await page.$$eval(".md-detail select option", (o) => o.map((x) => x.value)), [
    "",
    "family",
    "kids",
    "food",
    "household",
  ]);
  await page.click(".md-detail .owner-chips button:text-is('Kids')"); // the tap keeps it, for the merchant
  assert.deepEqual(await staged(page), ["every QUILL & INK Transaction: for Kids"]);
  assert.equal(await heading(page), "WILLOW ST"); // moved on
  assert.match(await page.textContent(".md-head .review-kept"), /^Kept: every QUILL & INK Transaction: for Kids\. Undo$/);
  await page.click(".md-head .review-kept button");
  assert.deepEqual(await staged(page), []);
  assert.equal(await heading(page), "QUILL & INK");
  // for its lines asked about now only: each takes the owner, the merchant is asked again next time
  await page.check(".md-detail .review-scope input[value='lines']");
  await page.click(".md-detail .owner-chips button:text-is('Family')");
  await page.waitForFunction(() => document.querySelectorAll("#pending-list li").length === 2);
  assert.deepEqual(await staged(page), ["QUILL & INK 7 2001-03-05: for Family", "QUILL & INK 7 2001-03-01: for Family"]);
  assert.deepEqual(await page.evaluate(() => window.__calls.filter((c) => c.name === "getReviewLines").map((c) => c.args)), [
    ["QUILL & INK", true],
  ]);
  assert.equal(await page.textContent(".md-count"), "3 questions"); // its question left the list
  await page.click(".md-head .review-kept button");
  // each line its own owner and, where it was part of one, its event
  await page.click(".md-detail button:has-text('Answer each Transaction')");
  await page.waitForSelector(".md-detail .whose-line");
  const rows = page.locator(".md-detail .whose-line");
  await rows.nth(0).locator("select").nth(0).selectOption("kids");
  await rows.nth(0).locator("select").nth(1).selectOption("lake");
  await rows.nth(1).locator("select").nth(0).selectOption("family");
  await page.click(".md-detail #split-lines button:text-is('Keep')");
  assert.deepEqual(await staged(page), [
    "QUILL & INK 7 2001-03-05: for Kids",
    "QUILL & INK 7 2001-03-05: part of The lake",
    "QUILL & INK 7 2001-03-01: for Family",
  ]);
  // one line, with an event made on the spot: the event is a change of its own
  await page.click(".md-row:has-text('0042')");
  await page.selectOption(".md-detail label:has-text('Part of an event') select", "+new");
  await page.fill(".md-detail .new-event label:has-text('name') input", "Science fair");
  // made on the line's day, with a last day to give when it runs longer
  assert.equal(await page.inputValue(".md-detail .new-event label:has-text('first day') input"), "2001-03-04");
  assert.equal(await page.inputValue(".md-detail .new-event label:has-text('last day') input"), "");
  await page.click(".md-detail .new-event button:text-is('Add event')");
  assert.equal(await page.inputValue(".md-detail label:has-text('Part of an event') select"), "2001-03-04_science_fair");
  await page.click(".md-detail .owner-chips button:text-is('Kids')");
  assert.deepEqual((await staged(page)).slice(3), [
    "event Science fair on 2001-03-04",
    "0042 2001-03-04: for Kids",
    "0042 2001-03-04: part of Science fair",
  ]);
  await page.click("#pending-save");
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "saveChanges"));
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]);
  assert.deepEqual(sent.slice(3), [
    { kind: "event", event_id: "2001-03-04_science_fair", name: "Science fair", date: "2001-03-04", ends: "", was: null },
    { kind: "line", txn_id: "t9", field: "owner", value: "kids" },
    { kind: "line", txn_id: "t9", field: "event", value: "2001-03-04_science_fair" },
  ]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a Transaction's page says who it was for and what it was part of, and a split part can name its own owner", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'review' } };" +
      OWNERS +
      "window.__answers.getTransaction = { id: 't3', date: '2001-03-03', account: 'card', payee: 'PAGE TURNER BOOKS', payeeRaw: 'PAGE TURNER BOOKS'," +
      " amount: -60, line_item: 'kids', parts: [['kids', -30], ['family', -10], ['household', -20]], items: [], decidedBy: 'you, split'," +
      " status: 'decided', note: '', key: 'PAGE TURNER BOOKS', oneOff: false, recurring: '', recurringName: '', recurringCounts: false," +
      " source: 'csv', doc: 'd1', type: 'hobby', typeParts: [['hobby', -30], ['hobby@family', -10], ['household', -20]], owner: 'kids'," +
      " ownerBy: 'you', event: 'lake' };",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  await page.evaluate(() => openTransaction("t3"));
  await page.waitForSelector("#edit-body .split-rows");
  assert.match(await page.textContent("#edit-body"), /Owneryou said/);
  assert.match(await page.textContent("#edit-body"), /EventThe lake/);
  // the split as it is written: by type, the part that went to someone else naming them
  const row = (n) => page.locator("#edit-body .split-row").nth(n);
  const values = async (n) => [
    await row(n).locator("select").nth(0).inputValue(),
    await row(n).locator("select").nth(1).inputValue(),
  ];
  assert.deepEqual(
    [await values(0), await values(1), await values(2)],
    [
      ["hobby", ""],
      ["hobby", "family"],
      ["household", ""],
    ],
  );
  // who a part was for is asked only of an owned type (each picker's box to type in stands over it a moment later)
  await page.waitForFunction(() => document.querySelectorAll("#edit-body .split-row .pick-box").length === 6);
  assert.equal(await row(0).locator(".pick-box").nth(1).isVisible(), true);
  assert.equal(await row(2).locator(".pick-box").nth(1).isVisible(), false);
  await row(1).locator("select").nth(1).selectOption("");
  assert.match(await page.textContent("#edit-body .split-status"), /one part for each Line Item it belongs to/);
  await row(1).locator("select").nth(1).selectOption("family");
  await row(0).locator("input.amount").fill("25");
  await row(1).locator("input.amount").fill("15");
  await page.click("#edit-body button:text-is('Keep split')");
  assert.deepEqual(await staged(page), [
    "2001-03-03 PAGE TURNER BOOKS -$60.00: split hobby 25.00; hobby@family 15.00; household 20.00", // leak-guard: allow (made up)
  ]);
  // the owner and the event: each its own change, only what changed
  await page.evaluate(() => openTransaction("t3"));
  await page.waitForSelector("#edit-body .owner-chips");
  const whose = "#edit-body section.editor-section:has(> h3:text-is('Which Line Item'))";
  assert.equal(await page.inputValue(`${whose} label:has-text('Line Item') select`), "kids");
  assert.equal(await page.inputValue(`${whose} label:has-text('Part of an event') select`), "lake");
  await page.click(`${whose} button:text-is('Keep Line Item and event')`);
  assert.match(await page.textContent(`${whose} form > .error`), /Nothing changed/);
  await page.click(`${whose} .owner-chips button:text-is('Family')`);
  await page.selectOption(`${whose} label:has-text('Part of an event') select`, "");
  await page.click(`${whose} button:text-is('Keep Line Item and event')`);
  assert.deepEqual((await staged(page)).slice(1), [
    "2001-03-03 PAGE TURNER BOOKS -$60.00: for Family", // leak-guard: allow (made up)
    "2001-03-03 PAGE TURNER BOOKS -$60.00: no event", // leak-guard: allow (made up)
  ]);
  // a standing answer is taken back where it shows, and the taking back undone there
  await page.evaluate(() => {
    window.__answers.getTransaction.ownerBy = "merchant";
    window.__answers.getTransaction.owner = "";
    openTransaction("t3");
  });
  await page.click(`${whose} button:has-text("Stop filing PAGE TURNER BOOKS's Transactions under Kids")`);
  assert.equal((await staged(page)).pop(), "every PAGE TURNER BOOKS Transaction: asked which Line Item again");
  await page.click(`${whose} button:has-text("Keep PAGE TURNER BOOKS's standing answer")`);
  assert.equal((await staged(page)).length, 3);
  // for every line from the merchant: a standing answer
  await page.evaluate(() => openTransaction("t3"));
  await page.waitForSelector("#edit-body .owner-chips");
  await page.check(`${whose} label:has-text('For every Transaction from PAGE TURNER BOOKS') input`);
  await page.click(`${whose} button:text-is('Keep Line Item and event')`);
  assert.equal((await staged(page)).pop(), "every PAGE TURNER BOOKS Transaction: for Family");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("events: each with what it cost by type and by who paid; added, renamed and removed; its Transactions a click away", async () => {
  const page = await open("window.__location = { parameter: { view: 'edit', tab: 'events' } };" + OWNERS);
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  assert.deepEqual(
    await page.$$eval("#edit-tabs button", (b) => b.map((x) => x.textContent)).then((t) => t.includes("Events")),
    true,
  );
  assert.deepEqual(await page.$$eval(".md-row", (r) => r.map((x) => x.textContent)), [
    "Fair2001-08-01, $0.00, 0 Transactions", // leak-guard: allow (made up)
    "The lake2001-03-02, $90.00, 2 Transactions", // leak-guard: allow (made up)
  ]);
  await page.click(".md-row:has-text('The lake')");
  assert.match(await page.textContent(".md-detail"), /By what was boughtHobby\$70\.0078%Household\$20\.0022%/); // leak-guard: allow (made up)
  assert.match(await page.textContent(".md-detail"), /By who paidKids\$60\.0067%Household\$20\.0022%Family\$10\.0011%/); // leak-guard: allow (made up)
  // an event of one day says its day; its form is behind its heading, and what it cost is not
  assert.match(await page.textContent(".md-detail"), /Happens2001-03-02Cost/);
  assert.deepEqual(await page.$$eval(".md-detail .fold-head", (b) => b.map((x) => x.textContent)), ["Change or remove it"]);
  // an event spans days: a last day before the first is refused, and one after it is the event's span
  await page.fill(".md-detail label:has-text('Name') input", "Lake week");
  await page.fill(".md-detail label:has-text('Last day') input", "2001-03-01");
  await page.click(".md-detail button:text-is('Keep')");
  assert.equal(await page.textContent(".md-detail form .error"), "Its last day is before its first.");
  await page.fill(".md-detail label:has-text('Last day') input", "2001-03-08");
  await page.click(".md-detail button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["event Lake week from 2001-03-02 to 2001-03-08"]);
  assert.match(await page.textContent(".md-row.selected, .md-row[aria-current='true']"), /Lake week2001-03-02 to 2001-03-08, /); // shows at once
  assert.match(await page.textContent(".md-detail"), /Happens2001-03-02 to 2001-03-08, 7 daysCost/);
  await page.click(".md-add button:has-text('New event'), button:has-text('New event')");
  await page.fill(".md-detail label:has-text('Name') input", "Camp");
  await page.fill(".md-detail label:has-text('First day') input", "2001-09-01");
  await page.click(".md-detail button:text-is('Add event')");
  assert.equal(await heading(page), "Camp");
  await page.click(".md-row:has-text('Fair')");
  await page.click(".md-detail button:has-text('Remove event')");
  assert.deepEqual(await page.$$eval(".md-row", (r) => r.map((x) => x.textContent.replace(/20.*$/, ""))), ["Camp", "Lake week"]);
  await page.click("#pending-save");
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "saveChanges"));
  assert.deepEqual(await page.evaluate(() => window.__calls.filter((c) => c.name === "saveChanges")[0].args[0]), [
    {
      kind: "event",
      event_id: "lake",
      name: "Lake week",
      date: "2001-03-02",
      ends: "2001-03-08",
      was: { name: "The lake", date: "2001-03-02", ends: "" },
    },
    { kind: "event", event_id: "2001-09-01_camp", name: "Camp", date: "2001-09-01", ends: "", was: null },
    {
      kind: "event",
      event_id: "fair",
      name: "Fair",
      date: "2001-08-01",
      ends: "",
      remove: "TRUE",
      was: { name: "Fair", date: "2001-08-01", ends: "" },
    },
  ]); // each with the event as the page read it, for the save to hold against the ledger
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("search finds Transactions by type and event, and gives the Transactions found an owner and an event together", async () => {
  const L = (id, date, amount, payee, line_item, more = {}) => ({
    id,
    date,
    account: "card",
    payee,
    raw: payee,
    amount,
    line_item,
    split: "",
    items: "",
    key: payee.toUpperCase(),
    note: "",
    oneOff: false,
    decidedBy: "rule",
    status: "decided",
    recurring: "",
    recurringName: "",
    recurringCounts: false,
    source: "csv",
    doc: "d1",
    type: line_item,
    typeSplit: "",
    ownerBy: "",
    event: "",
    eventId: "",
    ...more,
  });
  const search = {
    lines: [
      L("t1", "2026-03-04", -30, "QUILL & INK", "kids", { type: "hobby", ownerBy: "you", event: "The lake", eventId: "lake" }),
      L("t2", "2026-03-03", -20, "QUILL & INK", "hobby", { ownerBy: "ask", needsOwner: true }),
      L("t3", "2026-03-02", -50, "ACME GROCER", "food"),
    ],
    groups: { food: "living", hobby: "fun", kids: "family", family: "family" },
    line_items: ["family", "food", "hobby", "kids"],
    events: [],
    charges: [],
    ascribed: true,
  };
  const page = await open(
    "window.__location = { parameter: { view: 'flows', tab: 'search' } };" +
      OWNERS.replace(/2001-/g, "2026-") +
      `window.__answers.getSearch = ${JSON.stringify(search)};`,
    { now: "2026-03-10T12:00:00Z" },
  );
  await page.waitForSelector("#flows-search .search-table");
  const cell = (id) => page.textContent(`#flows-search tr.search-row:has-text('${id}') td:nth-child(5)`);
  const rowOf = (n) => page.locator("#flows-search tr.search-row").nth(n).locator("td:nth-child(5)").textContent();
  assert.match(await rowOf(0), /^KidsFamily, Hobby, part of The lake, by rule$/); // filed under who, what it is beside it
  assert.match(await rowOf(1), /^HobbyFun, open in review: no Line Item yet, by rule$/);
  // and it is found as open in review, with the lines that have no Line Item
  await page.evaluate(() => {
    searchState.query.status = "open";
    drawSearch();
  });
  assert.equal(await page.locator("#flows-search tr.search-row").count(), 1);
  assert.match(await rowOf(0), /no Line Item yet/);
  assert.match(await page.textContent("#flows-search .search-chips"), /Status.*Open in review/);
  await page.evaluate(() => {
    searchState.query.status = "any";
    drawSearch();
  });
  assert.equal(await page.locator("#flows-search tr.search-row").count(), 3);
  assert.match(await rowOf(2), /^FoodLiving, by rule$/);
  void cell;
  // found by what was bought, whoever it was filed under
  await page.fill("#flows-search .search-bar input", "type:^hobby$");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll("#flows-search tr.search-row").length === 2);
  // the lines found given an owner and an event in one step
  await page.click("#flows-search button:has-text('Bulk edit')");
  // a Line Item says what the lines are, and one no longer used is not offered
  assert.deepEqual(
    await page.$$eval("#flows-search .search-bulk select[aria-label='Line Item for the Transactions found'] option", (o) =>
      o.map((x) => x.textContent),
    ),
    ["Say what these Transactions are…", "Family", "Food", "Hobby", "Kids"],
  );
  await page.selectOption("#flows-search .search-bulk-whose select[aria-label='Who the Transactions found were for']", "kids");
  await page.selectOption(
    "#flows-search .search-bulk-whose select[aria-label='The event the Transactions found were part of']",
    "lake",
  );
  await page.click("#flows-search .search-bulk-whose button:has-text('Keep for 2 Transactions')");
  assert.deepEqual(await staged(page), [
    "2026-03-03 QUILL & INK -$20.00: for Kids", // leak-guard: allow (made up)
    "2026-03-03 QUILL & INK -$20.00: part of The lake", // leak-guard: allow (made up)
  ]); // the first line already had both
  assert.match(
    await page.textContent("#flows-search .search-flash"),
    /1 given to Kids, 1 tagged The lake\. Not saved yet\. Undo/,
  );
  assert.match(await rowOf(1), /^KidsFamily, Hobby, part of The lake, by rule, changed, not saved$/); // as the run will file it
  await page.click("#flows-search .search-flash button");
  assert.deepEqual(await staged(page), []);
  // a link (the weekly email's) opens Search on the lines it names, whatever their age and whichever page the
  // link files Search under: here the lines that wait for one service's receipts
  const waits = Object.assign({}, search, {
    lines: search.lines.concat([
      L("t4", "2025-06-01", -10, "WILLOW ST", "", { status: "waiting", decidedBy: "waiting for paypal" }),
      L("t5", "2026-03-01", -5, "PAGE TURNER BOOKS", "", { status: "waiting", decidedBy: "waiting for venmo" }),
    ]),
  });
  const linked = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'search', find: 'status:waiting,decidedBy:waiting for paypal' } };" +
      OWNERS.replace(/2001-/g, "2026-") +
      `window.__answers.getSearch = ${JSON.stringify(waits)};`,
    { now: "2026-03-10T12:00:00Z" },
  );
  await linked.waitForSelector("#flows-search .search-table");
  assert.equal(await linked.getAttribute("#view-books", "aria-pressed"), "true"); // Search is a part of Books
  assert.deepEqual(
    await linked.$$eval("#flows-search tr.search-row", (r) =>
      r.map((x) => x.getAttribute("data-txn") || x.textContent.match(/WILLOW ST|PAGE TURNER|QUILL|ACME/)[0]),
    ),
    ["WILLOW ST"],
  );
  assert.match(await linked.textContent("#flows-search .search-chips"), /Decided bywaiting for paypal/);
  assert.match(await linked.textContent("#flows-search .search-chips"), /Status.*Waiting/);
  assert.deepEqual(linked.errors, []);
  await linked.close();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("cashflow and over time can be read by type: what was bought, whatever Line Item paid", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'flows' } };" +
      "window.__answers.getPeriods = ['2001-03'];" +
      "window.__answers.getFlows = { rows: [], dropped: [], totals: [], summary: { income: [], other: [], taxes: [], benefits: []," +
      " savings: [], deductions: [], went: [{ name: 'hobby', amount: 80 }, { name: 'untyped', amount: 50 }], stock: [], through: [], earned: 0, stockTax: 0 } };" +
      "window.__answers.getLines = [];" +
      "window.__answers.getBudgetBook = { book: { targets: [], groups: { kids: 'family', food: 'living', hobby: 'fun' }, recurring: []," +
      " days: [['2001-03-01', 'kids', 90], ['2001-03-02', 'food', 50], ['2001-03-03', 'hobby', 20]], oneOffs: []," +
      " types: [['2001-03-01', 'kids', 'hobby', 60, 0]] }, tracked: [], charges: [] };",
    { now: "2001-03-10T12:00:00Z" },
  );
  // one drop-down says what Cashflow adds up by: Group, Line Item or Type
  await page.waitForSelector("#controls:not([hidden]) #level");
  assert.deepEqual(await page.$$eval("#level option", (o) => o.map((x) => x.textContent)), ["Group", "Line Item", "Type"]);
  await page.selectOption("#level", "type");
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "getFlows" && c.args[1] === "type"));
  assert.equal(await page.inputValue("#level"), "type");
  await page.click("#flows-tabs button[data-tab='table']");
  await page.click(
    "#flow-summary button:has-text('Hobby'), #flow-summary [role='button']:has-text('Hobby'), #flow-summary tr:has-text('Hobby')",
  );
  await page.waitForSelector(".drawer h2");
  assert.match(await page.textContent(".drawer"), /whatever Line Item paid/);
  assert.deepEqual(await page.evaluate(() => window.__calls.filter((c) => c.name === "getLines").map((c) => c.args)), [
    ["2001-03-01", "2001-03-31", [], [], ["hobby"]],
  ]);
  assert.equal(await page.locator(".drawer button:has-text('Open its budget')").count(), 0); // a type has no budget of its own
  await page.keyboard.press("Escape");
  // what nothing gives a type is its own row, and opens its lines like any other
  await page.evaluate(() => (window.__calls.length = 0));
  await page.waitForSelector("#flow-summary :text-is('untyped')");
  await page.click(
    "#flow-summary button:has-text('untyped'), #flow-summary [role='button']:has-text('untyped'), #flow-summary tr:has-text('untyped')",
  );
  await page.waitForSelector(".drawer h2:text-is('Untyped')");
  const asked = await page.evaluate(() => window.__calls.filter((c) => c.name === "getLines").map((c) => c.args[4]));
  assert.deepEqual(asked, [["untyped"]]);
  await page.keyboard.press("Escape");
  await page.click("#flows-tabs button[data-tab='overtime']");
  await page.waitForSelector("#flows-overtime .spend-chart");
  // Over time follows the same choice, and shows it
  assert.equal(await page.inputValue("#flows-overtime select[aria-label='Add up by']"), "type");
  assert.match(await page.textContent("#flows-overtime .spend-chart h3"), /by type \(what was bought, whatever Line Item paid\)/);
  assert.deepEqual(await page.$$eval("#flows-overtime .over-picks button", (b) => b.map((x) => x.textContent).slice(-3)), [
    "Hobby$80", // leak-guard: allow (made up)
    "Food$50", // leak-guard: allow (made up)
    "Kids$30", // leak-guard: allow (made up)
  ]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ---- the records with a form of their own: accounts, a home's bill, value and loan, the targets, a grant ----

const edits = (page) => page.evaluate(() => window.stagedOrder.map((t) => window.staged[t].edit));

test("setup: an account is closed and one added, and who can use the views is shown, not changed", async () => {
  const account = { account_id: "checking", institution: "Acme Widgets", owner: "alex", type: "checking", tax_treatment: "none" };
  Object.assign(account, { opened: "2000-01-01", closed: "", last4: "", expected_docs: "ofx", max_gap_days: "45" });
  // one typed into the ledger by hand, closed in a month with no day
  const old = Object.assign({}, account, { account_id: "reserve", owner: "sam", opened: "", closed: "2001-02" });
  const page = await open(
    `window.__answers.getEditor.accounts = ${JSON.stringify([account, old])};` +
      "window.__answers.getAccess = { you: 'alex@example.test', users: ['alex@example.test', 'sam@example.test'] };",
  );
  await page.click("#view-setup");
  await page.click("#edit-tabs button[data-tab='edit:accounts']");
  await page.click(".md-row:has-text('Checking')");
  await page.fill("#edit-body form.edit label:has-text('Closed') input", "2001-02-03");
  await page.click("#edit-body form.edit button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["account Checking: checking, closed 2001-02-03"]);
  // the row it replaces goes along, with what the views do not change
  const closed = (await edits(page))[0];
  assert.equal(closed.closed, "2001-02-03");
  assert.deepEqual([closed.was.expected_docs, closed.was.max_gap_days, closed.was.closed], ["ofx", "45", ""]);
  assert.match(await page.textContent(".md-list"), /Closed/); // listed under Closed at once
  // a new name for it is the account's own fact, since the ledger's rows keep their id: the edit still names it as
  // the ledger does, and carries the name it is shown under
  await page.click(".md-row:has-text('Checking')");
  await page.fill("#edit-body form.edit label:has-text('Its name') input", "everyday");
  await page.click("#edit-body form.edit button:text-is('Keep')");
  const named = (await edits(page))[0];
  assert.deepEqual(
    [named.kind, named.account_id, named.shown_as, named.closed, named.was.shown_as],
    [
      "account",
      "checking",
      "everyday",
      "2001-02-03", // the change before it rides in the same edit
      "",
    ],
  );
  assert.deepEqual(await staged(page), ["account Checking: named everyday, checking, closed 2001-02-03"]);
  assert.ok((await page.$$eval(".md-row", (r) => r.map((x) => x.textContent))).some((t) => t.startsWith("Everyday"))); // at once
  // a new one: its id is checked like any edit, and one already there is refused
  await page.click("#edit-body button:has-text('Add an account')");
  await page.fill("#edit-body form.edit label:has-text('Its id') input", "checking");
  await page.click("#edit-body form.edit button:text-is('Add account')");
  assert.match(await page.textContent("#edit-body form.edit .error"), /already an account with that id/);
  await page.fill("#edit-body form.edit label:has-text('Its id') input", "New Card");
  await page.click("#edit-body form.edit button:text-is('Add account')");
  assert.match(await page.textContent("#edit-body form.edit .error"), /Account id must be lower case letters/);
  await page.fill("#edit-body form.edit label:has-text('Its id') input", "card");
  await page.selectOption("#edit-body form.edit label:has-text('Kind') select", "credit_card");
  await page.fill("#edit-body form.edit label:has-text('Last four digits') input", "0000");
  await page.click("#edit-body form.edit button:text-is('Add account')");
  assert.deepEqual((await edits(page))[1], {
    kind: "account",
    account_id: "card",
    type: "credit_card",
    was: null,
    last4: "0000",
  });
  // a month reads as its first day, as the engine reads it: changing something else does not open the account again
  await page.click(".md-row:has-text('Reserve')");
  assert.equal(await page.inputValue("#edit-body form.edit label:has-text('Closed') input"), "2001-02-01");
  await page.fill("#edit-body form.edit label:has-text('Last four digits') input", "0001");
  await page.click("#edit-body form.edit button:text-is('Keep')");
  const kept = (await edits(page)).at(-1);
  assert.deepEqual([kept.closed, kept.was.closed, kept.last4], ["2001-02-01", "2001-02", "0001"]);
  // who can use the views: a list, and where it is changed
  await page.click("#edit-tabs button[data-tab='edit:access']");
  await page.waitForSelector(".access-list li:has-text('sam@example.test')");
  assert.deepEqual(await page.$$eval(".access-list li", (ls) => ls.map((l) => l.textContent)), [
    "alex@example.test (you)",
    "sam@example.test",
  ]);
  assert.match(await page.textContent("#edit-body .access"), /change VIEWS_USERS/);
  assert.equal(await page.locator("#edit-body .access input, #edit-body .access button").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("settings are listed in groups and held to their kinds; a Line Item's uses and its words are kept on records, not in the list", async () => {
  const page = await open(
    "window.__answers.getEditor.parameters = [" +
      "{ key: 'target_refund', value: '2000', source: 'web', about: '', group: 'Pay and withholding', kind: 'number' }," +
      "{ key: 'home_value_basis', value: '', source: 'not set', about: '', group: 'Home', kind: 'name' }," +
      "{ key: 'tarhet_refund', value: '5', source: 'web', about: '', group: '', kind: '' }];" +
      // what banks and stores call a Line Item: each word a record of its own
      "window.__answers.getEditor.records = { line_item_word: {" +
      " 'bank|food_dining': { source: 'bank', word: 'food_dining', line_item: 'food' }," +
      " 'store|toys_games': { source: 'store', word: 'toys_games', line_item: 'kids' } } };" +
      "window.__answers.getEditor.line_items = [{ line_item: 'dental', group: 'health', priority: '' }," +
      " { line_item: 'food', group: 'living', priority: 'high', counts_as: 'interest' }," +
      " { line_item: 'medical', group: 'health', priority: '' }];" +
      "window.__location = { parameter: { view: 'setup', tab: 'settings' } };",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list");
  assert.deepEqual(await page.$$eval(".md-list .md-section", (h) => h.map((x) => x.textContent)), [
    "Pay and withholding",
    "Home",
    "Other",
  ]);
  assert.equal(await page.locator(".md-row:has-text('bank_word')").count(), 0);
  // a value is held to what the engine reads the setting as, where it is typed
  await page.click(".md-row:has-text('target_refund')");
  await page.fill(".md-detail form.edit label:has-text('Value') input", "a lot");
  await page.click(".md-detail form.edit button:text-is('Keep')");
  assert.equal(await page.textContent(".md-detail form.edit .error"), "That is not a number.");
  assert.deepEqual(await staged(page), []);
  // on the Line Item: what it counts as, and what banks and stores call it
  await page.click("#view-books");
  await page.click("#edit-tabs button[data-tab='edit:line_items']");
  await page.click(".md-row:has-text('food')");
  const role = "#edit-body .role-list label:has-text('Medical care') input";
  assert.equal(await page.isChecked(role), false);
  assert.equal(await page.isChecked("#edit-body .role-list label:has-text('Bank interest received') input"), true);
  await page.check(role);
  await page.click("#edit-body section.editor-section:has(> h3:text-is('What it counts as')) button:text-is('Keep')");
  // what a Line Item counts as is on its own record. No Line Item was medical care yet, so the list stood at its
  // default: the Line Items it stood at take it with this one, and nothing that counted before stops counting
  const counted = (await edits(page)).map((e) => [e.kind, e.line_item, e.counts_as, e.was.counts_as]);
  assert.deepEqual(counted, [
    ["line_item", "medical", "medical", ""],
    ["line_item", "dental", "medical", ""],
    ["line_item", "food", "interest, medical", "interest"], // what it already counted as stays
  ]);
  assert.deepEqual(await staged(page), [
    "Line Item medical: medical care",
    "Line Item dental: medical care",
    "Line Item food: medical care",
  ]);
  const words = "#edit-body section.editor-section:has(> h3:text-is('What banks and stores call it'))";
  assert.match(await page.textContent(`${words} .search-chips`), /A bank's word:food dining/);
  await page.fill(`${words} label:has-text('The word') input`, "Fast Food");
  await page.click(`${words} button:text-is('Keep')`);
  assert.deepEqual((await edits(page))[3], {
    kind: "line_item_word",
    source: "bank",
    word: "fast_food",
    line_item: "food",
    was: null,
  });
  await page.click(`${words} .fchip:has-text('food dining') button`);
  assert.deepEqual((await edits(page))[4], {
    kind: "line_item_word",
    source: "bank",
    word: "food_dining",
    remove: "yes",
    was: { line_item: "food" },
  });
  assert.equal(await page.locator(`${words} .fchip:has-text('food dining')`).count(), 0); // gone at once
  assert.deepEqual(page.errors, []);
  await page.close();
});
test("home: a bill corrected and the day it was paid, a value added, and the loan's terms, events and escrow changed", async () => {
  const line = (key, label, value) => ({ key, label, value, asOf: "2001-01-01", note: "" });
  const bill = {
    property: "willow",
    year: "2000",
    assessed: 9000,
    millRate: 0.02,
    totalTaxes: 100,
    credits: 10,
    specials: 5,
    due: 95,
  };
  const home = {
    loans: [{ loan: "acme", key: "lender", label: "Lender", value: "Acme Widgets", kind: "text", asOf: "", note: "" }],
    estimates: [],
    improvements: [],
    schedule: [],
    parts: [],
    years: [],
    taxes: [Object.assign({ estimated: false }, bill)],
    month: "2001-06",
    notes: [],
    homes: [{ id: "willow", lines: [line("status", "Status", "owned"), line("loan:acme", "Owed", 840)] }],
  };
  const loan = {
    loan_id: "acme",
    lender: "Acme Widgets",
    originated: "2000-01-15",
    principal: "9000",
    rate: "6",
    term_months: "60",
    escrow: "40",
  };
  const page = await open(
    `window.__answers.getHome = ${JSON.stringify(home)};` +
      `window.__answers.getEditor.loans = ${JSON.stringify([loan])};` +
      "window.__answers.getEditor.loanEvents = [{ date: '2000-06-10', loan_id: 'acme', kind: 'prepayment', amount: '50' }];" +
      "window.__answers.getEditor.line_items.push({ line_item: 'household', group: 'living', priority: '' }, { line_item: 'misc', group: 'living', priority: '' });" +
      // the loan's parts as the ledger keeps them: a step a record, the opening one with no month
      "window.__answers.getEditor.records = { loan_split: { 'acme|': { loan_id: 'acme', from_month: '', parts: 'misc=interest, household=principal, food=30' } } };" +
      "window.__location = { parameter: { view: 'home', tab: 'taxes' } };",
    { now: "2001-03-02T12:00:00Z" },
  );
  // the day the bill was paid, kept with the bill: a record for this home and year, changed where it shows
  const paid = "#home-body [data-record='tax_paid|willow|2000|paid']";
  await page.waitForSelector(paid);
  assert.equal(await page.locator("#home-body form").count(), 0); // no form is on the page until one is asked for
  assert.match(await page.textContent(paid), /not set.*the day the 2000 bill was paid/);
  await page.click(`${paid} button:has-text('Change')`);
  await page.fill(`${paid} input[type=date]`, "2001-01-20");
  await page.click(`${paid} button:text-is('Keep')`);
  assert.match(await page.textContent(paid), /2001-01-20.*waiting to be saved/);
  assert.deepEqual((await edits(page))[0], {
    kind: "tax_paid",
    property_id: "willow",
    tax_year: "2000",
    paid: "2001-01-20",
    was: null,
  });
  // the bill corrected: choosing its year fills the form with what the page has
  const bills = "#home-body section.panel:has(> h3:text-is('Change a bill')) form.edit";
  await page.click("#home-body button:has-text('Add or correct a bill')");
  assert.equal(await page.locator("#home-bill-form button:text-is('Close')").count(), 1);
  await page.fill(`${bills} label:has-text('Tax year') input`, "2000");
  await page.dispatchEvent(`${bills} label:has-text('Tax year') input`, "change");
  assert.equal(await page.inputValue(`${bills} label:has-text('Mill rate') input`), "20.000");
  await page.fill(`${bills} label:has-text('Amount due') input`, "90");
  await page.click(`${bills} button:text-is('Keep')`);
  assert.deepEqual((await edits(page))[1], {
    kind: "tax_bill",
    property_id: "willow",
    tax_year: "2000",
    amount_due: "90",
    total_taxes: "100",
    credits: "10",
    specials: "5",
    assessed: "9000",
    mill_rate: "0.02",
  });
  assert.match(await page.textContent("#home-body ul.in-hand"), /the 2000 property tax bill.*waiting to be saved/);
  assert.equal(await page.locator("#home-bill-form button:text-is('Close')").count(), 0); // it stays while its bill waits
  // a value by hand, on the overview
  await page.click("#home-body .subtabs button:has-text('Overview')");
  const value = "#home-value-form form.edit";
  assert.equal(await page.locator("#home-value-form").count(), 0);
  await page.click("#home-body button[data-asks='home-value-form']");
  await page.click("#home-value-form button:text-is('Close')");
  assert.equal(await page.locator("#home-value-form").count(), 0);
  await page.click("#home-body button[data-asks='home-value-form']");
  await page.fill(`${value} label:has-text('Value') input`, "9,000");
  await page.click(`${value} button:text-is('Keep')`);
  assert.deepEqual((await edits(page))[2], {
    kind: "home_value",
    property_id: "willow",
    as_of: "2001-03-02",
    value: "9000",
    source: "hand",
  });
  // the loan: its terms, with the row they replace
  await page.click("#home-body .subtabs button:has-text('Loan terms')");
  const terms = "#loan-terms-form";
  await page.waitForSelector("#home-body .loan-forms button:has-text('Change the terms')");
  assert.equal(await page.locator("#home-body .loan-forms form").count(), 0);
  await page.click("#home-body .loan-forms button:has-text('Change the terms')");
  assert.equal(await page.inputValue(`${terms} >> label:has-text('Interest rate') input`), "6");
  await page.fill(`${terms} >> label:has-text('Interest rate') input`, "5.5");
  await page.click(`${terms} >> button:text-is('Keep')`);
  const changed = (await edits(page))[3];
  assert.deepEqual([changed.kind, changed.rate, changed.was.rate, changed.was.escrow], ["loan", "5.5", "6", "40"]);
  // what happened to it: the one in the ledger is listed and removed, and another added
  assert.match(await page.textContent("#home-body .loan-forms"), /Jun 10, 2000: Extra principal of \$50\.00/); // leak-guard: allow (made up)
  await page.click("#home-body .loan-forms li:has-text('Jun 10, 2000') button:text-is('Remove')");
  assert.deepEqual((await edits(page))[4], {
    kind: "loan_event",
    loan_id: "acme",
    date: "2000-06-10",
    event: "prepayment",
    amount: "",
  });
  assert.equal(await page.locator("#home-body .loan-forms li:has-text('Jun 10, 2000')").count(), 0);
  const events = "#loan-event-form";
  await page.click("#home-body .loan-forms button:has-text('Add what happened')");
  await page.selectOption(`${events} >> label:has-text('What') select`, "recast");
  await page.fill(`${events} >> label:has-text('Amount') input`, "500");
  await page.click(`${events} >> button:text-is('Keep')`);
  assert.deepEqual((await edits(page))[5], {
    kind: "loan_event",
    loan_id: "acme",
    date: "2001-03-02",
    event: "recast",
    amount: "500",
  });
  assert.equal(await page.locator(events).count(), 0); // kept: it is in the list, and the form is put away
  assert.match(await page.textContent("#home-body .loan-forms"), /Mar 2, 2001: .*waiting to be saved/);
  // the escrow from a month: a step of its own, earlier months keeping what they had
  const split = "#loan-split-form";
  assert.match(await page.textContent("#home-body .loan-forms"), /At first: Food \$30\.00/); // leak-guard: allow (made up)
  assert.match(await page.textContent("#home-body .loan-forms .split-says"), /Interest is Misc, principal is Household\./);
  await page.click("#home-body .loan-forms button:has-text('Change the split')");
  await page.fill(`${split} >> input[type=month]`, "2001-04");
  await page.fill(`${split} >> input[aria-label='Its monthly amount'] >> nth=0`, "45");
  await page.click(`${split} >> button:text-is('Keep')`);
  assert.deepEqual((await edits(page))[6], { kind: "loan_split", loan_id: "acme", from_month: "2001-04", parts: "food=45" });
  assert.equal((await edits(page)).length, 7); // the opening step is as it was: nothing staged for it
  assert.match(await page.textContent("#home-body .loan-forms"), /From Apr 2001: Food \$45\.00/); // leak-guard: allow (made up)
  // taking the step back takes its edit back, since the loan then reads as the ledger has it
  await page.click("#home-body .loan-forms li:has-text('From Apr 2001') button:text-is('Remove')");
  assert.equal((await edits(page)).length, 6);
  assert.equal(await page.locator("#home-body .loan-forms li:has-text('From Apr 2001')").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("wealth: the allocation targets are changed as shares that add to 100; pay: a grant is added and one taken out", async () => {
  const row = (node, parent, depth, label, share) => ({ node, parent, depth, label, leaf: depth > 0, targetShare: share });
  const allocation = [
    row("stocks", "", 0, "Stocks", 0.8),
    row("SDT", "stocks", 1, "US stocks", 0.8),
    row("bonds", "", 0, "Bonds", 0.2),
  ].map((r) =>
    Object.assign(r, {
      currentShare: 0.5,
      targetValue: 1,
      currentValue: 1,
      deltaValue: 0,
      proposedValue: null,
      proposedShare: null,
    }),
  );
  const weights = "stocks=80; SDT<stocks=100; bonds=20";
  const targets = [
    { node: "stocks", parent: "", weight: "80", weights },
    { node: "SDT", parent: "stocks", weight: "100", weights },
    { node: "bonds", parent: "", weight: "20", weights },
  ];
  const page = await open(
    `window.__answers.getInvestments = ${JSON.stringify(Object.assign({}, INVESTMENTS, { allocation }))};` +
      `window.__answers.getEditor.allocation = ${JSON.stringify(targets)};` +
      "window.__answers.getEquity = { symbols: [], grants: [], months: [], range: 0.2, rangeSet: null };" +
      "window.__location = { parameter: { view: 'investments', tab: 'allocation' } };",
  );
  await page.waitForSelector("#investments-body .targets-edit");
  assert.doesNotMatch(await page.textContent("#investments-body"), /allocation_targets/); // no ledger tab named on the page
  await page.click("#investments-body .targets-edit button:text-is('Change the targets')");
  const form = "#investments-body .targets-edit form.edit";
  await page.fill(`${form} label:has-text('Stocks') input`, "70");
  await page.click(`${form} button:text-is('Keep')`);
  assert.match(await page.textContent(`${form} .error`), /The weights under the top add up to 90, not 100/);
  await page.fill(`${form} label:has-text('Bonds') input`, "30");
  await page.click(`${form} button:text-is('Keep')`);
  assert.deepEqual(await edits(page), [{ kind: "allocation", weights: "stocks=70; SDT<stocks=100; bonds=30", was: { weights } }]);
  assert.deepEqual(await staged(page), ["allocation targets: Stocks 70%, Bonds 30%"]);
  // a grant, under Pay's Equity
  await page.click("#view-pay");
  await page.click("#group-tabs button[data-tab='equity']");
  // the card for adding or removing a grant is not on the page until it is asked for
  assert.equal(await page.locator("#grant-forms").count(), 0);
  await page.click("#equity-body button.grant-forms-open");
  const grant = "#grant-forms form.edit";
  await page.click("#grant-forms button:text-is('Close')");
  assert.equal(await page.locator("#grant-forms").count(), 0);
  await page.click("#equity-body button.grant-forms-open");
  await page.fill(`${grant} label:has-text('Grant id') input`, "G1");
  await page.fill(`${grant} label:has-text('Awarded on') input`, "2001-01-01");
  await page.fill(`${grant} label:has-text('Symbol') input`, "acme");
  await page.fill(`${grant} label:has-text('Shares') input`, "48");
  await page.fill(`${grant} label:has-text('Number of vests') input`, "48");
  await page.click(`${grant} button:text-is('Keep')`);
  assert.match(await page.textContent(`${grant} .error`), /First vest is not a date/);
  await page.fill(`${grant} label:has-text('First vest on') input`, "2001-02-25");
  await page.click(`${grant} button:text-is('Keep')`);
  assert.deepEqual((await edits(page))[1], {
    kind: "grant",
    grant_id: "G1",
    award_date: "2001-01-01",
    symbol: "ACME",
    award_type: "RSU",
    shares: "48",
    first_vest: "2001-02-25",
    vests: "48",
    every_months: "1",
  });
  assert.match(await page.textContent("#equity-body ul.in-hand"), /grant G1: 48 ACME in 48 vests, every month from 2001-02-25/);
  // with a grant waiting the card stays, so the grant can be undone: there is nothing to close
  assert.equal(await page.locator("#grant-forms button:text-is('Close')").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("speed: every call is timed, the record and this visit's calls show under Status, and a batch goes when the page is left", async () => {
  const page = await open(
    // Status answers as the real server does, with what it spent; the record holds a few calls from before
    "window.__answers.getStatus.versions = { engine: '1.2.3', views: '1.2.3', note: '' };" +
      "window.__answers.getStatus = { answer: window.__answers.getStatus, spent: { ms: 500, sheets: 400, requests: 2, cells: 60 } };" +
      "var t0 = Date.now() - 24 * 60 * 60 * 1000;" +
      // at, call, wait, server, sheets, requests, cells, draw, bytes, phone, ok, release
      "window.__answers.getSpeed = [" +
      "[t0, 'getSearch', 800, 600, 500, 2, 9000, 30, 0, 0, 1, '1.2.2']," +
      "[t0 + 1000, 'getSearch', 900, 600, 500, 2, 9000, 40, 2097152, 0, 1, '1.2.2']," +
      "[t0 + 2000, 'getSearch', 4000, 600, 500, 2, 9000, 50, 0, 0, 1, '1.2.2']," +
      "[t0 + 3000, 'getHome', 1500, 700, 650, 2, 90, 20, 0, 1, 1, '1.2.2']];",
  );
  // the answer reached the page as the answer
  await page.waitForSelector("#status-runs .chip:has-text('Views 1.2.3')");
  // a timed answer of nothing is nothing, as an untimed one is
  const nothing = await page.evaluate(
    () =>
      new Promise((done) => {
        window.__answers.getTransaction = { answer: null, spent: { ms: 3, sheets: 2, requests: 1, cells: 0 } };
        ask("getTransaction", ["t1"], done, done);
      }),
  );
  assert.equal(nothing, null);
  await page.click("#status-tabs button[data-tab='speed']");
  await page.waitForSelector("#status-speed table");
  const rows = () =>
    page.$$eval("#status-speed table tr", (trs) =>
      trs.slice(1).map((tr) => Array.from(tr.children, (td) => td.textContent.trim())),
    );
  const named = async (name) => (await rows()).find((r) => r[0] === name);
  // the record's calls: a typical wait is the middle one, and its parts are the script's own account of it
  assert.deepEqual(await named("Search"), [
    "Search",
    "3",
    "900 ms",
    "4.0 s",
    "300 ms",
    "500 ms",
    "100 ms",
    "40 ms",
    "9,000",
    "2.0 MB",
  ]);
  // this visit's call to Status is there before any batch has gone, with what the server said it spent
  const status = await named("Status");
  // (once: choosing a part of Status draws it again from what the page kept, and asks no one)
  assert.deepEqual([status[1], status[5], status[6], status[8]], ["1", "400 ms", "100 ms", "60"]);
  assert.match(
    await page.textContent("#status-speed .speed-head"),
    /is a typical wait, over \d+ calls since .*outside the script.*reading Reports/,
  );
  // by screen, and by release
  await page.click("#status-speed .segmented button:text-is('Phone')");
  assert.deepEqual(
    (await rows()).map((r) => r[0]),
    ["Home"],
  );
  await page.click("#status-speed .segmented button:text-is('Every screen')");
  await page.click("#status-speed .segmented button:text-is('Release 1.2.3')");
  assert.equal(
    (await rows()).some((r) => r[0] === "Search"),
    false,
  );
  assert.equal(
    (await rows()).some((r) => r[0] === "Status"),
    true,
  );
  // leaving the page sends what the record does not hold: this visit's calls, none of the record's own
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const sent = await page.evaluate(() => window.__calls.filter((c) => c.name === "saveSpeed"));
  assert.equal(sent.length, 1);
  const batch = sent[0].args[0];
  const calls = batch.map((r) => r[1]);
  assert.equal(calls.includes("getStatus"), true);
  assert.equal(
    calls.some((c) => ["saveSpeed", "getSpeed", "forgetSpeed"].includes(c)),
    false,
  );
  const timed = batch.find((r) => r[1] === "getStatus");
  assert.deepEqual(timed.slice(3, 7), [500, 400, 2, 60]);
  assert.equal(timed[11], "1.2.3"); // a call made before Status said the release takes it
  assert.equal(
    batch.every((r) => r.length === 12 && r[10] === 1),
    true,
  );
  // once sent, leaving again sends nothing more
  await page.waitForFunction(() => !window.speedSending);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "saveSpeed").length), 1);
  // the record is cleared from the page that shows it
  await page.click("#status-speed .segmented button:text-is('Every release')");
  await page.click("#status-speed button:text-is('Clear the record')");
  await page.waitForSelector("#status-speed p:has-text('Nothing timed yet')");
  assert.equal(await page.evaluate(() => window.__calls.filter((c) => c.name === "forgetSpeed").length), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("status: a card's button opens the things it counts, not the whole list they are in", async () => {
  const merchant = (key, waiting, eligible) =>
    `{ key: '${key}', answer: 'every', line_item: 'kids', filed: 'kids', owner: '', lines: '4', total: '-40', first: '2001-01-01', ` +
    `last: '2001-06-09', open: '0', by_hand: '0', by_answer: '4', decided: 'your decision', merged: '', example: '${key} 12', swept: '', ` +
    `tax_use: 'care', tax_eligible: '${eligible}', tax_waiting: '${waiting}' }`;
  const question = (key, kind, example) =>
    `{ key: '${key}', kind: '${kind}', lines: '1', total: '-10', first: '2001-03-01', last: '2001-03-01', accounts: 'card', ` +
    `example: '${example}', guess: 'food', confidence: '0.4', answer: '', note: '', txn_ids: '${key}' }`;
  const card = (key, label, count, action, items) =>
    `{ key: '${key}', label: '${label}', count: ${count}, note: '', action: '${action}', flags: [], detail: [], items: ${items || "[]"} }`;
  const page = await open(
    OWNERS +
      "window.__answers.getStatus.attention = [" +
      card("review_open_lines", "Transactions need a Line Item", 2, "review?asks=line_item") +
      "," +
      card("review_unowned_lines", "Transaction needs a Line Item", 1, "review?asks=owner") +
      "," +
      card(
        "care_unmarked_lines",
        "care Transactions are not marked tax eligible or not",
        5,
        "merchants?waiting=yes",
        "[{ title: 'WILLOW ST', detail: '3 Transactions, 30', link: 'merchant:WILLOW ST' }, { title: 'QUILL & INK', detail: '2 Transactions, 20', link: 'merchant:QUILL & INK' }]",
      ) +
      "," +
      card("alerts_unassigned", "alert has no one to email", 1, "alerts?unchosen=yes") +
      "];" +
      "window.__answers.getMerchants = [" +
      [
        merchant("WILLOW ST", 3, ""),
        merchant("QUILL & INK", 2, ""),
        merchant("PAGE TURNER BOOKS", 0, ""),
        merchant("BLUE PUMP FUEL", 4, "no"),
      ].join(",") +
      "];" +
      "window.__answers.getEditor.review = [" +
      [
        question("ACME GROCER", "payee", "ACME GROCER 12"),
        question("t7", "line", "BLUE PUMP FUEL"),
        question("who:QUILL & INK", "owner", "QUILL & INK"),
      ].join(",") +
      "];" +
      "window.__answers.getEditor.alerts = [" +
      "{ key: 'review', section: 'Books upkeep', name: 'Review questions', title: '', detail: 'none waiting', link: '', show_from: '', show_until: '' }," +
      "{ key: 'inbox', section: 'Books upkeep', name: 'Files in the inbox', title: '', detail: 'none waiting', link: '', show_from: '', show_until: '' }];" +
      "window.__answers.getEditor.people = [{ person_id: 'alex', name: 'Alex', role: 'adult', birth_date: '', line_items: '', email: 'alex@example.test' }];" +
      "window.__answers.getEditor.parameters = [{ key: 'alert_to:review', value: 'alex', source: 'web' }];",
  );
  await page.waitForSelector("#status-attention .attention");
  const cardOf = (label) => `#status-attention .attention:has-text('${label}')`;
  const listed = () =>
    page.$$eval(".md-list .md-row", (r) =>
      r.filter((x) => x.offsetParent).map((x) => x.querySelector("strong, .md-title")?.textContent || x.textContent),
    );
  const chips = () => page.$$eval(".md-head .search-chips .fchip", (c) => c.map((x) => x.textContent));
  const back = () => page.click("#view-status");
  // the lines that need a Line Item: Review on the questions that ask for one
  await page.click(cardOf("Transactions need a Line Item") + " button:text-is('Answer these in Review')");
  await page.waitForSelector("#edit:not([hidden]) .md-list li:not([hidden]) .md-row");
  assert.deepEqual(await chips(), ["Asks forA Line Item"]);
  assert.equal((await listed()).length, 2);
  await back();
  // the line that needs a line item: the one question that asks which
  await page.click(cardOf("Transaction needs a Line Item") + " button:text-is('Answer these in Review')");
  assert.deepEqual(await chips(), ["Asks forA Line Item"]);
  assert.equal((await listed()).length, 1);
  await back();
  // the care lines: Merchants on the merchants whose lines wait; one already marked is not among them
  await page.click(cardOf("care Transactions are not marked") + " button:text-is('Mark these merchants')");
  await page.waitForSelector("#edit:not([hidden]) .md-list li:not([hidden]) .md-row");
  assert.deepEqual(await chips(), ["Transactions waitingTo mark for taxes"]);
  assert.deepEqual((await listed()).map((t) => t.replace(/ ?(Every|Mostly).*/, "")).sort(), ["QUILL & INK", "WILLOW ST"]);
  await back();
  // a merchant named on the card opens beside those, ready to mark; marked, it leaves the list and stays open
  await page.click(cardOf("care Transactions are not marked") + " ul.things button:has-text('QUILL & INK')");
  await page.waitForSelector(".md-detail h2:text-is('QUILL & INK')");
  // on a phone it opens over the list, as if tapped there, and going back to Merchants later shows the list
  await page.setViewportSize({ width: 412, height: 900 });
  await back();
  await page.click(cardOf("care Transactions are not marked") + " ul.things button:has-text('QUILL & INK')");
  await page.waitForSelector(".md.showing .md-detail h2:text-is('QUILL & INK')");
  assert.equal(await page.isVisible(".md-list"), false);
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.deepEqual(await chips(), ["Transactions waitingTo mark for taxes"]);
  const tax = "section.editor-section:has(> h3:text-is('Tax eligible'))";
  await page.selectOption(tax + " select", "yes");
  await page.click(tax + " button:text-is('Keep')");
  assert.equal((await listed()).length, 1);
  assert.match(await page.textContent(".md-detail .facts"), /Tax eligibleYes/);
  await back();
  // the alert with no one chosen: Alerts showing it alone, and every alert again when asked
  await page.click(cardOf("alert has no one to email") + " button:text-is('Choose who gets them')");
  await page.waitForSelector(".alert-row");
  assert.deepEqual(await page.$$eval(".alert-row:not(.person) strong", (s) => s.map((x) => x.textContent)), [
    "Files in the inbox",
  ]);
  assert.match(await page.textContent(".alerts-only"), /Showing only the 1 alert that had no one chosen/);
  await page.click(".alerts-only button:text-is('Show every alert')");
  assert.equal(await page.$$eval(".alert-row:not(.person)", (r) => r.length), 2);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a link can say what to find in the part it opens", async () => {
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'review', find: 'asks:owner' } };" +
      OWNERS +
      "window.__answers.getEditor.review = [" +
      "{ key: 'ACME GROCER', kind: 'payee', lines: '1', total: '-10', first: '2001-03-01', last: '2001-03-01', accounts: 'card', example: 'ACME GROCER 12', guess: 'food', confidence: '0.4', answer: '', note: '', txn_ids: 't1' }," +
      "{ key: 'who:QUILL & INK', kind: 'owner', lines: '1', total: '-10', first: '2001-03-01', last: '2001-03-01', accounts: 'card', example: 'QUILL & INK', guess: 'hobby', confidence: '', answer: '', note: '', txn_ids: 't2' }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list li:not([hidden]) .md-row");
  assert.deepEqual(await page.$$eval(".md-head .search-chips .fchip", (c) => c.map((x) => x.textContent)), [
    "Asks forA Line Item",
  ]);
  assert.equal(await page.$$eval(".md-list .md-row", (r) => r.filter((x) => x.offsetParent).length), 1);
  // a link can name the one thing to open: a setting, shown over the list on a phone as if it had been tapped
  const one = await open("window.__location = { parameter: { view: 'edit', tab: 'settings', open: 'target_refund' } };");
  await one.setViewportSize({ width: 412, height: 900 });
  await one.waitForSelector(".md.showing .md-detail h2:text-is('target_refund')");
  assert.equal(await one.isVisible(".md-list"), false);
  await one.click(".md-detail button:text-is('Back to the list')"); // and the list is a tap away
  assert.equal(await one.isVisible(".md-list"), true);
  assert.deepEqual(one.errors, []);
  await one.close();
  // a field the part does not have finds nothing in particular: the whole list, no error
  const other = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'review', find: 'colour:blue,asks:nobody' } };",
  );
  await other.waitForSelector("#edit:not([hidden])");
  assert.deepEqual(other.errors, []);
  assert.deepEqual(page.errors, []);
  await other.close();
  await page.close();
});

// ---- the page keeps what it reads while its tab is open (page/kept.ts) ----

const keptLine = (id, date, amount, payee, line_item, more = {}) =>
  Object.assign(
    { id, date, account: "card", payee, raw: payee, amount, line_item, split: "", items: "", key: payee.toUpperCase(), note: "" },
    { oneOff: false, decidedBy: "rule", status: "decided", recurring: "", recurringName: "", recurringCounts: false },
    {
      source: "csv",
      doc: "d1",
      type: line_item,
      typeSplit: "",
      typeBy: "",
      ownerBy: "",
      needsOwner: false,
      event: "",
      eventId: "",
    },
    more,
  );
const keptBooks = (lines) => ({
  lines,
  groups: { food: "living", petrol: "living", misc: "other" },
  line_items: ["food", "misc", "petrol"],
  events: [],
  charges: [],
  ascribed: true,
});
const KEPT_LINE_ITEMS =
  "window.__answers.getEditor.line_items = [{ line_item: 'food', group: 'living', priority: '' }," +
  "{ line_item: 'misc', group: 'other', priority: '' }, { line_item: 'petrol', group: 'living', priority: '' }];";
const asked = (page, name) => page.evaluate((name) => window.__calls.filter((c) => c.name === name).length, name);
const askNow = (page, name, args) =>
  page.evaluate(
    ([name, args]) => new Promise((done) => ask(name, args, done, (e) => done("failed: " + e.message))),
    [name, args],
  );

test("kept: a thing is asked of the server once a visit, and the Transactions once for Search, a Transaction's page and the Transactions behind a number", async () => {
  const lines = [
    keptLine("t1", "2026-03-04", -30, "ACME GROCER", "food"),
    keptLine("t2", "2026-03-03", -20, "BLUE PUMP FUEL", "petrol"),
    keptLine("t3", "2026-02-02", -50, "ACME GROCER", "food", { status: "open", decidedBy: "", line_item: "" }),
  ];
  const page = await open(
    KEPT_LINE_ITEMS +
      `window.__answers.getSearch = ${JSON.stringify(keptBooks(lines))};` +
      // what the server would say of one line, for the page that does not hold the lines yet
      "window.__answers.getTransaction = { id: 't1', date: '2026-03-04', account: 'card', payee: 'FROM THE SERVER', payeeRaw: 'ACME GROCER'," +
      " amount: -30, line_item: 'food', parts: [], items: [], decidedBy: 'rule', status: 'decided', note: '', key: 'ACME GROCER'," +
      " oneOff: false, recurring: '', recurringName: '', recurringCounts: false, source: 'csv', doc: 'd1' };" +
      // one change saved earlier and waiting for a run
      "window.__answers.getWaitingEdits = [{ id: 'f9', savedAt: '2026-03-05T00:00:00Z', " +
      "edits: [{ kind: 'line', txn_id: 't2', field: 'line_item', value: 'misc' }], texts: ['BLUE PUMP FUEL: Misc'] }];",
    { now: "2026-03-10T12:00:00Z" },
  );
  await page.waitForSelector("#status-runs .chip");
  // Status, left and come back to, and its parts chosen: asked once, and so are the lists its cards are made of
  await page.click("#view-budget");
  await page.waitForSelector("#budget-body");
  await page.click("#view-status");
  await page.waitForSelector("#status-runs .chip");
  await page.click("#status-tabs button[data-tab='log']");
  await page.click("#status-tabs button[data-tab='overview']");
  await page.waitForSelector("#status-runs .chip");
  assert.deepEqual(
    [
      await asked(page, "getStatus"),
      await asked(page, "getWaiting"),
      await asked(page, "getAppliedAnyway"),
      await asked(page, "getEditor"),
    ],
    [1, 1, 1, 1],
  );
  // the other pages are not read in the background here (the harness opens with &warm=no)
  assert.equal(await asked(page, "getLineTables"), 0);
  // before the page holds the lines, one line's page is still the server's small answer: nothing waits for the tables
  assert.equal((await askNow(page, "getTransaction", ["t1"])).payee, "FROM THE SERVER");
  assert.equal(await asked(page, "getTransaction"), 1);
  // Search reads the lines' tables, once, and is made from them in the page
  await page.click("#view-books");
  await page.click("#edit-tabs button:has-text('Search')");
  await page.waitForSelector("#flows-search .search-table");
  assert.equal(await page.locator("#flows-search .search-row").count(), 3);
  assert.equal(await asked(page, "getLineTables"), 1);
  // from then on the page answers about lines itself, with the server's own code: one line, a merchant's open
  // lines, the lines behind a number
  assert.equal((await askNow(page, "getTransaction", ["t1"])).payee, "ACME GROCER");
  assert.equal(await askNow(page, "getTransaction", ["nope"]), null);
  assert.deepEqual(
    (await askNow(page, "getReviewLines", ["ACME GROCER"])).map((l) => l.id),
    ["t3"],
  );
  assert.deepEqual(
    (await askNow(page, "getLines", ["2026-03-01", "2026-03-31", ["petrol"], ["other"]])).map((l) => l.id),
    ["t2"],
  );
  assert.deepEqual(
    (await askNow(page, "getTransactions", ["2026-03", ["food"]])).map((l) => l.id),
    ["t1"],
  );
  assert.deepEqual(
    [
      await asked(page, "getTransaction"),
      await asked(page, "getReviewLines"),
      await asked(page, "getLines"),
      await asked(page, "getTransactions"),
    ],
    [1, 0, 0, 0],
  );
  // a line opened from Search is drawn from the lines the page holds, with the change saved earlier over it
  await page.click("#flows-search .search-row:has-text('BLUE PUMP FUEL')");
  await page.waitForSelector('dl.facts dt:has-text("Bank\'s text")');
  assert.equal(await page.textContent(".staged-banner.saved"), "Saved, applies at the next run: BLUE PUMP FUEL: Misc");
  // and a change made now shows on it at once, as not saved
  await page.click("button:has-text('Back to Search')");
  await page.click("#flows-search .search-row:has-text('2026-03-04')");
  await page.waitForSelector('dl.facts dt:has-text("Bank\'s text")');
  await page.selectOption("form.edit select", "misc");
  await page.click("button:text-is('Keep Line Item')");
  await page.waitForSelector(".staged-banner:not(.saved)");
  assert.match(await page.textContent(".staged-banner:not(.saved)"), /^Not saved yet: 2026-03-04 ACME GROCER .*: Misc$/);
  assert.equal((await staged(page)).length, 1);
  assert.equal(await asked(page, "getTransaction"), 1); // still only the one from before the lines were here
  assert.equal(await asked(page, "getLineTables"), 1);
  // Save: the list of saved change sets is one longer, so the kept list is dropped and Status asks for it again
  await page.click("#pending-save");
  await page.waitForSelector("#pending-msg.saved");
  await page.click("#view-status");
  await page.waitForFunction(() => window.__calls.filter((c) => c.name === "getWaiting").length === 2);
  assert.equal(await asked(page, "getStatus"), 1); // the runs have not changed: Status itself is still the kept one
  // the Speed part says what memory spared
  await page.click("#status-tabs button[data-tab='speed']");
  await page.waitForSelector("#status-speed .speed-kept");
  assert.match(
    await page.textContent("#status-speed .speed-kept"),
    /^Since this tab opened the pages asked for something \d+ times: \d+ answered at once from what the page had already read, \d+ sent to Google and timed below\. What the page has read is kept in this tab's memory and nowhere else, until the tab is closed or reloaded: after the engine runs, reload to see the new run\.$/,
  );
  // nothing of the household's is kept by the browser: only the order of the tabs, as before
  const kept = await page.evaluate(() => ({ local: Object.keys(localStorage), session: sessionStorage.length }));
  assert.deepEqual(kept, { local: [], session: 0 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("kept: what the page read stays until it is reloaded, and a reload reads the new run and the changes it applied", async () => {
  const before = [
    keptLine("t1", "2026-03-04", -30, "ACME GROCER", "food"),
    keptLine("t2", "2026-03-03", -20, "BLUE PUMP FUEL", "petrol"),
  ];
  const after = [
    before[0],
    keptLine("t2", "2026-03-03", -20, "BLUE PUMP FUEL", "misc"),
    keptLine("t4", "2026-03-09", -5, "PAGE TURNER BOOKS", "misc"),
  ];
  const waiting =
    "window.__answers.getWaitingEdits = [{ id: 'f9', savedAt: '2026-03-05T00:00:00Z', " +
    "edits: [{ kind: 'line', txn_id: 't2', field: 'line_item', value: 'misc' }], texts: ['BLUE PUMP FUEL: Misc'] }];";
  const setup = (lines, more) =>
    "window.__location = { parameter: { view: 'flows', tab: 'search' } };" +
    KEPT_LINE_ITEMS +
    `window.__answers.getSearch = ${JSON.stringify(keptBooks(lines))};` +
    more;
  const page = await open(setup(before, waiting), { now: "2026-03-10T12:00:00Z" });
  await page.waitForSelector("#flows-search .search-table");
  const row = (p, payee) => p.textContent(`#flows-search .search-row:has-text('${payee}')`);
  await page.waitForSelector("#waiting-count summary");
  assert.match(await row(page, "BLUE PUMP FUEL"), /Misc/); // the saved change, over the line as Reports has it
  // the engine runs: Reports hold the fuel as Misc now and a line more, and no change set waits. The open page
  // goes on showing what it read, looked at again or not, and asks no one
  const calls = await page.evaluate(() => window.__calls.length);
  await page.evaluate((after) => {
    window.__answers.getSearch = after;
    window.__answers.getWaitingEdits = [];
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  }, keptBooks(after));
  await page.click("#view-status");
  await page.waitForSelector("#status-runs .chip");
  await page.click("#view-books");
  await page.click("#edit-tabs button:has-text('Search')");
  await page.waitForSelector("#flows-search .search-table");
  assert.equal(await page.locator("#flows-search .search-row").count(), 2);
  assert.equal(await page.textContent("#waiting-count summary"), "1 change waits for a run");
  assert.deepEqual(
    await page.evaluate((n) => window.__calls.slice(n).map((c) => c.name), calls),
    ["getStatus", "getWaiting", "getAppliedAnyway"], // Status, opened for the first time; nothing asked twice
  );
  assert.deepEqual(page.errors, []);
  await page.close();
  // reloaded: the page reads the new run, and the saved changes as they stand now, so the change the run applied
  // is not drawn over the number that already holds it
  const again = await open(setup(after, "window.__answers.getWaitingEdits = [];"), { now: "2026-03-10T12:00:00Z" });
  await again.waitForSelector("#flows-search .search-row:has-text('PAGE TURNER BOOKS')");
  assert.equal(await again.locator("#flows-search .search-row").count(), 3);
  assert.match(await row(again, "BLUE PUMP FUEL"), /Misc/);
  assert.doesNotMatch(await row(again, "BLUE PUMP FUEL"), /saved|changed/i);
  assert.equal(await again.locator("#waiting-count summary").count(), 0);
  assert.deepEqual(again.errors, []);
  await again.close();
});

test("kept: the other pages are read in the background, one at a time and behind what a person asks for", async () => {
  const page = await open("window.__warm = true; window.__hold.getEditor = true;");
  await page.waitForSelector("#status-runs .chip");
  const WARMED = await page.evaluate(() => WARM.slice());
  const made = () =>
    page.evaluate((names) => window.__calls.map((c) => c.name).filter((n) => names.indexOf(n) >= 0 || n === "getFlows"), WARMED);
  // the first of them sets out once the opening page has what it asked for, and the next waits for it
  await page.waitForFunction(() => window.__held.length === 1);
  await page.waitForTimeout(200);
  assert.deepEqual(await made(), ["getStatus", "getWaiting", "getAppliedAnyway", "getEditor"]);
  // what a person asks for goes at once, not behind the background's turn; and it shares the read already on its way
  await page.click("#view-budget");
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "getBudgetBook"));
  assert.equal(await asked(page, "getEditor"), 1);
  await page.evaluate(() => window.__release("getEditor"));
  await page.waitForSelector("#budget-body .bv-controls, #budget-body table, #budget-body .note");
  // then the rest, each once, whatever was already read left alone
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "getAccess"));
  await page.waitForFunction(() => serverBusy === 0 && !warmLeft.length);
  const counts = {};
  (await made()).forEach((n) => (counts[n] = (counts[n] || 0) + 1));
  assert.deepEqual(counts, Object.fromEntries(WARMED.map((n) => [n, 1])));
  // a page chosen now is drawn from what was read: no one is asked
  const total = await page.evaluate(() => window.__calls.length);
  await page.click("#view-status");
  await page.waitForSelector("#status-runs .chip");
  await page.click("#view-books");
  await page.waitForSelector("#edit:not([hidden]) .md, #edit:not([hidden]) .note");
  await page.click("#edit-tabs button:has-text('Search')");
  await page.waitForSelector("#flows-search .search-table, #flows-search .note, #flows-search p");
  assert.equal(await page.evaluate(() => window.__calls.length), total);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a Line Item's card shows its facts, and each change waits behind its heading until it is chosen", async () => {
  const page = await open(
    // the page opens under the name older links know it by, too
    "window.__fold = true; window.__location = { parameter: { view: 'edit', tab: 'categories' } };" +
      "window.__answers.getEditor.line_items = [" +
      "{ line_item: 'food', group: 'living', priority: 'high', use: '', type: '', same_as: '' }," +
      "{ line_item: 'hobby', group: 'fun', priority: '', use: '', type: '', same_as: '' }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list .md-row");
  await page.click(".md-row:has-text('food')");
  await page.waitForSelector(".md-detail .facts");
  // the facts, then the headings of what can be changed; no form is open
  assert.match(await page.textContent(".md-detail .facts"), /GrouplivingPriorityhigh/);
  const heads = () => page.$$eval(".md-detail .fold-head", (b) => b.map((x) => [x.textContent, x.getAttribute("aria-expanded")]));
  assert.deepEqual((await heads()).slice(0, 4), [
    ["The Line Item", "false"],
    ["Count it under another", "false"],
    ["Split it into several", "false"],
    ["End it", "false"],
  ]);
  assert.equal(
    (await heads()).every((h) => h[1] === "false"),
    true,
  );
  assert.equal(await page.locator(".md-detail form:visible, .md-detail input:visible, .md-detail select:visible").count(), 0);
  // a heading opens its form, and only its own
  await page.click(".md-detail .fold-head:text-is('The Line Item')");
  const own = "section.editor-section:has(> h3:text-is('The Line Item'))";
  assert.equal(await page.isVisible(own + " input"), true);
  assert.equal(await page.isVisible("section.editor-section:has(> h3:text-is('Count it under another')) input"), false);
  // a change kept there redraws the card with that form still open, and the others still folded
  await page.selectOption(own + " label:has-text('Priority') select", "low");
  await page.click(own + " button:text-is('Keep')");
  await page.waitForSelector("#pending-list li", { state: "attached" });
  assert.deepEqual(
    (await heads()).filter((h) => h[1] === "true").map((h) => h[0]),
    ["The Line Item"],
  );
  // another Line Item's card opens folded; coming back, this one's form is as it was left
  await page.click(".md-row:has-text('hobby')");
  assert.equal(
    (await heads()).every((h) => h[1] === "false"),
    true,
  );
  await page.click(".md-row:has-text('food')");
  assert.deepEqual(
    (await heads()).filter((h) => h[1] === "true").map((h) => h[0]),
    ["The Line Item"],
  );
  await page.click(".md-detail .fold-head:text-is('The Line Item')"); // and it folds again
  assert.equal(await page.isVisible(own + " input"), false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a Line Item is split into several from a day: each takes a budget, and the old one ends", async () => {
  const bl = (line, amount) => ({
    line,
    effective: "2001-01-01",
    line_item: "kids",
    account: "checking",
    priority: "high",
    rule: "fixed",
    amount: String(amount),
    per: "annually",
    note: "",
    in_force: "yes",
    in_words: amount + ".00 a year",
    this_month: "",
    last_12_months: "0",
    scheduled: "",
    spends_from: "kids",
  });
  const dated = { line: "camp sam", effective: "2099-06-01", line_item: "kids", account: "", priority: "", rule: "scheduled" };
  const page = await open(
    "window.__location = { parameter: { view: 'edit', tab: 'line_items' } };" +
      "window.__answers.getEditor.line_items = [" +
      "{ line_item: 'kids', group: 'family', priority: 'high', use: '', type: '', same_as: '', counts_as: 'care' }," +
      "{ line_item: 'food', group: 'living', priority: 'high', use: '', type: '', same_as: '' }];" +
      "window.__answers.getEditor.budgetLines = " +
      JSON.stringify([bl("camp alex", 60), bl("camp sam", 40)]) +
      "; window.__answers.getEditor.scheduled = " +
      JSON.stringify([{ ...dated, amount: "20", per: "", note: "" }]) +
      "; window.__answers.getEditor.parameters = [{ key: 'retirement_spending:kids', value: '0', source: 'ledger' }];",
  );
  await page.waitForSelector("#edit:not([hidden]) .md-list .md-row");
  await page.click(".md-row:has-text('kids')");
  await page.waitForSelector(".md-detail .facts");
  const form = ".md-detail form.split-line-item"; // (the test page shows every section open)
  await page.waitForSelector(form + " .split-row input:visible");
  // a row for each budget it holds, named from the budget; the day is the year's first
  const year = new Date().getFullYear();
  assert.equal(await page.inputValue(form + " label:has-text('From') input"), year + "-01-01");
  assert.deepEqual(
    await page.$$eval(form + " .split-row", (rows) =>
      rows.map((r) => [r.querySelector("input").value, r.querySelector("select").value]),
    ),
    [
      ["camp_alex", "camp alex"],
      ["camp_sam", "camp sam"],
    ],
  );
  // a name that is taken is refused; one left blank is made anyway and says it needs a name
  await page.fill(form + " .split-row >> nth=0 >> input", "food");
  await page.click(form + " button:text-is('Split')");
  assert.match(await page.textContent(form + " .error"), /One of those Line Items exists/);
  await page.fill(form + " .split-row >> nth=0 >> input", "camp_alex");
  await page.fill(form + " .split-row >> nth=1 >> input", "");
  await page.click(form + " button:text-is('Split')");
  const day = year + "-01-01";
  assert.deepEqual(await staged(page), [
    "Line Item camp_alex: new, split from kids, in family",
    "Line Item camp_alex: in retirement, 0 a year, as kids was set", // what the plan was told goes with each part
    "budget of kids (camp alex): ends " + day,
    "budget of camp_alex: fixed 60 annually from " + day,
    "Line Item needs_name_1: new, split from kids, in family",
    "Line Item needs_name_1: in retirement, 0 a year, as kids was set",
    "budget of kids (camp sam): ends " + day,
    "budget of needs_name_1: fixed 40 annually from " + day,
    "budget of kids: the amount scheduled 2099-06-01 goes to needs_name_1", // a dated amount goes with its budget
    "budget of needs_name_1: 20 scheduled 2099-06-01",
    "Line Item kids: split into camp_alex, needs_name_1, and no longer a Line Item from " + day,
  ]);
  const sent = await page.evaluate(() => Object.values(window.staged).map((s) => s.edit));
  // each new Line Item is in the old one's Group and counts as it does; its budget is kept under its own name
  assert.deepEqual(
    sent.filter((e) => e.kind === "line_item").map((e) => [e.line_item, e.group, e.counts_as, e.retired]),
    [
      ["camp_alex", "family", "care", ""],
      ["needs_name_1", "family", "care", ""],
      ["kids", "family", "care", day],
    ],
  );
  assert.deepEqual(
    sent.filter((e) => e.kind === "parameter").map((e) => [e.key, e.value, e.was]),
    [
      ["retirement_spending:camp_alex", "0", null],
      ["retirement_spending:needs_name_1", "0", null],
    ],
  );
  const made = sent.filter((e) => e.kind === "budget_line" && e.rule === "fixed");
  assert.deepEqual(
    made.map((e) => [e.line, e.line_item, e.account, e.amount]),
    [
      ["camp_alex", "camp_alex", "checking", "60"],
      ["needs_name_1", "needs_name_1", "checking", "40"],
    ],
  );
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("taxes, Education: each account's year beside the tuition paid, Wisconsin's Schedule CS for each beneficiary, and each child's tuition", async () => {
  const year = {
    year: "2001",
    contributed: 7060,
    rolledIn: 400,
    withdrawn: 900,
    subtraction: 5000,
    addedBack: 300,
    tuitionPaid: 950,
    accounts: [
      {
        account: "plan_alex",
        owner: "alex",
        contributed: 7000,
        rolledIn: 400,
        withdrawn: 900,
        limit: 5000,
        cs: {
          carryoverIn: 2000,
          within365: 900,
          addedBack: 300,
          subtraction: 5000,
          carryoverOut: 3800,
          typedCarryover: 2000,
          typedSubtraction: null,
        },
      },
      { account: "plan_sam", owner: "sam", contributed: 60, rolledIn: 0, withdrawn: 0, limit: null, cs: null },
    ],
    school: [
      { person: "", paid: 70, fromPlan: 0, limit: 0, subtraction: 0, typedSubtraction: null },
      { person: "alex", paid: 9000, fromPlan: 6000, limit: 4000, subtraction: 3000, typedSubtraction: null },
    ],
  };
  const earlier = {
    ...year,
    year: "2000",
    accounts: [],
    school: [],
    contributed: 0,
    withdrawn: 0,
    rolledIn: 0,
    subtraction: null,
    addedBack: null,
    tuitionPaid: 80,
  };
  const page = await open(
    "window.__location = { parameter: { view: 'taxes', tab: 'education' } };" +
      "window.__answers.getTaxes = { history: [], filed: {}, years: [], totals: [], plan: [], accounts: [], notes: [], law: [], parts: {}, overview: []," +
      " education: " +
      JSON.stringify([year, earlier]) +
      " };",
  );
  await page.waitForSelector("#taxes-body table.education");
  assert.equal(await page.textContent("#taxes-body h2"), "Education in 2001"); // the latest year
  const cards = await page.$$eval("#taxes-body .a2-card", (cs) => cs.map((c) => c.textContent));
  assert.deepEqual(cards, [
    "Put in$7,060and $400 rolled in from another plan", // leak-guard: allow (made up)
    "Taken out$900Withdrawals, every account", // leak-guard: allow (made up)
    "Tuition paid$950Covers what was taken out", // leak-guard: allow (made up)
    "Wisconsin subtracts$5,000and adds back $300", // leak-guard: allow (made up)
  ]);
  const rows = await page.$$eval("#taxes-body table.education tbody tr", (rs) =>
    rs.map((r) => Array.from(r.querySelectorAll("td")).map((td) => td.textContent)),
  );
  assert.deepEqual(rows, [
    ["Plan alex", "Alex", "$7,000", "$400", "$900"], // leak-guard: allow (made up)
    ["Plan sam", "Sam", "$60", "", ""], // leak-guard: allow (made up)
  ]);
  // Schedule CS: a row for each beneficiary of one of Wisconsin's own plans, and none for another state's
  const cs = "#taxes-body table.schedule-cs tbody tr";
  assert.equal(await page.locator(cs).count(), 1);
  const alex = await page.$$eval(cs + " td", (tds) => tds.map((td) => td.textContent));
  assert.deepEqual(alex, [
    "Alex",
    "$2,000yoursChange", // leak-guard: allow (made up)
    "$7,000", // leak-guard: allow (made up): what was put in, not what was rolled in
    "$900", // leak-guard: allow (made up)
    "$300", // leak-guard: allow (made up)
    "$5,000", // leak-guard: allow (made up)
    "$5,000Change", // leak-guard: allow (made up)
    "$3,800", // leak-guard: allow (made up)
  ]);
  assert.match(
    await page.textContent("#taxes-body"),
    /The tax projection subtracts the year's figure and adds back what is added back/,
  );
  assert.match(
    await page.textContent("#taxes-body"),
    /What this supposes: money rolled in from another plan is money already saved/,
  );
  // private school tuition: a row for each child, and tuition that names no child says so and subtracts nothing
  const school = await page.$$eval("#taxes-body table.school-tuition tbody tr", (rs) =>
    rs.map((r) => Array.from(r.querySelectorAll("td")).map((td) => td.textContent)),
  );
  assert.deepEqual(school, [
    ["No child named", "$70", "", "", "$0Needs a child"], // leak-guard: allow (made up)
    ["Alex", "$9,000", "$6,000", "$4,000", "$3,000Change"], // leak-guard: allow (made up)
  ]);
  assert.match(await page.textContent("#taxes-body"), /Tuition in a Line Item that names no child is not subtracted/);
  await page.click('#taxes-body table.school-tuition button[aria-label="Change the tuition 2001\'s return subtracts, Alex"]');
  await page.fill("#taxes-body table.school-tuition input", "2500");
  await page.click("#taxes-body table.school-tuition button:text-is('Keep')");
  assert.deepEqual(await staged(page), ["your figure for the tuition 2001's return subtracts (alex): 2500"]);
  await page.click("#taxes-body table.school-tuition button:text-is('Undo')");
  assert.deepEqual(await staged(page), []);
  // a figure from a return is typed here, and stands ahead of what was worked out from the next run
  await page.click(cs + ' button[aria-label="Change what 2001\'s return subtracts, Alex"]');
  await page.fill(cs + " input", "4200");
  await page.click(cs + " button:text-is('Keep')");
  await page.click(cs + " button[aria-label='Change the carryover into 2001, Alex']");
  await page.fill(cs + " input", "2500");
  await page.click(cs + " button:text-is('Keep')");
  assert.deepEqual(await staged(page), [
    "your figure for what 2001's return subtracts (alex): 4200",
    "your figure for the carryover into 2001 (alex): 2500",
  ]);
  const sent = await page.evaluate(() => Object.values(window.staged).map((s) => s.edit));
  assert.deepEqual(sent, [
    { kind: "estimate", year: "2001", key: "wi_college_savings", person: "alex", value: "4200", was: null },
    // one typed before says what it replaces
    { kind: "estimate", year: "2001", key: "wi_college_carryover", person: "alex", value: "2500", was: { value: "2000" } },
  ]);
  assert.match(await page.textContent(cs + " td >> nth=6"), /^\$4,200waiting to be saved/); // leak-guard: allow (made up)
  await page.selectOption("#taxes-body .tax-head select", "2000");
  const before = await page.textContent("#taxes-body");
  assert.match(before, /Education in 2000.*Tuition paid\$80.*No education account moved this year\./s); // leak-guard: allow (made up)
  assert.equal(await page.locator("#taxes-body table.schedule-cs").count(), 0);
  assert.equal(await page.locator("#taxes-body table.school-tuition").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the budget says what its period sends to each account, by the account each budget is paid from", async () => {
  const bl = (line, account) => ({
    line,
    effective: "2001-01-01",
    line_item: line,
    account,
    priority: "high",
    rule: "fixed",
    amount: "10",
    per: "monthly",
    note: "",
    in_force: "yes",
    in_words: "",
    this_month: "",
    last_12_months: "0",
    scheduled: "",
    spends_from: line,
  });
  const page = await open(
    "window.__location = { parameter: { view: 'budget', period: new Date().toISOString().slice(0, 7) } };" +
      "(function () { var m = new Date().toISOString().slice(0, 7);" +
      "  window.__answers.getBudgetBook = { tracked: [], book: { groups: { food: 'living', kids: 'family', hobby: 'fun' }, recurring: [], days: []," +
      "    targets: [{ month: m, line_item: 'food', priority: 'high', target: 60 }, { month: m, line_item: 'kids', priority: 'high', target: 40 }," +
      "      { month: m, line_item: 'hobby', priority: 'low', target: 10 }]," +
      "    lineTargets: [{ month: m, line: 'food', line_item: 'food', target: 60 }, { month: m, line: 'kids', line_item: 'kids', target: 40 }," +
      "      { month: m, line: 'hobby', line_item: 'hobby', target: 10 }] } };" +
      "  window.__answers.getEditor.budgetLines = " +
      JSON.stringify([bl("food", "checking"), bl("kids", "checking"), bl("hobby", "")]) +
      ";" +
      "})();",
  );
  // a card of its own, under the period's figures and above the table
  await page.waitForSelector("#budget-body section.card.send-to table");
  assert.equal(await page.textContent("#budget-body .send-to h3"), "To send to each account");
  assert.equal(
    await page.evaluate(() => {
      const card = document.querySelector("#budget-body .send-to");
      const table = document.querySelector("#budget-body table.bv");
      return !!(card.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING);
    }),
    true,
  );
  const rows = await page.$$eval("#budget-body .send-to tr", (rs) =>
    rs.map((r) => Array.from(r.querySelectorAll("td")).map((td) => td.textContent)),
  );
  assert.deepEqual(rows, [
    ["Checking", "2 budgets", "$100.00"], // leak-guard: allow (made up)
    ["No account named", "1 budget", "$10.00"], // leak-guard: allow (made up)
    ["All of them", "", "$110.00"], // leak-guard: allow (made up)
  ]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("taxes, DCFSA and LPFSA: a plan year's election, what was paid back and is left, its deposits and what its Line Items spent", async () => {
  const dcfsa = [
    {
      year: "2001",
      elected: 100,
      reimbursed: 60,
      left: 40,
      deadline: "2002-03-31",
      spent: 70,
      lineItems: ["kids"],
      paidBack: [
        { txn: "t9", date: "2001-06-02", payee: "WILLOW ST", lineItem: "kids", amount: 40 },
        { txn: "t8", date: "2001-03-02", payee: "WILLOW ST", lineItem: "kids", amount: 20 },
      ],
      spentOn: [{ txn: "t7", date: "2001-02-01", payee: "ACME GROCER", lineItem: "kids", amount: 70 }],
    },
    {
      year: "2000",
      elected: 50,
      reimbursed: 50,
      left: 0,
      deadline: "",
      spent: 0,
      lineItems: ["kids"],
      paidBack: [{ txn: "t1", date: "2001-01-05", payee: "WILLOW ST", lineItem: "kids", amount: 50 }],
      spentOn: [],
    },
  ];
  const page = await open(
    "window.__location = { parameter: { view: 'taxes', tab: 'dcfsa' } };" +
      "window.__answers.getTaxes = { history: [], filed: {}, years: [], totals: [], plan: [], accounts: [], notes: [], law: [], parts: {}, overview: []," +
      " education: [], fsa: " +
      JSON.stringify({ dcfsa }) +
      " };",
  );
  await page.waitForSelector("#taxes-body table.fsa-lines");
  assert.equal(await page.textContent("#taxes-body h2"), "Dependent care FSA in 2001"); // the latest plan year
  assert.equal(await page.textContent("#taxes-body .fsa-status"), "$40.00 is left to claim, by Mar 31, 2002."); // leak-guard: allow (made up)
  const cards = () =>
    page.$$eval("#taxes-body .a2-card", (cs) => cs.map((c) => Array.from(c.children).map((x) => x.textContent)));
  assert.deepEqual(await cards(), [
    ["Elected", "$100.00", "From the year's pay stubs"], // leak-guard: allow (made up)
    ["Paid back", "$60.00", "2 deposits from the administrator"], // leak-guard: allow (made up)
    ["Left to claim", "$40.00", "Claim by Mar 31, 2002"], // leak-guard: allow (made up)
    ["Spent", "$70.00", "$30.00 of the election has no spending behind it yet"], // leak-guard: allow (made up)
  ]);
  const rows = (cls) =>
    page.$$eval("#taxes-body table." + cls + " tbody tr", (trs) =>
      trs.map((tr) => Array.from(tr.children).map((td) => td.textContent)),
    );
  assert.deepEqual(await rows("paid-back"), [
    ["Jun 2, 2001", "WILLOW ST", "$40.00"], // leak-guard: allow (made up)
    ["Mar 2, 2001", "WILLOW ST", "$20.00"], // leak-guard: allow (made up)
  ]);
  assert.deepEqual(await rows("spent"), [["Feb 1, 2001", "ACME GROCER", "Kids", "$70.00"]]); // leak-guard: allow (made up)
  // the Line Items that carry the account's mark are named, with the way to change them
  assert.match(
    await page.textContent("#taxes-body .fsa-marks"),
    /Line Items marked Paid back from the dependent care FSA: Kids\./,
  );
  // a row opens its Transaction
  await page.click("#taxes-body table.spent button:text-is('ACME GROCER')");
  await page.waitForFunction(() => window.__calls.some((c) => c.name === "getTransaction" && c.args[0] === "t7"));
  assert.deepEqual(page.errors, []);
  await page.close();

  // the other account has a page of its own, and says so when no election was found
  const none = await open(
    "window.__location = { parameter: { view: 'taxes', tab: 'lpfsa' } };" +
      "window.__answers.getTaxes = { history: [], filed: {}, years: [], totals: [], plan: [], accounts: [], notes: [], law: [], parts: {}, overview: []," +
      " education: [], fsa: " +
      JSON.stringify({ dcfsa }) +
      " };",
  );
  await none.waitForSelector("#taxes-body .empty");
  assert.equal(await none.textContent("#taxes-body h2"), "Limited-purpose FSA");
  assert.match(await none.textContent("#taxes-body .empty"), /^No election found\./);
  // the year chosen is kept for the account: an earlier year paid back in full
  await none.click("nav.tabs button:text-is('DCFSA'), .tab-bar button:text-is('DCFSA'), button:text-is('DCFSA')");
  await none.waitForSelector("#taxes-body select[aria-label='Plan year']");
  await none.selectOption("#taxes-body select[aria-label='Plan year']", "2000");
  await none.waitForFunction(() => document.querySelector("#taxes-body h2").textContent === "Dependent care FSA in 2000");
  assert.deepEqual(
    await none.$$eval("#taxes-body .a2-card", (cs) => cs.map((c) => Array.from(c.children).map((x) => x.textContent))),
    [
      ["Elected", "$50.00", "From the year's pay stubs"], // leak-guard: allow (made up)
      ["Paid back", "$50.00", "1 deposit from the administrator"], // leak-guard: allow (made up)
      ["Left to claim", "$0.00", "Paid back in full"], // leak-guard: allow (made up)
      ["Spent", "$0.00", "Less than was paid back: a Line Item that was claimed from may not be marked"], // leak-guard: allow (made up)
    ],
  );
  assert.match(await none.textContent("#taxes-body"), /Nothing is filed to its Line Items in 2000\./);
  assert.equal(await none.textContent("#taxes-body .fsa-status"), "Paid back in full.");
  assert.deepEqual(none.errors, []);
  await none.close();
});
