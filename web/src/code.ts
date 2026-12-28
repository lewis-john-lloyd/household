/**
 * The views web app: serves index.html and answers its calls. It runs as the
 * person viewing it, so it reads only what that person can open; the Reports
 * spreadsheet's id comes from the script property REPORTS_ID, never from code.
 * It reads Reports and writes only change sets, into a folder of its own (see
 * the editing section below and parsers/changes.py).
 */

// The browser tab's icon. Apps Script takes it only as an https address of an image, so it is served from the
// repo (web/assets/icon.png, drawn from icon.svg beside it).
const ICON = "https://github.com/lewis-john-lloyd/household/raw/main/web/assets/icon.png";

// The release these views were built from, in dist/version.js: the build writes it from pyproject.toml
// (scripts/copy.mjs), so it is not in src.
declare const VIEWS_VERSION: string | undefined;

// Who may use the views: the accounts the VIEWS_USERS script property lists (emails, separated by commas or spaces).
// The web app opens to any signed-in Google account (appsscript.json), since a personal account can't name people
// there. It runs as the person viewing, so their own sharing still limits what they can read; this list refuses
// everyone else before anything is read or written. Unset, it refuses everyone and says how to set it.
function viewer_(): { email: string; allowed: boolean; listed: boolean } {
  const email = String(Session.getActiveUser().getEmail() || "")
    .trim()
    .toLowerCase();
  const list = String(PropertiesService.getScriptProperties().getProperty("VIEWS_USERS") || "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  return { email, allowed: !!email && list.indexOf(email) >= 0, listed: list.length > 0 };
}

/** Every call from the page starts here: someone not on the list gets nothing. */
function allow_(): void {
  began_();
  const v = viewer_();
  if (!v.allowed) throw new Error(refusal_(v));
}

// --- what a call spends ------------------------------------------------------------------------------------------
// Each call from the page is a run of this script of its own. From its first line (allow_) it counts what it
// waits for Sheets and what Sheets hands over, and a call that reads for a page sends that back with its
// answer (timed_). The page, which alone knows how long it waited, keeps the two together (speed.ts).
let spent_: ServerSpent & { began: number } = { began: Date.now(), ms: 0, sheets: 0, requests: 0, cells: 0 };

function began_(): void {
  spent_ = { began: Date.now(), ms: 0, sheets: 0, requests: 0, cells: 0 };
}

/** A request to Sheets, patiently, with its time and itself counted. */
function sheets_<T>(call: () => T): T {
  const from = Date.now();
  try {
    return patiently_(call);
  } finally {
    spent_.sheets += Date.now() - from;
    spent_.requests += 1;
  }
}

/** A tab's values as read, with their cells counted. */
function counted_(values: unknown[][]): unknown[][] {
  for (let i = 0; i < values.length; i++) spent_.cells += values[i].length;
  return values;
}

/** An answer with what this call spent on it. */
function timed_<T>(answer: T): Timed<T> {
  return {
    answer,
    spent: { ms: Date.now() - spent_.began, sheets: spent_.sheets, requests: spent_.requests, cells: spent_.cells },
  };
}

function refusal_(v: { email: string; listed: boolean }): string {
  if (!v.listed) return "The views are closed until the script property VIEWS_USERS lists who may use them (your email first).";
  return `${v.email || "This account"} is not one of the accounts these views are for. The owner adds it to VIEWS_USERS.`;
}

function doGet(): GoogleAppsScript.HTML.HtmlOutput {
  const v = viewer_();
  if (!v.allowed) {
    const words = refusal_(v).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
    return HtmlService.createHtmlOutput("<p style='font: 16px sans-serif; margin: 2em'>" + words + "</p>").setTitle(
      "The Steward",
    );
  }
  return HtmlService.createHtmlOutputFromFile("index").setTitle("The Steward").setFaviconUrl(ICON);
}

function reportsId_(): string {
  const id = PropertiesService.getScriptProperties().getProperty("REPORTS_ID");
  if (!id) throw new Error("Set the script property REPORTS_ID to the Reports spreadsheet's id.");
  return id;
}

/**
 * A Reports tab's values, read through the Sheets API (the advanced service in appsscript.json): it works under
 * the read-only spreadsheets scope, where SpreadsheetApp.openById demands full read and write access. Any
 * failure (permissions, the API, a wrong REPORTS_ID) is thrown, never taken for an empty tab.
 */
function readValues_(name: string): unknown[][] {
  if (!Sheets || !Sheets.Spreadsheets || !Sheets.Spreadsheets.Values) {
    throw new Error("The Sheets advanced service is not enabled: push appsscript.json again.");
  }
  const api = Sheets.Spreadsheets.Values;
  try {
    return counted_(
      (sheets_(() => api.get(reportsId_(), name, { valueRenderOption: "UNFORMATTED_VALUE" })).values as
        unknown[][] | undefined) || [],
    );
  } catch (e) {
    throw new Error(`Could not read the ${name} tab of Reports (check REPORTS_ID and that you can open Reports): ` + e);
  }
}

// Sheets allows each person 60 read requests a minute. A page reads all its tabs in one request (readTabsIfAny_),
// and a request refused for quota waits and tries again, up to about half a minute, before the page says so.
const QUOTA_WAITS_MS = [4000, 10000, 16000];

function patiently_<T>(call: () => T): T {
  for (let i = 0; ; i++) {
    try {
      return call();
    } catch (e) {
      if (i >= QUOTA_WAITS_MS.length || !/quota|rate limit|429/i.test(String(e))) throw e;
      console.log(`Sheets refused for quota; trying again in ${QUOTA_WAITS_MS[i] / 1000}s`);
      Utilities.sleep(QUOTA_WAITS_MS[i]);
    }
  }
}

/**
 * Several Reports tabs in one request: each that exists, read; each that doesn't yet, []. Any failure is thrown,
 * as readTabIfAny_ does.
 */
function readTabsIfAny_(names: string[]): Record<string, unknown[][]> {
  const tabs: Record<string, unknown[][]> = {};
  const present = names.filter(hasTab_);
  names.forEach((n) => {
    tabs[n] = [];
  });
  if (!present.length) return tabs;
  if (!Sheets || !Sheets.Spreadsheets || !Sheets.Spreadsheets.Values) {
    throw new Error("The Sheets advanced service is not enabled: push appsscript.json again.");
  }
  const api = Sheets.Spreadsheets.Values;
  let ranges: { values?: unknown[][] | undefined }[] | undefined;
  try {
    ranges = sheets_(() =>
      api.batchGet(reportsId_(), {
        ranges: present.map((n) => `'${n.replace(/'/g, "''")}'`),
        valueRenderOption: "UNFORMATTED_VALUE",
      }),
    ).valueRanges;
  } catch (e) {
    if (tabTitlesKept) {
      // the kept names may name a tab Reports no longer has: read the names, and try once more with those
      tabTitles_(true);
      return readTabsIfAny_(names);
    }
    throw new Error(
      `Could not read the ${present.join(", ")} tabs of Reports (check REPORTS_ID and that you can open Reports): ` + e,
    );
  }
  present.forEach((n, i) => {
    tabs[n] = counted_(((ranges && ranges[i] && ranges[i].values) as unknown[][] | undefined) || []);
  });
  return tabs;
}

let tabTitles: string[] | null = null; // Reports' tab names, as this call knows them
let tabTitlesKept = false; // whether they came from the script's cache, and so may lack a tab made since
const TITLES_SECONDS = 600;

/**
 * The names of Reports' tabs, so a tab not made yet can be told from a tab that could not be read. They change
 * only when a new release of the engine makes a table, so they are kept in the script's cache for ten minutes
 * and a call makes one request to Sheets, not two: with the pages read in the background, that keeps a visit
 * well inside what Sheets allows a person a minute. A tab the kept names lack is looked for afresh (hasTab_), so
 * a table made a moment ago is found at once.
 */
function tabTitles_(afresh = false): string[] {
  if (tabTitles !== null && !afresh) return tabTitles;
  const key = "tab_titles:" + reportsId_();
  if (!afresh) {
    try {
      const held = JSON.parse(CacheService.getScriptCache().get(key) || "null") as unknown;
      if (Array.isArray(held) && held.length) {
        tabTitles = held.map(String);
        tabTitlesKept = true;
        return tabTitles;
      }
    } catch (e) {
      // no cache to be had: read them
    }
  }
  if (!Sheets || !Sheets.Spreadsheets) throw new Error("The Sheets advanced service is not enabled: push appsscript.json again.");
  const api = Sheets.Spreadsheets;
  let sheets: { properties?: { title?: string | undefined } | undefined }[] | undefined;
  try {
    sheets = sheets_(() => api.get(reportsId_(), { fields: "sheets.properties.title" })).sheets;
  } catch (e) {
    throw new Error("Could not open Reports (check REPORTS_ID and that you can open it): " + e);
  }
  tabTitles = (sheets || []).map((s) => String((s.properties && s.properties.title) || ""));
  tabTitlesKept = false;
  try {
    CacheService.getScriptCache().put(key, JSON.stringify(tabTitles), TITLES_SECONDS);
  } catch (e) {
    console.log("could not keep Reports' tab names: " + e);
  }
  return tabTitles;
}

/** Whether Reports has this tab: by the kept names, and when they lack it, by Reports itself. */
function hasTab_(name: string): boolean {
  if (tabTitles_().indexOf(name) >= 0) return true;
  return tabTitlesKept && tabTitles_(true).indexOf(name) >= 0;
}

/** A tab the page can't do without: missing or empty is an error that says to run compute. */
function readTab_(name: string): unknown[][] {
  const values = readValues_(name);
  if (!values.length) throw new Error(`The Reports ${name} tab is empty: run compute first.`);
  return values;
}

function readFlows_(): FlowRow[] {
  return parseRows(readTab_("flows"));
}

/** Periods with flows, newest first. */
function getPeriods(): Timed<string[]> {
  allow_();
  return timed_(periods(readFlows_()));
}

/** Sankey rows for one period ("2026" or "2026-10") at one level ("category" or "group"), with each node's total. */
function getFlows(
  period: string,
  level: string,
): Timed<{ rows: SankeyRow[]; dropped: SankeyRow[]; totals: NodeTotal[]; summary: FlowSummary }> {
  allow_();
  const flows = readFlows_();
  const { rows, dropped } = toSankeyRows(flows, period, level);
  const totals = nodeTotals(rows);
  // the period's detail rows are not flows: a node's parts, for the cards
  return timed_({ rows, dropped, totals, summary: flowSummary(totals, toSankeyRows(flows, period, "detail").rows, level) });
}

/** The transactions behind one budget line: that period's (through a day, when given), in those categories. */
function getTransactions(period: string, categories: string[], through?: string): Timed<Txn[]> {
  allow_();
  return timed_(LINE_ANSWERS.getTransactions(lineTables_(["categorized"]), period, categories, through));
}

/**
 * The lines behind a number on any page, from one day to another: these categories', and every category's in
 * these groups, and with types the lines of those types whatever they are filed under. One read for a whole
 * window (a floating budget's months, a flow's period), not one per month.
 */
function getLines(from: string, to: string, categories: string[], groups: string[], types?: string[]): Timed<Txn[]> {
  allow_();
  const tabs = lineTables_(groups.length ? ["categorized", "events", "editor_categories"] : ["categorized", "events"]);
  return timed_(LINE_ANSWERS.getLines(tabs, from, to, categories, groups, types));
}

/**
 * The Budget page's data (shape.ts budgetView shapes it in the page): each month's targets, every day's
 * spending, the recurring charges' months, and the recurring charges you track.
 */
function getBudgetBook(): Timed<{
  book: BudgetBook;
  tracked: Record<string, string>[];
  charges: ChargeLine[];
  checks: BudgetCheck[] | null;
  inputs: TargetInput[] | null;
  gifts: GiftLine[];
}> {
  allow_();
  const tabs = readTabsIfAny_([
    "budget_vs_actual",
    "daily_actuals",
    "subscription_months",
    "editor_categories",
    "subscriptions",
    "budget_targets",
    "flows",
    "giving",
    "sinking_funds",
    "recurring_charges",
    "budget_checks",
    "target_inputs",
    "gift_lines",
    "daily_types",
    "types",
  ]);
  if (!tabs.budget_vs_actual.length) throw new Error("The Reports budget_vs_actual tab is empty: run compute first.");
  const book = budgetBook(
    tabs.budget_vs_actual,
    tabs.daily_actuals,
    tabs.subscription_months,
    tabs.editor_categories,
    tabs.budget_targets,
    tabs.flows,
    tabs.giving,
    tabs.sinking_funds,
    tabs.daily_types,
  );
  // the types the household keeps: a view by type shows what is none of them as untyped
  book.typeNames = records(tabs.types || []).map((r) => r.type);
  console.log(`budget book: ${book.targets.length} targets, ${book.days.length} days, ${book.recurring.length} recurring months`);
  return timed_({
    book,
    tracked: subscriptionsPage(tabs.subscriptions).subscriptions,
    charges: chargeLines(tabs.recurring_charges), // each recurring charge's lines, for the Recurring drawer
    checks: budgetChecks(tabs.budget_checks), // what looks off, for the Check statuses (null before a run writes it)
    inputs: targetInputs(tabs.target_inputs), // how each floating target was worked out, for the line's drawer
    gifts: giftLines(tabs.gift_lines), // each gift line's recipient, for a recipient to open to its gifts
  });
}

/**
 * A tab that may not exist yet (each starts with the first run of the release that writes it): [] when Reports
 * has no such tab or it is empty. Any other failure is thrown, so the page says it could not load rather than
 * showing nothing as if there were nothing.
 */
function readTabIfAny_(name: string): unknown[][] {
  if (!hasTab_(name)) return [];
  return readValues_(name);
}

/** The latest ingest and compute: their summaries, every line they printed, and what needs the owner. */
function getStatus(): Timed<Status> {
  allow_();
  const tabs = readTabsIfAny_(["run_log", "run_notes", "coverage", "editor_review", "budget_checks"]);
  const status = parseStatus(tabs.run_log, tabs.run_notes, tabs.coverage, tabs.editor_review, tabs.budget_checks);
  const views = typeof VIEWS_VERSION === "string" ? VIEWS_VERSION : ""; // stamped by the build (scripts/copy.mjs)
  status.versions = { engine: status.versions.engine, views, note: versionNote(status.versions.engine, views) };
  return timed_(status);
}

// --- editing ------------------------------------------------------------------------------------------
//
// The views write one kind of thing: a change set file, into a Drive folder of their own (drive.file: the
// app sees only files it made). The folder is made in My Drive on the first save; move it into the household
// inbox once, and ingest reads it there (parsers/changes.py). Its id, and what each saved file held, are kept
// in this person's user properties.

const EDITS_FOLDER_NAME = "web_edits";
const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
const SAVED_KEEP = 40; // saved change sets remembered for the waiting list: 40 records of 8 KB stay well inside 500 KB
const SAVED_PREFIX = "SAVED_"; // one user property per saved change set, its record (savedRecord, under 9 KB)

function drive_(): GoogleAppsScript.Drive {
  if (!Drive || !Drive.Files) throw new Error("The Drive advanced service is not enabled: push appsscript.json again.");
  return Drive;
}

// --- papers kept from the views --------------------------------------------------------------------------------
// A paper chosen on a page (a home project's quote or invoice, a home test's lab report, a medical line's bill
// or explanation of benefits) is kept in a folder of the views' own: home_documents for a home's, and
// medical_documents for medical ones, each made in My Drive on its first upload and found by its id wherever
// it is moved. The page then stages an edit with the paper's link. The file is the paper itself: nothing
// reads it, ingest included. Only a PDF or an image is taken, checked by its first bytes, and at most
// DOCUMENT_LIMIT.

const DOCUMENTS_FOLDERS: Record<string, string> = { home: "home_documents", medical: "medical_documents" };
const DOCUMENT_LIMIT = 10 * 1024 * 1024;
const DOCUMENT_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/heic": "heic",
};
type UploadResult = { id: string; name: string; link: string; madeFolder: boolean };

/** Whether a file's first bytes are those of the kind its type says (bytes as Apps Script gives them, signed). */
function looksLike_(kind: string, bytes: number[]): boolean {
  const at = (i: number) => (bytes[i] + 256) % 256;
  const text = (from: number, n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(at(from + i))).join("");
  if (bytes.length < 12) return false;
  if (kind === "pdf") return text(0, 5) === "%PDF-";
  if (kind === "png") return at(0) === 0x89 && text(1, 3) === "PNG";
  if (kind === "jpg") return at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff;
  if (kind === "webp") return text(0, 4) === "RIFF" && text(8, 4) === "WEBP";
  return text(4, 4) === "ftyp"; // heic
}

/** A file's name as it is kept: its last path part, no control characters, at most 120 characters, its kind's ending. */
function documentName_(name: string, kind: string): string {
  const last =
    String(name || "")
      .split(/[\\/]/)
      .pop() || "";
  const clean = last
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .trim()
    .slice(0, 110);
  return (clean || "document") + "." + kind;
}

/** The folder a kind of paper is kept in: made on the first upload, then the same one wherever it is moved. */
function documentsFolder_(kind: string): { id: string; made: boolean } {
  const DOCUMENTS_FOLDER_NAME = DOCUMENTS_FOLDERS[kind];
  const key = kind === "home" ? "DOCUMENTS_FOLDER_ID" : "DOCUMENTS_FOLDER_ID_" + kind.toUpperCase();
  const props = PropertiesService.getUserProperties();
  const id = props.getProperty(key);
  if (id) {
    let found: { trashed?: boolean };
    try {
      found = drive_().Files.get(id, { fields: "id,trashed" });
    } catch (e) {
      throw new Error(`The documents' folder (${DOCUMENTS_FOLDER_NAME}) can't be reached; restore it: ${e}`);
    }
    if (found.trashed) throw new Error(`The documents' folder (${DOCUMENTS_FOLDER_NAME}) is in the trash: restore it.`);
    return { id, made: false };
  }
  const made = drive_().Files.create({ name: DOCUMENTS_FOLDER_NAME, mimeType: FOLDER_MIME_TYPE });
  props.setProperty(key, String(made.id));
  console.log(`made the folder ${DOCUMENTS_FOLDER_NAME} in My Drive (${made.id})`);
  return { id: String(made.id), made: true };
}

/**
 * Keep a project's paper: the file (its name, its type, its bytes in base64) written into the papers' folder.
 * Returns its link, which the page stages in a project_document edit. Refused: a type that is not a PDF or an
 * image, bytes that are not that type, and a file over DOCUMENT_LIMIT.
 */
function uploadDocument(name: string, type: string, data: string, where?: string): UploadResult {
  allow_();
  const place = where === undefined || where === "" ? "home" : String(where);
  if (!Object.prototype.hasOwnProperty.call(DOCUMENTS_FOLDERS, place)) throw new Error("No such place for a document.");
  const kind = DOCUMENT_TYPES[String(type)];
  if (!kind) throw new Error("A document is a PDF or an image (PNG, JPEG, WebP or HEIC).");
  const text = String(data || "");
  if (!text || text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text))
    throw new Error("The file didn't arrive whole: try again.");
  if ((text.length * 3) / 4 > DOCUMENT_LIMIT)
    throw new Error("The file is over 10 MB: keep it in Drive and paste its link instead.");
  const bytes = Utilities.base64Decode(text);
  if (!looksLike_(kind, bytes)) throw new Error("The file isn't the " + (kind === "pdf" ? "PDF" : "image") + " its type says.");
  const kept = documentName_(name, kind);
  const folder = documentsFolder_(place);
  const made = drive_().Files.create(
    { name: kept, mimeType: String(type), parents: [folder.id] },
    Utilities.newBlob(bytes, String(type), kept),
  );
  const id = String(made.id);
  console.log(`kept the document ${kept} (${id}), ${bytes.length} bytes`);
  const link = "https://drive.google.com/file/d/" + id + "/view"; // leak-guard: allow (template, no ID)
  return { id, name: kept, link, madeFolder: folder.made };
}

/** The views' own folder: made on the first save, then the same one wherever it is moved. */
function editsFolder_(make: boolean): { id: string; made: boolean } | null {
  const props = PropertiesService.getUserProperties();
  const id = props.getProperty("EDITS_FOLDER_ID");
  if (id) {
    let found: { trashed?: boolean };
    try {
      found = drive_().Files.get(id, { fields: "id,trashed" });
    } catch (e) {
      throw new Error(`The views' folder (${EDITS_FOLDER_NAME}) can't be reached; restore it, or reset the views' folder: ${e}`);
    }
    if (found.trashed) throw new Error(`The views' folder (${EDITS_FOLDER_NAME}) is in the trash: restore it.`);
    return { id, made: false };
  }
  if (!make) return null;
  const made = drive_().Files.create({ name: EDITS_FOLDER_NAME, mimeType: FOLDER_MIME_TYPE });
  props.setProperty("EDITS_FOLDER_ID", String(made.id));
  console.log(`made the folder ${EDITS_FOLDER_NAME} in My Drive (${made.id}): move it into the household inbox`);
  return { id: String(made.id), made: true };
}

/** The saved change sets' records, by file id; an unreadable one is left out. */
function saved_(): Record<string, Saved> {
  const all = PropertiesService.getUserProperties().getProperties();
  const out: Record<string, Saved> = {};
  for (const key of Object.keys(all)) {
    if (key.indexOf(SAVED_PREFIX) !== 0) continue;
    try {
      const record = JSON.parse(all[key]) as Saved;
      out[record.id] = record;
    } catch (e) {
      console.log(`a saved record (${key}) could not be read; it is skipped`);
    }
  }
  return out;
}

/** Keep this change set's record, and drop the oldest past SAVED_KEEP (and the one-property record of 0.9.x). */
function keepSaved_(id: string, record: string): void {
  const props = PropertiesService.getUserProperties();
  props.setProperty(SAVED_PREFIX + id, record);
  props.deleteProperty("SAVED_CHANGES");
  const old = Object.values(saved_())
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
    .slice(SAVED_KEEP);
  for (const s of old) props.deleteProperty(SAVED_PREFIX + s.id);
}

/** Everything the editors show: the settings in force, the review queue, duplicates and unexplained stubs. */
function getEditor(): Timed<EditorData> {
  allow_();
  const names = [
    "run_log",
    "editor_budget_lines",
    "editor_scheduled",
    "editor_payee_rules",
    "editor_categories",
    "editor_aliases",
    "editor_parameters",
    "editor_parameter_history",
    "editor_review",
    "possible_duplicates",
    "withholding_backtest",
    "wi_withholding_backtest",
    "editor_jobs",
    "pay_check",
    "editor_subscriptions",
    "nudges",
    "events",
    "people",
    "types",
    "editor_accounts",
    "editor_loans",
    "editor_loan_events",
    "editor_allocation",
  ];
  const data = editorData(readTabsIfAny_(names));
  console.log(`editor: run ${data.baseRun}, ${data.budgetLines.length} budget lines, ${data.review.length} review questions`);
  return timed_(data);
}

interface SaveResult {
  id: string;
  name: string;
  count: number;
  madeFolder: boolean;
  warning: string;
  again: boolean; // this request had already saved: this is that file, and nothing new was written
  discarded: boolean; // that file is in the trash since: ingest will never read it
}

const REQUEST_PROPERTY = "household_request"; // on each change set file: the Save that wrote it

/**
 * The change set an earlier call with this request wrote, or null. Its saved record answers first, once
 * Drive confirms the file is there; a file whose record was never kept, or was tidied after ingest filed it,
 * is found by the request on the file. A file in the trash comes back as discarded, never as saved.
 */
function savedFor_(request: string): SaveResult | null {
  const result = (id: string, name: string, count: number, discarded: boolean): SaveResult => ({
    id,
    name,
    count,
    madeFolder: false,
    warning: "",
    again: true,
    discarded,
  });
  const known = Object.values(saved_()).filter((r) => r.request === request)[0];
  if (known) {
    let trashed: boolean | null = null;
    try {
      trashed = !!drive_().Files.get(known.id, { fields: "id,trashed" }).trashed;
    } catch (e) {
      console.log(`the record for ${known.name} names a file Drive no longer has: ${e}`); // deleted: search below
    }
    if (trashed !== null) return result(known.id, known.name, known.edits.length + (known.more || 0), trashed);
  }
  const search = (trashed: boolean) => {
    const listed = drive_().Files.list({
      q: `appProperties has { key='${REQUEST_PROPERTY}' and value='${request}' } and trashed = ${trashed}`,
      pageSize: 1,
      fields: "files(id,name,appProperties)",
    });
    return ((listed.files || []) as { id?: string; name?: string; appProperties?: Record<string, string> }[])[0];
  };
  const live = search(false);
  const file = live || search(true);
  if (!file) return null;
  return result(String(file.id), String(file.name), Number((file.appProperties || {}).household_edits) || 0, !live);
}

/**
 * Save: one change set file with these edits, written into the views' folder. described holds each edit in
 * words, kept for the waiting list. request is the browser's id for this Save: a call with a request that
 * already saved returns that file and writes nothing, so a Save whose answer was lost is never written twice.
 * Once the file is in Drive the save has happened: keeping its record is best effort, and a failure there
 * comes back as a warning, never as "not saved".
 */
function saveChanges(edits: Edit[], described: string[], request?: string): SaveResult {
  allow_();
  const lock = LockService.getUserLock();
  lock.waitLock(20000);
  try {
    const req = requestId(request);
    const before = req ? savedFor_(req) : null;
    if (before && !before.discarded) {
      console.log(`request ${req} saved already, as ${before.name}: nothing new written`);
      return before;
    }
    const props = PropertiesService.getUserProperties();
    const base = latestComputeRun(readTabIfAny_("run_log"));
    const now = laterThan(new Date().toISOString(), props.getProperty("LAST_SAVED_AT") || ""); // strictly in order
    const file = changeSet(edits, now, base, Utilities.getUuid().slice(0, 8));
    const folder = editsFolder_(true) as { id: string; made: boolean };
    const meta: Record<string, unknown> = { name: file.name, mimeType: "application/json", parents: [folder.id] };
    if (req) meta.appProperties = { [REQUEST_PROPERTY]: req, household_edits: String(edits.length) };
    const made = drive_().Files.create(meta, Utilities.newBlob(file.text, "application/json", file.name));
    const id = String(made.id);
    console.log(`saved ${file.name} (${id}): ${edits.length} edits on run ${base || "(none)"}, request ${req || "(none)"}`);
    let warning = "";
    try {
      props.setProperty("LAST_SAVED_AT", now);
      keepSaved_(id, savedRecord(id, file.name, now, described || [], req));
    } catch (e) {
      warning = "Its list of edits for the Saved tab could not be kept (" + e + "); the change set itself is saved.";
      console.log(`saved ${file.name}, but not its record: ${e}`);
    }
    return { id, name: file.name, count: edits.length, madeFolder: folder.made, warning, again: false, discarded: false };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Whether the Save with this request wrote its change set: the file (marked discarded if it is in the trash
 * since), or null when it did not. Asked after a Save whose answer never came. It waits for any Save still running, so a slow one is not missed.
 */
function findSave(request: string): SaveResult | null {
  allow_();
  const req = requestId(request);
  if (!req) throw new Error("Not a request id: " + JSON.stringify(request));
  const lock = LockService.getUserLock();
  lock.waitLock(20000);
  try {
    const found = savedFor_(req);
    console.log(
      `request ${req}: ${found ? (found.discarded ? "saved as " + found.name + ", since discarded" : "saved as " + found.name) : "not saved"}`,
    );
    return found;
  } finally {
    lock.releaseLock();
  }
}

/** Change sets saved but not yet read by ingest, and those ingest refused, with the reason. */
function getWaiting(): Timed<Waiting[]> {
  allow_();
  const files = waitingFiles_();
  if (!files) return timed_([]);
  const saved = saved_();
  const here = new Set(files.map((f) => f.id));
  try {
    // a record for a file ingest has filed (or one discarded) is no longer needed
    const props = PropertiesService.getUserProperties();
    for (const id of Object.keys(saved)) if (!here.has(id)) props.deleteProperty(SAVED_PREFIX + id);
  } catch (e) {
    console.log("could not tidy saved records: " + e);
  }
  return timed_(waitingChangeSets(files, saved, readTabIfAny_("run_log")));
}

/** The files in the views' own folder, the change sets no ingest has filed yet; null before the first save. */
function waitingFiles_(): { id: string; name: string; createdTime: string }[] | null {
  const folder = editsFolder_(false);
  if (!folder) return null;
  const files: { id: string; name: string; createdTime: string }[] = [];
  let pageToken: string | undefined;
  do {
    // every page: Drive hands back at most a page of files at a time
    const listed = drive_().Files.list({
      q: `'${folder.id}' in parents and trashed = false`,
      pageSize: 200,
      pageToken,
      fields: "nextPageToken,files(id,name,createdTime)",
    });
    for (const f of (listed.files || []) as { id?: string; name?: string; createdTime?: string }[]) {
      files.push({ id: String(f.id), name: String(f.name), createdTime: String(f.createdTime || "") });
    }
    pageToken = listed.nextPageToken || undefined;
  } while (pageToken);
  return files;
}

/**
 * The edits of every change set still waiting (saved, not yet taken in by ingest), oldest first, so the page can
 * show what was saved until a run applies it. A change set ingest refused is left out: it will not apply as it is.
 */
function getWaitingEdits(): Timed<WaitingEdits[]> {
  allow_();
  const out: WaitingEdits[] = [];
  const waiting = getWaiting()
    .answer.filter((w) => !w.refused)
    .sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  for (const w of waiting) {
    try {
      const set = JSON.parse(fileText_(w.id)) as { edits?: Edit[] };
      const edits = Array.isArray(set.edits) ? set.edits : [];
      out.push({ id: w.id, savedAt: w.savedAt, edits, texts: edits.map((_, n) => w.edits[n] || "") });
    } catch (e) {
      console.log(`waiting change set ${w.name} could not be read: ${e}`);
    }
  }
  return timed_(out);
}

/** A file's text, through the Drive advanced service (it hands back a string, or the bytes). */
function fileText_(id: string): string {
  const got = drive_().Files.get(id, { alt: "media" }) as unknown;
  if (typeof got === "string") return got;
  if (Array.isArray(got)) return Utilities.newBlob(got as number[]).getDataAsString();
  throw new Error("Drive gave no text for " + id);
}

const DISCARDED_PREFIX = "DISCARDED_"; // one user property per discarded change set, its edits in words
const DISCARDED_KEEP = 20;
const DISCARDED_DAYS = 30; // long enough for the next ingest to say whether it had read the file already

/**
 * Move one of the views' own change sets to the trash (a refused one, or one saved by mistake). No ingest
 * from then on reads it, but one already running may have read it first and will still apply it; the
 * discard is remembered, so the status page can say so (getAppliedAnyway) once the ledger holds it; when it
 * can't be remembered, the answer says so.
 */
function discardWaiting(id: string): { remembered: boolean; warning: string } {
  allow_();
  const folder = editsFolder_(false);
  if (!folder) throw new Error("No change sets saved yet.");
  const file = drive_().Files.get(id, { fields: "id,name,parents" });
  if ((file.parents || []).indexOf(folder.id) < 0) throw new Error("That file is not waiting in the views' folder.");
  const known = saved_()[id];
  drive_().Files.update({ trashed: true }, id);
  console.log(`discarded ${file.name}`);
  try {
    const props = PropertiesService.getUserProperties();
    const record = JSON.parse(
      savedRecord(id, String(file.name), known ? known.savedAt : "", known ? known.edits : []),
    ) as Discarded;
    if (known && known.more) record.more = (record.more || 0) + known.more;
    record.discardedAt = new Date().toISOString();
    props.setProperty(DISCARDED_PREFIX + id, JSON.stringify(record));
    const older = Object.values(discarded_())
      .sort((a, b) => b.discardedAt.localeCompare(a.discardedAt))
      .slice(DISCARDED_KEEP);
    for (const d of older) props.deleteProperty(DISCARDED_PREFIX + d.id); // the newest DISCARDED_KEEP stay
  } catch (e) {
    console.log(`discarded ${file.name}, but could not remember it: ${e}`);
    return {
      remembered: false,
      warning:
        `The views could not remember this discard (${e}), so the status page can't ` +
        `tell you if an ingest already running wrote it: after the next ingest, look for ${file.name} in its file list.`,
    };
  }
  return { remembered: true, warning: "" };
}

/** Discarded change sets still remembered, by file id; older than DISCARDED_DAYS, or unreadable, are dropped. */
function discarded_(): Record<string, Discarded> {
  const props = PropertiesService.getUserProperties();
  const all = props.getProperties();
  const out: Record<string, Discarded> = {};
  const oldest = Date.now() - DISCARDED_DAYS * 24 * 60 * 60 * 1000;
  for (const key of Object.keys(all)) {
    if (key.indexOf(DISCARDED_PREFIX) !== 0) continue;
    try {
      const record = JSON.parse(all[key]) as Discarded;
      if (Date.parse(record.discardedAt) >= oldest) {
        out[record.id] = record;
        continue;
      }
    } catch (e) {
      // unreadable: dropped below
    }
    try {
      props.deleteProperty(key);
    } catch (e) {
      /* tidied next time */
    }
  }
  return out;
}

/** Discarded change sets an ingest applied anyway (appliedAnyway in edits.ts). */
function getAppliedAnyway(): Timed<AppliedAnyway[]> {
  allow_();
  return timed_(appliedAnyway(discarded_(), readTabIfAny_("changes_written")));
}

/** Stop telling about a discarded change set an ingest applied anyway, once its settings are seen to. */
function forgetDiscarded(id: string): void {
  allow_();
  PropertiesService.getUserProperties().deleteProperty(DISCARDED_PREFIX + String(id));
}

/** One transaction, whole, for the transaction page (null when Reports has no such line). */
function getTransaction(id: string): Timed<Line | null> {
  allow_();
  return timed_(LINE_ANSWERS.getTransaction(lineTables_(["categorized"]), id));
}

/**
 * The tables every answer about lines is made from, as Reports has them: the page reads them once a visit, keeps
 * them in memory while its tab is open, and answers Search, one line's page, a merchant's lines in Review and the
 * lines behind a number from them, with the same code the readers here use (lines.ts LINE_ANSWERS). Search is
 * answered only that way. A header once and a row per line: smaller than Search's answer was, which named every
 * field on every line.
 */
function getLineTables(): Timed<LineTables> {
  allow_();
  return timed_(lineTables_(LINE_TABLES));
}

/** These of the line tables, read in one request; the others empty (an answer that needs only some asks for those). */
function lineTables_(names: string[]): LineTables {
  const tabs = readTabsIfAny_(names);
  return {
    categorized: tabs.categorized || [],
    events: tabs.events || [],
    editor_categories: tabs.editor_categories || [],
    subscriptions: tabs.subscriptions || [],
  };
}

/**
 * What a page that keeps what it read needs to know to tell whether any of it is out of date, and nothing more:
 * which runs Reports holds (run changes when a stage of the engine finishes and at no other time) and which of the
 * person's saved change sets still wait for a run (saved changes when one is saved or discarded, from this page or
 * another, and when ingest files one). A few cells and one listing of the views' own folder.
 */
function getFresh(): Timed<Fresh> {
  allow_();
  const saved = (waitingFiles_() || []).map((f) => f.id).sort();
  return timed_({ run: runStamp(hasTab_("run_log") ? readValues_("run_log!A:C") : []), saved: saved.join(",") });
}

/** The open lines a review question covers, to answer them one by one (shape.ts reviewLines); with who, the
 * lines waiting to be told who they were for. */
function getReviewLines(key: string, who?: boolean): Timed<ReviewLine[]> {
  allow_();
  return timed_(LINE_ANSWERS.getReviewLines(lineTables_(["categorized"]), key, who));
}

/** The saved order of the pages and of each page's parts (the page_order and part_order:<page> settings), and how many questions wait in Review. */
function getNavOrder(): Timed<Record<string, string>> {
  allow_();
  const out: Record<string, string> = {};
  const tabs = readTabsIfAny_(["editor_parameters", "editor_review"]);
  records(tabs.editor_parameters || []).forEach((r) => {
    const order = r.key === "page_order" || r.key === "group_order" || r.key.indexOf("part_order:") === 0;
    if (order && r.value) out[r.key] = r.value;
  });
  // and how many questions wait in Review, for the mark on the Books tab
  out.review = String(Math.max((tabs.editor_review || []).length - 1, 0));
  return timed_(out);
}

/** Who may use the views (VIEWS_USERS), for Setup to show: read only, since the list is the lock on the views. */
function getAccess(): Timed<{ you: string; users: string[] }> {
  allow_();
  const users = String(PropertiesService.getScriptProperties().getProperty("VIEWS_USERS") || "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  return timed_({ you: viewer_().email, users });
}

/** Each merchant seen since review began, as merchants.py lists them, for the Merchants editor. */
function getMerchants(): Timed<Row[]> {
  allow_();
  return timed_(
    records(readTabsIfAny_(["merchants"]).merchants || []).map((r) => {
      const { run_id, ...rest } = r;
      return rest;
    }),
  );
}

/** Everything the tax page shows (taxes.ts). */
function getTaxes(): Timed<TaxPage> {
  allow_();
  const tabs = readTabsIfAny_([
    "tax_lines",
    "projection",
    "withholding_plan",
    "elections",
    "run_log",
    "run_notes",
    "tax_history",
    "filed_lines",
    "tax_sources",
    "tax_inputs",
    "tax_overview",
  ]);
  return timed_(taxPage(tabs));
}

/** The Taxes page's Form 8949 part (form8949.ts). */
function getForm8949(): Timed<F8949Page> {
  allow_();
  return timed_(form8949Page(readTabsIfAny_(["form_8949", "filed_lines"])));
}

function getInvestments(): Timed<WealthPage> {
  allow_();
  const tabs = readTabsIfAny_([
    "investment_values",
    "editor_securities",
    "net_worth",
    "allocation",
    "rebalance",
    "open_lots",
    "form_8949",
    "run_log",
    "run_notes",
  ]);
  return timed_(wealthPage(tabs));
}

function getHome(): Timed<HomePage> {
  allow_();
  const tabs = readTabsIfAny_([
    "property_summary",
    "home_values",
    "home_improvements",
    "home_projects",
    "home_project_events",
    "home_tests",
    "home_test_kinds",
    "home_taxes",
    "mortgage",
    "mortgage_parts",
    "loan_details",
    "run_log",
    "run_notes",
  ]);
  return timed_(homePage(tabs, Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM")));
}

/** Everything the Taxes page's Next year part shows (payplan.ts): the two ways to the 401(k) limit. */
function getPayPlan(): Timed<PayPlanPage> {
  allow_();
  return timed_(payPlanPage(readTabsIfAny_(["payplan_paychecks", "payplan_months", "payplan_summary", "payplan_assumptions"])));
}

/** Everything the Taxes page's Medical part shows (medical.ts): the lines paid out of pocket and their papers. */
function getMedical(): Timed<MedicalPage> {
  allow_();
  return timed_(
    medicalPage(
      readTabsIfAny_([
        "medical_lines",
        "medical_documents",
        "medical_years",
        "medical_money_back",
        "medical_history",
        "medical_facts",
      ]),
    ),
  );
}

/** Everything the Equity page shows (equity.ts): the grants, their vesting, and the shares held. */
function getEquity(): Timed<EquityPage> {
  allow_();
  return timed_(
    equityPage(readTabsIfAny_(["equity_grants", "equity_vesting", "equity_summary", "editor_parameters", "withholding_plan"])),
  );
}

/** Everything the Retirement page shows (retirement.ts). */
function getRetirement(): Timed<RetirementPage> {
  allow_();
  const tabs = readTabsIfAny_([
    "retirement_years",
    "retirement_strategies",
    "retirement_plan",
    "retirement_social_security",
    "retirement_earnings",
    "retirement_assumptions",
    "retirement_budget",
    "run_log",
    "run_notes",
  ]);
  return timed_(retirementPage(tabs));
}

// --- how long the views take (speed.ts) ------------------------------------------------------------------------
// The page times its calls and sends what it timed here in batches. The record is one file of the views' own in
// the person's Drive, found by its id wherever it is moved: the newest SPEED_KEEP calls, each a row of numbers
// and the call's name. Nothing a page shows is in it. Status reads it back (getSpeed), and it can be cleared.
const SPEED_FILE_NAME = "the_steward_speed.json";
const SPEED_FILE_KEY = "SPEED_FILE_ID";

/** The record's rows and its file's id: no rows and no id before the first batch, or once the file is gone. */
function speedRecord_(now: number): { id: string; rows: SpeedRow[] } {
  const id = PropertiesService.getUserProperties().getProperty(SPEED_FILE_KEY) || "";
  if (!id) return { id: "", rows: [] };
  let text: string;
  try {
    text = fileText_(id);
  } catch (e) {
    // deleted for good is a fresh start; anything else (Drive not answering) must not be taken for an empty record
    if (/not found|404/i.test(String(e))) return { id: "", rows: [] };
    throw new Error("The speed record can't be read just now: " + e);
  }
  return { id, rows: speedHeld(text, now) };
}

/**
 * Add a batch of timed calls to the record; returns how many were rows. A row that is not what a page sends is
 * left out. No lock is taken: a save must never wait behind this, and two batches written in the same second
 * (two tabs) can at worst lose one of them.
 */
function saveSpeed(sent: unknown): number {
  allow_();
  const now = Date.now();
  const rows = speedRows(sent, now);
  if (!rows.length) return 0;
  const held = speedRecord_(now);
  const blob = Utilities.newBlob(speedFile(speedMerged(held.rows, rows)), "application/json", SPEED_FILE_NAME);
  if (held.id) {
    try {
      drive_().Files.update({}, held.id, blob);
      return rows.length;
    } catch (e) {
      console.log(`the speed record could not be written in place (${e}); writing it afresh`);
    }
  }
  const made = drive_().Files.create({ name: SPEED_FILE_NAME, mimeType: "application/json" }, blob);
  PropertiesService.getUserProperties().setProperty(SPEED_FILE_KEY, String(made.id));
  if (held.id) {
    try {
      drive_().Files.update({ trashed: true }, held.id);
    } catch (e) {
      console.log(`the older speed record could not be put in the trash: ${e}`);
    }
  }
  return rows.length;
}

/** The record's rows, oldest first, for Status's Speed part. */
function getSpeed(): SpeedRow[] {
  allow_();
  return speedRecord_(Date.now()).rows;
}

/** Clear the record: its file goes to the trash, and the next batch begins a new one. */
function forgetSpeed(): void {
  allow_();
  const props = PropertiesService.getUserProperties();
  const id = props.getProperty(SPEED_FILE_KEY);
  if (!id) return;
  try {
    drive_().Files.update({ trashed: true }, id);
  } catch (e) {
    if (!/not found|404/i.test(String(e))) throw new Error("The speed record can't be cleared just now: " + e);
  }
  props.deleteProperty(SPEED_FILE_KEY);
}
