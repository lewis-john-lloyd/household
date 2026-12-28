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
// 4. An engine run makes all of it old. The page asks now and then for one small word (getFresh: which runs
//    Reports holds, which saved changes wait) and, when it has changed, drops everything and reads again; the
//    saved changes are read again with it, since the run applied them, and the changes not saved yet stay.
//
// After the opening page has drawn, the other pages' data is read in the background, one ask at a time and only
// while nothing the person asked for is on its way, so choosing a page shows it at once (warm, below).

/** The answers kept, by "name|args". */
var kept: Record<string, unknown> = {};
/** The same read asked again while the first is on its way: everyone waiting for it. */
var keptWaiting: Record<string, { done: (answer: unknown) => void; failed: (error: Error) => void }[]> = {};
/** Counts up each time everything kept is dropped, so an answer that was on its way before is not kept after. */
var keptAge = 0;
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

/** One trip for everyone waiting on a kept read. An answer that set out before everything was dropped is old:
 * it is asked for again rather than given or kept. */
function fetchKept<K extends keyof ServerCalls>(name: K, args: Parameters<ServerCalls[K]>, key: string) {
  var age = keptAge;
  keptCounts.google += 1;
  askServer(
    name,
    args,
    function (answer) {
      if (age !== keptAge) {
        fetchKept(name, args, key);
        return;
      }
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

/**
 * Drop what is kept: these readers' answers (the page changed what they list), or with no names everything, the
 * pages' own copies with it, so each page reads again when it is next drawn. The changes in hand are not touched.
 */
function forgetKept(names?: (keyof ServerCalls)[]) {
  if (names) {
    Object.keys(kept).forEach(function (key) {
      if (names.indexOf(key.slice(0, key.indexOf("|")) as keyof ServerCalls) >= 0) delete kept[key];
    });
    return;
  }
  kept = {};
  keptLines = null;
  keptAge += 1;
  // what each page holds of its own, read from the answers above
  editor = null;
  budget.data = null;
  investments = null;
  home = null;
  equityData = null;
  taxes = null;
  f8949 = null;
  medical = null;
  payPlan = null;
  retire = null;
  merchantRows = null;
  searchData = null;
  periodsLoaded.flows = null;
  periodsLoaded.budget = null;
  itemsCache = null;
  ytdCache = null;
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

/** Start reading the other pages' data in the background (again, after everything was dropped). */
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

// --- whether what is kept is still so ------------------------------------------------------------------------

var FRESH_BACK = 60 * 1000; // looked at again after this long away: ask
var FRESH_PAGE = 5 * 60 * 1000; // a page chosen this long after the last ask: ask
var fresh: { run: string | null; saved: string | null; asked: number; asking: boolean } = {
  run: null, // which runs Reports held when this page read it; null until first asked
  saved: null, // which saved change sets waited; null until asked, and after this page saves or discards one
  asked: 0,
  asking: false,
};
var freshFound: Fresh | null = null; // a run found while the person was typing: read again when they say

/** Ask whether anything kept is out of date, if it has been a while (always, with no age given); asked for by
 * the person (Status's "Check for a new run"), the answer is said even when it is no. */
function checkFresh(olderThan?: number, say?: boolean) {
  if (fresh.asking || (olderThan && Date.now() - fresh.asked < olderThan)) return;
  fresh.asking = true;
  fresh.asked = Date.now();
  askServer(
    "getFresh",
    [],
    function (now) {
      fresh.asking = false;
      if (!now) return;
      if (fresh.run === null) {
        // the first answer is what the page's reads are measured against
        fresh.run = now.run;
        fresh.saved = now.saved;
        return;
      }
      if (now.run !== fresh.run) foundRun(now);
      else {
        if (fresh.saved === null) fresh.saved = now.saved;
        else if (now.saved !== fresh.saved) readSavedAgain(now, false);
        if (say) sayFresh("No run since this page read its numbers: they are the latest.", "");
      }
    },
    function (error) {
      fresh.asking = false;
      console.log("could not check for a new run: " + ((error && error.message) || error));
      if (say) sayFresh("Could not check for a new run: " + ((error && error.message) || error), "");
    },
  );
}

/** The page saved or discarded a change set itself: the answers that list them are old, and so is the word. */
function savedChanged() {
  forgetKept(["getWaiting", "getAppliedAnyway"]);
  fresh.saved = null;
}

/** Whether the person is in a field: a redraw now would take what they are typing. */
function typing(): boolean {
  var at = document.activeElement;
  return !!at && /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName) && !(at as HTMLInputElement).readOnly;
}

/** The engine has run since the page read: read again now, unless that would take a form from under the person. */
function foundRun(now: Fresh) {
  if (busy()) return; // a save is on its way: the next check finds the run again
  if (typing()) {
    freshFound = now;
    sayFresh("The engine has run since this page read its numbers.", "Show the new run");
    return;
  }
  readSavedAgain(now, true);
}

/**
 * Read the saved changes again, and with everything everything else: the run applied the saved changes, so the
 * page must stop drawing them over numbers that now hold them, in the same turn as it drops the old numbers.
 * The changes not saved yet stay as they are.
 */
function readSavedAgain(now: Fresh, everything: boolean) {
  askServer(
    "getWaitingEdits",
    [],
    function (sets) {
      savedEdits = {};
      (sets || []).forEach(function (w) {
        keepSaved(
          w.id,
          w.edits.map(function (edit, n) {
            return { target: editTarget(edit), entry: { edit: edit, text: w.texts[n] || editTarget(edit) } };
          }),
        );
      });
      drawWaitingCount();
      fresh.saved = now.saved;
      freshFound = null;
      if (!everything) {
        // saved or discarded from another page: the same numbers, with other changes over them
        forgetKept(["getWaiting", "getAppliedAnyway"]);
        if (!typing()) load(); // drawn again from what is kept, the changes over it; a form in use is left alone
        return;
      }
      fresh.run = now.run;
      forgetKept();
      closeDrawer(true);
      loadNavOrder();
      load();
      warm();
      sayFresh("The engine has run: this page has read its numbers again.", "");
    },
    function (error) {
      console.log("could not read the saved changes again: " + ((error && error.message) || error));
    },
  );
}

/** Say something about a new run under the page's header, with a button when there is something to do. */
function sayFresh(words: string, doIt: string) {
  var at = byId("fresh-notice");
  at.textContent = "";
  at.hidden = false;
  at.appendChild(el("span", words));
  if (doIt)
    at.appendChild(
      button(
        doIt,
        function () {
          if (freshFound) readSavedAgain(freshFound, true);
        },
        "text",
      ),
    );
  else
    setTimeout(function () {
      if (!freshFound) at.hidden = true;
    }, 8000);
}

// looked at again (another tab, another window, the phone unlocked): the engine may have run meanwhile
document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "visible") checkFresh(FRESH_BACK);
});
window.addEventListener("focus", function () {
  checkFresh(FRESH_BACK);
});
