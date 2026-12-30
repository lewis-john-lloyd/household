// Where the money went, Over time: what was spent each month (daily_actuals, never what was budgeted), stacked by
// Group or by a Group's Line Items, in dollars or as each month's share, with one-offs left out on request. The
// book is the Budget page's (getBudgetBook, read once a visit and shared), shaped here by spendingOverTime
// in budgetview.ts. Up to eight Groups or Line Items are drawn, each keeping its color while it stays chosen; the
// rest fold into Other, so a month's bar is always all of its spending.

var SPEND_MAX = 8; // --series-1 to --series-8
var SPEND_DEFAULT = 6;
var spend = {
  percent: false,
  by: "group" as "group" | "line_item" | "type", // type: what was bought, whatever line item paid
  group: "", // with Line Items: the Group they are drawn from, or all of them
  range: { unit: "years", years: 2, days: 0, end: "today" } as SearchRange, // the months drawn: two years to start
  withoutOneOffs: false,
  picked: {} as Record<string, Record<string, number>>, // per level and group: key -> its color slot
};

function loadSpendOverTime() {
  var box = byId("flows-overtime");
  if (budget.data) {
    drawSpendOverTime();
    return;
  }
  box.textContent = "Loading…";
  call(
    "getBudgetBook",
    [],
    function (d) {
      budget.data = d;
      drawSpendOverTime();
    },
    "flows-overtime",
  );
}

// the months the range shows: from its first (none for all time) to its last
function spendMonths(): { from: string | undefined; to: string } {
  var r = searchRange(spend.range, today());
  return { from: r.from ? r.from.slice(0, 7) : undefined, to: r.to.slice(0, 7) };
}

function drawSpendOverTime() {
  if (view !== "flows" || flowsTab !== "overtime" || !budget.data) return;
  var box = byId("flows-overtime");
  box.textContent = "";
  var book = budget.data.book;
  var months = spendMonths();
  var data = spendingOverTime(book, spend.by, {
    from: months.from,
    to: months.to,
    withoutOneOffs: spend.withoutOneOffs,
    group: spend.by === "line_item" ? spend.group || undefined : undefined,
  });
  box.appendChild(spendToolbar(book));
  if (!data.months.length) {
    empty(box, "No spending in this range.", "Choose a longer one.");
    return;
  }
  // the chosen keys keep their color slot; a first look picks the most spent
  var context = spend.by + "|" + (spend.by === "line_item" ? spend.group : "");
  var picked = (spend.picked[context] = spend.picked[context] || {});
  Object.keys(picked).forEach(function (k) {
    if (data.keys.indexOf(k) < 0) delete picked[k];
  });
  if (!Object.keys(picked).length && !spend.picked[context + "|touched"])
    data.keys.slice(0, SPEND_DEFAULT).forEach(function (k, i) {
      picked[k] = i + 1;
    });
  var shown = data.keys.filter(function (k) {
    return picked[k] !== undefined;
  });
  var colorOf = function (k: string) {
    return k === "" ? "var(--outline)" : "var(--series-" + picked[k] + ")";
  };
  var nameOf = function (k: string) {
    return k === "" ? "Other" : pretty(k);
  };
  // each month's parts, the shown keys most spent first from the bottom, then Other on top; and under the line,
  // what came back beyond what was spent, the same way
  var rest = function (all: number[], of: (k: string, i: number) => number) {
    return data.months.map(function (_, i) {
      var left = all[i];
      shown.forEach(function (k) {
        left -= of(k, i);
      });
      return Math.max(Math.round(left * 100) / 100, 0);
    });
  };
  var backOf = function (k: string, i: number) {
    return (data.below[k] || [])[i] || 0;
  };
  var other = rest(data.spent, function (k, i) {
    return data.values[k][i];
  });
  var otherBack = rest(
    data.months.map(function (_, i) {
      return data.spent[i] - data.totals[i];
    }),
    backOf,
  );
  var some = function (v: number) {
    return v > 0;
  };
  var stack = shown.concat(other.some(some) || otherBack.some(some) ? [""] : []);
  var valueOf = function (k: string, i: number) {
    return k === "" ? other[i] : data.values[k][i];
  };
  var belowOf = function (k: string, i: number) {
    return k === "" ? otherBack[i] : backOf(k, i);
  };
  var anyBack = data.months.some(function (_, i) {
    return data.spent[i] - data.totals[i] > 0.004;
  });

  var cols = el("div", null, "over-cols");
  box.appendChild(cols);
  var main = el("section", null, "panel spend-chart tax-history"); // the charts' shared legend and tooltip
  cols.appendChild(main);
  var level =
    spend.by === "type"
      ? "type (what was bought, whatever Line Item paid)"
      : spend.by === "group"
        ? "group"
        : spend.group
          ? pretty(spend.group) + "'s Line Items"
          : "line_item";
  main.appendChild(el("h3", "Spent each month, by " + level + (spend.percent ? ", as a share" : "")));
  var range =
    data.months[0] === data.months[data.months.length - 1]
      ? monthWords(data.months[0])
      : monthWords(data.months[0]) + " to " + monthWords(data.months[data.months.length - 1]);
  main.appendChild(
    el(
      "p",
      "What was spent, not what was budgeted, " +
        range +
        (spend.withoutOneOffs ? ", without Transactions marked one-off" : "") +
        ". " +
        (anyBack
          ? spend.percent
            ? "Shares are of what was spent; money back is left out of them. "
            : "A month's total is what was spent less what came back, which is drawn under the line. "
          : "") +
        (spend.by === "group" ? "Choose a Group's bar to see its Line Items." : "Choose a bar to see its Transactions.") +
        (book.oneOffs === undefined ? " One-offs can be left out after the next run." : ""),
      "support",
    ),
  );
  var legend = el("div", null, "legend");
  stack.forEach(function (k) {
    var item = el("span", nameOf(k));
    item.style.setProperty("--swatch", colorOf(k));
    legend.appendChild(item);
  });
  main.appendChild(legend);
  main.appendChild(
    spendBars(data, stack, valueOf, belowOf, colorOf, nameOf, function (k, month) {
      if (k === "") return;
      if (spend.by === "group") {
        spend.by = "line_item";
        level = spend.by; // the one choice of what Cashflow adds up by
        (byId("level") as HTMLSelectElement).value = level;
        spend.group = k;
        drawSpendOverTime();
        return;
      }
      openSpendLines(k, month, valueOf(k, data.months.indexOf(month)));
    }),
  );
  main.appendChild(spendTable(data, stack, valueOf, belowOf, colorOf, nameOf));
  cols.appendChild(spendPicker(data, picked, context));
}

function spendToolbar(book: BudgetBook) {
  var bar = el("div", null, "r-toolbar over-bar spend-bar");
  rangeChip(bar, spend.range, today(), { years: [1, 2, 5, 10], allTime: true }, function (r) {
    spend.range = r;
    drawSpendOverTime();
  });
  var seg = function (label: string, choices: [string, string][], on: string, pick: (v: string) => void) {
    var s = el("div", null, "segmented");
    s.setAttribute("role", "group");
    s.setAttribute("aria-label", label);
    choices.forEach(function (c) {
      var b = button(c[1], function () {
        pick(c[0]);
        drawSpendOverTime();
      });
      b.setAttribute("aria-pressed", String(on === c[0]));
      s.appendChild(b);
    });
    bar.appendChild(s);
  };
  seg(
    "Show",
    [
      ["dollars", "Dollars"],
      ["percent", "Percent"],
    ],
    spend.percent ? "percent" : "dollars",
    function (v) {
      spend.percent = v === "percent";
    },
  );
  // the same choice as the Sankey's and the Table's: Group, Line Item or Type
  var by = choice(["group", "line_item", "type"], spend.by, { group: "Group", line_item: "Line Item", type: "Type" });
  by.setAttribute("aria-label", "Add up by");
  by.onchange = function () {
    spend.by = by.value as "group" | "line_item" | "type";
    level = spend.by;
    (byId("level") as HTMLSelectElement).value = level;
    drawSpendOverTime();
  };
  var byLabel = el("label", "Add up by ", "add-up-by");
  byLabel.appendChild(by);
  bar.appendChild(byLabel);
  if (spend.by === "line_item") {
    var groups = Object.keys(book.groups)
      .map(function (c) {
        return book.groups[c];
      })
      .filter(function (g, i, all) {
        return all.indexOf(g) === i;
      })
      .sort();
    var names: Record<string, string> = { "": "All Groups" };
    groups.forEach(function (g) {
      names[g] = pretty(g);
    });
    var which = choice([""].concat(groups), spend.group, names);
    which.setAttribute("aria-label", "Which Group's Line Items");
    which.onchange = function () {
      spend.group = which.value;
      drawSpendOverTime();
    };
    bar.appendChild(which);
  }
  var once = el("label", null, "spend-oneoff");
  var check = el("input") as HTMLInputElement;
  check.type = "checkbox";
  check.checked = spend.withoutOneOffs;
  check.disabled = book.oneOffs === undefined;
  check.onchange = function () {
    spend.withoutOneOffs = check.checked;
    drawSpendOverTime();
  };
  once.appendChild(check);
  once.appendChild(document.createTextNode(" Leave out one-offs"));
  if (check.disabled) once.title = "The next run marks which spending was one-off";
  bar.appendChild(once);
  return bar;
}

function spendBars(
  data: SpendOverTime,
  stack: string[],
  valueOf: (k: string, i: number) => number,
  belowOf: (k: string, i: number) => number,
  colorOf: (k: string) => string,
  nameOf: (k: string) => string,
  choose: (k: string, month: string) => void,
) {
  var wrap = el("div", null, "spend-plot");
  var NS = "http://www.w3.org/2000/svg";
  var svgEl = function (name: string, attrs: Record<string, string | number>, parent?: Element) {
    var e = document.createElementNS(NS, name);
    Object.keys(attrs).forEach(function (k) {
      e.setAttribute(k, String(attrs[k]));
    });
    if (parent) parent.appendChild(e);
    return e;
  };
  var share = function (v: number, i: number) {
    return data.spent[i] > 0 ? (v / data.spent[i]) * 100 : 0;
  };
  var back = function (i: number) {
    return Math.max(data.spent[i] - data.totals[i], 0); // what came back that month, drawn under the line
  };
  var shown = function (k: string, i: number) {
    return spend.percent ? share(valueOf(k, i), i) : valueOf(k, i);
  };
  var hi = spend.percent ? 100 : Math.max.apply(null, data.spent.concat([1]));
  var lo = spend.percent
    ? 0
    : Math.max.apply(
        null,
        data.months.map((_, i) => back(i)),
      );
  var step = spend.percent ? 25 : Math.pow(10, Math.floor(Math.log10(hi / 4)));
  if (!spend.percent)
    [1, 2, 2.5, 5, 10].some(function (k) {
      if (hi / (step * k) <= 5) {
        step *= k;
        return true;
      }
      return false;
    });
  var top = spend.percent ? 100 : Math.ceil((hi * 1.05) / step) * step;
  var bottom = lo > 0 ? Math.ceil((lo * 1.05) / step) * step : 0; // how far under the line the axis runs
  var width = Math.max(Math.min(byId("flows-overtime").clientWidth - (window.innerWidth > 900 ? 360 : 48), 1100), 320),
    height = 320;
  var mg = { top: 12, right: 8, bottom: 28, left: 52 };
  var y = function (v: number) {
    return mg.top + ((top - v) / (top + bottom)) * (height - mg.top - mg.bottom);
  };
  var svg = svgEl("svg", {
    viewBox: "0 0 " + width + " " + height,
    class: "history-chart spend-bars",
    role: "img",
    "aria-label": "Spending each month, stacked by " + spend.by + "; the months are in the table below",
  });
  wrap.appendChild(svg);
  var label = function (v: number): string {
    if (spend.percent) return Math.round(v) + "%";
    if (v < 0) return "-" + label(-v);
    return v >= 1e6 ? "$" + (v / 1e6).toFixed(1) + "M" : v >= 1000 ? "$" + Math.round(v / 100) / 10 + "k" : "$" + Math.round(v);
  };
  for (var t = -bottom; t <= top + 0.001; t += step) {
    if (Math.abs(t) < step / 1000) t = 0;
    svgEl("line", { x1: mg.left, x2: width - mg.right, y1: y(t), y2: y(t), class: t === 0 ? "zero" : "grid" }, svg);
    svgEl("text", { x: mg.left - 8, y: y(t) + 4, "text-anchor": "end", class: "axis" }, svg).textContent = label(t);
  }
  var n = data.months.length;
  var gap = (width - mg.left - mg.right) / n;
  var bw = Math.max(Math.min(gap - 2, 32), 2);
  var now = today().slice(0, 7);
  var every = n > 36 ? 12 : n > 18 ? 3 : 1; // labels: years over long ranges, quarters, else every month
  var tip = el("div", null, "tip");
  tip.hidden = true;
  wrap.appendChild(tip);
  data.months.forEach(function (month, i) {
    var x = mg.left + gap * i + (gap - bw) / 2;
    var col = svgEl("g", { class: "spend-month" + (month === now ? " now" : "") }, svg);
    var up = 0;
    var parts = stack.filter(function (k) {
      return valueOf(k, i) > 0;
    });
    parts.forEach(function (k, p) {
      var v = shown(k, i);
      var h = y(up) - y(up + v);
      var seg = svgEl(
        "rect",
        {
          x: x,
          width: bw,
          y: y(up + v),
          height: Math.max(h - (h > 6 ? 2 : h > 3 ? 1 : 0), 0.5), // a surface gap between the parts
          fill: colorOf(k),
          rx: p === parts.length - 1 ? Math.min(2, bw / 2) : 0,
          class: k === "" ? "other" : "part",
        },
        col,
      );
      seg.addEventListener("click", function () {
        choose(k, month);
      });
      up += v;
    });
    // under the line: what came back beyond what was spent, a part for each key it came back to
    var backs = spend.percent
      ? []
      : stack.filter(function (k) {
          return belowOf(k, i) > 0;
        });
    var down = 0;
    backs.forEach(function (k, p) {
      var v = belowOf(k, i);
      var h = y(-(down + v)) - y(-down);
      var seg = svgEl(
        "rect",
        {
          x: x,
          width: bw,
          y: y(-down) + (h > 3 ? 1 : 0),
          height: Math.max(h - (h > 6 ? 2 : h > 3 ? 1 : 0), 0.5),
          fill: colorOf(k),
          rx: p === backs.length - 1 ? Math.min(2, bw / 2) : 0,
          class: "back",
        },
        col,
      );
      seg.addEventListener("click", function () {
        choose(k, month);
      });
      down += v;
    });
    var crowded = i > 0 && i < (every === 1 ? 1 : every === 3 ? 2 : 4); // too near the first month's label
    if (!crowded && (i === 0 || (every === 12 ? month.slice(5) === "01" : every === 3 ? /-(01|04|07|10)$/.test(month) : true))) {
      var text =
        every === 12 || (month.slice(5) === "01" && every === 3)
          ? month.slice(0, 4)
          : MONTH_SHORT[Number(month.slice(5)) - 1] + (i === 0 || month.slice(5) === "01" ? " " + month.slice(2, 4) : "");
      if (every === 12 && i === 0 && month.slice(5) !== "01")
        text = MONTH_SHORT[Number(month.slice(5)) - 1] + " " + month.slice(0, 4);
      svgEl("text", { x: x + bw / 2, y: height - 8, "text-anchor": "middle", class: "axis" }, svg).textContent = text;
    }
    // the whole column answers the pointer, wider than its bar
    var hit = svgEl(
      "rect",
      { x: mg.left + gap * i, width: gap, y: mg.top, height: height - mg.top - mg.bottom, fill: "transparent", class: "hit" },
      col,
    );
    hit.addEventListener("click", function (ev) {
      // a click on the column, not a part: the part under the pointer's height
      var r = svg.getBoundingClientRect();
      var py = (((ev as MouseEvent).clientY - r.top) / r.height) * height;
      var at = 0;
      for (var p = 0; p < parts.length; p++) {
        at += shown(parts[p], i);
        if (py >= y(at)) {
          choose(parts[p], month);
          return;
        }
      }
    });
    hit.addEventListener("mouseenter", function () {
      tip.textContent = "";
      tip.appendChild(
        el(
          "div",
          monthWords(month) +
            (month === now ? ", so far" : "") +
            ": " +
            money.format(data.totals[i]) +
            (back(i) > 0.004 ? ", after " + money.format(back(i)) + " back" : ""),
          "strong",
        ),
      );
      parts
        .slice()
        .reverse()
        .forEach(function (k) {
          var row = el("div", null, "row");
          var name = el("span");
          var key = el("i", null, "key");
          key.style.background = colorOf(k);
          name.appendChild(key);
          name.appendChild(document.createTextNode(nameOf(k)));
          row.appendChild(name);
          var figures = el("span", null, "figures");
          figures.appendChild(el("span", money.format(valueOf(k, i))));
          figures.appendChild(el("span", Math.round(share(valueOf(k, i), i)) + "%", "pct"));
          row.appendChild(figures);
          tip.appendChild(row);
        });
      stack.forEach(function (k) {
        if (belowOf(k, i) > 0)
          tip.appendChild(el("div", nameOf(k) + ": " + money.format(belowOf(k, i)) + " more back than spent", "support"));
      });
      if (!parts.length) tip.appendChild(el("div", "Nothing spent"));
      tip.hidden = false;
      var r = svg.getBoundingClientRect(),
        w = wrap.getBoundingClientRect();
      var left = ((mg.left + gap * (i + 1)) / width) * r.width;
      tip.style.left = Math.max(Math.min(left + 8, w.width - tip.offsetWidth - 4), 0) + "px";
      tip.style.top = "8px";
    });
    hit.addEventListener("mouseleave", function () {
      tip.hidden = true;
    });
  });
  return wrap;
}

// the same months as a table, newest first, for reading the numbers (and for a screen reader)
function spendTable(
  data: SpendOverTime,
  stack: string[],
  valueOf: (k: string, i: number) => number,
  belowOf: (k: string, i: number) => number,
  colorOf: (k: string) => string,
  nameOf: (k: string) => string,
) {
  var more = el("details", null, "spend-table");
  more.appendChild(el("summary", "The months as a table"));
  var scroll = el("div", null, "scroll");
  var table = el("table", null, "w-table");
  var head = el("tr");
  head.appendChild(el("th", "Month"));
  stack.forEach(function (k) {
    var th = el("th", null, "num");
    var sw = el("i", null, "swatch");
    sw.style.background = colorOf(k);
    th.appendChild(sw);
    th.appendChild(document.createTextNode(" " + nameOf(k)));
    head.appendChild(th);
  });
  head.appendChild(el("th", "Total", "num"));
  table.appendChild(el("thead")).appendChild(head);
  var body = el("tbody");
  for (var i = data.months.length - 1; i >= 0; i--) {
    var tr = el("tr");
    tr.appendChild(el("td", monthWords(data.months[i])));
    stack.forEach(function (k) {
      var v = valueOf(k, i);
      // dollars: what was spent less what came back, so the row adds up to its total
      tr.appendChild(
        el(
          "td",
          spend.percent ? (data.spent[i] ? Math.round((v / data.spent[i]) * 100) + "%" : "–") : money.format(v - belowOf(k, i)),
          "num",
        ),
      );
    });
    tr.appendChild(el("td", money.format(data.totals[i]), "num"));
    body.appendChild(tr);
  }
  table.appendChild(body);
  scroll.appendChild(table);
  more.appendChild(scroll);
  return more;
}

function spendPicker(data: SpendOverTime, picked: Record<string, number>, context: string) {
  var box = el("section", null, "panel over-picks");
  box.appendChild(el("h3", spend.by === "group" ? "Groups" : spend.by === "type" ? "Types" : "Line Items"));
  box.appendChild(el("p", "Up to " + SPEND_MAX + " drawn; the rest are Other. Most spent first, over the range.", "support"));
  var inRange: Record<string, number> = {};
  data.keys.forEach(function (k) {
    // over the range: what was spent less what came back
    inRange[k] = data.values[k].reduce(function (a, b, i) {
      return a + b - ((data.below[k] || [])[i] || 0);
    }, 0);
  });
  var acts = el("div", null, "spend-pick-acts");
  acts.appendChild(
    button(
      "Most spent",
      function () {
        Object.keys(picked).forEach(function (k) {
          delete picked[k];
        });
        data.keys.slice(0, SPEND_DEFAULT).forEach(function (k, i) {
          picked[k] = i + 1;
        });
        drawSpendOverTime();
      },
      "text",
    ),
  );
  acts.appendChild(
    button(
      "None",
      function () {
        Object.keys(picked).forEach(function (k) {
          delete picked[k];
        });
        spend.picked[context + "|touched"] = {};
        drawSpendOverTime();
      },
      "text",
    ),
  );
  if (spend.by === "line_item" && spend.group)
    acts.appendChild(
      button(
        "Back to Groups",
        function () {
          spend.by = "group";
          level = spend.by;
          (byId("level") as HTMLSelectElement).value = level;
          drawSpendOverTime();
        },
        "text",
      ),
    );
  box.appendChild(acts);
  var list = el("div", null, "line-picks");
  list.setAttribute("role", "group");
  list.setAttribute(
    "aria-label",
    spend.by === "group" ? "Groups drawn" : spend.by === "type" ? "Types drawn" : "Line Items drawn",
  );
  var count = Object.keys(picked).length;
  data.keys
    .slice()
    .sort(function (a, b) {
      return inRange[b] - inRange[a] || data.keys.indexOf(a) - data.keys.indexOf(b);
    })
    .forEach(function (k) {
      var on = picked[k] !== undefined;
      var b = el("button", null, "line-pick") as HTMLButtonElement;
      b.type = "button";
      b.setAttribute("aria-pressed", String(on));
      var sw = el("i", null, "swatch");
      if (on) sw.style.background = "var(--series-" + picked[k] + ")";
      b.appendChild(sw);
      b.appendChild(el("span", pretty(k), "pick-name"));
      b.appendChild(el("span", money.format(inRange[k]), "pick-total"));
      b.disabled = !on && count >= SPEND_MAX;
      if (b.disabled) b.title = SPEND_MAX + " at most: take one off first";
      b.addEventListener("click", function () {
        spend.picked[context + "|touched"] = {};
        if (on) delete picked[k];
        else {
          var used = Object.keys(picked).map(function (x) {
            return picked[x];
          });
          for (var slot = 1; used.indexOf(slot) >= 0; slot++) {
            /* the lowest free color */
          }
          picked[k] = slot;
        }
        drawSpendOverTime();
      });
      list.appendChild(b);
    });
  box.appendChild(list);
  return box;
}

// a Line Item's lines in one month, as the Sankey's drawer shows them, with its budget a click on
function openSpendLines(line_item: string, month: string, amount: number) {
  var days = periodDays(month);
  var byType = spend.by === "type"; // the lines of this type, whatever line item each is filed under
  var d = drawer(
    pretty(line_item),
    monthWords(month) +
      ": " +
      money.format(amount) +
      " spent" +
      (byType ? ", whatever Line Item paid" : "") +
      (spend.withoutOneOffs ? ", one-offs left out." : "."),
  );
  if (!byType)
    d.appendChild(
      button(
        "Open its budget",
        function () {
          closeDrawer();
          budget.tab = "lines";
          budget.open = { line_item: line_item };
          setView("budget");
        },
        "text",
      ),
    );
  d.appendChild(searchLink(byType ? "type" : "line_item", line_item, days[0], days[1]));
  var box = el("div", "Loading…", "drawer-section support");
  box.id = "spend-lines";
  d.appendChild(box);
  call(
    "getLines",
    [days[0], days[1], byType ? [] : [line_item], [], byType ? [line_item] : []],
    function (list) {
      var draw = function () {
        box.textContent = "";
        box.className = "drawer-section";
        box.appendChild(lineList(list, draw));
      };
      draw();
    },
    "spend-lines",
  );
}
