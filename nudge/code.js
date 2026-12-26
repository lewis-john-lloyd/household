/**
 * The weekly emails: every Saturday morning, each person set to get alerts is emailed the ones of theirs that
 * need doing in the household books, or nothing when none do.
 *
 * Compute works out the list and publishes it to Reports as the nudges table (src/household/nudges.py):
 * each thing to do, under the action it calls for, with the dates between which it belongs in the email.
 * This script reads that table, keeps the rows whose dates take in today, and adds what only it can see
 * live: files that have sat in the inbox a month, files the last ingest refused, an ingest a month old
 * that compute never followed, and a receipt exporter that has not finished a run for a few days (it says
 * when it last did on a file of its own in the inbox). A thing goes in the email only when there is
 * something to do about it; an email that goes anyway closes by saying when the exporter last ran and which
 * histories need no download because their receipts come by email.
 *
 * Who gets what: each alert's line item (its key) names its people in the household settings, which compute
 * resolves into each row's addresses (`to`) and `routing`: sent, off (no one is emailed), or unassigned. An
 * unassigned alert, and the script's own trouble, go to you (the account the script runs as), the unassigned
 * ones marked so that Status, Alerts in the views can say who should get them.
 *
 * It reads; it never writes. Its permissions: Reports read-only (spreadsheets.readonly), the names and dates
 * of Drive files (drive.metadata.readonly, to see what waits in the inbox and the exporter's word on its own
 * file, never a file's contents), sending mail
 * as you (script.send_mail, to the addresses the household settings name and to you), and its own trigger
 * (script.scriptapp).
 *
 * Script property, set once by hand in Project Settings: REPORTS_ID, the Reports spreadsheet's id (the
 * views use the same one). Everything else comes from Reports: the inbox's folder from the last ingest, and
 * the links from the household settings (views_url, payroll_url, benefits_url, fsa_claims_url).
 *
 * Run preview once by hand (it asks for permission, then logs the email it would send), then installTrigger
 * once to send it every Saturday at 7 in the morning, in the project's time zone.
 */

const STALE_DAYS = 30;  // as nudges.py: a thing is worth an email once it has been stale this long
const DAY_MS = 24 * 60 * 60 * 1000;
const OWN_PROPERTY = "household";  // a file one of the scripts keeps for itself carries it; ingest passes over these
const EXPORTER_STATUS = "exporter_status";  // the receipt exporter's status file (exporter/code.js)
const EXPORTER_SEARCHES = "receipt_searches";  // and its searches file: there is an exporter when this exists
const EXPORTER_LATE = 3;  // as inbox.py: days without a finished run before the exporter is worth a word
const EMAILED_KEY = /^emailed_(.+)$/;  // a history whose receipts come by email has a line item under this key
const FOLDER_MIME = "application/vnd.google-apps.folder";
const SECTION_ORDER = ["Taxes and benefits", "Books upkeep", "Spending", "Home", "System"];  // as nudges.py
const GROUP_ORDER = [  // the actions in a section in order; nudges.py names the ones that come from Reports
  "Fix a setting",
  "Claim FSA reimbursements",
  "Change before the year's last paychecks",
  "Attach medical papers",
  "Fix or remove in the inbox",
  "Run ingest, then compute",
  "Run compute",
  "Download into the inbox",
  "Categorize lines no emailed receipt came for",
  "Check emailed receipts",
  "Answer in Review",
  "Check the receipt exporter",
  "Check the weekly email",
];

/** A tab's values (header first) as rows of text by column name; blank rows skipped. */
function records(values) {
  if (!values || !values.length) return [];
  const header = values[0].map((h) => String(h).trim());
  const out = [];
  for (const v of values.slice(1)) {
    const row = {};
    header.forEach((h, i) => { if (h) row[h] = String(v[i] === undefined || v[i] === null ? "" : v[i]).trim(); });
    if (Object.values(row).some((x) => x !== "")) out.push(row);
  }
  return out;
}

/** "2026-11-07" from a date or an ISO time. */
function day(text) {
  return String(text || "").slice(0, 10);
}

/** The day STALE_DAYS before today. */
function staleBefore(today) {
  return new Date(Date.parse(today + "T00:00:00Z") - STALE_DAYS * DAY_MS).toISOString().slice(0, 10);
}

function longDate(text) {
  const d = new Date(day(text) + "T00:00:00Z");
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
                  "November", "December"];
  return months[d.getUTCMonth()] + " " + d.getUTCDate() + ", " + d.getUTCFullYear();
}

/** The nudges compute published whose dates take in today, each with who gets it. */
function reportItems(nudges, today) {
  return nudges.filter((n) => n.show_from && n.show_from <= today && (!n.show_until || n.show_until >= today))
    .map((n) => ({ key: n.key || "", section: n.section || "", group: n.group, under: n.under || "",
                   underNote: n.under_note || "", item: n.item,
                   detail: n.detail, link: n.link || "", to: n.to || "", routing: n.routing || "unassigned" }));
}

/** Who gets an alert the script finds live (inbox, compute): its line item's row in the nudges. */
function routed(item, nudges) {
  const row = nudges.find((n) => n.key === item.key);
  return Object.assign(item, { to: row ? row.to || "" : "", routing: row ? row.routing || "unassigned" : "unassigned" });
}

/**
 * Each person's email: [{to, subject, text, html}], one per address with something to do. An alert set to no
 * one is left out; an unassigned one goes to the owner, marked; the script's own trouble goes to the owner.
 */
function deliveries(items, owner, today, note, computed) {
  const by = {};
  const give = (address, item) => (by[address] = by[address] || []).push(item);
  for (const item of items) {
    if (item.routing === "off") continue;
    const to = item.routing === "sent" ? item.to.split(",").map((a) => a.trim()).filter(Boolean) : [];
    if (to.length) to.forEach((a) => give(a, item));
    else give(owner, Object.assign({}, item, { unassigned: item.routing !== "owner" }));
  }
  return Object.keys(by).sort().map((address) =>
    Object.assign({ to: address }, compose(by[address], today, note, computed)));
}

/** The latest run_log row for a stage, or null. */
function lastRun(runLog, stage) {
  const runs = runLog.filter((r) => r.stage === stage).sort((a, b) => a.computed_at.localeCompare(b.computed_at));
  return runs.length ? runs[runs.length - 1] : null;
}

/** A run_log row's detail, or {} when it isn't JSON. */
function detailOf(run) {
  try {
    return run ? JSON.parse(run.detail) : {};
  } catch (e) {
    return {};
  }
}

/** Ingest a month old that compute never followed: Reports are behind the ledger. */
function behindItems(runLog, today) {
  const ingest = lastRun(runLog, "ingest");
  const compute = lastRun(runLog, "compute");
  if (!ingest || (compute && compute.computed_at >= ingest.computed_at) || day(ingest.computed_at) > staleBefore(today)) {
    return [];
  }
  return [{ key: "compute", section: "Books upkeep", group: "Run compute", item: "Reports are behind the ledger",
            detail: "the last ingest, on " + longDate(ingest.computed_at) + ", was never followed by compute", link: "" }];
}

/**
 * What has waited in the inbox a month: files the last ingest refused, each with its reason, and the rest
 * as one line asking for ingest. files: [{name, createdTime}] from the inbox and the folders in it.
 */
function ownFile(f) {
  return !!(f.properties && f.properties[OWN_PROPERTY]);
}

/**
 * What the receipt exporter last said of itself on its status file: {ran_at, receipts, receipts_7d}, with
 * installed true when its searches file is there. null when there is no exporter in the inbox at all.
 */
function exporterStatus(files) {
  const mark = (f) => (f.properties || {})[OWN_PROPERTY];
  const installed = files.some((f) => mark(f) === EXPORTER_SEARCHES);
  let latest = null;
  for (const f of files.filter((g) => mark(g) === EXPORTER_STATUS)) {
    let said = null;
    try {
      said = JSON.parse(f.description || "");
    } catch (e) {
      said = null;
    }
    if (said && day(said.ran_at) && (!latest || String(said.ran_at) > latest.ran_at)) {
      latest = { ran_at: String(said.ran_at), receipts: Number(said.receipts) || 0, receipts_7d: Number(said.receipts_7d) || 0 };
    }
  }
  if (!latest && !installed) return null;
  return Object.assign({ installed: true, ran_at: "" }, latest || {});
}

/** Days since the exporter last finished a run; null when it never said. */
function exporterAge(status, today) {
  return status && status.ran_at ? Math.round((Date.parse(today) - Date.parse(day(status.ran_at))) / DAY_MS) : null;
}

/** The exporter runs every day: a few days with no finished run, or none ever said, is worth a word. */
function exporterItems(status, today) {
  if (!status) return [];
  const item = (detail) => [{ key: "exporter", section: "System", group: "Check the receipt exporter",
                              item: "Receipt exporter", detail, link: "" }];
  if (!status.ran_at) {
    return item("it has never said it finished a run: push its current code, or run exportReceipts once in its project");
  }
  const days = exporterAge(status, today);
  if (days <= EXPORTER_LATE) return [];
  return item("it last finished a run on " + longDate(status.ran_at) + ", " + days + " days ago, and it runs every day: " +
              "look at its executions in Apps Script. Emailed receipts wait until it runs again");
}

/**
 * The email's closing word on receipts that come by email: when the exporter last ran, and which histories
 * need no download because of it. "" when there is nothing to say (no exporter, and no such history).
 */
function receiptsNote(status, nudges, today) {
  const names = [];
  for (const n of nudges) {
    const m = EMAILED_KEY.exec(n.key || "");
    const name = m ? n.name || n.item || m[1] : "";  // as compute names the company
    if (name && names.indexOf(name) < 0) names.push(name);
  }
  const listed = names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names.join("");
  const age = exporterAge(status, today);
  const late = age !== null && age > EXPORTER_LATE;  // said above, under System: here only the date
  const ran = age === null ? ""
    : late ? "the exporter has not run since " + longDate(status.ran_at)
    : "the exporter last ran on " + longDate(status.ran_at) +
      " and brought " + status.receipts_7d + (status.receipts_7d === 1 ? " receipt" : " receipts") + " in the week before";
  const none = listed ? listed + (names.length === 1 ? " needs" : " need") + " no download" + (late ? " once it runs" : "") : "";
  if (!ran && !none) return "";
  return "Receipts by email: " + [ran, none].filter(Boolean).join(". ") + ".";
}

function inboxItems(files, runLog, today) {
  files = files.filter((f) => !ownFile(f));  // a script's own file is not a download waiting to be read
  const refused = {};
  for (const f of detailOf(lastRun(runLog, "ingest")).files || []) {
    if (f.file && f.status && ["ingested", "already_present"].indexOf(f.status) < 0) refused[f.file] = f.reason || f.status;
  }
  const old = files.filter((f) => day(f.createdTime) && day(f.createdTime) <= staleBefore(today))
    .sort((a, b) => a.createdTime.localeCompare(b.createdTime));
  const out = old.filter((f) => refused[f.name]).map((f) => ({
    key: "inbox", section: "Books upkeep", group: "Fix or remove in the inbox", item: f.name, detail: "ingest can't read it: " + refused[f.name], link: "" }));
  const waiting = old.filter((f) => !refused[f.name]);
  if (waiting.length) {
    out.push({ key: "inbox", section: "Books upkeep", group: "Run ingest, then compute", item: waiting.length + (waiting.length === 1 ? " file" : " files") +
               " in the inbox", detail: "the oldest, " + waiting[0].name + ", since " + longDate(waiting[0].createdTime),
               link: "" });
  }
  return out;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The email for these items, by section and then by what to do: {subject, text, html}, or null when there
 * are none. Within one thing to do, items that name what they come under (a download's institution) sit
 * together under that name, in the order the names first come. An item marked unassigned says no one is set
 * to get it.
 */
function compose(items, today, note, computed) {
  if (!items.length) return null;
  const rank = (list, name) => (list.indexOf(name) < 0 ? list.length : list.indexOf(name));
  const groupOf = (i) => i.section + "\n" + i.group;
  const underOf = (i) => groupOf(i) + "\n" + (i.under || "");
  const first = {};
  items.forEach((i, n) => {
    for (const k of [groupOf(i), underOf(i)]) if (!(k in first)) first[k] = n;
  });
  const sorted = items.slice().sort((a, b) => rank(SECTION_ORDER, a.section) - rank(SECTION_ORDER, b.section) ||
                                              rank(GROUP_ORDER, a.group) - rank(GROUP_ORDER, b.group) ||
                                              first[groupOf(a)] - first[groupOf(b)] ||
                                              first[underOf(a)] - first[underOf(b)]);
  const n = items.length;
  const subject = "Household: " + n + (n === 1 ? " thing" : " things") + " to do this weekend";
  const text = [];
  const html = ['<div style="font-family:Roboto,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1d1b20">'];
  const LIST = '<ul style="margin:0;padding-left:20px">';
  let section = null;
  let group = null;
  let under = "";
  let listed = false;  // a list is open
  // a group whose things all open the same place says so once, at its head, not on every line
  const links = {};
  for (const i of sorted) (links[groupOf(i)] = links[groupOf(i)] || []).push(i.link || "");
  const shared = (i) => (links[groupOf(i)].every((l) => l === links[groupOf(i)][0]) ? links[groupOf(i)][0] : "");
  const endList = () => {
    if (listed) html.push("</ul>");
    listed = false;
  };
  for (const i of sorted) {
    if (i.section !== section) {
      endList();
      if (section !== null) text.push("");  // a blank line between sections, as between groups
      section = i.section;
      group = null;
      if (section) {
        text.push(section.toUpperCase(), "");
        html.push('<h2 style="font-size:18px;margin:24px 0 4px">' + escapeHtml(section) + "</h2>");
      }
    }
    if (i.group !== group) {
      endList();
      if (group !== null) text.push("");
      group = i.group;
      under = "";
      const open = shared(i);
      text.push(group + (open ? " (" + open + ")" : ""));
      html.push('<h3 style="font-size:16px;margin:12px 0 6px">' + escapeHtml(group) +
                (open ? ' <a style="font-size:14px;font-weight:normal;margin-left:6px" href="' + escapeHtml(open) + '">Open</a>' : "") +
                "</h3>");
    }
    if ((i.under || "") !== under) {
      endList();
      under = i.under || "";
      if (under) {
        // what is true of every line under the heading (the file an institution's accounts all take), once
        const note = i.underNote || "";
        text.push(under + ":" + (note ? " " + note : ""));
        html.push('<p style="margin:10px 0 2px;color:#49454f"><b>' + escapeHtml(under) + "</b>" +
                  (note ? "<br>" + escapeHtml(note) : "") + "</p>");
      }
    }
    if (!listed) html.push(LIST);
    listed = true;
    const mark = i.unassigned ? " (no one is set to get this)" : "";
    const own = shared(i) ? "" : i.link;  // its own link only when the group's things open different places
    text.push("- " + i.item + ": " + i.detail + mark + (own ? " (" + own + ")" : ""));
    html.push("<li><b>" + escapeHtml(i.item) + "</b>: " + escapeHtml(i.detail) + escapeHtml(mark) +
              (own ? ' <a href="' + escapeHtml(own) + '">Open</a>' : "") + "</li>");
  }
  text.push("");
  endList();
  const unassigned = items.filter((i) => i.unassigned).length;
  const footer = (unassigned ? "No one is set to get " + (unassigned === 1 ? "one of these" : unassigned + " of these") +
                  ", so they come to you: choose who gets each on Status, Alerts in the views. " : "") +
                 "As of " + longDate(today) +
                 // what the books say is as old as their last compute: said when that was another day
                 (computed && computed !== today ? ", from the books as last computed on " + longDate(computed) : "") +
                 ". Sent on Saturdays only when something of yours needs doing.";
  if (note) {
    text.push(note, "");
    html.push('<p style="color:#49454f;font-size:12px;margin:24px 0 0">' + escapeHtml(note) + "</p>");
  }
  text.push(footer);
  html.push('<p style="color:#49454f;font-size:12px;margin-top:' + (note ? "4px" : "24px") + '">' + escapeHtml(footer) +
            "</p></div>");
  return { subject, text: text.join("\n"), html: html.join("") };
}

// --- Apps Script services -----------------------------------------------------------------------------

function reportsId_() {
  const id = PropertiesService.getScriptProperties().getProperty("REPORTS_ID");
  if (!id) throw new Error("Set the script property REPORTS_ID to the Reports spreadsheet's id.");
  return id;
}

/** Reports tabs by name, through the Sheets API (read-only scope). */
function readTabs_(names) {
  const got = Sheets.Spreadsheets.Values.batchGet(reportsId_(), { ranges: names });
  const out = {};
  names.forEach((name, i) => { out[name] = records((got.valueRanges[i] || {}).values || []); });
  return out;
}

/** Every file in a folder and in the folders directly in it: name and when it arrived. */
function listInbox_(folderId) {
  const list = (parent) => {
    const files = [];
    let token = null;
    do {
      const page = Drive.Files.list({ q: "'" + parent + "' in parents and trashed = false", pageSize: 200,
                                      fields: "nextPageToken, files(id, name, mimeType, createdTime, description, properties)",
                                      pageToken: token });
      for (const f of page.files || []) files.push(f);
      token = page.nextPageToken;
    } while (token);
    return files;
  };
  const out = [];
  for (const f of list(folderId)) {
    if (f.mimeType === FOLDER_MIME) list(f.id).filter((g) => g.mimeType !== FOLDER_MIME).forEach((g) => out.push(g));
    else out.push(f);
  }
  return out;
}

/** What to check, given why a call failed: a service missing from the manifest, or else the settings. */
function hint_(e, otherwise) {
  const missing = /ReferenceError: (Sheets|Drive) is not defined/.exec(String(e));
  return missing ? "The " + missing[1] + " service isn't turned on: push the repo's appsscript.json (clasp push)."
                 : otherwise;
}

/** The script's own trouble: always to the owner. */
function trouble(item, detail) {
  return { key: "email", section: "System", group: "Check the weekly email", item, detail, link: "", to: "",
           routing: "owner" };
}

/** This week's emails, one per person with something to do: [{to, subject, text, html}]. */
function weeklyEmails_(today, owner) {
  const items = [];
  let tabs;
  try {
    tabs = readTabs_(["nudges", "run_log"]);
  } catch (e) {
    return deliveries([trouble("Reports couldn't be read",
                               String(e) + ". " + hint_(e, "Check REPORTS_ID in the script's settings."))], owner, today);
  }
  reportItems(tabs.nudges, today).forEach((i) => items.push(i));
  behindItems(tabs.run_log, today).forEach((i) => items.push(routed(i, tabs.nudges)));
  const inbox = detailOf(lastRun(tabs.run_log, "ingest")).inbox;
  let exporter = null;
  if (inbox) {
    try {
      const files = listInbox_(inbox);
      inboxItems(files, tabs.run_log, today).forEach((i) => items.push(routed(i, tabs.nudges)));
      exporter = exporterStatus(files);
      exporterItems(exporter, today).forEach((i) => items.push(routed(i, tabs.nudges)));
    } catch (e) {
      items.push(trouble("The inbox couldn't be listed", String(e) + hint_(e, "").replace(/^(?=.)/, ". ")));
    }
  }
  const compute = lastRun(tabs.run_log, "compute");
  return deliveries(items, owner, today, receiptsNote(exporter, tabs.nudges, today),
                    compute ? day(compute.computed_at) : "");
}

function today_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
}

/** The trigger's function: email each person their alerts that need doing, if any do. */
function weekly() {
  const emails = weeklyEmails_(today_(), Session.getEffectiveUser().getEmail());
  if (!emails.length) {
    console.log("nothing needs doing: no email this week");
    return;
  }
  for (const email of emails) {
    MailApp.sendEmail({ to: email.to, subject: email.subject, body: email.text, htmlBody: email.html });
  }
  console.log("sent " + emails.length + (emails.length === 1 ? " email: " : " emails: ") +
              emails.map((e) => e.subject).join("; "));
}

/** Log the emails weekly would send today, each with whom it goes to, without sending them. */
function preview() {
  const emails = weeklyEmails_(today_(), Session.getEffectiveUser().getEmail());
  if (!emails.length) console.log("nothing needs doing: no email this week");
  for (const email of emails) console.log("To: " + email.to + "\n" + email.subject + "\n\n" + email.text);
}

/** Send weekly every Saturday at 7 in the morning (the project's time zone); run once. */
function installTrigger() {
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === "weekly") ScriptApp.deleteTrigger(t);
  }
  ScriptApp.newTrigger("weekly").timeBased().onWeekDay(ScriptApp.WeekDay.SATURDAY).atHour(7).create();
  console.log("weekly runs every Saturday at 7");
}
