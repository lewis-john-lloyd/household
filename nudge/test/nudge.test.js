// The weekly email (nudge/code.js) under Node, with Sheets, Drive, mail and the script properties faked.
// code.js is an Apps Script file: its functions are globals, so it runs in a fresh context per test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CODE = fs.readFileSync(path.join(__dirname, "..", "code.js"), "utf8");
const TODAY = "2026-11-07";

const HEAD = ["key", "section", "name", "group", "item", "detail", "show_from", "show_until", "link", "to", "routing",
              "run_id"];
const NUDGES = [
  HEAD,
  ["download_blue_pump_fuel_card", "Books upkeep", "BLUE PUMP FUEL card", "Download into the inbox",
   "BLUE PUMP FUEL card", "has everything through September 30, 2026", "2026-10-30", "",
   "https://views.example/exec?view=status", "", "unassigned", "r2"],
  ["fsa_dcfsa", "Taxes and benefits", "Dependent care FSA", "Claim FSA reimbursements", "Dependent care FSA 2025",
   "50 of 5,000 not reimbursed yet; claims due April 15", "2026-01-01", "2026-04-15", "https://claims.example", "",
   "unassigned", "r2"],  // not yet: it starts in January
  ["tax_federal", "Taxes and benefits", "Federal withholding", "Change before the year's last paychecks",
   "Federal (W-4 Step 4(c)) withholding", "projected owing 90", "2026-11-25", "2026-12-25", "https://payroll.example",
   "", "unassigned", "r2"],  // not yet: 30 days before the last paycheck
  ["review", "Books upkeep", "Review questions", "Answer in Review", "2 questions",
   "covering 5 lines, the oldest from September 1, 2026", "2026-10-01", "",
   "https://views.example/exec?view=edit&tab=review", "", "unassigned", "r2"],
];

function runLog(ingestAt, computeAt, files = []) {
  const rows = [["run_id", "computed_at", "stage", "detail"]];
  if (ingestAt) rows.push(["r1", ingestAt, "ingest", JSON.stringify({ inbox: "inbox1", files })]);
  if (computeAt) rows.push(["r2", computeAt, "compute", "{}"]);
  return rows;
}

/** A fresh script over fake Reports tabs and a fake inbox: folder id -> [files]. */
function script({ tabs = { nudges: NUDGES, run_log: runLog("2026-11-01T10:00:00+00:00", "2026-11-01T10:05:00+00:00") },
                  folders = { inbox1: [] }, props = { REPORTS_ID: "reports1" }, failSheets = "", failDrive = "" } = {}) {
  const sent = [];
  const logs = [];
  const triggers = [];
  const context = {
    console: { log: (line) => logs.push(line) },
    JSON, Math, Date, Number, String, Object, Array, Error, RegExp,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null) }) },
    Sheets: { Spreadsheets: { Values: { batchGet: (id, { ranges }) => {
      if (failSheets) throw new Error(failSheets);
      assert.equal(id, props.REPORTS_ID);
      return { valueRanges: ranges.map((r) => ({ values: tabs[r] || [] })) };
    } } } },
    Drive: { Files: { list: ({ q, pageToken }) => {
      if (failDrive) throw new Error(failDrive);
      const parent = /'([^']+)' in parents/.exec(q)[1];
      const all = folders[parent] || [];
      const start = pageToken ? Number(pageToken) : 0;  // two files a page, so paging is exercised
      return { files: all.slice(start, start + 2), nextPageToken: start + 2 < all.length ? String(start + 2) : undefined };
    } } },
    MailApp: { sendEmail: (m) => sent.push(m) },
    Session: { getEffectiveUser: () => ({ getEmail: () => "alex@example.com" }), getScriptTimeZone: () => "UTC" },
    Utilities: { formatDate: () => TODAY },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      WeekDay: { SATURDAY: "SATURDAY" },
      newTrigger: (fn) => {
        const t = { fn, getHandlerFunction: () => fn };
        const chain = { timeBased: () => chain, onWeekDay: (d) => { t.day = d; return chain; },
                        atHour: (h) => { t.hour = h; return chain; }, create: () => { triggers.push(t); return t; } };
        return chain;
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(CODE, context);
  return { context, sent, logs, triggers };
}

const file = (name, createdTime, mimeType = "text/csv") => ({ id: name, name, mimeType, createdTime });

test("the email holds only the things whose dates take in today, by section and what to do", () => {
  const s = script();
  s.context.weekly();
  assert.equal(s.sent.length, 1);
  const m = s.sent[0];
  assert.equal(m.to, "alex@example.com");  // no one is set to get these yet: they come to the owner, marked
  assert.equal(m.subject, "Household: 2 things to do this weekend");
  // a group's things all open one place, so the link is said once, at the group's head
  assert.equal(m.body.split("\n\n").slice(0, 2).join("\n\n"), "BOOKS UPKEEP\n\n" +
    "Download into the inbox (https://views.example/exec?view=status)\n" +
    "- BLUE PUMP FUEL card: has everything through September 30, 2026 (no one is set to get this)");
  assert.match(m.body, /Answer in Review \(https:\/\/views.example\/exec\?view=edit&tab=review\)\n- 2 questions: covering 5 lines/);
  assert.doesNotMatch(m.body, /FSA|W-4/);
  assert.match(m.body, /No one is set to get 2 of these, so they come to you: choose who gets each on Status, Alerts/);
  assert.match(m.htmlBody, /Answer in Review <a [^>]*href="https:\/\/views.example\/exec\?view=edit&amp;tab=review">Open<\/a><\/h3>/);
  assert.equal(m.htmlBody.split(">Open</a>").length - 1, 2);  // one for each group, none on the lines
});

test("things in one group that open different places each keep their own link", () => {
  const row = (item, link) => ["home_tests", "Home", "Home tests", "Test again", item, "due again", "2026-10-01", "", link, "",
                               "unassigned", "r2"];
  const s = script({ tabs: { nudges: [HEAD, row("Radon", "https://views.example/a"), row("Well water", "https://views.example/b")],
                             run_log: runLog("2026-11-01T10:00:00+00:00", "2026-11-01T10:05:00+00:00") } });
  s.context.weekly();
  assert.match(s.sent[0].body, /Test again\n- Radon: due again \(no one is set to get this\) \(https:\/\/views.example\/a\)\n- Well water: .*\/b\)/);
});

test("downloads sit under their institution, each institution's accounts together", () => {
  const head = HEAD.slice(0, 4).concat(["under", "under_note"], HEAD.slice(4));
  const any = "File: OFX or QFX, under any name";
  const due = (source, under, note = "") => ["download_" + source, "Books upkeep", source, "Download into the inbox", under,
                                             note, source, "has everything through September 30, 2026", "2026-10-30", "", "",
                                             "", "unassigned", "r2"];
  const nudges = [head, due("checking", "Acme Bank", any), due("card", "Willow St Bank"), due("savings", "Acme Bank", any),
                  due("paypal", "Order & payment histories"),
                  ["review", "Books upkeep", "Review questions", "Answer in Review", "", "", "2 questions", "covering 5 lines",
                   "2026-10-01", "", "", "", "unassigned", "r2"]];
  const s = script({ tabs: { nudges, run_log: runLog("2026-11-01T10:00:00+00:00", "2026-11-01T10:05:00+00:00") } });
  s.context.weekly();
  const lines = s.sent[0].body.split("\n");
  assert.deepEqual(lines.slice(lines.indexOf("Download into the inbox"), lines.indexOf("Answer in Review") + 2), [
    "Download into the inbox",
    "Acme Bank: File: OFX or QFX, under any name",  // what every account of it takes, said once
    "- checking: has everything through September 30, 2026 (no one is set to get this)",
    "- savings: has everything through September 30, 2026 (no one is set to get this)",
    "Willow St Bank:",
    "- card: has everything through September 30, 2026 (no one is set to get this)",
    "Order & payment histories:",
    "- paypal: has everything through September 30, 2026 (no one is set to get this)",
    "",
    "Answer in Review",  // a thing to do with no such names has none
    "- 2 questions: covering 5 lines (no one is set to get this)",
  ]);
  const html = s.sent[0].htmlBody;
  assert.match(html, /<\/h3><p [^>]*><b>Acme Bank<\/b><br>File: OFX or QFX, under any name<\/p><ul [^>]*><li><b>checking<\/b>.*<li><b>savings<\/b>.*?<\/li><\/ul><p [^>]*><b>Willow St Bank<\/b><\/p>/);
  assert.match(html, /<p [^>]*><b>Order &amp; payment histories<\/b><\/p>/);
  assert.equal(html.split("<ul").length, html.split("</ul>").length);  // every list is closed
});

test("each person gets one email with only their alerts, and an alert set to no one goes to no one", () => {
  const row = (r, to, routing) => r.slice(0, 9).concat([to, routing, "r2"]);
  const nudges = [HEAD, row(NUDGES[1], "", "off"), row(NUDGES[4], "alex@example.com, sam@example.com", "sent"),
                  ["inbox", "Books upkeep", "Files waiting in the inbox", "", "Files waiting in the inbox",
                   "checked live", "", "", "", "sam@example.com", "sent", "r2"]];
  const folders = { inbox1: [file("old_export.csv", "2026-09-15T08:00:00Z")] };
  const s = script({ tabs: { nudges, run_log: runLog("2026-11-01T10:00:00Z", "2026-11-01T10:05:00Z") }, folders });
  s.context.weekly();
  assert.deepEqual(s.sent.map((m) => [m.to, m.subject]), [
    ["alex@example.com", "Household: 1 thing to do this weekend"],
    ["sam@example.com", "Household: 2 things to do this weekend"],
  ]);
  assert.doesNotMatch(s.sent[0].body, /BLUE PUMP|inbox|no one is set/);  // the download is set to no one
  assert.match(s.sent[1].body, /Run ingest, then compute\n- 1 file in the inbox/);  // the inbox alert's route
  assert.match(s.logs[0], /^sent 2 emails: /);
});

test("nothing to do sends nothing", () => {
  const s = script({ tabs: { nudges: [NUDGES[0]], run_log: runLog("2026-11-01T10:00:00Z", "2026-11-01T10:05:00Z") } });
  s.context.weekly();
  assert.equal(s.sent.length, 0);
  assert.deepEqual(s.logs, ["nothing needs doing: no email this week"]);
});

test("files a month in the inbox ask for ingest, and ones ingest refused say why", () => {
  const folders = {
    inbox1: [file("statement_new.csv", "2026-11-02T08:00:00Z"), file("old_export.csv", "2026-09-15T08:00:00Z"),
             file("web_edits", "2026-01-01T00:00:00Z", "application/vnd.google-apps.folder"),
             file("mystery.bin", "2026-08-01T00:00:00Z")],
    web_edits: [file("changes_2026-09-20T120000.000Z_a1.json", "2026-09-20T12:00:00Z")],
  };
  const tabs = { nudges: [NUDGES[0]], run_log: runLog("2026-11-01T10:00:00Z", "2026-11-01T10:05:00Z",
    [{ file: "mystery.bin", status: "unrecognized", reason: "no reader knows this file" }]) };
  const s = script({ tabs, folders });
  s.context.weekly();
  const body = s.sent[0].body;
  assert.match(body, /^BOOKS UPKEEP\n\nFix or remove in the inbox\n- mystery.bin: ingest can't read it: no reader knows this file/);
  assert.match(body, /Run ingest, then compute\n- 2 files in the inbox: the oldest, old_export.csv, since September 15, 2026/);
  assert.doesNotMatch(body, /statement_new/);  // a week old is not stale
});

const own = (name, mark, createdTime, said) => Object.assign(file(name, createdTime, "application/json"),
  { properties: { household: mark }, description: said === undefined ? "" : JSON.stringify(said) });
const EMAILED = [
  ["emailed_paypal", "Books upkeep", "PayPal", "Categorize lines no emailed receipt came for", "PayPal",
   "no line has waited long for its emails", "", "", "", "", "unassigned", "r2"],
  ["emailed_venmo", "Books upkeep", "Venmo", "Categorize lines no emailed receipt came for", "Venmo",
   "no line has waited long for its emails", "", "", "", "", "unassigned", "r2"],
];

test("a script's own file is never a file waiting in the inbox", () => {
  const folders = {
    inbox1: [file("receipts", "2026-01-01T00:00:00Z", "application/vnd.google-apps.folder")],
    receipts: [own("searches.json", "receipt_searches", "2026-01-01T00:00:00Z"),
               own("status.json", "exporter_status", "2026-01-01T00:00:00Z", { version: 1, ran_at: "2026-11-07T07:00:00.000Z" })],
  };
  const s = script({ tabs: { nudges: [NUDGES[0]], run_log: runLog("2026-11-01T10:00:00Z", "2026-11-01T10:05:00Z") }, folders });
  s.context.weekly();
  assert.equal(s.sent.length, 0);
});

test("an exporter that ran lately is said at the foot of an email that goes anyway, with what needs no download", () => {
  const folders = {
    inbox1: [file("receipts", "2026-01-01T00:00:00Z", "application/vnd.google-apps.folder")],
    receipts: [own("searches.json", "receipt_searches", "2026-01-01T00:00:00Z"),
               own("status.json", "exporter_status", "2026-01-01T00:00:00Z",
                   { version: 1, ran_at: "2026-11-06T07:00:00.000Z", receipts: 1, receipts_7d: 4, unreadable: 0 })],
  };
  const s = script({ tabs: { nudges: NUDGES.concat(EMAILED), run_log: runLog("2026-11-01T10:00:00Z", "2026-11-01T10:05:00Z") },
                     folders });
  s.context.weekly();
  assert.equal(s.sent.length, 1);
  assert.doesNotMatch(s.sent[0].body, /Check the receipt exporter/);
  const note = "Receipts by email: the exporter last ran on November 6, 2026 and brought 4 receipts in the week before. " +
               "PayPal and Venmo need no download.";
  const foot = s.sent[0].body.split("\n").slice(-3);  // the note, a blank line, then the closing line
  assert.deepEqual(foot.slice(0, 2), [note, ""]);
  // the books speak from their last compute: said when that was another day
  assert.match(
    foot[2],
    /As of November 7, 2026, from the books as last computed on November 1, 2026\. Sent on Saturdays only when something of yours needs doing\.$/,
  );
  assert.ok(s.sent[0].htmlBody.indexOf(note) > 0);
});

test("an exporter that has not finished a run for days is in the email, and one that never said is too", () => {
  const folders = (said) => ({
    inbox1: [file("receipts", "2026-01-01T00:00:00Z", "application/vnd.google-apps.folder")],
    receipts: [own("searches.json", "receipt_searches", "2026-01-01T00:00:00Z")].concat(
      said ? [own("status.json", "exporter_status", "2026-01-01T00:00:00Z", said)] : []),
  });
  const tabs = { nudges: [NUDGES[0]].concat(EMAILED), run_log: runLog("2026-11-01T10:00:00Z", "2026-11-01T10:05:00Z") };
  const late = script({ tabs, folders: folders({ version: 1, ran_at: "2026-11-01T07:00:00.000Z", receipts: 0, receipts_7d: 2 }) });
  late.context.weekly();
  assert.match(late.sent[0].body, /^SYSTEM\n\nCheck the receipt exporter\n- Receipt exporter: it last finished a run on November 1, 2026, 6 days ago, and it runs every day/);
  const never = script({ tabs, folders: folders(null) });
  never.context.weekly();
  assert.match(late.sent[0].body, /\nReceipts by email: the exporter has not run since November 1, 2026\. PayPal and Venmo need no download once it runs\.\n/);
  assert.match(never.sent[0].body, /- Receipt exporter: it has never said it finished a run/);
  assert.match(never.sent[0].body, /Receipts by email: PayPal and Venmo need no download\./);
  // three days is not late: the trigger's hour moves, and a day can be missed
  const fine = script({ tabs, folders: folders({ version: 1, ran_at: "2026-11-04T07:00:00.000Z" }) });
  fine.context.weekly();
  assert.equal(fine.sent.length, 0);
  // and with no exporter in the inbox at all, nothing is said of one
  const none = script({ tabs: { nudges: [NUDGES[0]], run_log: tabs.run_log }, folders: { inbox1: [] } });
  none.context.weekly();
  assert.equal(none.sent.length, 0);
});

test("an ingest a month old that compute never followed asks for compute", () => {
  const tabs = { nudges: [NUDGES[0]], run_log: runLog("2026-10-01T10:00:00Z", "2026-09-01T10:00:00Z") };
  const s = script({ tabs });
  s.context.weekly();
  assert.match(s.sent[0].body, /Run compute\n- Reports are behind the ledger: the last ingest, on October 1, 2026, was never/);
  const recent = script({ tabs: { nudges: [NUDGES[0]], run_log: runLog("2026-10-20T10:00:00Z", "2026-09-01T10:00:00Z") } });
  recent.context.weekly();
  assert.equal(recent.sent.length, 0);  // three weeks behind is not yet a month
});

test("Reports it can't read, or an inbox it can't list, is in the email, never a silent week", () => {
  const s = script({ failSheets: "The caller does not have permission" });
  s.context.weekly();
  assert.match(s.sent[0].body, /^SYSTEM\n\nCheck the weekly email\n- Reports couldn't be read: Error: The caller does not have permission/);
  assert.doesNotMatch(s.sent[0].body, /no one is set/);  // the script's own trouble is the owner's
  const d = script({ failDrive: "File not found: inbox1" });
  d.context.weekly();
  assert.match(d.sent[0].body, /The inbox couldn't be listed: Error: File not found/);
  assert.match(d.sent[0].body, /BLUE PUMP FUEL card/);  // the rest of the email still goes
});

test("a service the manifest doesn't turn on is named, not blamed on REPORTS_ID", () => {
  const s = script();
  delete s.context.Sheets;  // the default manifest clasp create-script writes enables no advanced services
  s.context.weekly();
  assert.match(s.sent[0].body, /Reports couldn't be read: ReferenceError: Sheets is not defined\. The Sheets service isn't turned on: push the repo's appsscript\.json/);
  assert.doesNotMatch(s.sent[0].body, /REPORTS_ID/);
});

test("preview logs the email without sending it, and installTrigger keeps one Saturday trigger", () => {
  const s = script();
  s.context.preview();
  assert.equal(s.sent.length, 0);
  assert.match(s.logs[0], /^To: alex@example.com\nHousehold: 2 things to do this weekend\n\nBOOKS UPKEEP\n\nDownload into the inbox/);
  s.context.installTrigger();
  s.context.installTrigger();
  assert.deepEqual(s.triggers.map((t) => [t.fn, t.day, t.hour]), [["weekly", "SATURDAY", 7]]);
});

test("text in the email is escaped in its HTML", () => {
  const tabs = { nudges: [NUDGES[0], ["settings", "System", "Settings that can't be used", "Fix a setting",
                                      "payroll_url", "'<b>x</b>' is not an https link", "2026-11-01", "", "", "",
                                      "unassigned", "r2"]], run_log: runLog("", "") };
  const s = script({ tabs });
  s.context.weekly();
  assert.match(s.sent[0].htmlBody, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(s.sent[0].htmlBody, /<b>x<\/b>/);
});

test("the closing line says which day's books it speaks from, when that is not today", () => {
  const s = script();
  const item = { section: "Books upkeep", group: "Answer in Review", item: "1 question", detail: "covering 1 line",
                 link: "", routing: "owner", to: "" };
  const closing = (computed) => s.context.deliveries([item], "owner@example.com", "2026-11-07", "", computed)[0].text
    .split("\n").pop();
  assert.equal(closing("2026-11-04"),
               "As of November 7, 2026, from the books as last computed on November 4, 2026. " +
               "Sent on Saturdays only when something of yours needs doing.");
  assert.equal(closing("2026-11-07"), "As of November 7, 2026. Sent on Saturdays only when something of yours needs doing.");
  assert.equal(closing(""), "As of November 7, 2026. Sent on Saturdays only when something of yours needs doing.");
});
