// The Lines tab's table by Group (the A2 design): Groups that open and shut, line items with their budget lines,
// recurring charges and giving recipients as breakdowns, and a loan's parts rolled into one row. A redraw keeps
// the page where it is and the focus on the row used.

// A row that opens and shuts what is under it: its name with a chevron, and a click or Enter to toggle.
function foldName(td: HTMLElement, name: string, open: boolean) {
  var chev = el("span", null, "chev" + (open ? " open" : ""));
  chev.appendChild(icon("chevron"));
  td.appendChild(chev);
  td.appendChild(document.createTextNode(name));
}

function foldRow(row: HTMLElement, key: string, open: boolean, flip: () => void) {
  row.tabIndex = 0;
  row.dataset.fold = key;
  row.setAttribute("aria-expanded", open ? "true" : "false");
  var go = function () {
    flip();
    redrawKeeping(key);
  };
  row.onclick = go;
  row.onkeydown = onEnter(go);
}

// Redraw the page (where it is) with the focus back on the row or button that was used.
function redrawKeeping(key: string) {
  drawBudgetPage();
  document.querySelectorAll<HTMLElement>("#budget-body [data-fold]").forEach(function (n) {
    if (n.dataset.fold === key) n.focus({ preventScroll: true });
  });
}

function budgetTable(v: BudgetView) {
  var wrap = el("div", null, "scroll");
  var table = el("table", null, "bv");
  var head = el("tr");
  var kindKey = function (x: ViewGroup | ViewLine) {
    return (x as ViewLine).line_item ? kindOf(linesFor((x as ViewLine).line_item)) : "";
  };
  // each column but "How the budget is set" and "Status" sorts the Groups, and the line items within each
  var keys: (((x: ViewGroup | ViewLine) => string | number) | null)[] = [
    function (x) {
      return ((x as ViewGroup).name || (x as ViewLine).line_item || "").toLowerCase();
    },
    null,
    kindKey,
    function (x) {
      return x.target || 0;
    },
    function (x) {
      return x.actual || 0;
    },
    function (x) {
      return x.target > 0 ? x.actual / x.target : x.actual > 0 ? Infinity : 0;
    },
    null,
  ];
  var sort = budget.sort && budget.sort.col < keys.length ? budget.sort : { col: -1, dir: 1 };
  ["Line Item", "How the budget is set", "Kind", "Budget", "Spent", "Used", "Status"].forEach(function (h, i) {
    var th = el("th", null, i === 1 || i === 2 || i === 5 || i === 6 ? "text" : "");
    if (!keys[i]) {
      th.textContent = h;
      head.appendChild(th);
      return;
    }
    sortHead(th, h, sort.col === i ? (sort.dir > 0 ? "asc" : "desc") : "", function () {
      budget.sort = sort.col === i ? { col: i, dir: -sort.dir } : { col: i, dir: i === 0 || i === 2 ? 1 : -1 };
      drawBudgetPage();
    });
    head.appendChild(th);
  });
  table.appendChild(el("thead")).appendChild(head);
  var body = el("tbody");
  var order = function <T extends ViewGroup | ViewLine>(list: T[]): T[] {
    if (sort.col < 0) return list;
    var k = keys[sort.col]!; // a column that sorts
    return list.slice().sort(function (a, b) {
      var x = k(a),
        y = k(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  };
  var inForce = function (line_item: string) {
    return linesFor(line_item).filter(function (x) {
      return x.in_force !== "ended";
    });
  };
  order(v.groups).forEach(function (g) {
    // Two levels and no more: a Group, opened and shut by its header (open at first), and its Line Items, each
    // with its budget beside what it spent. A Line Item with no budget in force is unplanned and comes after the
    // planned ones. A Group of one Line Item is that row alone.
    var planned = g.lines.filter(function (l) {
      return inForce(l.line_item).length || l.target;
    });
    var unplanned = g.lines.filter(function (l) {
      return planned.indexOf(l) < 0;
    });
    var alone = g.lines.length === 1; // a Group of one Line Item is that row alone, its Group a tag on it
    var gKey = "group:" + g.name;
    var gOpen = alone || !(budget.shut && budget.shut[gKey]);
    if (!alone) {
      var gr = el("tr", null, "group fold");
      foldName(cell(gr, ""), pretty(g.name), gOpen);
      cell(gr, g.lines.length + " Line Item" + (g.lines.length > 1 ? "s" : ""), "text rule");
      cell(gr, "", "text");
      cell(gr, g.target ? money.format(g.target) : "");
      cell(gr, money.format(g.actual));
      var gUsed = cell(gr, "", "text");
      gUsed.appendChild(
        spentBar(
          g.actual,
          g.target,
          totalOver(
            g.lines.map(function (l) {
              return judgeLine(v, l, inForce(l.line_item));
            }),
          ),
        ),
      );
      cell(gr, "", "text");
      foldRow(gr, gKey, gOpen, function () {
        budget.shut = budget.shut || {};
        budget.shut[gKey] = gOpen;
      });
      body.appendChild(gr);
    }
    if (!gOpen) return;
    var lineRow = function (l: ViewLine, cls: string) {
      var lines = inForce(l.line_item);
      var several = lines.length > 1; // budgets from before a Line Item had one: its drawer merges or ends them
      var nest = alone ? "" : " nested"; // a row inside a Group: drawn on the Group's guide line
      var row = el(
        "tr",
        null,
        cls + nest + (budget.open && budget.open.line_item === l.line_item && !budget.open.line ? " chosen" : ""),
      );
      row.tabIndex = 0;
      var name = cell(row, "");
      name.appendChild(el("span", null, "chev-space"));
      // one made without a name says so in place of a name, until it is given one (Books, Line Items)
      if (l.line_item.indexOf(NEEDS_NAME) === 0) {
        var unnamed = el("span", "Needs a name", "tag warn needs-name");
        unnamed.title = l.line_item;
        name.appendChild(unnamed);
      } else name.appendChild(document.createTextNode(pretty(l.line_item)));
      if (alone && g.name && g.name !== l.line_item) name.appendChild(el("span", pretty(g.name), "tag group-tag"));
      if (
        lines.some(function (x) {
          return changedText("budget_line|" + x.line);
        })
      )
        name.appendChild(el("span", "changed", "tag warn"));
      var parts: string[] = [];
      if (several) parts.push(lines.length + " budgets");
      else if (lines.length === 1 && lines[0].rule === "recurring" && l.recurring.length)
        parts.push(countOf(l.recurring.length, "recurring charge", "recurring charges")); // the rule is its charges
      else parts.push(lines.length ? shortHow(lines[0]) : l.target ? "Scheduled" : "No budget");
      if (l.recurring.length && !(lines.length === 1 && lines[0].rule === "recurring"))
        parts.push(countOf(l.recurring.length, "recurring charge", "recurring charges"));
      var how = cell(row, parts.join("; "), "text rule");
      if (lines.length === 1) how.title = String(lines[0].in_words || "");
      var kind = kindOf(lines);
      var kc = cell(row, "", "text");
      kc.appendChild(kindChip(kind));
      cell(row, l.target ? money.format(l.target) : "");
      var st = lineStatus(v, l, lines);
      var judged = judgeLine(v, l, lines); // by its year for a line set per year, else its period
      var pace = judged.yearly ? yearPace(v, l.line_item, lines) : null;
      cell(row, money.format(l.actual), judged.over ? "over" : "");
      var used = cell(row, "", "text");
      used.appendChild(pace ? yearBar(pace) : spentBar(l.actual, l.target));
      var sc = cell(row, "", "text status");
      if (st) sc.appendChild(statusTag(st, st.tone === "check" ? checkAction(st, l.line_item, v) : undefined));
      if (l.balance != null) sc.appendChild(statusTag(fundText(l.balance)));
      row.setAttribute("aria-haspopup", "dialog");
      sc.appendChild(openHint());
      var open = function () {
        budget.open = { line_item: l.line_item };
        openLine(l.line_item, v);
      };
      row.onclick = open;
      row.onkeydown = onEnter(open);
      body.appendChild(row);
    };
    // every Line Item is a row with its budget beside what it spent: the planned first, then the ones with no
    // budget that spent in the period
    order(planned).forEach(function (l) {
      lineRow(l, "line");
    });
    order(unplanned).forEach(function (l) {
      lineRow(l, "line unplanned-item");
    });
  });
  table.appendChild(body);
  wrap.appendChild(table);
  return wrap;
}
