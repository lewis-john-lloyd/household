// The order of the pages along the top and of each page's parts beneath: the household's own, kept as settings
// (page_order, and part_order:<page>). A tab is dragged into place with a mouse, or pressed and held and then
// dragged on a touch screen, or moved with Alt and the left or right arrow. The new order shows at once, is
// remembered by this browser, and is staged as a change to the setting like any other: saved and read by the
// engine, it becomes the order everywhere.

var navOrder: Record<string, string[]> = {}; // "" is the pages; a page's key is its parts
var NAV_CACHE = "household.navOrder";
var navSaved: Record<string, string> = {}; // the settings as the engine last read them: what a change is a change from

function navSetting(page: string) {
  return page ? "part_order:" + page : "page_order";
}

// A page's parts in the household's order.
function partsInOrder(page: string): string[][] {
  var parts = PAGE_PARTS[page];
  var keys = inSavedOrder(
    parts.map(function (p) {
      return p[0];
    }),
    navOrder[page],
  );
  return keys.map(function (k) {
    return parts.filter(function (p) {
      return p[0] === k;
    })[0];
  });
}

// Put the pages along the top in the household's order.
function orderPages() {
  var nav = document.querySelector("nav.tabs") as HTMLElement;
  var have = Array.prototype.map.call(nav.children, function (b: HTMLElement) {
    return b.id.replace("view-", "");
  }) as string[];
  inSavedOrder(have, navOrder[""]).forEach(function (k) {
    nav.appendChild(byId("view-" + k));
  });
}

// Redraw the tab bars that show now, after the order changed under them.
function redrawNav() {
  orderPages();
  if (view === "edit") drawEditTabs();
  drawGroupTabs();
  ["budget", "status"].forEach(function (p) {
    var bar = byId(p + "-tabs");
    var on = bar.querySelector("button[aria-pressed='true']") as HTMLElement | null;
    tabBar(bar, PAGE_NAMES[p], PAGE_PARTS[p], on ? on.dataset.tab || "" : "", function (part) {
      openPart(p, part);
    });
  });
  if (view === "flows") setFlowsTab(flowsTab);
}

// How many questions wait in Review, on the Books tab; nothing when there are none.
function reviewMark(n: number) {
  var tab = byId("view-books");
  var old = tab.querySelector(".count");
  if (old) tab.removeChild(old);
  if (!n) return;
  var mark = el("span", String(n), "count");
  mark.setAttribute("aria-label", n + " to review");
  tab.appendChild(mark);
}

// A saved order of pages under the names pages have now: Jobs and Equity are parts of Pay, Investments and
// Retirement of Wealth, each standing where the first of its parts stood.
var PAGE_NOW: Record<string, string> = { jobs: "pay", equity: "pay", investments: "wealth", retirement: "wealth" };
function pagesNow(keys: string[]): string[] {
  var out: string[] = [];
  keys.forEach(function (k) {
    var now = PAGE_NOW[k] || k;
    if (out.indexOf(now) < 0) out.push(now);
  });
  return out;
}

function readNavOrder(values: Record<string, string>) {
  var out: Record<string, string[]> = {};
  Object.keys(values).forEach(function (key) {
    if (key === "page_order") out[""] = pagesNow(orderKeys(values[key]));
    else if (key.indexOf("part_order:") === 0) out[key.slice(11)] = orderKeys(values[key]);
  });
  return out;
}

// At start: what this browser remembers, at once, and then what the household saved, when it differs.
function loadNavOrder() {
  try {
    navOrder = readNavOrder(JSON.parse(window.localStorage.getItem(NAV_CACHE) || "{}"));
  } catch (e) {
    navOrder = {};
  }
  redrawNav();
  ask(
    "getNavOrder",
    [],
    function (values) {
      navSaved = values || {};
      var saved = readNavOrder(values || {});
      reviewMark(Number((values || {}).review) || 0);
      // an order dragged here and not yet read by the engine stands over the saved one
      Object.keys(staged).forEach(function (t) {
        var e = staged[t].edit as Record<string, string>;
        if (e.kind === "parameter") Object.assign(saved, readNavOrder({ [e.key]: e.value }));
      });
      if (JSON.stringify(saved) === JSON.stringify(navOrder)) return;
      navOrder = saved;
      rememberNavOrder();
      redrawNav();
    },
    function () {
      // no saved order to be had: the order this browser remembers stands
    },
  );
}

function rememberNavOrder() {
  var values: Record<string, string> = {};
  Object.keys(navOrder).forEach(function (page) {
    values[navSetting(page)] = navOrder[page].join(", ");
  });
  try {
    window.localStorage.setItem(NAV_CACHE, JSON.stringify(values));
  } catch (e) {
    // a browser that keeps nothing still shows the order until the page is closed
  }
}

// A new order for the pages ("") or for a page's parts: kept here and staged as the setting's new value.
function setNavOrder(page: string, keys: string[]) {
  navOrder[page] = keys;
  rememberNavOrder();
  var names = keys.map(function (k) {
    if (!page) return ((byId("view-" + k).firstChild || { textContent: k }).textContent || k).trim();
    var part = PAGE_PARTS[page].filter(function (p) {
      return p[0] === k;
    })[0];
    return part ? part[1] : k;
  });
  stage(
    {
      kind: "parameter",
      key: navSetting(page),
      value: keys.join(", "),
      was: navSaved[navSetting(page)] ? { value: navSaved[navSetting(page)] } : null,
    },
    (page ? PAGE_NAMES[page] + "'s parts" : "pages") + " in the order: " + names.join(", "),
  );
}

// The groups in the order the household put them (group_order): as the edits in hand leave it where the
// editor's data is loaded, else as the engine last read it.
function groupOrderNow(): string[] {
  return orderKeys(editor ? settingNow("group_order") : navSaved.group_order || "");
}

// Put the groups in a new order: one parameter edit, a change from the saved order.
function setGroupOrder(names: string[]) {
  stage(
    {
      kind: "parameter",
      key: "group_order",
      value: names.join(", "),
      was: navSaved.group_order ? { value: navSaved.group_order } : null,
    },
    "groups in the order: " + names.join(", "),
  );
}

// ---- dragging a tab ----

var tabDrag: {
  box: HTMLElement;
  item: HTMLElement;
  x: number;
  y: number;
  on: boolean;
  moved: boolean;
  done: (keys: string[]) => void;
} | null = null;
var tabHold: number | null = null;
var tabDragged = false; // the click that ends a drag is not a press of the tab

function tabKeys(box: HTMLElement): string[] {
  return Array.prototype.map.call(box.children, function (b: HTMLElement) {
    return b.dataset.tab || b.id.replace("view-", "");
  }) as string[];
}

function tabDragBegin() {
  if (!tabDrag) return;
  tabDrag.on = true;
  tabDrag.item.classList.add("dragging");
  tabDrag.box.classList.add("reordering");
}

// Move the dragged tab past the tab under the pointer once the pointer is beyond that tab's middle.
function tabDragOver(x: number, y: number) {
  if (!tabDrag || !tabDrag.on) return;
  var under = document.elementFromPoint(x, y) as HTMLElement | null;
  var target = under && under.closest ? (under.closest("button") as HTMLElement | null) : null;
  if (!target || target === tabDrag.item || target.parentNode !== tabDrag.box) return;
  var r = target.getBoundingClientRect();
  var before = !!(tabDrag.item.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING); // item is before target
  if (before && x > r.left + r.width / 2) tabDrag.box.insertBefore(tabDrag.item, target.nextSibling);
  else if (!before && x < r.left + r.width / 2) tabDrag.box.insertBefore(tabDrag.item, target);
  else return;
  tabDrag.moved = true;
}

function tabDragEnd() {
  if (tabHold != null) clearTimeout(tabHold);
  tabHold = null;
  var d = tabDrag;
  tabDrag = null;
  if (!d || !d.on) return;
  d.item.classList.remove("dragging");
  d.box.classList.remove("reordering");
  tabDragged = true;
  setTimeout(function () {
    tabDragged = false;
  }, 0);
  if (d.moved) d.done(tabKeys(d.box));
}

window.addEventListener("pointermove", function (e) {
  if (!tabDrag || e.pointerType === "touch") return;
  if (!tabDrag.on && Math.abs(e.clientX - tabDrag.x) + Math.abs(e.clientY - tabDrag.y) > 8) tabDragBegin();
  if (tabDrag.on) tabDragOver(e.clientX, e.clientY);
});
window.addEventListener("pointerup", function (e) {
  if (e.pointerType !== "touch") tabDragEnd();
});

// Let a bar's tabs be put in another order; done is told the keys in their new order.
function reorderable(box: HTMLElement, done: (keys: string[]) => void) {
  if (box.dataset.reorder) return;
  box.dataset.reorder = "1";
  var tabAt = function (target: EventTarget | null) {
    var b = target && (target as HTMLElement).closest ? ((target as HTMLElement).closest("button") as HTMLElement | null) : null;
    return b && b.parentNode === box ? b : null;
  };
  box.addEventListener("pointerdown", function (e) {
    var item = tabAt(e.target);
    if (!item || e.pointerType === "touch" || e.button !== 0) return;
    tabDrag = { box: box, item: item, x: e.clientX, y: e.clientY, on: false, moved: false, done: done };
  });
  // on a touch screen a drag would scroll the page, so a tab is held a moment first
  box.addEventListener(
    "touchstart",
    function (e) {
      var item = tabAt(e.target);
      if (!item || e.touches.length !== 1) return;
      tabDrag = { box: box, item: item, x: e.touches[0].clientX, y: e.touches[0].clientY, on: false, moved: false, done: done };
      tabHold = setTimeout(tabDragBegin, 350);
    },
    { passive: true },
  );
  box.addEventListener(
    "touchmove",
    function (e) {
      if (!tabDrag) return;
      var t = e.touches[0];
      if (!tabDrag.on) {
        if (Math.abs(t.clientX - tabDrag.x) + Math.abs(t.clientY - tabDrag.y) > 8) tabDragEnd(); // a scroll, not a hold
        return;
      }
      e.preventDefault();
      tabDragOver(t.clientX, t.clientY);
    },
    { passive: false },
  );
  box.addEventListener("touchend", tabDragEnd);
  box.addEventListener("touchcancel", tabDragEnd);
  box.addEventListener("contextmenu", function (e) {
    if (tabDrag && tabDrag.on) e.preventDefault();
  });
  box.addEventListener(
    "click",
    function (e) {
      if (!tabDragged) return;
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );
  box.addEventListener("keydown", function (e) {
    var item = tabAt(e.target);
    if (!item || !e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    var to = e.key === "ArrowLeft" ? item.previousElementSibling : item.nextElementSibling;
    if (!to) return;
    e.preventDefault();
    box.insertBefore(item, e.key === "ArrowLeft" ? to : to.nextSibling);
    item.focus();
    done(tabKeys(box));
  });
}
