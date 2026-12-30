// How long the views take: the page's side of speed.ts. Every call the page makes through ask (shell.ts) is
// timed here, the rows are sent to the record in batches once the page has been quiet for a while, and
// Status's Speed part shows the record with what this visit has timed since.

var speedSeenRows: SpeedRow[] = []; // every call timed this visit
var speedUnsent: SpeedRow[] = []; // of those, the ones the record does not hold yet
var speedSized: Record<string, boolean> = {}; // the calls whose answer has been sized this visit
var speedRelease = ""; // the views' release, once Status has said it
var speedSending = false;
var speedTimer = 0;
var speedRecord: SpeedRow[] | null = null; // the record as last read, for the Speed part
var speedLens: SpeedLens = { screen: "", release: "" };
var SPEED_QUIET_MS = 30000; // a batch goes once no call has been made for this long
var SPEED_UNSENT_MOST = 1000;
var SPEED_OWN = ["saveSpeed", "getSpeed", "forgetSpeed"]; // the record's own calls are not timed

/** What the server said it spent, when an answer came with that (a call that reads for a page). */
function spentOf(got: unknown): ServerSpent | null {
  if (!got || typeof got !== "object" || Array.isArray(got)) return null;
  var spent = (got as { spent?: unknown }).spent as ServerSpent | null | undefined;
  if (!spent || typeof spent !== "object" || typeof spent.ms !== "number") return null;
  return spent;
}

/** Keep one call as timed: its wait, what the server spent, and how long the page then took with the answer. */
function noteCall(name: string, at: number, wait: number, spent: ServerSpent | null, draw: number, answer: unknown, ok: boolean) {
  if (SPEED_OWN.indexOf(name) >= 0) return;
  var row: SpeedRow = [
    at,
    name,
    wait,
    spent ? spent.ms : -1,
    spent ? spent.sheets || 0 : 0,
    spent ? spent.requests || 0 : 0,
    spent ? spent.cells || 0 : 0,
    draw,
    0,
    window.innerWidth < 600 ? 1 : 0,
    ok ? 1 : 0,
    speedRelease,
  ];
  speedSeenRows.push(row);
  speedUnsent.push(row);
  if (speedUnsent.length > SPEED_UNSENT_MOST) speedUnsent.splice(0, speedUnsent.length - SPEED_UNSENT_MOST);
  // an answer's size, once a visit for each call and after the page has drawn: sizing a large one takes a moment
  if (ok && answer != null && !speedSized[name]) {
    speedSized[name] = true;
    setTimeout(function () {
      try {
        row[8] = JSON.stringify(answer).length;
      } catch (e) {
        row[8] = 0;
      }
    }, 1500);
  }
  clearTimeout(speedTimer);
  speedTimer = window.setTimeout(sendSpeed, SPEED_QUIET_MS);
}

/** The views' release, for the rows timed before Status said it. */
function noteRelease(release: string) {
  speedRelease = release || "";
  speedSeenRows.forEach(function (r) {
    if (!r[11]) r[11] = speedRelease;
  });
}

/** Send what the record does not hold yet. A batch that fails stays, and goes with the next. */
function sendSpeed() {
  if (speedSending || !speedUnsent.length) return;
  var batch = speedUnsent.slice(0, SPEED_BATCH);
  speedSending = true;
  google.script.run
    .withSuccessHandler(function () {
      speedSending = false;
      speedUnsent = speedUnsent.filter(function (r) {
        return batch.indexOf(r) < 0;
      });
      if (speedUnsent.length) speedTimer = window.setTimeout(sendSpeed, SPEED_QUIET_MS);
    })
    .withFailureHandler(function (error: Error) {
      speedSending = false;
      console.log("could not save the speed record: " + ((error && error.message) || error));
    })
    .saveSpeed(batch);
}

// leaving the page (another tab, the phone's home screen) is the last chance to send
document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "hidden") sendSpeed();
});

var SPEED_CALL_NAMES: Record<string, string> = {
  getStatus: "Status",
  getEditor: "The forms' data",
  getBudgetBook: "Budget",
  getPeriods: "Cashflow's periods",
  getFlows: "Cashflow",
  getTransactions: "A drawer's Transactions",
  getLines: "A drawer's Transactions, by dates",
  getTransaction: "One Transaction's page",
  getLineTables: "The Transactions, read once for Search, a Transaction's page and the Transactions behind a number",
  getSearch: "Search", // in records from before the page made Search from the lines it keeps
  getReviewLines: "A merchant's Transactions in Review",
  getMerchants: "Merchants",
  getNavOrder: "The saved order of pages",
  getAccess: "Who can use it",
  getTaxes: "Taxes",
  getForm8949: "Form 8949",
  getInvestments: "Investments",
  getHome: "Home",
  getEquity: "Equity",
  getPayPlan: "Next year's paychecks",
  getMedical: "Medical",
  getRetirement: "Retirement",
  getWaiting: "Saved changes",
  getWaitingEdits: "Saved changes' edits",
  getAppliedAnyway: "Discards the ledger holds",
  saveChanges: "Save",
  findSave: "Checking a save landed",
  discardWaiting: "Discard",
  uploadDocument: "Uploading a paper",
};

function speedTime(ms: number): string {
  return ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : Math.round(ms) + " ms";
}

function speedSize(bytes: number): string {
  if (!bytes) return "–";
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
}

/** Status's Speed part: the record read once a visit, then drawn with what this visit has timed. */
function openSpeed() {
  var box = byId("status-speed");
  if (speedRecord) {
    drawSpeed();
    return;
  }
  box.textContent = "Loading…";
  google.script.run
    .withSuccessHandler(function (rows: SpeedRow[]) {
      speedRecord = rows || [];
      drawSpeed();
    })
    .withFailureHandler(function (error: Error) {
      box.textContent = "Could not load: " + ((error && error.message) || error);
    })
    .getSpeed();
}

function speedChoice(label: string, options: string[][], now: string, pick: (key: string) => void) {
  var seg = el("span", null, "segmented");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", label);
  options.forEach(function (o) {
    var b = button(o[1], function () {
      pick(o[0]);
      drawSpeed();
    });
    b.setAttribute("aria-pressed", String(now === o[0]));
    seg.appendChild(b);
  });
  return seg;
}

function drawSpeed() {
  var box = byId("status-speed");
  box.textContent = "";
  var rows = speedMerged(speedRecord || [], speedSeenRows);
  box.appendChild(
    el(
      "p",
      "How long the views keep you waiting, as they time themselves. Each time a page asks for something, " +
        "Google starts the views' script, the script reads Reports and answers, and the page draws the answer. " +
        "A typical figure is the middle one of its calls.",
      "support",
    ),
  );
  // what the page spared this visit: it keeps what it reads while its tab is open (kept.ts), in memory only
  var total = keptCounts.memory + keptCounts.google;
  if (total)
    box.appendChild(
      el(
        "p",
        "Since this tab opened the pages asked for something " +
          total.toLocaleString() +
          (total === 1 ? " time: " : " times: ") +
          keptCounts.memory.toLocaleString() +
          " answered at once from what the page had already read, " +
          keptCounts.google.toLocaleString() +
          " sent to Google and timed below. What the page has read is kept in this tab's memory and nowhere " +
          "else, until the tab is closed or reloaded: after the engine runs, reload to see the new run.",
        "support speed-kept",
      ),
    );
  if (!rows.length) {
    box.appendChild(el("p", "Nothing timed yet. Open a page or two, and what each call took shows here.", "support"));
    return;
  }
  var controls = el("div", null, "bv-controls");
  controls.appendChild(
    speedChoice(
      "Screen",
      [
        ["", "Every screen"],
        ["phone", "Phone"],
        ["computer", "Computer"],
      ],
      speedLens.screen,
      function (k) {
        speedLens.screen = k;
      },
    ),
  );
  if (speedRelease)
    controls.appendChild(
      speedChoice(
        "Release",
        [
          ["", "Every release"],
          [speedRelease, "Release " + speedRelease],
        ],
        speedLens.release,
        function (k) {
          speedLens.release = k;
        },
      ),
    );
  box.appendChild(controls);
  var table = speedTable(rows, speedLens);
  var all = table.all;
  if (!all.calls) {
    box.appendChild(el("p", "No calls timed on that screen and release yet.", "support"));
    return;
  }
  var since = new Date(table.since);
  var day =
    since.getFullYear() + "-" + String(since.getMonth() + 1).padStart(2, "0") + "-" + String(since.getDate()).padStart(2, "0");
  var head = el("p", null, "speed-head");
  head.appendChild(el("strong", speedTime(all.wait)));
  head.appendChild(
    document.createTextNode(
      " is a typical wait, over " +
        all.calls.toLocaleString() +
        (all.calls === 1 ? " call" : " calls") +
        " since " +
        longDay(day) +
        (all.split
          ? ": " +
            speedTime(all.outside) +
            " outside the script (Google starting it, and the trip there and back), " +
            speedTime(all.sheets) +
            " reading Reports, " +
            speedTime(all.code) +
            " in the views' own code. The page then takes " +
            speedTime(all.draw) +
            " to draw."
          : ".") +
        (all.failed ? " " + all.failed + (all.failed === 1 ? " call" : " calls") + " failed." : ""),
    ),
  );
  box.appendChild(head);
  var t = wTable(
    box,
    [
      "Call",
      "Calls",
      "Typical wait",
      "Slowest",
      "Outside the script",
      "Reading Reports",
      "Own code",
      "Drawing",
      "Cells read",
      "Answer",
    ],
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
  table.calls.forEach(function (l) {
    var name = el("div", SPEED_CALL_NAMES[l.call] || l.call);
    if (l.failed) name.appendChild(el("div", l.failed + " failed", "support"));
    t.row(
      [
        name,
        l.calls.toLocaleString(),
        speedTime(l.wait),
        speedTime(l.slowest),
        l.split ? speedTime(l.outside) : "–",
        l.split ? speedTime(l.sheets) : "–",
        l.split ? speedTime(l.code) : "–",
        speedTime(l.draw),
        l.split ? l.cells.toLocaleString() : "–",
        speedSize(l.bytes),
      ],
      "",
      [
        (SPEED_CALL_NAMES[l.call] || l.call).toLowerCase(),
        l.calls,
        l.wait,
        l.slowest,
        l.split ? l.outside : null,
        l.split ? l.sheets : null,
        l.split ? l.code : null,
        l.draw,
        l.split ? l.cells : null,
        l.bytes || null,
      ],
    );
  });
  box.appendChild(
    el(
      "p",
      "Kept for each call: which one, when, how long each part took, how much was read and sent, whether the " +
        "screen was a phone's, and the release. Nothing a page shows is kept. The record is the file " +
        "the_steward_speed.json in your Drive, the newest " +
        SPEED_KEEP.toLocaleString() +
        " calls. Clearing it puts that file in the trash, and the next call begins a new one.",
      "support",
    ),
  );
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(
      "Clear the record",
      function () {
        google.script.run
          .withSuccessHandler(function () {
            speedRecord = [];
            speedSeenRows = [];
            speedUnsent = [];
            drawSpeed();
          })
          .withFailureHandler(function (error: Error) {
            box.appendChild(el("div", "Could not clear it: " + ((error && error.message) || error), "error"));
          })
          .forgetSpeed();
      },
      "text",
    ),
  );
  box.appendChild(actions);
}
