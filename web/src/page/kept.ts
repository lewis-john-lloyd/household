// What the page has read, kept while its tab is open.
//
// Reports change only when the engine runs, and every ask of the server costs seconds however small the answer,
// so the page asks for a thing once and answers itself after that. Four rules:
//
// 1. Memory only. What is kept is held in variables of this page and nowhere else: nothing is written to the
//    browser's storage, so closing the tab (or reloading it) drops it all. The household's data does not spread
//    to each machine's disk.
// 2. The lines are read once. Search, one line's page, a merchant's lines in Review and the lines behind a number
//    are all made from the same tables (lines.ts), so once the page holds them it answers those itself, with the
//    code the server would have used. Until it holds them, a small answer is still asked of the server, so nothing
//    waits for the tables that did not wait before.
// 3. Changes not yet applied are not part of what is kept. Every page draws them over what it reads, each time it
//    draws (pending.ts editsInHand: those saved and waiting for a run, then those not saved yet), so an answer
//    from memory shows them exactly as an answer from the server did. What the page itself changes at the server
//    (a save, a discard) drops the answers that list it.
// 4. Kept until the page is reloaded. The page does not look for a new engine run: after one, reloading the tab
//    is how it reads the new numbers (and the saved changes the run applied, which it reads as it opens). That
//    is the whole rule, and it is enough for a household that uses the views from one device at a time.
//
// After the opening page has drawn, the other pages' data is read in the background, one ask at a time and only
// while nothing the person asked for is on its way, so choosing a page shows it at once (warm, below).

/** The answers kept, by "name|args". */
var kept: Record<string, unknown> = {};
/** The same read asked again while the first is on its way: everyone waiting for it. */
var keptWaiting: Record<string, { done: (answer: unknown) => void; failed: (error: Error) => void }[]> = {};
/** This visit: answers given from memory, and asks that went to Google. Status, Speed says them. */
var keptCounts = { memory: 0, google: 0 };
/** The lines' tables, once read. */
var keptLines: LineTables | null = null;

/**
 * The readers whose answers stand until the engine runs again (or, for the saved change sets, until this page
 * saves or discards one). Anything else, a save or an upload or the speed record, goes to the server every time.
 */
var KEPT_CALLS: Partial<Record<keyof ServerCalls, true>> = {
  getPeriods: true,
  getFlows: true,
  getBudgetBook: true,
  getStatus: true,
  getEditor: true,
  getWaiting: true,
  getAppliedAnyway: true,
  getMerchants: true,
  getAccess: true,
  getTaxes: true,
  getForm8949: true,
  getInvestments: true,
  getHome: true,
  getEquity: true,
  getRetirement: true,
  getMedical: true,
  getPayPlan: true,
  getLineTables: true,
  // the lines behind a number, by what was asked: the same lines for the same ask, as a drawer opened twice had
  getTransactions: true,
  getLines: true,
};

/** The readers answered from the lines' tables once the page holds them (lines.ts LINE_ANSWERS); until then the
 * server answers them, as it always did. */
var LINE_CALLS: (keyof ServerCalls & keyof typeof LINE_ANSWERS)[] = [
  "getTransaction",
  "getReviewLines",
  "getTransactions",
  "getLines",
];

/** After everything the current turn is doing: an answer from memory comes as late as one from the server would,
 * never in the middle of the draw that asked for it, and before the screen is painted. */
function soon(f: () => void) {
  Promise.resolve().then(function () {
    try {
      f();
    } catch (e) {
      // an error in a draw is the page's, as it would be from a server's answer: not a promise's
      setTimeout(function () {
        throw e;
      }, 0);
    }
  });
}

/**
 * Calls the server's function name with args; done(its answer), or failed(the error). A reader's answer is kept
 * (KEPT_CALLS) and given from memory the next time; an answer about lines is made in the page once it holds the
 * lines' tables. done never runs before ask returns.
 */
function ask<K extends keyof ServerCalls>(
  name: K,
  args: Parameters<ServerCalls[K]>,
  done: (answer: Answer<K>) => void,
  failed: (error: Error) => void,
): void {
  var key = name + "|" + JSON.stringify(args);
  if (key in kept) {
    keptCounts.memory += 1;
    var held = kept[key] as Answer<K>;
    soon(function () {
      done(held);
    });
    return;
  }
  if (keptLines && LINE_CALLS.indexOf(name as (typeof LINE_CALLS)[number]) >= 0) {
    var tables = keptLines;
    keptCounts.memory += 1;
    soon(function () {
      var made: Answer<K>;
      try {
        made = (LINE_ANSWERS[name as (typeof LINE_CALLS)[number]] as (...a: unknown[]) => unknown).apply(
          null,
          ([tables] as unknown[]).concat(args),
        ) as Answer<K>;
      } catch (e) {
        failed(e as Error); // no lines yet: said as the server says it
        return;
      }
      if (KEPT_CALLS[name]) kept[key] = made;
      done(made);
    });
    return;
  }
  if (!KEPT_CALLS[name]) {
    keptCounts.google += 1;
    askServer(name, args, done, failed);
    return;
  }
  var waiter = { done: done as (answer: unknown) => void, failed: failed };
  if (keptWaiting[key]) {
    keptWaiting[key].push(waiter);
    return;
  }
  keptWaiting[key] = [waiter];
  fetchKept(name, args, key);
}

/** One trip for everyone waiting on a kept read. */
function fetchKept<K extends keyof ServerCalls>(name: K, args: Parameters<ServerCalls[K]>, key: string) {
  keptCounts.google += 1;
  askServer(
    name,
    args,
    function (answer) {
      // an answer of nothing is not kept: whoever asks again is asking whether there is something yet
      if (answer != null) kept[key] = answer;
      if (name === "getLineTables" && answer) keptLines = answer as unknown as LineTables;
      var waiting = keptWaiting[key] || [];
      delete keptWaiting[key];
      waiting.forEach(function (w) {
        w.done(answer);
      });
    },
    function (error) {
      var waiting = keptWaiting[key] || [];
      delete keptWaiting[key];
      waiting.forEach(function (w) {
        w.failed(error);
      });
    },
  );
}

/**
 * done(Search's page): every line, the categories, the charges and the events, made in the page from the lines'
 * tables (read now, if they are not here yet) and made once. The server has no reader for it: its answer was the
 * largest the views sent, and the tables it is made from answer everything else about lines too.
 */
function readSearch(done: (page: SearchPage) => void, where: string) {
  call(
    "getLineTables",
    [],
    function (tables) {
      var page = (kept["search|"] as SearchPage | undefined) || LINE_ANSWERS.getSearch(tables);
      kept["search|"] = page;
      done(page);
    },
    where,
  );
}

/** Drop these readers' kept answers: the page itself changed what they list, so the next ask goes to the server. */
function forgetKept(names: (keyof ServerCalls)[]) {
  Object.keys(kept).forEach(function (key) {
    if (names.indexOf(key.slice(0, key.indexOf("|")) as keyof ServerCalls) >= 0) delete kept[key];
  });
}

/** The page saved or discarded a change set itself: the kept lists that name the saved change sets are old. */
function savedChanged() {
  forgetKept(["getWaiting", "getAppliedAnyway"]);
}

// --- the other pages, read before they are asked for ---------------------------------------------------------

/** What is read in the background, in this order: what the most pages are made of first. */
var WARM: (keyof ServerCalls)[] = [
  "getEditor",
  "getLineTables",
  "getBudgetBook",
  "getStatus",
  "getWaiting",
  "getAppliedAnyway",
  "getMerchants",
  "getPeriods",
  "getTaxes",
  "getInvestments",
  "getRetirement",
  "getHome",
  "getEquity",
  "getPayPlan",
  "getMedical",
  "getForm8949",
  "getAccess",
];
var warmLeft: (keyof ServerCalls)[] = [];
var warmOn = true; // a link with &warm=no opens the views without it (a metered connection)

/** Start reading the other pages' data in the background. */
function warm() {
  if (!warmOn) return;
  warmLeft = WARM.slice();
  setTimeout(warmNext, 0);
}

/**
 * Read the next thing no one has asked for yet, if nothing else is on its way: one ask at a time, and never
 * ahead of what the person is waiting for (askServer calls this as each trip ends). A read that fails is left
 * for the page that needs it to ask again, and say so there.
 */
function warmNext() {
  if (serverBusy > 0) return;
  while (warmLeft.length) {
    var name = warmLeft.shift()!;
    if (name === "getPeriods") warmLeft.unshift("getFlows"); // and the period Cashflow opens on
    if (name + "|[]" in kept) continue;
    var period = name === "getFlows" ? warmPeriod() : "";
    if (name === "getFlows" && !period) continue;
    ask(
      name,
      (name === "getFlows" ? [period, level] : []) as never,
      function () {},
      function () {},
    );
    if (serverBusy > 0) return; // on its way: the next when it ends
  }
}

/** The period Cashflow opens on: the one chosen, else the newest (status.ts fillPeriods), "" before any. */
function warmPeriod(): string {
  var list = (kept["getPeriods|[]"] as string[] | undefined) || [];
  return chosen.flows && list.indexOf(chosen.flows) >= 0 ? chosen.flows : list[0] || "";
}
