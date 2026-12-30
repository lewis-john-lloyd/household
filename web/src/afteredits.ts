/**
 * What the reports would say once the changes in hand have run, by the engine's own rules: the views show a
 * change that is staged, or saved and waiting for a run, in every figure that follows from it, each marked as
 * resting on facts no run has applied. Pure functions, inlined into the page and tested under Node against the
 * same fixtures as the engine (tests/fixtures/medical_after_edits.json, home_tests_after_edits.json).
 *
 * Each rule here has one home in the engine: medical.stand and medical.build's sums, hometests.verdict,
 * hometests.readings and hometests.kinds. Change one and its fixture says so here.
 */

/** A figure resting on changes no run has applied: "staged" (not saved yet) or "saved" (waiting for a run). */
type Unrun = "" | "staged" | "saved";

/** An edit in hand: staged, or saved and waiting for a run. In the order they apply, the later winning. */
interface EditInHand {
  edit: Record<string, string>;
  saved: boolean;
}

function unrunWith(was: Unrun, saved: boolean): Unrun {
  return !saved || was === "staged" ? "staged" : "saved";
}

/** The mark for a figure the edits changed without naming it: staged if any of them is. */
function unrunOf(edits: EditInHand[]): Unrun {
  return !edits.length ? "" : edits.some((e) => !e.saved) ? "staged" : "saved";
}

// ---- the order of pages and their parts ----

/** keys in the order saved names them: the saved ones first, as saved, then any it does not name, as they were. */
function inSavedOrder(keys: string[], saved: string[] | undefined): string[] {
  const first = (saved || []).filter((k, i, all) => keys.indexOf(k) >= 0 && all.indexOf(k) === i);
  return first.concat(keys.filter((k) => first.indexOf(k) < 0));
}

/** A saved order setting's value as its keys ("status, flows" gives ["status", "flows"]). */
function orderKeys(value: string): string[] {
  return value
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
}

// ---- merchants ----

/** A merchant as the edits in hand leave it (merchants.py): how its lines are decided and what was said of it. */
interface MerchantAfter {
  key: string;
  answer: string; // every (one Line Item for every line), ask (each line asked about) or "" (nothing standing)
  line_item: string; // the one Line Item, or an asked merchant's guess
  filed: string; // what most of its lines are, as of the last run
  owner: string; // who its lines of an owned type are for, when that was said
  lines: number;
  total: number;
  first: string;
  last: string;
  open: number; // lines waiting in review
  byHand: number; // lines with an answer of their own
  byAnswer: number; // lines its standing answer decides or asks about (a rule or an order history may decide the rest)
  decided: string; // how most of its lines were decided
  merged: string[]; // the keys counted under it
  example: string;
  swept: string; // the day its answer was given over its lines' own
  taxUse: string; // the use its lines are asked about for taxes ("care"), "" when none are
  taxEligible: string; // what was said of the merchant: yes, no or "" (not said)
  taxWaiting: number; // the tax year's lines of its that wait to be marked, as of the last run
  type: string; // the type its lines are said to be, "" for none
  unrun: Unrun; // changed by an edit in hand
}

/**
 * The merchants (the Reports rows of merchants.table) with the edits in hand applied: how its lines are decided
 * (merchant, and a review answer for it), who they are for (owner), and keys merged into another or split off
 * again (merchant_merge). A merge moves the key's lines under the other at once; a key split off shows with no
 * lines until the next run counts them.
 */
function merchantsAfter(rows: Row[], edits: EditInHand[]): MerchantAfter[] {
  const out: Record<string, MerchantAfter> = {};
  const blank = (key: string): MerchantAfter => ({
    key,
    answer: "",
    line_item: "",
    filed: "",
    owner: "",
    lines: 0,
    total: 0,
    first: "",
    last: "",
    open: 0,
    byHand: 0,
    byAnswer: 0,
    decided: "",
    merged: [],
    example: "",
    swept: "",
    taxUse: "",
    taxEligible: "",
    taxWaiting: 0,
    type: "",
    unrun: "",
  });
  rows.forEach((r) => {
    out[r.key] = {
      ...blank(r.key),
      answer: r.answer || "",
      line_item: r.line_item || "",
      filed: r.filed || "",
      owner: r.owner || "",
      lines: Number(r.lines) || 0,
      total: Number(r.total) || 0,
      first: r.first || "",
      last: r.last || "",
      open: Number(r.open) || 0,
      byHand: Number(r.by_hand) || 0,
      byAnswer: Number(r.by_answer) || 0,
      decided: r.decided || "",
      merged: (r.merged || "").split(", ").filter(Boolean),
      example: r.example || "",
      swept: r.swept || "",
      taxUse: r.tax_use || "",
      taxEligible: r.tax_eligible || "",
      taxWaiting: Number(r.tax_waiting) || 0,
      type: r.type || "",
    };
  });
  const at = (key: string) => out[key] || (out[key] = blank(key));
  edits.forEach(({ edit, saved }) => {
    const key = String(edit.key || "").toUpperCase();
    if (!key) return;
    if (edit.kind === "merchant") {
      const m = at(key);
      m.answer = edit.answer === "none" ? "" : edit.answer;
      if (edit.answer !== "ask" || edit.line_item) m.line_item = edit.line_item || "";
      if (edit.sweep === "TRUE") m.byHand = 0;
    } else if (edit.kind === "payee") {
      const m = at(key);
      m.line_item = edit.line_item;
      if (m.answer !== "ask") m.answer = "every";
    } else if (edit.kind === "owner") at(key).owner = (edit.owner || "").toLowerCase();
    else if (edit.kind === "tax_eligible") at(key).taxEligible = edit.eligible || "";
    else if (edit.kind === "merchant_type") at(key).type = edit.type || "";
    else if (edit.kind === "merchant_merge") {
      const into = String(edit.same_as || "").toUpperCase();
      Object.keys(out).forEach((k) => {
        out[k].merged = out[k].merged.filter((x) => x !== key); // wherever it counted before
      });
      if (into && into !== key) {
        const from = at(key),
          to = at(into);
        to.lines += from.lines;
        to.total = Math.round((to.total + from.total) * 100) / 100;
        to.open += from.open;
        to.byHand += from.byHand;
        to.byAnswer += from.byAnswer;
        to.first = !to.first || (from.first && from.first < to.first) ? from.first : to.first;
        to.last = from.last > to.last ? from.last : to.last;
        to.merged = to.merged.concat([key], from.merged);
        to.unrun = unrunWith(to.unrun, saved);
        delete out[key];
        return;
      }
      at(key); // split off: listed with no lines until the next run counts them
    } else return;
    out[key].unrun = unrunWith(out[key].unrun, saved);
  });
  return Object.keys(out)
    .map((k) => out[k])
    .sort((a, b) => b.lines - a.lines || Math.abs(b.total) - Math.abs(a.total) || (a.key < b.key ? -1 : 1));
}

// ---- people ----

/** One of the household's people as the edits in hand leave them (people.py: the latest row stands). */
interface PersonAfter {
  id: string;
  name: string;
  role: string; // adult or child
  born: string; // YYYY-MM-DD, or "" when not given
  lineItems: string[]; // the line items that are theirs alone
  email: string; // where the weekly emails reach them, "" when they are sent none
  unrun: Unrun; // added or changed by an edit in hand
}

/** The people with the edits in hand applied, adults first and then the oldest first (people.in_force). */
function peopleAfter(people: Omit<PersonAfter, "unrun">[], edits: EditInHand[]): PersonAfter[] {
  const out: Record<string, PersonAfter> = {};
  people.forEach((p) => {
    out[p.id] = { ...p, unrun: "" };
  });
  edits.forEach(({ edit, saved }) => {
    if (edit.kind !== "person") return;
    if (edit.remove === "TRUE") delete out[edit.person_id];
    else
      out[edit.person_id] = {
        id: edit.person_id,
        name: (edit.name || "").trim(),
        role: edit.role,
        born: edit.birth_date || "",
        lineItems: lineItemsOf(edit.line_items || ""),
        // an edit that does not name the address leaves it as it stands (the ledger carries it)
        email: edit.email !== undefined ? edit.email : out[edit.person_id] ? out[edit.person_id].email : "",
        unrun: unrunWith(out[edit.person_id] ? out[edit.person_id].unrun : "", saved),
      };
  });
  const rank = (p: PersonAfter) => (p.role === "adult" ? "0" : "1") + (p.born ? "0" + p.born : "1") + p.name;
  return Object.keys(out)
    .map((k) => out[k])
    .sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
}

/** A line_items cell as its names, lower case, each once (people.line_items). */
function lineItemsOf(text: string): string[] {
  const out: string[] = [];
  text.split(",").forEach((n) => {
    const name = n.trim().toLowerCase();
    if (name && out.indexOf(name) < 0) out.push(name);
  });
  return out;
}

/** Whole years lived on a day, or null without a birth date or before it (people.age). Both YYYY-MM-DD. */
function ageOn(born: string, day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(born) || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < born) return null;
  return Number(day.slice(0, 4)) - Number(born.slice(0, 4)) - (day.slice(5) < born.slice(5) ? 1 : 0);
}

// ---- events ----

/** An event as the edits in hand leave it (owners.py: the latest row per event stands, a removed one goes). */
interface EventAfter {
  id: string;
  name: string;
  date: string; // its first day
  ends: string; // its last day, "" for an event of one day
  lines: number; // as the last run counted them
  total: number;
  byType: [string, number][];
  byLineItem: [string, number][];
  unrun: Unrun; // added or changed by an edit in hand, or lines tagged or untagged since the last run
  tagged: number; // lines an edit in hand tags with it
  untagged: number; // lines an edit in hand takes its tag off (was: the event each line had at the last run)
}

/**
 * The events with the edits in hand applied: an event edit adds one, renames or moves it, or takes it out; a
 * line's event edit counts toward the event it names. was: {txn_id: the event the line had at the last run},
 * for the lines the page knows, so a tag taken off is counted against its event.
 */
function eventsAfter(
  events: {
    id: string;
    name: string;
    date: string;
    ends?: string;
    lines: number;
    total: number;
    byType: [string, number][];
    byLineItem: [string, number][];
  }[],
  edits: EditInHand[],
  was: Record<string, string> = {},
): EventAfter[] {
  const out: Record<string, EventAfter> = {};
  events.forEach((e) => {
    out[e.id] = { ...e, ends: eventEnds(e.date, e.ends), unrun: "", tagged: 0, untagged: 0 };
  });
  edits.forEach(({ edit, saved }) => {
    if (edit.kind === "event") {
      const id = edit.event_id;
      if (edit.remove === "TRUE") delete out[id];
      else {
        const had = out[id];
        out[id] = {
          id,
          name: (edit.name || "").trim(),
          date: edit.date,
          // an edit from a page before events had a last day leaves it out: the event keeps the one it has
          ends: eventEnds(edit.date, edit.ends !== undefined ? edit.ends : had ? had.ends : ""),
          lines: had ? had.lines : 0,
          total: had ? had.total : 0,
          byType: had ? had.byType : [],
          byLineItem: had ? had.byLineItem : [],
          unrun: unrunWith(had ? had.unrun : "", saved),
          tagged: had ? had.tagged : 0,
          untagged: had ? had.untagged : 0,
        };
      }
    } else if (edit.kind === "line" && edit.field === "event") {
      const before = was[edit.txn_id] || "";
      if (edit.value === before) return;
      if (edit.value && out[edit.value]) {
        out[edit.value].tagged++;
        out[edit.value].unrun = unrunWith(out[edit.value].unrun, saved);
      }
      if (before && out[before]) {
        out[before].untagged++;
        out[before].unrun = unrunWith(out[before].unrun, saved);
      }
    }
  });
  return Object.keys(out)
    .map((k) => out[k])
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.name < b.name ? -1 : 1));
}

/** An event's last day as the lists keep it: "" when it has none or it is the day the event starts. */
function eventEnds(date: string, ends: string | undefined): string {
  const last = String(ends || "").slice(0, 10);
  return last > date ? last : "";
}

/** How many days an event spans, both ends counted: 1 for an event of one day. */
function eventDays(date: string, ends: string): number {
  const from = Date.parse(date);
  const to = Date.parse(ends || date);
  return isFinite(from) && isFinite(to) && to > from ? Math.round((to - from) / DAY_MS) + 1 : 1; // DAY_MS: budgetview.ts
}

/** The events to offer for a line dated day: the nearest in time first. A day inside an event's span is no
 * distance from it; outside, it is as far as the nearer end. Nearness only orders the offer: a line is tagged
 * by hand, and may be paid long before or after the days its event spans. */
function eventsNear<E extends { name: string; date: string; ends?: string }>(events: E[], day: string): E[] {
  const at = Date.parse(day) || 0;
  const far = (e: E): number => {
    const from = Date.parse(e.date) || 0;
    const to = Math.max(Date.parse(e.ends || "") || 0, from);
    return at < from ? from - at : at > to ? at - to : 0;
  };
  return events.slice().sort((a, b) => far(a) - far(b) || (a.name < b.name ? -1 : 1));
}

const AFTER_DAY = /^\d{4}-\d{2}-\d{2}$/;
const AFTER_NUMBER = /^([<>]?)\s*(\d+(?:\.\d+)?)$/;
const AFTER_FOUND: Record<string, boolean> = {
  present: true,
  detected: true,
  positive: true,
  absent: false,
  "not detected": false,
  negative: false,
};
const AFTER_TEST = /^[a-z][a-z0-9_]{0,40}$/;

// ---- home tests ----

interface HomeTestAfter extends HomeTest {
  unrun: Unrun;
  gone: boolean; // removed by an edit in hand: shown struck until the run
  target: string; // its home_test edit's target
}
interface HomeTestKindAfter extends HomeTestKind {
  unrun: Unrun;
}
interface HomeTestsAfter {
  tests: HomeTestAfter[];
  kinds: HomeTestKindAfter[];
}

/** hometests.name_of: a household kind's name from its key. */
function homeTestName(test: string): string {
  const words = test.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/** hometests.verdict. */
function homeTestVerdict(kind: HomeTestKind, result: string): string {
  const text = String(result).trim().toLowerCase();
  if (kind.found) return !(text in AFTER_FOUND) ? "unread" : AFTER_FOUND[text] ? "act" : "ok";
  const m = AFTER_NUMBER.exec(text);
  if (!m) return "unread";
  const value = Number(m[2]),
    below = m[1] === "<";
  if (kind.level == null) return "no level";
  const over = kind.inclusive ? value >= kind.level : value > kind.level;
  if (over && !(below && value <= kind.level)) return "act";
  if (kind.watch != null && value >= kind.watch && !below) return "watch";
  return "ok";
}

/** hometests.found_any. */
function homeTestFoundAny(kind: HomeTestKind, result: string): boolean {
  const m = AFTER_NUMBER.exec(String(result).trim().toLowerCase());
  return !!m && !kind.found && m[1] !== "<" && Number(m[2]) > 0;
}

/** A day so many months on, the month's last day when it has no such day (hometests._months_on). */
function monthsOn(day: string, months: number): string {
  const y = Number(day.slice(0, 4)),
    m = Number(day.slice(5, 7)),
    d = Number(day.slice(8, 10));
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12),
    month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(year).padStart(4, "0")}-${two(month)}-${two(Math.min(d, last))}`;
}

function homeTestKey(property: string, test: string, date: string, location: string): string {
  const place = String(location || "")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return `home_test|${property}|${String(test).trim().toLowerCase()}|${date}|${place}`;
}

/**
 * A home's readings and kinds after the edits in hand: readings added, corrected and removed (home_test), and
 * a kind's level, interval and name set (the kind's own record, home_test_kinds).
 * Every reading is judged again, and the newest of each test and place says when it is due.
 */
function homeTestsAfter(tests: HomeTest[], kinds: HomeTestKind[], edits: EditInHand[], today: string): HomeTestsAfter {
  const kindOf = new Map<string, HomeTestKindAfter>();
  kinds.forEach((k) => kindOf.set(k.test, { ...k, unrun: "" }));
  const kindFor = (test: string, saved: boolean | null): HomeTestKindAfter => {
    let k = kindOf.get(test);
    if (!k) {
      k = {
        test,
        name: homeTestName(test),
        unit: "",
        found: false,
        level: null,
        inclusive: false,
        watch: null,
        every: null,
        says: "",
        source: "",
        own: true,
        ownLevel: false,
        everyFound: null,
        checked: "",
        defaultLevel: null,
        defaultEvery: null,
        unrun: saved == null ? "" : unrunWith("", saved),
      };
      kindOf.set(test, k);
    }
    return k;
  };
  // a kind's own record (home_test_kinds) goes whole: what it names of the level, the interval and the name
  for (const { edit: e, saved } of edits) {
    if (e.kind !== "home_test_kind") continue;
    const test = String(e.test || "")
      .trim()
      .toLowerCase();
    if (!AFTER_TEST.test(test)) continue;
    const gone = e.remove === "yes";
    const said = (f: string) => (gone ? "" : String(e[f] ?? "").trim());
    const k = kindFor(test, saved);
    const level = said("level");
    if (level === "") {
      k.level = k.defaultLevel;
      k.ownLevel = false;
    } else if (!isNaN(Number(level))) {
      k.level = Number(level);
      k.ownLevel = true;
    }
    k.every = /^\d+$/.test(said("every")) && Number(said("every")) > 0 ? Number(said("every")) : k.defaultEvery;
    if (k.own) k.name = said("name") || homeTestName(test);
    k.unrun = unrunWith(k.unrun, saved);
  }
  const rows = new Map<string, HomeTestAfter>();
  const engine = new Map<string, HomeTest>();
  tests.forEach((t) => {
    const key = homeTestKey(t.property, t.test, t.date, t.location);
    engine.set(key, t);
    rows.set(key, { ...t, unrun: "", gone: false, target: key });
  });
  for (const { edit: e, saved } of edits) {
    if (e.kind !== "home_test") continue;
    const key = homeTestKey(e.property_id, e.test, e.date, e.location || "");
    const was = rows.get(key);
    if (e.remove === "yes") {
      if (was) {
        was.gone = true;
        was.unrun = unrunWith(was.unrun, saved);
      }
      continue;
    }
    rows.set(key, {
      property: e.property_id,
      test: String(e.test).trim().toLowerCase(),
      name: "",
      location: String(e.location || "")
        .split(/\s+/)
        .filter(Boolean)
        .join(" "),
      date: e.date,
      result: String(e.result).trim(),
      unit: String(e.unit || "").trim(),
      verdict: "",
      level: null,
      by: String(e.by || "").trim(),
      link: String(e.link || "").trim(),
      note: String(e.note || "").trim(),
      latest: false,
      nextDue: "",
      due: false,
      unrun: unrunWith(was ? was.unrun : "", saved),
      gone: false,
      target: key,
    });
  }
  const out = Array.from(rows.values());
  const series = (r: { property: string; test: string; location: string }) =>
    [r.property, r.test, r.location.toLowerCase()].join("|");
  // only what an edit in hand reaches is worked out again: a series it adds to or takes from, and every reading
  // of a kind whose level, interval or name it sets. The rest stays as the last run left it, its day included.
  const reached = new Set<string>();
  out.forEach((r) => {
    if (r.unrun) reached.add(series(r));
  });
  const again = (r: HomeTestAfter) => reached.has(series(r)) || !!(kindOf.get(r.test) && kindOf.get(r.test)!.unrun);
  const standing = out.filter((r) => !r.gone && again(r));
  standing.forEach((r) => {
    const kind = kindFor(r.test, null);
    r.name = kind.name;
    r.unit = kind.unit || r.unit;
    r.verdict = homeTestVerdict(kind, r.result);
    r.level = kind.level;
    r.latest = false;
    r.nextDue = "";
    r.due = false;
  });
  const order = (a: HomeTestAfter, b: HomeTestAfter) =>
    series(a) < series(b) ? -1 : series(a) > series(b) ? 1 : a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  standing.sort(order);
  standing.forEach((r, i) => {
    const next = standing[i + 1];
    if (next && series(next) === series(r)) return;
    r.latest = true;
    const kind = kindFor(r.test, null);
    let every = kind.every;
    if (kind.everyFound && homeTestFoundAny(kind, r.result)) every = Math.min(every || kind.everyFound, kind.everyFound);
    if (!every || !AFTER_DAY.test(r.date)) return;
    r.nextDue = monthsOn(r.date, every);
    r.due = r.nextDue <= today.slice(0, 10);
  });
  // a reading no edit names still changes when its kind does, or a newer reading takes its place as the latest
  const any = unrunOf(edits.filter((e) => e.edit.kind === "home_test" || e.edit.kind === "home_test_kind"));
  standing.forEach((r) => {
    const was = engine.get(r.target);
    if (r.unrun || !was) return;
    if (
      was.verdict !== r.verdict ||
      was.latest !== r.latest ||
      was.nextDue !== r.nextDue ||
      was.due !== r.due ||
      was.name !== r.name
    )
      r.unrun = any;
  });
  out.sort(order);
  return { tests: out, kinds: Array.from(kindOf.values()) };
}

// ---- medical ----

interface MedicalAfter {
  page: MedicalPage;
  lines: Record<string, Unrun>; // by transaction: the lines an edit in hand changed
  gone: Record<string, string>; // by transaction: the Line Item a line moves to, out of the medical ones
  unrun: Unrun; // whether any figure rests on an edit in hand
}

/** medical.stand. */
function medicalStand(status: string, when: string, documented: boolean, established: string, deducted: string[]): string {
  if (status === "fsa") return "claimed from the FSA";
  if (status === "hsa") return "paid back from the HSA";
  if (status === "other") return "paid back another way";
  if (established && when < established) return "before the HSA was established";
  if (deducted.indexOf(when.slice(0, 4)) >= 0) return "its year's return deducted medical expenses";
  return documented ? "documented" : "needs papers";
}

/** Whether a line's papers are enough: a bill or a receipt and, unless no plan was billed, an EOB. */
function medicalDocumented(papers: MedicalPaper[], insurance: string): boolean {
  const have = (kind: string) => papers.some((p) => p.kind === kind);
  return (have("bill") || have("receipt")) && (have("eob") || insurance === "none");
}

function medicalYearOf(year: string): MedicalYear {
  return {
    year,
    paid: 0,
    refunds: 0,
    fsaReimbursed: 0,
    fsaMarked: 0,
    fsaUnmatched: 0,
    hsaMarked: 0,
    hsaWithdrawn: 0,
    other: 0,
    out: 0,
    needsPapers: 0,
    documented: 0,
    withdrawable: 0,
    oopPaid: 0,
    oopMax: 0,
  };
}

/**
 * The Medical part after the edits in hand: where each line stands (medical_line), its papers
 * (medical_document), and the day the HSA was established and the plan's maximum (the hsa_established and
 * out_of_pocket_max settings); then every line's standing and every year's sums again, as medical.build has them.
 */
function medicalAfter(page: MedicalPage, edits: EditInHand[]): MedicalAfter {
  const mine = edits.filter(
    (e) =>
      e.edit.kind === "medical_line" ||
      e.edit.kind === "medical_document" ||
      (e.edit.kind === "line" && e.edit.field === "line_item" && page.line_items.length > 0) ||
      (e.edit.kind === "parameter" && (e.edit.key === "hsa_established" || e.edit.key === "out_of_pocket_max")),
  );
  if (!mine.length) return { page, lines: {}, gone: {}, unrun: "" };
  const lines = page.lines.map((l) => ({ ...l, papers: l.papers.slice() }));
  const byTxn = new Map(lines.map((l) => [l.txn, l]));
  const marks: Record<string, Unrun> = {};
  const gone: Record<string, string> = {};
  let established = page.established,
    oopMax = page.total ? page.total.oopMax : 0;
  for (const { edit: e, saved } of mine) {
    if (e.kind === "parameter") {
      const value = String(e.value ?? "").trim();
      if (e.key === "hsa_established") established = AFTER_DAY.test(value) ? value : "";
      else oopMax = value !== "" && !isNaN(Number(value)) ? Number(value) : 0;
      continue;
    }
    const l = byTxn.get(e.txn_id);
    if (!l) continue;
    marks[l.txn] = unrunWith(marks[l.txn] || "", saved);
    if (e.kind === "line") {
      // moved to a Line Item that is not medical, the line leaves; moved among them, it stays as it is
      const to = String(e.value).trim().toLowerCase();
      if (page.line_items.indexOf(to) < 0) gone[l.txn] = to;
      else delete gone[l.txn];
      continue;
    }
    if (e.kind === "medical_line") {
      l.status = ["open", "fsa", "hsa", "other"].indexOf(e.status) >= 0 ? e.status : "open";
      l.serviceDate = String(e.service_date || "").trim();
      l.person = String(e.person || "").trim();
      l.insurance = String(e.insurance || "").trim();
      l.reimbursedOn = l.status === "hsa" ? String(e.reimbursed_on || "").trim() : "";
      if (e.note) l.note = e.note;
    } else {
      const link = String(e.link).trim();
      l.papers = l.papers.filter((p) => p.link !== link);
      if (e.document !== "removed") l.papers.push({ kind: e.document, link, date: String(e.date || "") });
    }
  }
  const cents = (n: number) => Math.round(n * 100) / 100;
  const years = new Map<string, MedicalYear>();
  const yearOf = (y: string) => {
    if (!years.has(y)) years.set(y, medicalYearOf(y));
    return years.get(y)!;
  };
  // what the books alone decide stays as the engine has it: money back, the HSA's withdrawals, the year so far
  page.years.forEach((y) => {
    const mineY = yearOf(y.year);
    mineY.refunds = y.refunds;
    mineY.fsaReimbursed = y.fsaReimbursed;
    mineY.hsaWithdrawn = y.hsaWithdrawn;
    mineY.oopPaid = y.oopPaid;
    mineY.oopMax = y.year === page.year ? oopMax : y.oopMax;
  });
  let oopLeft = 0; // this year's payments that leave the Line Items the plan's maximum counts
  lines.forEach((l) => {
    const when = AFTER_DAY.test(l.serviceDate) ? l.serviceDate : l.date;
    l.year = when.slice(0, 4);
    l.documented = medicalDocumented(l.papers, l.insurance);
    l.stands = medicalStand(l.status, when, l.documented, established, page.deducted);
    if (gone[l.txn] !== undefined) {
      const counted = l.line_item.split(", ").some((c) => page.oopLineItems.indexOf(c) >= 0);
      if (counted && l.date.slice(0, 4) === page.year && page.oopLineItems.indexOf(gone[l.txn]) < 0) oopLeft += l.paid;
      return;
    }
    const y = yearOf(l.year);
    y.paid += l.paid;
    if (l.status === "hsa") yearOf((l.reimbursedOn || when).slice(0, 4)).hsaMarked += l.paid;
    else if (l.status === "fsa") y.fsaMarked += l.paid;
    else if (l.status === "other") y.other += l.paid;
    else if (l.stands === "documented") y.documented += l.paid;
    else if (l.stands === "needs papers") y.needsPapers += l.paid;
    else y.out += l.paid;
  });
  const total = medicalYearOf("all");
  const fields = Object.keys(total).filter((k) => k !== "year") as (keyof Omit<MedicalYear, "year">)[];
  const list = Array.from(years.values()).sort((a, b) => (a.year < b.year ? 1 : -1));
  list.forEach((y) => {
    y.fsaUnmatched = Math.max(y.fsaReimbursed - y.fsaMarked, 0);
    fields.forEach((k) => {
      y[k] = cents(y[k]);
      total[k] = cents(total[k] + y[k]);
    });
  });
  total.withdrawable = cents(Math.max(total.documented - total.refunds - total.fsaUnmatched, 0));
  total.oopPaid = cents((page.total ? page.total.oopPaid : 0) - oopLeft);
  total.oopMax = oopMax;
  if (years.has(page.year)) years.get(page.year)!.oopPaid = cents(years.get(page.year)!.oopPaid - oopLeft);
  lines.sort((a, b) => b.date.localeCompare(a.date) || a.txn.localeCompare(b.txn));
  // a line no edit names still changes when the day the HSA was established does
  const any = unrunOf(mine);
  const was = new Map(page.lines.map((l) => [l.txn, l]));
  lines.forEach((l) => {
    if (!marks[l.txn] && was.get(l.txn)!.stands !== l.stands) marks[l.txn] = any;
  });
  return { page: { ...page, lines, years: list, total, established }, lines: marks, gone, unrun: any };
}

// ---- home projects ----

interface ProjectEventAfter extends ProjectEvent {
  unrun: Unrun;
  gone: boolean; // removed by an edit in hand: shown struck until the run
  target: string; // its edit's target
}
interface HomeProjectAfter extends HomeProject {
  unrun: Unrun;
}
interface HomeProjectsAfter {
  events: ProjectEventAfter[];
  projects: HomeProjectAfter[];
  /** What the edits in hand add to the books' sums: capital work, energy work less its credits, repairs' cost. */
  change: { capital: number; energy: number; repairs: number };
  unrun: Unrun;
}

/** house._project_key. */
function projectKeyOf(name: string): string {
  return String(name).split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}

/**
 * A home's projects after the edits in hand: payments added, corrected and removed (improvement) and papers
 * (project_document), then each project's sums and where it stands again, as house.project_events and
 * house.projects have them.
 */
function homeProjectsAfter(
  events: ProjectEvent[],
  projects: HomeProject[],
  edits: EditInHand[],
  property: string,
): HomeProjectsAfter {
  const mine = edits.filter(
    (e) => (e.edit.kind === "improvement" || e.edit.kind === "project_document") && e.edit.property_id === property,
  );
  const targetOf = (e: ProjectEvent) =>
    e.event === "payment"
      ? editTarget({ kind: "improvement", property_id: property, date: e.date, description: e.description } as Edit)
      : editTarget({ kind: "project_document", property_id: property, link: e.link } as Edit);
  const books = events.filter((e) => e.property === property);
  const rows = new Map<string, ProjectEventAfter>();
  books.forEach((e) => rows.set(targetOf(e), { ...e, unrun: "", gone: false, target: targetOf(e) }));
  const cents = (n: number) => Math.round(n * 100) / 100;
  const num = (text: string | undefined) =>
    text === undefined || String(text).trim() === "" || isNaN(Number(text)) ? null : Number(text);
  for (const { edit: e, saved } of mine) {
    const target = editTarget(e as unknown as Edit);
    const was = rows.get(target);
    const unrun = unrunWith(was ? was.unrun : "", saved);
    if (e.work === "removed" || e.document === "removed") {
      if (was) {
        was.gone = true;
        was.unrun = unrun;
      }
      continue;
    }
    if (e.kind === "improvement") {
      const cost = num(e.cost) || 0,
        credit = num(e.credit) || 0;
      rows.set(target, {
        property,
        project: String(e.project || "").trim() || e.description,
        date: e.date,
        event: "payment",
        kind: String(e.work).trim(),
        description: e.description,
        amount: cents(cost),
        credit: cents(credit),
        basisAdded: cents(e.work === "capital" ? cost : e.work === "energy_credit" ? cost - credit : 0),
        link: String(e.receipt || ""),
        note: String(e.note || ""),
        unrun,
        gone: false,
        target,
      });
    } else {
      const amount = num(e.amount);
      rows.set(target, {
        property,
        project: String(e.project).trim(),
        date: e.date,
        event: "document",
        kind: String(e.document).trim(),
        description: String(e.vendor || "").trim(),
        amount: amount == null ? null : cents(amount),
        credit: 0,
        basisAdded: 0,
        link: String(e.link).trim(),
        note: String(e.note || ""),
        unrun,
        gone: false,
        target,
      });
    }
  }
  const out = Array.from(rows.values());
  const order = (a: ProjectEvent, b: ProjectEvent) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : a.event === b.event ? 0 : a.event === "document" ? -1 : 1;
  out.sort(order);
  // a project's name is the one first written, whatever the capitals and spacing of the others
  const names = new Map<string, string>();
  out.forEach((r) => {
    if (r.gone) return;
    const key = projectKeyOf(r.project);
    if (!names.has(key)) names.set(key, String(r.project).split(/\s+/).filter(Boolean).join(" "));
    r.project = names.get(key)!;
  });
  const any = unrunOf(mine);
  const summed: HomeProjectAfter[] = [];
  const was = new Map(projects.filter((p) => p.property === property).map((p) => [projectKeyOf(p.project), p]));
  names.forEach((name, key) => {
    const g = out.filter((r) => !r.gone && projectKeyOf(r.project) === key);
    const amounts = (kind: string) =>
      g.filter((r) => r.event === "document" && r.kind === kind && r.amount != null).map((r) => r.amount as number);
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    const quotes = amounts("quote"),
      agreed = sum(amounts("contract")),
      invoiced = sum(amounts("invoice"));
    const paid = g.filter((r) => r.event === "payment");
    const spent = sum(paid.map((r) => r.amount || 0));
    const owed = invoiced || agreed;
    const p: HomeProjectAfter = {
      property,
      project: name,
      status: !paid.length ? "planned" : owed && spent < owed - 0.005 ? "under way" : "paid",
      first: g.reduce((m, r) => (r.date < m ? r.date : m), g[0].date),
      last: g.reduce((m, r) => (r.date > m ? r.date : m), g[0].date),
      quotedLow: quotes.length ? cents(Math.min(...quotes)) : null,
      quotedHigh: quotes.length ? cents(Math.max(...quotes)) : null,
      agreed: agreed ? cents(agreed) : null,
      invoiced: invoiced ? cents(invoiced) : null,
      paid: cents(spent),
      basisAdded: cents(sum(paid.map((r) => r.basisAdded))),
      unrun: "",
    };
    const old = was.get(key);
    const same =
      old &&
      old.status === p.status &&
      old.quotedLow === p.quotedLow &&
      old.quotedHigh === p.quotedHigh &&
      old.agreed === p.agreed &&
      old.invoiced === p.invoiced &&
      old.paid === p.paid &&
      old.basisAdded === p.basisAdded;
    if (!same) p.unrun = any;
    summed.push(p);
  });
  const basis = (list: ProjectEvent[], kind: string, cost: boolean) =>
    list.filter((r) => r.event === "payment" && r.kind === kind).reduce((a, r) => a + (cost ? r.amount || 0 : r.basisAdded), 0);
  const standing = out.filter((r) => !r.gone);
  return {
    events: out,
    projects: summed,
    change: {
      capital: cents(basis(standing, "capital", false) - basis(books, "capital", false)),
      energy: cents(basis(standing, "energy_credit", false) - basis(books, "energy_credit", false)),
      repairs: cents(basis(standing, "repair", true) - basis(books, "repair", true)),
    },
    unrun: any,
  };
}
