import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// edits.ts is an Apps Script file like shape.ts: evaluate the compiled file and pick its functions out.
const compiled = readFileSync(join(__dirname, "..", "src", "edits.js"), "utf8");
const edits = new Function(
  `${compiled}\nreturn { records, latestComputeRun, editorData, editProblems, editTarget, changeSet, waitingChangeSets, savedRecord, laterThan, requestId, appliedAnyway, eventId, newPersonId, recordId, recordsByKind };`,
)() as {
  records: (values: unknown[][]) => Row[];
  latestComputeRun: (runLog: unknown[][]) => string;
  editorData: (tabs: Record<string, unknown[][]>) => EditorData;
  editProblems: (edit: Edit) => string[];
  editTarget: (edit: Edit) => string;
  changeSet: (list: Edit[], createdAt: string, baseRun: string, suffix?: string) => { name: string; text: string };
  waitingChangeSets: (
    files: { id: string; name: string; createdTime?: string }[],
    saved: Record<string, Saved>,
    runLog: unknown[][],
  ) => Waiting[];
  savedRecord: (id: string, name: string, savedAt: string, described: string[], request?: string, maxBytes?: number) => string;
  laterThan: (createdAt: string, last: string) => string;
  requestId: (request: unknown) => string;
  appliedAnyway: (discarded: Record<string, Discarded>, changesWritten: unknown[][]) => AppliedAnyway[];
  eventId: (name: string, date: string, taken: string[]) => string;
  newPersonId: (name: string, taken: string[]) => string;
  recordId: (kind: string, edit: Row) => string;
  recordsByKind: (rows: Row[]) => Record<string, Record<string, Row>>;
};

const RUN_LOG: unknown[][] = [
  ["run_id", "computed_at", "stage", "detail"],
  [
    "r2",
    "2026-01-31T10:00:00+00:00",
    "ingest",
    JSON.stringify({
      files: [
        {
          file: "changes_2026-01-30T090000Z.json",
          status: "failed",
          reason: "changes: refused, nothing written: edit 1 (Transaction t9): no such Transaction",
        },
        { file: "receipts.txt", status: "ingested" },
      ],
    }),
  ],
  ["r1", "2026-01-30T10:00:00+00:00", "compute", "{}"],
  ["r3", "2026-01-31T11:00:00+00:00", "compute", "{}"],
];

test("records reads a tab by its header, as text, skipping blank rows", () => {
  assert.deepEqual(edits.records([["line", "amount"], ["groceries", 600], ["", ""], ["camp"]]), [
    { line: "groceries", amount: "600" },
    { line: "camp", amount: "" },
  ]);
  assert.deepEqual(edits.records([]), []);
});

test("a change set names the latest compute run its edits were made on", () => {
  assert.equal(edits.latestComputeRun(RUN_LOG), "r3");
  assert.equal(edits.latestComputeRun([]), "");
});

test("editorData gathers the editor tabs and only the stubs still unexplained", () => {
  const data = edits.editorData({
    run_log: RUN_LOG,
    editor_line_items: [
      ["line_item", "group", "priority", "run_id"],
      ["kids", "family", "high", "r3"],
      ["food", "living", "high", "r3"],
    ],
    withholding_backtest: [
      ["stub_id", "explanation"],
      ["s1", "unexplained: 40.00 more than expected"],
      ["s2", "matches"],
    ],
    wi_withholding_backtest: [
      ["stub_id", "explanation"],
      ["s1", "unexplained: 5.00 less"],
    ],
  });
  assert.equal(data.baseRun, "r3");
  assert.deepEqual(
    data.line_items.map((c) => c.line_item),
    ["food", "kids"],
  );
  assert.equal("run_id" in data.line_items[0], false);
  assert.deepEqual(
    data.withholding.map((w) => [w.stub_id, w.jurisdiction]),
    [
      ["s1", "federal"],
      ["s1", "wi"],
    ],
  );
  assert.deepEqual(data.budgetLines, []);
  assert.deepEqual(data.scheduled, []);
});

test("an edit's shape is checked as the engine checks it", () => {
  assert.deepEqual(edits.editProblems({ kind: "payee", key: "ACME GROCER", line_item: "food" }), []);
  // where the emails reach a person is one address, kept on the person; blank takes it away
  const recipient = (email: string) => ({ kind: "person", person_id: "sam", name: "Sam", role: "adult", email, was: null });
  assert.deepEqual(edits.editProblems(recipient("sam@example.com")), []);
  assert.deepEqual(edits.editProblems(recipient("")), []);
  assert.deepEqual(edits.editProblems(recipient("sam@example.com, alex@example.com")), ["email is not one email address"]);
  // a record goes whole, each field held to its kind, and is found again by its key
  const job = { kind: "job_terms", person: "alex", employer: "Acme Widgets", match_rate: "50%", was: null };
  assert.deepEqual(edits.editProblems(job), []);
  assert.deepEqual(edits.editProblems({ ...job, match_rate: "half", ended: "June" }), [
    "ended is not a date (YYYY-MM-DD)",
    "match_rate is not a share (0.5, or 50%)",
  ]);
  assert.equal(edits.editTarget(job), "job_terms|alex|Acme Widgets");
  assert.equal(
    edits.recordId("election", { person: "alex", employer: "Acme Widgets", effective: "2026-06-01" }),
    "alex|Acme Widgets|2026-06-01",
  );
  // a loan's parts, a step an edit: the opening names interest and principal, a later one the escrow alone
  const split = (from_month: string, parts: string) => ({ kind: "loan_split", loan_id: "home_loan", from_month, parts });
  assert.deepEqual(edits.editProblems(split("", "misc=interest, household=principal, gifts=50")), []);
  assert.deepEqual(edits.editProblems(split("2027-01", "gifts=70")), []);
  assert.deepEqual(edits.editProblems(split("", "gifts=50")), ["the opening split names interest and principal once each"]);
  assert.deepEqual(edits.editProblems(split("2027-01", "misc=interest")), ["a later step gives the escrow parts alone"]);
  assert.deepEqual(edits.editProblems(split("2027-01", "")), []); // a step taken back
  const full = {
    effective: "2026-01-01",
    line_item: "kids",
    account: "",
    priority: "",
    rule: "fixed",
    amount: "90",
    per: "",
    note: "",
  };
  assert.deepEqual(
    edits.editProblems({ kind: "budget_line", line: "camp", effective: "2026-06-01", rule: "end", was: full }),
    [],
  );
  assert.deepEqual(
    edits.editProblems({ kind: "budget_line", line: "camp", effective: "2026-06-01", rule: "end", was: { amount: "90" } }),
    ["was must give every field the edit replaces; missing effective, line_item, account, priority, rule, per, note"],
  );
  assert.deepEqual(edits.editProblems({ kind: "payee", key: "ACME", extra: "x" }), ["missing line_item", "unknown field extra"]);
  assert.deepEqual(edits.editProblems({ kind: "line", txn_id: "t1", field: "note", value: " padded" }), [
    "value has spaces at its ends",
  ]);
  assert.deepEqual(edits.editProblems({ kind: "explode" }), ['unknown kind "explode"']);
  assert.deepEqual(
    edits.editProblems({ kind: "line_item", line_item: "gifts", was: { group: 3, priority: "" } as unknown as Row }),
    ["was must be null or an object of strings"],
  );
});

test("an edit's target says which setting it changes", () => {
  assert.equal(
    edits.editTarget({ kind: "line", txn_id: "t1", field: "split", value: "" }),
    edits.editTarget({ kind: "line", txn_id: "t1", field: "line_item", value: "food" }),
  );
  assert.notEqual(
    edits.editTarget({ kind: "budget_line", line: "camp", rule: "scheduled", effective: "2026-06-01" }),
    edits.editTarget({ kind: "budget_line", line: "camp", rule: "scheduled", effective: "2026-07-01" }),
  );
  assert.equal(
    edits.editTarget({ kind: "not_duplicate", txn_a: "t2", txn_b: "t1" }),
    edits.editTarget({ kind: "not_duplicate", txn_a: "t1", txn_b: "t2" }),
  );
});

test("an item's Line Item is its own edit", () => {
  assert.deepEqual(edits.editProblems({ kind: "item", item_id: "i1", line_item: "kids" }), []);
  assert.equal(edits.editTarget({ kind: "item", item_id: "i1", line_item: "kids" }), "item|i1");
});

test("changeSet writes the engine's format, named by when it was saved", () => {
  const out = edits.changeSet(
    [{ kind: "payee", key: "ACME GROCER", line_item: "food" }],
    "2026-01-31T12:00:00.123Z",
    "r3",
    "a1b2",
  );
  assert.equal(out.name, "changes_2026-01-31T120000.123Z_a1b2.json");
  assert.deepEqual(JSON.parse(out.text), {
    format: "household_changes",
    version: 1,
    created_at: "2026-01-31T12:00:00.123Z",
    base_run: "r3",
    edits: [{ kind: "payee", key: "ACME GROCER", line_item: "food" }],
  });
});

test("changeSet refuses nothing to save, a bad edit, or one setting edited twice", () => {
  assert.throws(() => edits.changeSet([], "2026-01-31T12:00:00Z", "r3"), /nothing to save/);
  assert.throws(
    () => edits.changeSet([{ kind: "payee", key: "ACME" }], "2026-01-31T12:00:00Z", "r3"),
    /edit 1 \(payee\): missing line_item/,
  );
  assert.throws(
    () =>
      edits.changeSet(
        [
          { kind: "line_item", line_item: "gifts", group: "family", was: null },
          { kind: "line_item", line_item: "gifts", group: "fun", was: null },
        ],
        "2026-01-31T12:00:00Z",
        "r3",
      ),
    /edit 2 \(line_item\): edits the same thing as edit 1/,
  );
});

test("waiting change sets carry what they held and why the last ingest refused one", () => {
  const files = [
    { id: "f2", name: "changes_2026-01-31T120000Z.json", createdTime: "2026-01-31T12:00:01Z" },
    { id: "f1", name: "changes_2026-01-30T090000Z.json" },
  ];
  const saved = { f2: { id: "f2", name: files[0].name, savedAt: "2026-01-31T12:00:00Z", edits: ["payee ACME GROCER: food"] } };
  const out = edits.waitingChangeSets(files, saved, RUN_LOG);
  assert.deepEqual(
    out.map((w) => w.id),
    ["f1", "f2"],
  );
  assert.match(out[0].refused, /no such Transaction/);
  assert.deepEqual(out[1].edits, ["payee ACME GROCER: food"]);
  assert.equal(out[1].refused, "");
});

test("a save in the same millisecond as the last moves just after it", () => {
  assert.equal(edits.laterThan("2026-01-31T12:00:00.123Z", "2026-01-31T12:00:00.123Z"), "2026-01-31T12:00:00.124Z");
  assert.equal(edits.laterThan("2026-01-31T12:00:00.100Z", "2026-01-31T12:00:00.123Z"), "2026-01-31T12:00:00.124Z");
  assert.equal(edits.laterThan("2026-01-31T12:00:01.000Z", "2026-01-31T12:00:00.123Z"), "2026-01-31T12:00:01.000Z");
  assert.equal(edits.laterThan("2026-01-31T12:00:01.000Z", ""), "2026-01-31T12:00:01.000Z");
});

test("a saved record stays under the size it is given, and counts what it left out", () => {
  const many = Array.from({ length: 1000 }, (_, n) => `budget line_${n}: fixed 100 monthly for food from 2026-11-01`);
  const text = edits.savedRecord("f1", "changes_x.json", "2026-01-31T12:00:00.123Z", many);
  assert.ok(Buffer.byteLength(text, "utf8") <= 8000);
  const record = JSON.parse(text) as Saved;
  assert.equal(record.edits.length + (record.more || 0), 1000);
  assert.ok(record.edits.length > 10 && (record.more || 0) > 0);
  const long = JSON.parse(edits.savedRecord("f1", "n", "t", ["x".repeat(5000)])) as Saved;
  assert.equal(long.edits[0].length, 200);
  assert.equal((JSON.parse(edits.savedRecord("f1", "n", "t", ["a", "b"])) as Saved).more, 0);
});

test("a saved record carries the request that wrote it", () => {
  assert.equal((JSON.parse(edits.savedRecord("f1", "n", "t", ["a"], "req-0001")) as Saved).request, "req-0001");
});

test("a request id is letters, digits and dashes, safe in a Drive query", () => {
  assert.equal(edits.requestId("0b9d6e4a-1c2f-4b7e-9a10-3d5e7f9a1b2c"), "0b9d6e4a-1c2f-4b7e-9a10-3d5e7f9a1b2c");
  assert.equal(edits.requestId("abc' or name contains '"), "");
  assert.equal(edits.requestId("short"), "");
  assert.equal(edits.requestId(undefined), "");
});

test("a change set saved before the last ingest that the ingest never listed is unseen: its folder isn't in the inbox", () => {
  const files = [
    { id: "f3", name: "changes_2026-01-31T090000.000Z_c3.json", createdTime: "2026-01-31T09:00:00.000Z" },
    { id: "f4", name: "changes_2026-01-31T103000.000Z_d4.json", createdTime: "2026-01-31T10:30:00.000Z" },
    { id: "f1", name: "changes_2026-01-30T090000Z.json", createdTime: "2026-01-30T09:00:00Z" },
  ];
  const out = edits.waitingChangeSets(files, {}, RUN_LOG); // the last ingest ran at 10:00 and listed only f1
  assert.deepEqual(
    out.map((w) => [w.id, w.unseen, w.refused !== ""]),
    [
      ["f1", false, true],
      ["f3", true, false],
      ["f4", false, false],
    ],
  );
  assert.equal(
    edits.waitingChangeSets(files, {}, [RUN_LOG[0], RUN_LOG[2]]).some((w) => w.unseen),
    false,
  ); // no ingest yet
});

test("a discarded change set the ledger holds was applied anyway, whichever run wrote it", () => {
  const written = [
    ["file_id", "file", "written_at"],
    ["e5", "changes_2026-01-31T115900.000Z_e5.json", "2026-01-31T12:00:00+00:00"],
    ["a1", "changes_2026-01-30T090000.000Z_a1.json", "2026-01-30T10:00:00+00:00"],
    ["h8", "changes_2026-01-31T115700.000Z_g7.json", "2026-01-31T12:00:00+00:00"],
  ]; // g7's name, another file
  const discarded = {
    e5: {
      id: "e5",
      name: "changes_2026-01-31T115900.000Z_e5.json",
      savedAt: "",
      discardedAt: "2026-01-31T12:00:30Z",
      edits: ["payee ACME GROCER: food"],
    },
    g7: { id: "g7", name: "changes_2026-01-31T115700.000Z_g7.json", savedAt: "", discardedAt: "2026-01-31T11:58:00Z", edits: [] },
  };
  const out = edits.appliedAnyway(discarded, written);
  assert.deepEqual(
    out.map((d) => [d.id, d.writtenAt, d.edits]),
    [["e5", "2026-01-31T12:00:00+00:00", ["payee ACME GROCER: food"]]],
  );
  assert.deepEqual(edits.appliedAnyway(discarded, []), []);
});

test("the Jobs editor reads comp_events and only the runs of paychecks that disagree; a job edit is one change", () => {
  const data = edits.editorData({
    run_log: RUN_LOG,
    editor_jobs: [
      ["effective", "person", "employer", "salary", "fte", "stubs", "run_id"],
      ["2026-01-01", "alex", "Acme", "70000", "", "agrees", "r3"],
    ],
    pay_check: [
      ["person", "employer", "from", "status", "run_id"],
      ["alex", "Acme Widgets", "2026-01-04", "agrees", "r3"],
      ["alex", "Acme Widgets", "2026-04-26", "disagrees", "r3"],
    ],
  });
  assert.deepEqual(
    data.jobs.map((j) => [j.effective, j.stubs]),
    [["2026-01-01", "agrees"]],
  );
  assert.deepEqual(
    data.payCheck.map((r) => r.from),
    ["2026-04-26"],
  );
  const job = { kind: "job", effective: "2026-04-26", person: "alex", employer: "Acme", salary: "72000", fte: "0.6" };
  assert.deepEqual(edits.editProblems(job), []);
  assert.deepEqual(edits.editProblems({ kind: "job", effective: "2026-04-26", person: "alex" }), ["missing employer"]);
  assert.equal(edits.editTarget(job), edits.editTarget({ ...job, salary: "73000" }));
  assert.notEqual(edits.editTarget(job), edits.editTarget({ ...job, effective: "2026-05-10" }));
});

test("a subscription edit marks a merchant yes or no, one change per merchant", () => {
  const data = edits.editorData({
    run_log: RUN_LOG,
    editor_subscriptions: [
      ["key", "marked", "cadence", "run_id"],
      ["PAGE TURNER BOOKS", "yes", "monthly", "r3"],
      ["WILLOW ST", "", "monthly", "r3"],
    ],
  });
  assert.deepEqual(
    data.subscriptions.map((r) => [r.key, r.marked]),
    [
      ["PAGE TURNER BOOKS", "yes"],
      ["WILLOW ST", ""],
    ],
  );
  const yes = { kind: "subscription", key: "WILLOW ST", subscription: "yes" };
  assert.deepEqual(edits.editProblems(yes), []);
  assert.deepEqual(edits.editProblems({ kind: "subscription", key: "WILLOW ST" }), ["missing subscription"]);
  assert.equal(edits.editTarget(yes), edits.editTarget({ ...yes, key: "willow st", subscription: "no" }));
});

test("the views catch the values ingest would refuse a whole change set for", () => {
  assert.deepEqual(edits.editProblems({ kind: "recipient", key: "", deductible: "yes" }), ["key is empty"]);
  assert.deepEqual(edits.editProblems({ kind: "recipient", key: "WILLOW ST", deductible: "maybe" }), [
    'deductible "maybe" is not yes or no',
  ]);
  assert.deepEqual(edits.editProblems({ kind: "subscription", key: "PAGE TURNER BOOKS", subscription: "yes" }), []);
});

test("an owner and an event are edits of their own: one per merchant, one per event, checked before a save", () => {
  assert.deepEqual(edits.editProblems({ kind: "owner", key: "QUILL & INK", owner: "kids" }), []);
  assert.deepEqual(edits.editProblems({ kind: "owner", key: "QUILL & INK", owner: "" }), []); // takes the answer back
  assert.deepEqual(edits.editProblems({ kind: "owner", key: "", owner: "kids" }), ["key is empty"]);
  assert.equal(
    edits.editTarget({ kind: "owner", key: "quill & ink", owner: "kids" }),
    edits.editTarget({ kind: "owner", key: "QUILL & INK", owner: "family" }),
  );
  assert.deepEqual(edits.editProblems({ kind: "event", event_id: "2026-07-04_lake", name: "Lake", date: "2026-07-04" }), []);
  assert.deepEqual(edits.editProblems({ kind: "event", event_id: "The Lake", name: "", date: "July" }), [
    "event_id must be lower case letters, digits, - and _",
    "name is empty",
    "date is not a date (YYYY-MM-DD)",
  ]);
  // a line's owner and its event are two settings of the line, each replaced on its own
  const owner = edits.editTarget({ kind: "line", txn_id: "t1", field: "owner", value: "kids" });
  const event = edits.editTarget({ kind: "line", txn_id: "t1", field: "event", value: "2026-07-04_lake" });
  assert.notEqual(owner, event);
  assert.notEqual(owner, edits.editTarget({ kind: "line", txn_id: "t1", field: "line_item", value: "hobby" }));
});

test("a merchant edit is checked as ingest checks it, and a merchant holds one answer and one merge", () => {
  const every = { kind: "merchant", key: "ACME GROCER", answer: "every", line_item: "food", sweep: "TRUE" };
  assert.deepEqual(edits.editProblems(every), []);
  assert.deepEqual(edits.editProblems({ kind: "merchant", key: "ACME GROCER", answer: "ask" }), []);
  assert.deepEqual(edits.editProblems({ kind: "merchant", key: "ACME GROCER", answer: "none" }), []);
  assert.deepEqual(edits.editProblems({ kind: "merchant", key: "", answer: "sometimes" }), [
    "key is empty",
    'answer "sometimes" is not every, ask or none',
  ]);
  assert.deepEqual(edits.editProblems({ kind: "merchant", key: "ACME GROCER", answer: "every" }), [
    "an answer for every Transaction needs a Line Item",
  ]);
  assert.deepEqual(edits.editProblems({ kind: "merchant", key: "ACME GROCER", answer: "none", line_item: "food" }), [
    "no standing answer has no Line Item",
  ]);
  assert.deepEqual(edits.editProblems({ kind: "merchant", key: "ACME GROCER", answer: "ask", sweep: "TRUE" }), [
    "sweep is TRUE with an answer for every Transaction, or left out",
  ]);
  assert.deepEqual(edits.editProblems({ kind: "merchant_merge", key: "ACME GROCER", same_as: "acme grocer" }), [
    "same_as must be another key",
  ]);
  assert.deepEqual(edits.editProblems({ kind: "merchant_merge", key: "ACME GROCER", same_as: "" }), []);
  assert.equal(edits.editTarget(every), edits.editTarget({ kind: "merchant", key: "acme grocer", answer: "none" }));
  assert.notEqual(
    edits.editTarget(every),
    edits.editTarget({ kind: "merchant_merge", key: "ACME GROCER", same_as: "WILLOW ST" }),
  );
});

test("a type edit is checked as ingest checks it, and each thing holds one", () => {
  assert.deepEqual(edits.editProblems({ kind: "line_item_type", line_item: "food", type: "media" }), []);
  assert.deepEqual(edits.editProblems({ kind: "line_item_type", line_item: "food", type: "" }), []);
  assert.deepEqual(edits.editProblems({ kind: "merchant_type", key: "ACME GROCER", type: "Books" }), [
    'type "Books": use lower case letters, digits and _',
  ]);
  assert.deepEqual(edits.editProblems({ kind: "type_merge", type: "media", same_as: "media" }), [
    "a type is counted as another type, or as none",
  ]);
  assert.deepEqual(edits.editProblems({ kind: "type_merge", type: "films", same_as: "" }), []);
  assert.equal(
    edits.editTarget({ kind: "merchant_type", key: "acme grocer", type: "media" }),
    edits.editTarget({ kind: "merchant_type", key: "ACME GROCER", type: "" }),
  );
  assert.equal(edits.editTarget({ kind: "line_item_type", line_item: "food", type: "media" }), "line_item_type|food");
  assert.equal(edits.editTarget({ kind: "type_merge", type: "films", same_as: "media" }), "type_merge|films");
});

test("a person edit is checked as ingest checks it, and a new person's id is their name", () => {
  const sam = { kind: "person", person_id: "sam", name: "Sam", role: "child", birth_date: "2001-02-03", line_items: "kids" };
  assert.deepEqual(edits.editProblems(sam), []);
  assert.deepEqual(edits.editProblems({ kind: "person", person_id: "alex", name: "Alex", role: "adult" }), []);
  // what the page read rides along for the save to check: every field, or null for someone new
  const seen = { name: "Sam", role: "child", birth_date: "2001-02-03", line_items: "kids", email: "" };
  assert.deepEqual(edits.editProblems({ ...sam, was: seen }), []);
  assert.deepEqual(edits.editProblems({ ...sam, was: null }), []);
  assert.deepEqual(edits.editProblems({ ...sam, was: { name: "Sam" } }), [
    "was must give every field the edit replaces; missing role, birth_date, line_items, email",
  ]);
  assert.deepEqual(edits.editProblems({ kind: "person", person_id: "sam", name: "Sam", role: "child", remove: "TRUE" }), []);
  assert.deepEqual(edits.editProblems({ kind: "person", person_id: "Sam", name: "", role: "parent", birth_date: "June" }), [
    "person_id must be lower case letters, digits and _, a letter first",
    "name is empty",
    'role "parent" is not adult or child',
    "birth_date is not a date (YYYY-MM-DD)",
  ]);
  assert.deepEqual(edits.editProblems({ kind: "person", person_id: "sam", name: "Sam", role: "child" }), [
    "a child needs a birth_date",
  ]);
  assert.equal(edits.editTarget(sam), edits.editTarget({ ...sam, name: "Sammy" })); // one change a person
  assert.equal(edits.newPersonId("Alex", []), "alex");
  assert.equal(edits.newPersonId("Alex", ["alex", "alex_2"]), "alex_3");
  assert.equal(edits.newPersonId("2 Sam-Lee!", []), "sam_lee");
  assert.equal(edits.newPersonId("???", []), "person");
});

test("a new event's id is its day and name, and never one already taken", () => {
  assert.equal(edits.eventId("The Lake, again!", "2026-07-04", []), "2026-07-04_the_lake_again");
  assert.equal(edits.eventId("Lake", "2026-07-04", ["2026-07-04_lake", "2026-07-04_lake_2"]), "2026-07-04_lake_3");
  assert.equal(edits.eventId("???", "2026-07-04", []), "2026-07-04_event");
  assert.ok(/^[a-z0-9][a-z0-9_-]{0,59}$/.test(edits.eventId("x".repeat(200), "2026-07-04", [])));
});

test("the records the engine publishes a row a field are read as one record each", () => {
  const rows = [
    { kind: "job_terms", id: "alex|Acme Widgets", field: "person", value: "alex" },
    { kind: "job_terms", id: "alex|Acme Widgets", field: "employer", value: "Acme Widgets" },
    { kind: "job_terms", id: "alex|Acme Widgets", field: "match_rate", value: "50%" },
    { kind: "loan_split", id: "home_loan|", field: "parts", value: "misc=interest, household=principal" },
  ];
  assert.deepEqual(edits.recordsByKind(rows), {
    job_terms: { "alex|Acme Widgets": { person: "alex", employer: "Acme Widgets", match_rate: "50%" } },
    loan_split: { "home_loan|": { parts: "misc=interest, household=principal" } },
  });
});
