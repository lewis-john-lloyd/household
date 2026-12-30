// Cashflow: the Sankey, and beside it the same money by what it is to the household.
function drawFlowSummary(s: FlowSummary) {
  var box = byId("flow-summary");
  box.textContent = "";
  var sum = function (items: FlowItem[]) {
    return items.reduce(function (a, i) {
      return a + i.amount;
    }, 0);
  };
  var stock = s.stock.length > 0;
  (
    [
      // with stock paid apart, these cards are about cash, and say so where it could be taken otherwise
      [
        s.earned ? "Income, in cash" : "Income",
        s.income,
        "came",
        s.earned ? "With the stock that vested, " + money.format(s.earned) + " was earned in all." : "",
      ],
      ["Other money in", s.other, "came", ""],
      [
        s.stockTax ? "Taxes, on cash pay" : "Taxes",
        s.taxes,
        "taxes",
        s.stockTax ? "And " + money.format(s.stockTax) + " was withheld from vests, in shares: see Stock." : "",
      ],
      ["Benefits", s.benefits, "taxes", ""],
      ["Retirement and HSA", s.savings, "put-away", ""],
      // a report from before deductions were told apart: run the engine to split them
      ["Deductions", s.deductions, "taxes", "The next run of the engine tells benefits from savings."],
      ["Went to", s.went, "went", ""],
    ] as [string, FlowItem[], string, string][]
  ).forEach(function (c) {
    if (!c[1].length) return;
    var panel = el("section", null, "panel flow-column " + c[2]);
    var head = el("div", null, "flow-head");
    head.appendChild(el("h2", c[0]));
    var total = sum(c[1]);
    head.appendChild(el("span", money.format(total), "flow-total"));
    panel.appendChild(head);
    var list = el("ul", null, "flow-items");
    c[1].forEach(function (i) {
      var li = el("li");
      var opens = function (go: () => void) {
        li.classList.add("opens");
        li.tabIndex = 0;
        li.setAttribute("role", "button");
        li.onclick = go;
        li.onkeydown = onEnter(go);
      };
      if (c[0] === "Went to") {
        // where it went opens its lines, each with its fixes (evidence.ts)
        li.setAttribute("aria-haspopup", "dialog");
        opens(function () {
          openFlowLines(i.name, i.amount);
        });
      }
      var label = el("div", null, "flow-label");
      label.appendChild(el("span", i.name));
      label.appendChild(el("span", money.format(i.amount), "n"));
      li.appendChild(label);
      var bar = el("div", null, "flow-bar");
      var fill = el("span");
      var widest = Math.max.apply(
        null,
        c[1].map(function (x) {
          return Math.abs(x.amount);
        }),
      );
      fill.style.width = (100 * Math.max(i.amount, 0)) / (widest || 1) + "%"; // a loss has no bar
      bar.appendChild(fill);
      li.appendChild(bar);
      li.title =
        i.name +
        ": " +
        money.format(i.amount) +
        (i.amount > 0 && total > 0 ? ", " + Math.round((100 * i.amount) / total) + "% of " + c[0].toLowerCase() : "");
      var made = i.parts || [];
      if (made.length > 1 || (made.length === 1 && made[0].name.indexOf(i.name) !== 0)) {
        // the stub's own lines behind it, shown on a click
        var lines = el("ul", null, "flow-parts");
        lines.hidden = true;
        made.forEach(function (part) {
          var row = el("li");
          row.appendChild(el("span", part.name));
          row.appendChild(el("span", money.format(part.amount), "n"));
          lines.appendChild(row);
        });
        li.appendChild(lines);
        li.setAttribute("aria-expanded", "false");
        opens(function () {
          lines.hidden = !lines.hidden;
          li.setAttribute("aria-expanded", String(!lines.hidden));
        });
        li.title += ". Choose it for the pay stubs' own lines.";
      }
      list.appendChild(li);
    });
    panel.appendChild(list);
    if (c[3]) panel.appendChild(el("p", c[3], "support flow-note"));
    box.appendChild(panel);
  });
  if (stock) box.appendChild(stockCard(s));
  if (s.through.length) {
    box.appendChild(
      el(
        "p",
        "On the way: " +
          s.through
            .map(function (t) {
              return t.name + " " + money.format(t.amount);
            })
            .join(", ") +
          ".",
        "support flow-through",
      ),
    );
  }
}

// Stock, apart from the cash: what vested, the taxes taken from it in shares, the shares kept; then what the
// plan's sales brought in, and whether more was sold than kept. Each line is signed as it moves the shares held.
function stockCard(s: FlowSummary) {
  var panel = el("section", null, "panel flow-column stock");
  panel.id = "flow-stock";
  var head = el("div", null, "flow-head");
  head.appendChild(el("h2", "Stock"));
  panel.appendChild(head);
  var list = el("ul", null, "flow-items stock-lines");
  var why: Record<string, string> = {
    "shares kept":
      "What vested, less the shares withheld for taxes: the shares that reached the brokerage, at their value that day.",
    sold: "What the stock plan's sales brought in, by the day of each sale. The cash reaches the bank as money from savings.",
    "shares drawn down": "The shares sold, at what they were worth when they vested, were more than the shares kept.",
    "shares added": "The shares kept were more than the shares sold, at what those were worth when they vested.",
  };
  s.stock.forEach(function (i) {
    var li = el("li", null, i.name === "shares kept" || i.name === "shares drawn down" || i.name === "shares added" ? "sum" : "");
    var label = el("div", null, "flow-label");
    label.appendChild(el("span", i.name));
    label.appendChild(el("span", money.format(i.amount), "n"));
    li.appendChild(label);
    if (why[i.name]) li.title = why[i.name];
    list.appendChild(li);
  });
  panel.appendChild(list);
  panel.appendChild(
    el("p", "Paid in shares and taxed in shares, so it is kept apart from the cash in the other cards.", "support flow-note"),
  );
  return panel;
}

var flowsTab = "sankey",
  lastFlows: Answer<"getFlows"> | null = null;

// Sankey, Table or Over time: a chart is drawn only while it shows, since it is sized to its box
function setFlowsTab(tab: string) {
  flowsTab = tab;
  var page = tab === "search" ? "books" : "flows"; // Search is a part of Books, drawn here
  tabBar(byId("flows-tabs"), PAGE_NAMES[page], PAGE_PARTS[page], tab, function (part) {
    openPart(page, part);
  });
  byId("flows-sankey").hidden = tab !== "sankey";
  byId("flow-summary").hidden = tab !== "table";
  byId("flows-overtime").hidden = tab !== "overtime";
  byId("flows-search").hidden = tab !== "search";
  byId("controls").hidden = tab === "overtime" || tab === "search"; // one period's controls; these set their own
  if (tab === "overtime") loadSpendOverTime();
  else if (tab === "search") loadSearch();
  else if (tab === "sankey" && lastFlows) drawFlows(lastFlows);
  else if (!lastFlows && view === "flows") load();
}

function drawFlows(result: Answer<"getFlows">) {
  var chart = byId("chart");
  var note = byId("flows-note");
  lastFlows = result;
  drawFlowSummary(result.summary);
  if (flowsTab !== "sankey") return;
  if (!result.rows.length) {
    chart.textContent = "No flows for this period.";
    note.textContent = "";
    return;
  }
  // each node shows its name as every page writes one, and its total; two nodes that would read alike keep
  // the names they are stored under, since the chart knows a node by what it shows
  var label: Record<string, string> = {};
  var shown: Record<string, number> = {};
  result.totals.forEach(function (t) {
    var words = pretty(t.name) + "  " + money.format(t.total);
    shown[words] = (shown[words] || 0) + 1;
  });
  result.totals.forEach(function (t) {
    var words = pretty(t.name) + "  " + money.format(t.total);
    label[t.name] = shown[words] > 1 ? t.name + "  " + money.format(t.total) : words;
  });
  var data = new google.visualization.DataTable();
  data.addColumn("string", "From");
  data.addColumn("string", "To");
  data.addColumn("number", "Amount");
  data.addColumn({ type: "string", role: "tooltip" });
  data.addRows(
    result.rows.map(function (r) {
      return [label[r[0]], label[r[1]], r[2], pretty(r[0]) + " → " + pretty(r[1]) + ": " + money.format(r[2])];
    }),
  );
  var named: Record<string, string> = {}; // a node's label back to its name, for a click on it
  Object.keys(label).forEach(function (n) {
    named[label[n]] = n;
  });
  var went: Record<string, number> = {};
  result.summary.went.forEach(function (i) {
    went[i.name] = i.amount;
  });
  var height = Math.max(480, 28 * result.rows.length);
  chart.style.height = height + "px";
  chart.textContent = "";
  // Google draws the chart in its own colors: hand it the page's, so labels read in dark mode too
  var css = getComputedStyle(document.documentElement);
  var token = function (name: string) {
    return css.getPropertyValue(name).trim();
  };
  var sankey = new google.visualization.Sankey(chart);
  // a click on where money went opens its lines, as the table's rows do
  google.visualization.events.addListener(sankey, "select", function () {
    var picked = sankey.getSelection()[0] as { name?: string } | undefined;
    var name = picked && picked.name ? named[picked.name] : "";
    if (name && name in went) openFlowLines(name, went[name]);
  });
  sankey.draw(data, {
    height: height,
    backgroundColor: "transparent",
    sankey: {
      node: {
        nodePadding: 18,
        width: 8,
        label: { color: token("--on-surface"), fontName: "Roboto Flex", fontSize: 13 },
        colors: [token("--seg-1"), token("--seg-2"), token("--seg-3"), token("--seg-4"), token("--primary")],
      },
      link: { color: { fill: token("--outline"), fillOpacity: 0.45 } },
    },
    tooltip: { textStyle: { color: "#1f1f1f" } },
  });
  note.textContent = result.dropped.length
    ? "Left out to keep the chart drawable (they would loop back): " +
      result.dropped
        .map(function (r) {
          return r[0] + " → " + r[1];
        })
        .join(", ")
    : "";
}

// What an order history says a charge bought: the first few items, the rest behind "+N more".
function itemList(items: Item[]) {
  var list = document.createElement("ul");
  list.className = "items";
  function add(i: Item) {
    var li = document.createElement("li");
    li.textContent = i.name + " · " + cents.format(i.amount);
    li.title = i.name;
    list.appendChild(li);
  }
  items.slice(0, ITEMS_SHOWN).forEach(add);
  if (items.length > ITEMS_SHOWN) {
    var more = document.createElement("li");
    more.className = "more";
    more.textContent = "+" + (items.length - ITEMS_SHOWN) + " more";
    more.title = "show them all";
    more.onclick = function (e) {
      e.stopPropagation();
      more.remove();
      items.slice(ITEMS_SHOWN).forEach(add);
    };
    list.appendChild(more);
  }
  return list;
}

// The lines behind where money went in the chosen period: a Line Item's (or, by Group, its Line Items'), the most
// spent first, each with its fixes. A year's monthly average is a twelfth of the year's lines, so it lists those.
function openFlowLines(name: string, amount: number) {
  var period = chosen.flows || "";
  var average = period.indexOf(" ") > 0;
  var whole = average ? period.slice(0, 4) : period;
  var days = periodDays(whole);
  var byGroup = level === "group";
  var byType = level === "type";
  var d = drawer(
    pretty(name),
    (average ? "Each month of " + whole + " on average: " : periodName(whole) + ": ") +
      money.format(amount) +
      (byGroup ? ", every Line Item in the Group." : byType ? ", whatever Line Item paid." : ".") +
      (average ? " These are the year's Transactions; the average is a twelfth of them." : ""),
  );
  var box = el("div", "Loading…", "drawer-section support");
  box.id = "flow-lines";
  d.appendChild(box);
  if (!byGroup && !byType) {
    // a Line Item's budget is one click on: its drawer on the Budget page
    var link = button(
      "Open its budget",
      function () {
        closeDrawer();
        budget.tab = "lines";
        budget.open = { line_item: name };
        setView("budget");
      },
      "text",
    );
    d.insertBefore(link, box);
  }
  d.insertBefore(searchLink(byGroup ? "group" : byType ? "type" : "line_item", name, days[0], days[1]), box);
  call(
    "getLines",
    [days[0], days[1], byGroup || byType ? [] : [name], byGroup ? [name] : [], byType ? [name] : []],
    function (list) {
      var draw = function () {
        box.textContent = "";
        box.className = "drawer-section";
        box.appendChild(lineList(list, draw));
      };
      draw();
    },
    "flow-lines",
  );
}
