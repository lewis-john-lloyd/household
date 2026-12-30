import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The page's own code, as it runs there: the modules share one script.
const read = (name: string) => readFileSync(join(__dirname, "..", "src", name + ".js"), "utf8");
const page = new Function(
  ["shape", "lines", "budgetview", "edits", "wealth", "medical", "afteredits"].map(read).join("\n") +
    "\nreturn { homePage, medicalPage, medicalAfter, homeTestsAfter, homeProjectsAfter, monthsOn, eventsAfter, eventsNear, eventDays, eventEnds, peopleAfter, ageOn, merchantsAfter, inSavedOrder, orderKeys };",
)() as {
  homePage: (tabs: Record<string, unknown[][]>) => HomePage;
  medicalPage: (tabs: Record<string, unknown[][]>) => MedicalPage;
  medicalAfter: (page: MedicalPage, edits: EditInHand[]) => MedicalAfter;
  homeTestsAfter: (tests: HomeTest[], kinds: HomeTestKind[], edits: EditInHand[], today: string) => HomeTestsAfter;
  homeProjectsAfter: (
    events: ProjectEvent[],
    projects: HomeProject[],
    edits: EditInHand[],
    property: string,
  ) => HomeProjectsAfter;
  monthsOn: (day: string, months: number) => string;
  eventsAfter: (
    events: (Omit<EventAfter, "unrun" | "tagged" | "untagged" | "ends"> & { ends?: string })[],
    edits: EditInHand[],
    was?: Record<string, string>,
  ) => EventAfter[];
  eventsNear: <E extends { name: string; date: string; ends?: string }>(events: E[], day: string) => E[];
  eventDays: (date: string, ends: string) => number;
  eventEnds: (date: string, ends: string | undefined) => string;
  peopleAfter: (people: Omit<PersonAfter, "unrun">[], edits: EditInHand[]) => PersonAfter[];
  ageOn: (born: string, day: string) => number | null;
  merchantsAfter: (rows: Record<string, string>[], edits: EditInHand[]) => MerchantAfter[];
  inSavedOrder: (keys: string[], saved: string[] | undefined) => string[];
  orderKeys: (value: string) => string[];
};
const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "tests", "fixtures", name), "utf8"));
const inHand = (edits: Record<string, string>[], saved: boolean): EditInHand[] => edits.map((edit) => ({ edit, saved }));

test("medical: the page works the Transactions and sums out after the edits as the engine does, from the fixture both check", () => {
  // tests/fixtures/medical_after_edits.json: written and checked by tests/test_after_edits.py
  const doc = fixture("medical_after_edits.json");
  const before = page.medicalPage(doc.before),
    want = page.medicalPage(doc.after);
  const got = page.medicalAfter(before, inHand(doc.edits, false));
  const line = (l: MedicalLine) => ({
    txn: l.txn,
    year: l.year,
    status: l.status,
    stands: l.stands,
    documented: l.documented,
    person: l.person,
    insurance: l.insurance,
    serviceDate: l.serviceDate,
    reimbursedOn: l.reimbursedOn,
    paid: l.paid,
    papers: l.papers.map((p) => p.kind + " " + p.link).sort(),
  });
  assert.deepEqual(got.page.lines.filter((l) => got.gone[l.txn] === undefined).map(line), want.lines.map(line));
  assert.deepEqual(got.gone, { m6: "food" }); // moved to a Line Item that is not medical: it leaves the sums
  // each year's sums, and the total (a year left with nothing is no row in the engine's table)
  const any = (y: MedicalYear) => Object.values(y).some((v) => typeof v === "number" && v !== 0);
  assert.deepEqual(got.page.years.filter(any), want.years.filter(any));
  assert.deepEqual(got.page.total, want.total);
  assert.equal(got.page.established, want.established);
  // every line an edit names is marked, and those it reaches without naming (the HSA's day moved)
  assert.deepEqual(Object.keys(got.lines).sort(), ["m1", "m10", "m2", "m3", "m4", "m6", "m7", "m9"]);
  assert.equal(got.unrun, "staged");
  assert.equal(page.medicalAfter(before, inHand(doc.edits, true)).unrun, "saved");
  // nothing in hand: the page is the engine's, untouched
  assert.equal(page.medicalAfter(before, []).page, before);
});

test("home tests: the page judges the readings after the edits as the engine does, from the fixture both check", () => {
  // tests/fixtures/home_tests_after_edits.json: written and checked by tests/test_after_edits.py
  const doc = fixture("home_tests_after_edits.json");
  const before = page.homePage(doc.before),
    want = page.homePage(doc.after);
  const got = page.homeTestsAfter(before.tests, before.testKinds, inHand(doc.edits, false), doc.today);
  const reading = (t: HomeTest) => ({ ...t, location: t.location.toLowerCase(), note: "" });
  const strip = (t: HomeTestAfter) => {
    const { unrun, gone, target, ...rest } = t;
    (void unrun, gone, target);
    return reading(rest);
  };
  const key = (t: HomeTest) => [t.test, t.location.toLowerCase(), t.date].join("|");
  const sorted = <T extends HomeTest>(list: T[]) => list.slice().sort((a, b) => (key(a) < key(b) ? -1 : 1));
  assert.deepEqual(sorted(got.tests.filter((t) => !t.gone)).map(strip), sorted(want.tests).map(reading));
  assert.deepEqual(
    got.tests.filter((t) => t.gone).map(key),
    ["radon|basement|1999-01-10"], // kept to show struck until the run
  );
  const kind = (k: HomeTestKind) => ({ ...k });
  const kinds = (list: HomeTestKind[]) =>
    list
      .slice()
      .sort((a, b) => (a.test < b.test ? -1 : 1))
      .map(kind);
  assert.deepEqual(
    kinds(
      got.kinds.map((k) => {
        const { unrun, ...rest } = k;
        void unrun;
        return rest;
      }),
    ),
    kinds(want.testKinds),
  );
  // the readings an edit reaches are marked: the series it adds to, and every reading of a kind it sets
  const marked = got.tests.filter((t) => t.unrun).map(key);
  assert.ok(marked.includes("radon|upstairs|2000-01-10")); // judged by the household's own level now
  assert.ok(!marked.includes("water_nitrate||2000-05-01")); // nothing reaches it: as the last run left it
  assert.equal(page.homeTestsAfter(before.tests, before.testKinds, [], doc.today).tests.filter((t) => t.unrun).length, 0);
});

test("a day so many months on keeps to the month's last day", () => {
  assert.equal(page.monthsOn("2000-01-31", 1), "2000-02-29");
  assert.equal(page.monthsOn("2001-01-31", 1), "2001-02-28");
  assert.equal(page.monthsOn("2000-12-15", 12), "2001-12-15");
  assert.equal(page.monthsOn("2000-10-31", 2), "2000-12-31");
  assert.equal(page.monthsOn("2000-03-31", 60), "2005-03-31");
});

test("home projects: payments and papers in hand move each project's sums, where it stands and the basis", () => {
  const event = (project: string, date: string, kind: string, what: string, amount: number, link: string): ProjectEvent => ({
    property: "willow",
    project,
    date,
    event: kind === "capital" || kind === "repair" ? "payment" : "document",
    kind,
    description: what,
    amount,
    credit: 0,
    basisAdded: kind === "capital" ? amount : 0,
    link,
    note: "",
  });
  const events = [
    event("Deck", "2001-02-01", "quote", "Acme Widgets", 100, "https://example.test/q"),
    event("Deck", "2001-02-20", "invoice", "Acme Widgets", 100, "https://example.test/i"),
    event("Deck", "2001-03-01", "capital", "Deposit", 90, "t7"),
    event("Gutters", "2001-04-01", "repair", "Gutters", 40, ""),
  ];
  const deck: HomeProject = {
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
  };
  const nothing = page.homeProjectsAfter(events, [deck], [], "willow");
  assert.equal(nothing.projects[0].unrun, ""); // the books' sums, worked out again, are the books'
  assert.deepEqual(nothing.change, { capital: 0, energy: 0, repairs: 0 });
  const edits = inHand(
    [
      {
        kind: "improvement",
        property_id: "willow",
        date: "2001-05-02",
        description: "Final",
        work: "capital",
        cost: "60",
        project: "deck",
      },
      { kind: "improvement", property_id: "willow", date: "2001-04-01", description: "Gutters", work: "removed" },
      {
        kind: "project_document",
        property_id: "willow",
        project: "Deck",
        date: "2001-02-10",
        document: "quote",
        link: "https://example.test/q2",
        amount: "80",
      },
      { kind: "improvement", property_id: "elm", date: "2001-05-02", description: "Fence", work: "capital", cost: "70" },
    ],
    true,
  );
  const got = page.homeProjectsAfter(events, [deck], edits, "willow");
  assert.equal(got.projects.length, 1); // the gutters are gone, and another home's work is not this one's
  const p = got.projects[0];
  assert.deepEqual(
    [p.project, p.status, p.quotedLow, p.quotedHigh, p.invoiced, p.paid, p.basisAdded, p.unrun],
    ["Deck", "paid", 80, 100, 100, 150, 150, "saved"],
  );
  assert.deepEqual(got.change, { capital: 60, energy: 0, repairs: -40 });
  assert.deepEqual(
    got.events.filter((e) => e.gone).map((e) => e.description),
    ["Gutters"],
  );
  assert.equal(got.events.filter((e) => e.description === "Final")[0].project, "Deck"); // "deck" is Deck
});

test("a saved order puts the tabs it names first and leaves the rest as built", () => {
  const built = ["a", "b", "c", "d"];
  assert.deepEqual(page.inSavedOrder(built, undefined), built);
  assert.deepEqual(page.inSavedOrder(built, ["c", "a"]), ["c", "a", "b", "d"]); // b and d were added since, or never moved
  assert.deepEqual(page.inSavedOrder(built, ["d", "gone", "d", "b"]), ["d", "b", "a", "c"]); // a tab no longer there, and one named twice
  assert.deepEqual(page.orderKeys(" edit:review ,search,, edit:events "), ["edit:review", "search", "edit:events"]);
  assert.deepEqual(page.orderKeys(""), []);
});

test("merchants: an answer changed, a key merged or split off shows at once, most Transactions first", () => {
  const row = (key: string, more: Record<string, string>) => ({
    key,
    answer: "",
    line_item: "",
    lines: "0",
    total: "0",
    ...more,
  });
  const ran = [
    row("ACME GROCER", {
      answer: "every",
      line_item: "food",
      lines: "40",
      total: "-900",
      first: "2001-01-05",
      last: "2001-06-01",
      by_hand: "3",
    }),
    row("QUILL & INK", {
      answer: "ask",
      line_item: "hobby",
      lines: "6",
      total: "-60",
      first: "2001-02-01",
      last: "2001-03-01",
      merged: "QUILLINK ONLINE",
    }),
    row("WILLOW ST", { filed: "household", lines: "2", total: "-20", first: "2001-01-01", last: "2001-01-09", open: "1" }),
  ];
  assert.deepEqual(
    page.merchantsAfter(ran, []).map((m) => [m.key, m.answer, m.lines, m.merged.join("+"), m.unrun]),
    [
      ["ACME GROCER", "every", 40, "", ""],
      ["QUILL & INK", "ask", 6, "QUILLINK ONLINE", ""],
      ["WILLOW ST", "", 2, "", ""],
    ],
  );
  const got = page.merchantsAfter(
    ran,
    inHand(
      [
        { kind: "merchant", key: "ACME GROCER", answer: "ask" }, // asked line by line: the Line Item stays as the guess
        { kind: "merchant", key: "QUILL & INK", answer: "every", line_item: "gifts", sweep: "TRUE" },
        { kind: "owner", key: "quill & ink", owner: "Kids" },
        { kind: "merchant_merge", key: "WILLOW ST", same_as: "QUILL & INK" },
        { kind: "merchant_merge", key: "QUILLINK ONLINE", same_as: "" },
        { kind: "payee", key: "PAGE TURNER BOOKS", line_item: "media" },
        { kind: "merchant_type", key: "ACME GROCER", type: "food" },
      ],
      false,
    ),
  );
  assert.deepEqual(
    got.map((m) => [m.key, m.answer, m.line_item, m.owner, m.lines, m.total, m.first, m.merged.join("+"), m.unrun]),
    [
      ["ACME GROCER", "ask", "food", "", 40, -900, "2001-01-05", "", "staged"],
      ["QUILL & INK", "every", "gifts", "kids", 8, -80, "2001-01-01", "WILLOW ST", "staged"],
      ["PAGE TURNER BOOKS", "every", "media", "", 0, 0, "", "", "staged"],
      ["QUILLINK ONLINE", "", "", "", 0, 0, "", "", "staged"],
    ],
  );
  assert.equal(got[0].type, "food"); // what its lines are said to be
  const none = page.merchantsAfter(ran, inHand([{ kind: "merchant", key: "ACME GROCER", answer: "none" }], true))[0];
  assert.deepEqual([none.answer, none.line_item, none.unrun], ["", "", "saved"]);
});

test("people: one added, changed or removed shows at once, adults first and then the oldest", () => {
  const ran = [
    { id: "sam", name: "Sam", role: "child", born: "2001-02-03", lineItems: ["kids"], email: "" },
    { id: "alex", name: "Alex", role: "adult", born: "", lineItems: [], email: "alex@example.com" },
  ];
  assert.deepEqual(
    page.peopleAfter(ran, []).map((p) => [p.id, p.unrun]),
    [
      ["alex", ""],
      ["sam", ""],
    ],
  );
  const added = {
    kind: "person",
    person_id: "partner",
    name: "Partner",
    role: "adult",
    birth_date: "1970-01-01",
    line_items: "Hobby, hobby",
  };
  const renamed = { kind: "person", person_id: "sam", name: "Sammy", role: "child", birth_date: "2001-02-03" };
  assert.deepEqual(
    page
      .peopleAfter(ran, inHand([added], false).concat(inHand([renamed], true)))
      .map((p) => [p.id, p.name, p.lineItems.join("+"), p.unrun]),
    [
      ["partner", "Partner", "hobby", "staged"],
      ["alex", "Alex", "", ""],
      ["sam", "Sammy", "", "saved"],
    ],
  );
  const removed = { kind: "person", person_id: "alex", name: "Alex", role: "adult", remove: "TRUE" };
  assert.deepEqual(
    page.peopleAfter(ran, inHand([removed], false)).map((p) => p.id),
    ["sam"],
  );
  assert.equal(page.ageOn("2001-02-03", "2014-02-02"), 12);
  assert.equal(page.ageOn("2001-02-03", "2014-02-03"), 13); // the birthday itself
  assert.equal(page.ageOn("2001-02-03", "2001-01-01"), null);
  assert.equal(page.ageOn("", "2014-02-03"), null);
});

test("events: one added, renamed or removed shows at once, and Transactions tagged since the last run are counted apart", () => {
  const ran = [
    { id: "lake", name: "Lake", date: "2026-07-04", lines: 3, total: 300, byType: [], byLineItem: [] },
    { id: "fair", name: "Fair", date: "2026-08-01", lines: 1, total: 20, byType: [], byLineItem: [] },
  ];
  const got = page.eventsAfter(
    ran,
    [
      ...inHand([{ kind: "event", event_id: "lake", name: "The lake", date: "2026-07-05" }], true),
      ...inHand(
        [
          { kind: "event", event_id: "fair", name: "Fair", date: "2026-08-01", remove: "TRUE" },
          { kind: "event", event_id: "2026-09-01_camp", name: "Camp", date: "2026-09-01" },
          { kind: "line", txn_id: "t1", field: "event", value: "2026-09-01_camp" },
          { kind: "line", txn_id: "t2", field: "event", value: "lake" },
          { kind: "line", txn_id: "t3", field: "event", value: "" }, // was the lake's
          { kind: "line", txn_id: "t4", field: "event", value: "lake" }, // already was: nothing changes
          { kind: "line", txn_id: "t5", field: "owner", value: "kids" }, // not about an event
        ],
        false,
      ),
    ],
    { t3: "lake", t4: "lake" },
  );
  assert.deepEqual(
    got.map((e) => [e.id, e.name, e.date, e.lines, e.total, e.tagged, e.untagged, e.unrun]),
    [
      ["2026-09-01_camp", "Camp", "2026-09-01", 0, 0, 1, 0, "staged"],
      ["lake", "The lake", "2026-07-05", 3, 300, 1, 1, "staged"], // saved, then touched by a staged tag
    ],
  );
  assert.deepEqual(
    page.eventsAfter(ran, inHand([{ kind: "event", event_id: "lake", name: "L", date: "2026-07-04" }], true))[1].unrun,
    "saved",
  );
  assert.deepEqual(
    page.eventsAfter(ran, []).map((e) => [e.id, e.unrun]),
    [
      ["fair", ""],
      ["lake", ""],
    ],
  ); // newest first
  // offered for a line by how near its day they are
  assert.deepEqual(
    page.eventsNear(ran, "2026-07-30").map((e) => e.id),
    ["fair", "lake"],
  );
  assert.deepEqual(
    page.eventsNear(ran, "2026-01-01").map((e) => e.id),
    ["lake", "fair"],
  );
});

test("events: an event spans its first day to its last, and a Transaction dated inside the span is no distance from it", () => {
  const ran = [
    { id: "lake", name: "Lake", date: "2026-07-04", ends: "2026-07-20", lines: 0, total: 0, byType: [], byLineItem: [] },
    { id: "fair", name: "Fair", date: "2026-07-22", lines: 0, total: 0, byType: [], byLineItem: [] },
  ];
  // the 19th is a day of the lake, though the fair's one day is nearer than the lake's first
  assert.deepEqual(
    page.eventsNear(ran, "2026-07-19").map((e) => e.id),
    ["lake", "fair"],
  );
  // outside both, the nearer end decides: the lake's last day is nearer the 21st than its first would be
  assert.deepEqual(
    page.eventsNear(ran, "2026-07-21").map((e) => e.id),
    ["fair", "lake"], // a tie at one day each, then by name
  );
  assert.deepEqual(
    page.eventsNear(ran, "2026-08-30").map((e) => e.id),
    ["fair", "lake"],
  );
  assert.equal(page.eventDays("2026-07-04", "2026-07-20"), 17); // both ends counted
  assert.equal(page.eventDays("2026-07-04", ""), 1);
  assert.equal(page.eventEnds("2026-07-04", "2026-07-04"), ""); // the same day is an event of one day
  assert.equal(page.eventEnds("2026-07-04", undefined), "");
  // an edit that gives a last day sets it, one from a page before events had one keeps what the event has, and
  // one that blanks it makes the event one day
  const edit = (more: Record<string, string>) =>
    page.eventsAfter(ran, inHand([{ kind: "event", event_id: "lake", name: "Lake", date: "2026-07-04", ...more }], false));
  const lake = (es: EventAfter[]) => es.filter((e) => e.id === "lake")[0].ends;
  assert.equal(lake(page.eventsAfter(ran, [])), "2026-07-20");
  assert.equal(lake(edit({ ends: "2026-07-06" })), "2026-07-06");
  assert.equal(lake(edit({})), "2026-07-20");
  assert.equal(lake(edit({ ends: "" })), "");
});

// The three below are held to the engine: tests/test_after_edits.py works out each list before and after the
// edits and writes both, and the page's own working of the same edits has to give the same.
const tabRows = (tab: unknown[][]): Record<string, string>[] => {
  const head = tab[0].map(String);
  return tab.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, String(r[i] ?? "")])));
};

test("people: the page lists the people after the edits as the engine does, from the fixture both check", () => {
  const doc = fixture("people_after_edits.json");
  const person = (r: Record<string, string>) => ({
    id: r.person_id,
    name: r.name,
    role: r.role,
    born: r.birth_date,
    lineItems: r.line_items ? r.line_items.split(", ") : [],
    email: r.email,
  });
  const got = page.peopleAfter(tabRows(doc.before.people).map(person), inHand(doc.edits, false));
  assert.deepEqual(
    got.map(({ unrun, ...p }) => p),
    tabRows(doc.after.people).map(person),
  );
  assert.deepEqual(
    got.map((p) => p.unrun),
    ["staged", "staged", "staged"],
  ); // each is new or changed
});

test("events: the page lists the events after the edits as the engine does, from the fixture both check", () => {
  const doc = fixture("events_after_edits.json");
  const event = (r: Record<string, string>) => ({
    id: r.event_id,
    name: r.name,
    date: r.date,
    ends: r.ends,
    lines: Number(r.lines),
    total: Number(r.total),
    byType: Object.entries(JSON.parse(r.by_type)) as [string, number][],
    byLineItem: Object.entries(JSON.parse(r.by_line_item)) as [string, number][],
  });
  const got = page.eventsAfter(tabRows(doc.before.events).map(event), inHand(doc.edits, false));
  const said = (e: { id: string; name: string; date: string; ends?: string; lines: number; total: number }) => [
    e.id,
    e.name,
    e.date,
    e.ends || "",
    e.lines,
    e.total,
  ];
  const byDay = (a: unknown[], b: unknown[]) => (String(a[2]) < String(b[2]) ? -1 : 1);
  assert.deepEqual(got.map(said).sort(byDay), tabRows(doc.after.events).map(event).map(said).sort(byDay));
});

test("merchants: the page lists the merchants after the edits as the engine does, from the fixture both check", () => {
  const doc = fixture("merchants_after_edits.json");
  const got = page.merchantsAfter(tabRows(doc.before.merchants), inHand(doc.edits, false));
  // what an edit decides of a merchant, and its lines as the last run counted them: how each line is then
  // filed is the run's to work out (filed, decided, open)
  const said = (m: {
    key: string;
    answer: string;
    line_item: string;
    owner: string;
    lines: number;
    total: number;
    type: string;
  }) => [m.key, m.answer, m.line_item, m.owner, m.lines, m.total, m.type].join(" | ");
  const want = tabRows(doc.after.merchants).map((r) =>
    said({
      key: r.key,
      answer: r.answer,
      line_item: r.line_item,
      owner: r.owner,
      lines: Number(r.lines),
      total: Number(r.total),
      type: r.type,
    }),
  );
  assert.deepEqual(got.map(said).sort(), want.sort());
});

test("home projects: the page works a home's projects out after the edits as the engine does, from the fixture both check", () => {
  const doc = fixture("projects_after_edits.json");
  const before = page.homePage(doc.before),
    want = page.homePage(doc.after);
  const got = page.homeProjectsAfter(before.projectEvents, before.projects, inHand(doc.edits, false), "willow");
  const said = (p: HomeProject) => [
    p.project,
    p.status,
    p.first,
    p.last,
    p.quotedLow,
    p.quotedHigh,
    p.agreed,
    p.invoiced,
    p.paid,
    p.basisAdded,
  ];
  assert.deepEqual(
    got.projects.map(said),
    want.projects.filter((p) => p.property === "willow").map(said), // another home's work is not this one's
  );
  assert.deepEqual(
    got.projects.map((p) => p.unrun),
    ["staged"],
  );
});
