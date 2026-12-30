// Loading each view, switching views, and starting the page.

function load() {
  byId("controls").hidden = view !== "flows" || flowsTab === "overtime" || flowsTab === "search";
  if (view === "status") {
    byId("status-title").textContent = "Loading…";
    call(
      "getStatus",
      [],
      function (status) {
        drawStatus(status);
        loadWaitingCard();
        loadAppliedAnywayCard();
      },
      "status-title",
    );
    return;
  }
  if (view === "edit") {
    loadEditor();
    return;
  }
  if (view === "taxes") {
    loadTaxes();
    return;
  }
  if (view === "investments") {
    loadInvestments();
    return;
  }
  if (view === "retirement") {
    loadRetirement();
    return;
  }
  if (view === "home") {
    loadHome();
    return;
  }
  if (view === "equity") {
    loadEquity();
    return;
  }
  if (view === "budget") {
    loadBudget();
    return;
  }
  if (view === "jobs") {
    loadJobs();
    return;
  }
  if (flowsTab === "overtime") {
    loadSpendOverTime();
    return;
  }
  if (flowsTab === "search") {
    loadSearch();
    return;
  }
  if (!periodsLoaded.flows) {
    call(
      "getPeriods",
      [],
      function (list) {
        periodsLoaded.flows = list;
        if (!list.length) {
          byId("chart").textContent = "No flows yet: run compute.";
          return;
        }
        load();
      },
      "chart",
    );
    return;
  }
  if (!periodsLoaded.flows.length) {
    // an empty list is still an answer: coming back to the page says so again rather than asking for no period
    byId("chart").textContent = "No flows yet: run compute.";
    return;
  }
  fillPeriods(periodsLoaded.flows);
  byId("chart").textContent = "Loading…";
  call("getFlows", [chosen.flows, level], drawFlows, "chart");
}

function press(ids: string[], on: string) {
  ids.forEach(function (id) {
    byId(id).setAttribute("aria-pressed", String(id === on));
  });
}

function setView(next: string) {
  if (next === "subscriptions" || next === "recurring") {
    next = "budget";
    budget.tab = "recurring";
  } // older links
  if (next !== "budget") closeDrawer(true);
  view = next;
  press(
    [
      "view-status",
      "view-flows",
      "view-books",
      "view-budget",
      "view-pay",
      "view-wealth",
      "view-home",
      "view-taxes",
      "view-setup",
    ],
    "view-" + topOf(),
  );
  drawGroupTabs();
  if (view === "edit") drawEditTabs();
  byId("status").hidden = view !== "status";
  byId("flows").hidden = view !== "flows";
  byId("budget").hidden = view !== "budget";
  byId("edit").hidden = view !== "edit";
  byId("taxes").hidden = view !== "taxes";
  byId("investments").hidden = view !== "investments";
  byId("retirement").hidden = view !== "retirement";
  byId("home").hidden = view !== "home";
  byId("equity").hidden = view !== "equity";
  byId("jobs").hidden = view !== "jobs";
  document.querySelector("main")!.classList.toggle("wide", view === "flows");
  load();
}

// What Cashflow adds up by: Group, Line Item or Type. One choice for the Sankey, the Table and Over time.
function setLevel(next: string) {
  level = next;
  (byId("level") as HTMLSelectElement).value = level;
  spend.by = level as "group" | "line_item" | "type";
  load();
}

google.charts.load("current", { packages: ["sankey"] });
google.charts.setOnLoadCallback(function () {
  byId("view-status").addEventListener("click", function () {
    setView("status");
  });
  byId("view-flows").addEventListener("click", function () {
    openPart("flows", flowsTab === "search" ? partsInOrder("flows")[0][0] : flowsTab);
  });
  byId("view-books").addEventListener("click", function () {
    openPart("books", partsInOrder("books")[0][0]); // its first part, as its tabs are ordered
  });
  reorderable(document.querySelector("nav.tabs") as HTMLElement, function (keys) {
    setNavOrder("", keys);
  });
  loadNavOrder();
  byId("view-budget").addEventListener("click", function () {
    setView("budget");
  });
  byId("view-taxes").addEventListener("click", function () {
    if (taxView === "nextyear") taxView = ""; // Next year is a part of Pay: Taxes opens on its own first part
    setView("taxes");
  });
  byId("view-home").addEventListener("click", function () {
    setView("home");
  });
  // a page made of whole views or of editor parts opens on the first of them, as its tabs are ordered
  ["pay", "wealth", "setup"].forEach(function (page) {
    byId("view-" + page).addEventListener("click", function () {
      openPart(page, partsInOrder(page)[0][0]);
    });
  });
  // the parts of Budget, Status and Cashflow, from the one list the editor's submenu uses too
  [
    ["budget", "lines"],
    ["status", "overview"],
    ["flows", "sankey"],
  ].forEach(function (p) {
    tabBar(byId(p[0] + "-tabs"), PAGE_NAMES[p[0]], PAGE_PARTS[p[0]], p[1], function (part) {
      openPart(p[0], part);
    });
  });
  byId("pending-show").addEventListener("click", function () {
    var list = byId("pending-list");
    list.hidden = !list.hidden;
    this.textContent = list.hidden ? "Show" : "Hide";
  });
  byId("pending-save").addEventListener("click", saveStaged);
  byId("pending-dismiss").addEventListener("click", function () {
    byId("pending-msg").textContent = "";
    drawPending();
  });
  byId("pending-discard").addEventListener("click", discardStaged);
  if (window.matchMedia) {
    // the chart takes its colors when drawn: redraw it when light and dark swap
    var scheme = window.matchMedia("(prefers-color-scheme: dark)");
    var redraw = function () {
      if (view === "flows" || view === "investments" || view === "retirement" || view === "home") load();
    };
    var resized: number | null = null; // a wider or narrower window redraws the flow chart to fit, once it settles
    window.addEventListener("resize", function () {
      clearTimeout(resized!);
      resized = setTimeout(function () {
        if (view === "flows") load();
      }, 250);
    });
    if (scheme.addEventListener) scheme.addEventListener("change", redraw);
    else if (scheme.addListener) scheme.addListener(redraw);
  }
  window.addEventListener("beforeunload", function (e) {
    // unsaved changes, and a save not yet answered, live only here
    if (stagedOrder.length || busy() || unconfirmed) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  byId("level").addEventListener("change", function () {
    setLevel((byId("level") as HTMLSelectElement).value);
  });
  loadSavedEdits(); // what was saved and no run has applied yet shows as saved, not as unchanged
  // A link can open a page: ?view=taxes, or ?view=edit&tab=review (the weekly email's links do).
  if (google.script.url && google.script.url.getLocation)
    google.script.url.getLocation(function (location) {
      // &warm=no opens the views without reading the other pages in the background (a metered connection)
      warmOn = ((location && location.parameter) || {}).warm !== "no";
      openFrom(location);
      warm();
    });
  else {
    load();
    warm();
  }
});

/** A link's find as picks: "field:value,field:value", each a field of the part and what it must be. A comma
 * inside a value stays in it: only a comma with a field's name and a colon after it starts the next pick. */
function linkPicks(find: string): [string, string][] {
  return find
    .split(/,(?=[A-Za-z_]+:)/)
    .map(function (pair): [string, string] {
      var at = pair.indexOf(":");
      var field = pair.slice(0, Math.max(at, 0));
      var value = pair.slice(at + 1);
      // a link written before a Line Item had that name still finds what it meant
      if (field === "category") field = "line_item";
      if (field === "asks" && value === "category") value = "line_item";
      return [field, value];
    })
    .filter(function (pick) {
      return !!pick[0];
    });
}

// A link can open a page: ?view=taxes, ?view=budget&tab=recurring, ?view=edit&tab=review (the weekly email's
// links do). Older links to tabs that became pages (Edit's budget lines, jobs, recurring) open the page.
function openFrom(location: PageLocation | null) {
  var p = (location && location.parameter) || {};
  if (p.view === "cashflow") p.view = "flows";
  if (p.tab === "categories") p.tab = "line_items"; // the Line Items page under the name older links know
  var moved: Record<string, string> = { budget: "budget", jobs: "jobs", subscriptions: "recurring", recurring: "recurring" };
  if (p.view === "edit" && moved[p.tab]) {
    setView(moved[p.tab]);
    return;
  }
  if (p.view === "budget" && p.tab === "recurring") budget.tab = "recurring";
  // ?view=budget&period=2026-11 (or 2026-Q4, 2026) opens that period, its lens with it, when Budget opens
  if (/^\d{4}(-\d\d|-Q[1-4])?$/.test(p.period || "")) {
    budget.lens = lensOf(p.period);
    budget.period = p.period;
    budget.compare = defaultCompare(p.period);
  }
  if (!p.view && (p.tab === "log" || p.tab === "speed")) setStatusTab(p.tab);
  // Search is a part of Books, whichever page a link names it under (the weekly email says edit, older links
  // flows), and opens on the lines the link says to find: &find=status:waiting,decidedBy:waiting for a receipt
  if (p.tab === "search" && (!p.view || p.view === "edit" || p.view === "flows" || p.view === "books")) {
    if (p.find) findIn("search", linkPicks(p.find));
    openPart("flows", "search");
    return;
  }
  // an editor part opens where it lives now: ?view=edit&tab=settings opens Setup's Settings
  if (p.tab && EDIT_HOME[p.tab] && p.tab !== "transaction" && (!p.view || p.view === "edit" || p.view === EDIT_HOME[p.tab])) {
    // and on what the link says to find, as a card's button does: &find=waiting:yes, or kind:line,asks:Line Item
    if (p.find) findIn(p.tab, linkPicks(p.find));
    if (p.open) chooseIn(p.tab, p.open); // and on one thing in it: &open=<its key> (a setting, a merchant, a question)
    editTab = p.tab;
    setView("edit");
    return;
  }
  if (p.view === "edit") {
    editTab = "review";
    setView("edit");
    return;
  }
  if (
    p.view === "taxes" &&
    p.tab &&
    (p.tab === "nextyear" || // a part of Pay now, still opened by the link that names it under Taxes
      PAGE_PARTS.taxes.some(function (t) {
        return t[0] === p.tab;
      }))
  )
    taxView = p.tab;
  // ?view=pay (or wealth, setup) opens the page, at ?tab= when it names one of its parts, else at its first
  if (p.view === "pay" || p.view === "wealth" || p.view === "setup") {
    var parts = partsInOrder(p.view);
    var named = parts.filter(function (t) {
      return t[0] === p.tab || t[0] === "edit:" + p.tab;
    })[0];
    openPart(p.view, (named || parts[0])[0]);
    return;
  }
  if (p.view === "home" && p.tab && ["overview", "taxes", "mortgage", "terms", "improvements", "tests"].indexOf(p.tab) >= 0)
    homeView = p.tab;
  if (
    p.view === "retirement" &&
    p.tab &&
    RETIRE_PARTS.some(function (t) {
      return t[0] === p.tab;
    })
  )
    retireView = p.tab;
  // ?view=flows&tab=table (or overtime) opens that part of Where the money went
  if (p.view === "flows" && ["sankey", "table", "overtime"].indexOf(p.tab) >= 0) {
    openPart("flows", p.tab);
    return;
  }
  if (
    p.view === "investments" &&
    p.tab &&
    INVEST_PARTS.some(function (t) {
      return t[0] === p.tab;
    })
  )
    investView = p.tab;
  if (
    [
      "flows",
      "budget",
      "investments",
      "equity",
      "retirement",
      "home",
      "taxes",
      "jobs",
      "edit",
      "subscriptions",
      "recurring",
    ].indexOf(p.view) >= 0
  )
    setView(p.view);
  else load();
}
