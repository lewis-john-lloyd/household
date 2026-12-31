// Taxes: this year, history, the forms, the plan and scenarios.

var taxes: TaxPage | null = null,
  taxYear = "";
var PLAN_NAME: Record<string, string> = { federal: "Federal", wisconsin: "Wisconsin" };

function loadTaxes() {
  if (taxes) {
    drawTaxes();
    return;
  }
  byId("taxes-body").textContent = "Loading…";
  call(
    "getTaxes",
    [],
    function (data) {
      taxes = data;
      drawTaxes();
    },
    "taxes-body",
  );
}

// Taxes over the years: one column per filed year, its income split where it came from, how it was taxed,
// or where it went, in dollars or as shares of the whole; hover a column for its parts and their change on the
// year before, click it to open that year below when the page has it.
var historyView: Record<string, string> = { split: "went", measure: "Dollars", jurisdiction: "federal" };
var HISTORY_SPLITS: Record<string, string> = { went: "Where it went", came: "Where it came from", taxed: "How it was taxed" };
var HISTORY_RETURNS: Record<string, string> = { federal: "Federal", state: "State" };
var STATE_CODES: Record<string, string> = { pa: "PA", wi: "WI" };
var STATE_NAMES_BY_CODE: Record<string, string> = { pa: "Pennsylvania", wi: "Wisconsin" };
var PART_COLOR: Record<string, number> = {
  "Kept after income tax": 1,
  "Federal income tax": 7,
  "Other federal taxes": 5,
  "State income tax": 2,
  "Pennsylvania income tax": 2,
  "Wisconsin income tax": 2,
  Compensation: 1,
  "Wisconsin income": 1,
  "Interest & dividends": 4,
  "Capital gains": 3,
  "Other income": 6,
  "Taxable income": 1,
  Deducted: 6,
  Adjustments: 4,
  Wages: 1,
};
var CREDIT_PART = "Credits (part of what was kept)";

function drawTaxHistory(body: HTMLElement) {
  var all = taxes!.history;
  var state = function (r: HistoryPart) {
    return r.jurisdiction !== "federal";
  };
  var returns = ["federal", "state"].filter(function (j) {
    return all.some(function (r) {
      return j === "state" ? state(r) : r.jurisdiction === "federal";
    });
  });
  if (returns.indexOf(historyView.jurisdiction) < 0) historyView.jurisdiction = returns[0];
  var mine = all.filter(function (r) {
    return historyView.jurisdiction === "state" ? state(r) : r.jurisdiction === "federal";
  });
  var splits = Object.keys(HISTORY_SPLITS).filter(function (k) {
    return mine.some(function (r) {
      return r.split === k;
    });
  });
  if (splits.indexOf(historyView.split) < 0) historyView.split = splits[0];
  var rows = mine.filter(function (r) {
    return r.split === historyView.split;
  });
  var people = Array.from(
    new Set(
      all
        .filter(function (r) {
          return /^Wages, /.test(r.part);
        })
        .map(function (r) {
          return r.part;
        }),
    ),
  );
  var colorOf = function (part: string) {
    var n = PART_COLOR[part] || (people.indexOf(part) >= 0 ? people.indexOf(part) + 1 : 8);
    return "var(--series-" + n + ")";
  };
  var section = el("section", null, "panel tax-history");
  var head = el("div", null, "tax-head");
  head.appendChild(el("h2", "Taxes over the years"));
  section.appendChild(head);
  var controls = el("div", null, "history-controls");
  var redraw = function () {
    drawTaxes();
  };
  controls.appendChild(
    pill(
      splits.map(function (k) {
        return HISTORY_SPLITS[k];
      }),
      HISTORY_SPLITS[historyView.split],
      function (label: string) {
        historyView.split = Object.keys(HISTORY_SPLITS).filter(function (k) {
          return HISTORY_SPLITS[k] === label;
        })[0];
        redraw();
      },
      "Split by",
    ),
  );
  controls.appendChild(
    pill(
      ["Dollars", "Share of income"],
      historyView.measure,
      function (m: string) {
        historyView.measure = m;
        redraw();
      },
      "Measure",
    ),
  );
  if (returns.length > 1)
    controls.appendChild(
      pill(
        returns.map(function (j) {
          return HISTORY_RETURNS[j];
        }),
        HISTORY_RETURNS[historyView.jurisdiction],
        function (label: string) {
          historyView.jurisdiction = returns.filter(function (j) {
            return HISTORY_RETURNS[j] === label;
          })[0];
          redraw();
        },
        "Return",
      ),
    );
  section.appendChild(controls);
  body.appendChild(section);
  if (!rows.length) {
    empty(section, "Nothing to show for this return yet.");
    return;
  }

  // a column per return a year has: one federal, or each state's side by side within its year
  var key = function (r: HistoryPart) {
    return r.year + "|" + r.jurisdiction;
  };
  var columns: { key: string; year: string; jurisdiction: string }[] = [];
  rows.forEach(function (r) {
    if (
      !columns.some(function (c) {
        return c.key === key(r);
      })
    )
      columns.push({ key: key(r), year: r.year, jurisdiction: r.jurisdiction });
  });
  columns.sort(function (a, b) {
    return a.year.localeCompare(b.year) || a.jurisdiction.localeCompare(b.jurisdiction);
  });
  var years = Array.from(
    new Set(
      columns.map(function (c) {
        return c.year;
      }),
    ),
  );
  var parts: string[] = []; // in the split's order, bottom of the column first
  rows
    .slice()
    .sort(function (a, b) {
      return a.order - b.order;
    })
    .forEach(function (r) {
      if (parts.indexOf(r.part) < 0) parts.push(r.part);
    });
  var legend = el("div", null, "legend");
  parts
    .slice()
    .reverse()
    .forEach(function (part) {
      var item = el("span", part);
      item.style.setProperty(
        "--swatch",
        part === CREDIT_PART ? "repeating-linear-gradient(135deg, var(--series-8) 0 2px, transparent 2px 5px)" : colorOf(part),
      );
      legend.appendChild(item);
    });
  section.appendChild(legend);
  var share = historyView.measure !== "Dollars";
  var at: Record<string, Record<string, HistoryPart>> = {};
  rows.forEach(function (r) {
    (at[key(r)] || (at[key(r)] = {}))[r.part] = r;
  });
  var totalOf = function (k: string) {
    var any = rows.filter(function (r) {
      return key(r) === k;
    })[0];
    return any ? any.total : 0;
  };
  var scaled = function (k: string, v: number) {
    return share ? (totalOf(k) ? (100 * v) / totalOf(k) : 0) : v;
  };
  var hi = 0,
    lo = 0;
  columns.forEach(function (c) {
    var up = 0,
      down = 0;
    parts.forEach(function (p) {
      var r = at[c.key][p];
      if (!r) return;
      var v = scaled(c.key, r.value);
      if (v > 0) up += v;
      else down += v;
    });
    hi = Math.max(hi, up);
    lo = Math.min(lo, down);
  });
  var step = share ? 20 : Math.pow(10, Math.floor(Math.log10(Math.max(hi - lo, 1) / 4)));
  if (!share)
    [1, 2, 2.5, 5, 10].some(function (k) {
      if ((hi - lo) / (step * k) <= 5) {
        step *= k;
        return true;
      }
      return false;
    });
  var top = share ? Math.max(100, Math.ceil(hi / step) * step) : Math.ceil((hi * 1.08) / step) * step;
  var bottom = lo < 0 ? lo * 1.2 : 0; // room for a loss below the line, without a whole empty step
  var NS = "http://www.w3.org/2000/svg";
  var svgEl = function (name: string, attrs: Record<string, string | number>, parent?: Element) {
    var e = document.createElementNS(NS, name);
    Object.keys(attrs).forEach(function (k) {
      e.setAttribute(k, String(attrs[k]));
    });
    if (parent) parent.appendChild(e);
    return e;
  };
  var several = historyView.jurisdiction === "state";
  var width = Math.max(section.clientWidth - 40, 360),
    height = 360 + (several ? 16 : 0);
  var m = { top: 22, right: 12, bottom: 26 + (several ? 16 : 0), left: 60 };
  var y = function (v: number) {
    return m.top + ((top - v) / Math.max(top - bottom, 1)) * (height - m.top - m.bottom);
  };
  var svg = svgEl("svg", {
    viewBox: "0 0 " + width + " " + height,
    class: "history-chart",
    role: "img",
    "aria-label": HISTORY_SPLITS[historyView.split] + " by year; the return for each year is below",
  });
  var defs = svgEl("defs", {}, svg);
  var pat = svgEl(
    "pattern",
    { id: "credit-hatch", width: 5, height: 5, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" },
    defs,
  );
  svgEl("rect", { width: 5, height: 5, fill: "var(--surface-low)" }, pat);
  svgEl("line", { x1: 0, y1: 0, x2: 0, y2: 5, stroke: "var(--series-8)", "stroke-width": 2 }, pat);
  section.appendChild(svg);
  var short = function (v: number) {
    var a = Math.abs(v),
      sign = v < 0 ? "-" : "";
    return (
      sign + (a >= 1e6 ? "$" + (a / 1e6).toFixed(1) + "M" : a >= 1000 ? "$" + Math.round(a / 1000) + "k" : "$" + Math.round(a))
    );
  };
  var ticks: number[] = [];
  for (var v = 0; v <= top + 0.001; v += step) ticks.push(v);
  for (v = -step; v >= bottom - 0.001; v -= step) ticks.push(v);
  ticks.forEach(function (v) {
    svgEl("line", { x1: m.left, x2: width - m.right, y1: y(v), y2: y(v), class: v === 0 ? "zero" : "grid" }, svg);
    var t = svgEl("text", { x: m.left - 8, y: y(v) + 4, "text-anchor": "end", class: "axis" }, svg);
    t.textContent = share ? Math.round(v) + "%" : short(v);
  });
  var gap = (width - m.left - m.right) / years.length;
  var most = Math.max.apply(
    null,
    years.map(function (yr) {
      return columns.filter(function (c) {
        return c.year === yr;
      }).length;
    }),
  );
  var bw = Math.min(72, (gap * 0.6) / most - (most > 1 ? 4 : 0));
  var tip = el("div", null, "tip");
  tip.hidden = true;
  section.appendChild(tip);
  var opens = function (yr: string) {
    return !!yearReturns(yr);
  };
  var isProjected = function (yr: string) {
    return rows.some(function (r) {
      return r.year === yr && r.projected;
    });
  };
  years.forEach(function (yr, i) {
    var mineCols = columns.filter(function (c) {
      return c.year === yr;
    });
    var span = mineCols.length * bw + (mineCols.length - 1) * 8;
    var mid = m.left + gap * (i + 0.5);
    var yl = svgEl(
      "text",
      { x: mid, y: height - 6, "text-anchor": "middle", class: "axis" + (yr === historyYear ? " strong" : "") },
      svg,
    );
    yl.textContent = yr + (isProjected(yr) ? " (projected)" : "");
    mineCols.forEach(function (c, n) {
      var x = mid - span / 2 + n * (bw + 8),
        cx = x + bw / 2,
        up = 0,
        down = 0;
      var col = svgEl(
        "g",
        { class: "history-column" + (isProjected(yr) ? " projected" : "") + (yr === historyYear ? " chosen" : "") },
        svg,
      );
      parts.forEach(function (p) {
        var r = at[c.key][p];
        if (!r) return;
        var v = scaled(c.key, r.value);
        var y0 = v >= 0 ? y(up + v) : y(down),
          h = Math.abs(y(v >= 0 ? up : down) - y(v >= 0 ? up + v : down + v));
        svgEl(
          "rect",
          {
            x: x,
            width: bw,
            y: y0 + (v >= 0 ? 0 : 1),
            height: Math.max(h - 2, 1),
            fill: p === CREDIT_PART ? "url(#credit-hatch)" : colorOf(p),
            rx: 2,
          },
          col,
        );
        if (h > 18 && p !== CREDIT_PART && bw >= 34) {
          var label = svgEl("text", { x: cx, y: y0 + h / 2 + 4, "text-anchor": "middle", class: "inside" }, col);
          label.textContent = share ? Math.round(v) + "%" : short(r.value);
        }
        if (v >= 0) up += v;
        else down += v;
      });
      var t = svgEl("text", { x: cx, y: y(up) - 6, "text-anchor": "middle", class: "lbl" }, col);
      if (share && historyView.split === "went") {
        var taxed = parts
          .filter(function (p) {
            return p !== "Kept after income tax" && p !== CREDIT_PART;
          })
          .reduce(function (sum, p) {
            return sum + (at[c.key][p] ? at[c.key][p].value : 0);
          }, 0);
        t.textContent = Math.round((100 * taxed) / (totalOf(c.key) || 1)) + "% tax";
      } else if (!share) t.textContent = short(totalOf(c.key));
      if (several) {
        var st = svgEl("text", { x: cx, y: height - 24, "text-anchor": "middle", class: "axis state" }, col);
        st.textContent = STATE_CODES[c.jurisdiction] || c.jurisdiction.toUpperCase();
      }
      var hit = svgEl("rect", { x: x - 4, width: bw + 8, y: m.top, height: height - m.top - m.bottom, fill: "transparent" }, col);
      hit.addEventListener("mouseenter", function () {
        tip.textContent = "";
        var name = several ? STATE_NAMES_BY_CODE[c.jurisdiction] || c.jurisdiction : "Federal";
        tip.appendChild(el("div", yr + ", " + name + ": " + money.format(totalOf(c.key)), "strong"));
        var before = years[years.indexOf(yr) - 1],
          prevKey = before + "|" + c.jurisdiction;
        parts
          .slice()
          .reverse()
          .forEach(function (p) {
            var r = at[c.key][p];
            if (!r) return;
            var prev = at[prevKey] && at[prevKey][p] ? at[prevKey][p].value : null;
            var change =
              prev == null
                ? ""
                : " (" + (r.value - prev >= 0 ? "+" : "-") + money.format(Math.abs(r.value - prev)) + " on " + before + ")";
            tip.appendChild(
              el(
                "div",
                p + ": " + money.format(r.value) + (share ? ", " + Math.round(scaled(c.key, r.value)) + "%" : "") + change,
              ),
            );
          });
        if (isProjected(yr)) tip.appendChild(el("div", "Projected: the year so far and the rest of it as expected", "support"));
        if (opens(yr)) tip.appendChild(el("div", "Click for its return below", "support"));
        tip.hidden = false;
        var scale = svg.getBoundingClientRect().width / width;
        var left = (x + bw + 12) * scale;
        tip.style.left = (left + 300 > section.clientWidth ? Math.max(0, (x - 12) * scale - 290) : left) + "px";
        tip.style.top = svg.getBoundingClientRect().top - section.getBoundingClientRect().top + 20 + "px";
      });
      hit.addEventListener("mouseleave", function () {
        tip.hidden = true;
      });
      if (opens(yr)) {
        (hit as SVGElement).style.cursor = "pointer";
        hit.addEventListener("click", function () {
          historyYear = historyYear === yr ? "" : yr; // a second click on the open year closes it
          drawTaxes();
          var detail = document.getElementById("tax-year-detail");
          if (detail) detail.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
    });
  });
  section.appendChild(
    el(
      "p",
      several
        ? "Each year's state returns side by side, each its own income on that return. A year you lived in two states has a part-year return for each."
        : historyView.split === "went"
          ? "Each year's total income, split by where it went: federal and state income taxes after credits, and what was kept. The hatched part of what was kept is the tax that credits cancelled."
          : historyView.split === "came"
            ? "Each year's income on the return, by where it came from; a capital loss shows below the line, at the most the return could deduct."
            : "Each year's income, split into what was taxed and what was deducted before it.",
      "support",
    ),
  );
}

function signed(n: number) {
  return (n > 0 ? "Owe " : n < 0 ? "Refund " : "") + money.format(Math.abs(n));
}

function pill(options: string[], value: string, onpick: (option: string) => void, label: string) {
  var group = el("span", null, "segmented");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  options.forEach(function (o) {
    var b = button(o.charAt(0).toUpperCase() + o.slice(1), function () {
      onpick(o);
    });
    b.setAttribute("aria-pressed", String(o === value));
    group.appendChild(b);
  });
  return group;
}

// Taxes in two views: this year's projected returns beside the withholding and what the projection assumes,
// or the history (filed years and this year's projection) with any year's return below when it is chosen.
var taxView = "",
  historyYear = "";

function drawTaxes() {
  var body = byId("taxes-body");
  body.textContent = "";
  // the overview is where the page opens once the engine has written one; until then, the return
  var figures = (taxes && taxes.overview) || [];
  if (!taxView) taxView = figures.length ? "overview" : "year";
  // Next year's paychecks are a part of Pay, drawn here: Pay's own row of parts stands above them
  if (taxView !== "nextyear")
    subtabs(body, "Taxes", PAGE_PARTS.taxes, taxView, function (v) {
      if (v.indexOf("edit:") === 0) openEdit(v.slice(5));
      else {
        taxView = v;
        drawTaxes();
      }
    });
  if (taxView === "history") {
    drawTaxHistoryView(body);
    return;
  }
  if (taxView === "8949") {
    drawForm8949(body);
    return;
  }
  if (taxView === "nextyear") {
    drawPayPlan(body);
    return;
  }
  if (taxView === "medical") {
    drawMedical(body);
    return;
  }
  if (taxView === "giving") {
    drawGiving(body);
    return;
  }
  if (taxView === "education") {
    drawEducation(body, (taxes && taxes.education) || []);
    return;
  }
  if (taxView === "dcfsa" || taxView === "lpfsa") {
    drawFsa(body, (taxes && taxes.fsa && taxes.fsa[taxView]) || [], taxView);
    return;
  }
  if (!taxes!.years.length) {
    empty(body, "No projection yet: the next compute with this year's pay stubs fills this page in.");
    return;
  }
  var year = taxes!.years[0];
  var head = el("div", null, "tax-head");
  head.appendChild(el("h2", "Taxes for " + year.year));
  body.appendChild(head);
  if (taxView === "overview") {
    if (figures.length) drawTaxOverview(body, year, figures);
    else
      empty(
        body,
        "No overview yet: the engine's next run writes what moved the year's bottom line and what is still yours to decide.",
      );
    return;
  }
  body.appendChild(
    el(
      "p",
      year.filed
        ? "As filed: each line computed from the W-2s and other figures on the return, beside the line you filed."
        : "Projected from this year's pay stubs, vests and sales, and your estimates.",
      "support",
    ),
  );
  body.appendChild(bottomLines(year.forms));
  var side = el("div", null, "tax-side");
  var returns = el("div", null, "stacked");
  Object.keys(year.forms).forEach(function (form) {
    var panel = el("section", null, "panel");
    panel.appendChild(el("h2", form === "Form 1040" ? "Federal, Form 1040" : form));
    panel.appendChild(formTable(year.forms[form], year.filed, year.filed ? "Computed" : "From stubs", year.year));
    if (form === "Form 1040" && !year.filed) panel.appendChild(addEstimate(year.year)); // a figure it has none of yet
    returns.appendChild(panel);
  });
  side.appendChild(returns);
  var aside = el("div", null, "stacked");
  if (taxes!.plan.length) aside.appendChild(planCard(taxes!.plan));
  if (taxes!.notes.length) {
    var notes = el("section", null, "panel");
    notes.appendChild(el("h2", "What the projection assumes"));
    var list = el("ul", null, "notes");
    taxes!.notes.forEach(function (n) {
      list.appendChild(el("li", n));
    });
    notes.appendChild(list);
    aside.appendChild(notes);
  }
  if (taxes!.totals.length > 1) aside.appendChild(scenariosPanel(taxes!.totals));
  if (taxes!.accounts.length) aside.appendChild(accountsPanel(taxes!.accounts));
  if (taxes!.law && taxes!.law.length) aside.appendChild(lawPanel(taxes!.law));
  side.appendChild(aside);
  body.appendChild(side);
}

// The page's first view: where the year lands, the withholding that steers it (with the refund to aim at), and
// The overview: each return's bottom line, the pay that moved it, and what is still the household's to decide,
// each with what another 1,000 of it does to what is owed (taxlevers.py). What is fixed or capped is on Return.
function drawTaxOverview(body: HTMLElement, year: TaxYear, figures: TaxFigure[]) {
  body.appendChild(
    el(
      "p",
      "Projected from this year's pay stubs, vests and sales, and from the books. What is fixed before the year starts or pinned by a cap is on the Return part.",
      "support",
    ),
  );
  body.appendChild(bottomLines(year.forms));
  var mine = figures.filter(function (f) {
    return f.year === year.year;
  });
  var of = function (section: string) {
    return mine.filter(function (f) {
      return f.section === section;
    });
  };
  var moved = of("moved");
  if (moved.length)
    body.appendChild(
      figurePanel(
        "What moved it",
        "Pay that is no regular paycheck, and what it did to the bottom line: the tax it added, less what was withheld on it.",
        moved,
      ),
    );
  var decide = figurePanel(
    "Yours to decide",
    "Where each stands, and what another 1,000 of it does to the bottom line, worked through both returns.",
    of("decide"),
  );
  if (taxes!.plan.length) decide.appendChild(planCard(taxes!.plan)); // how much is withheld is decided too
  body.appendChild(decide);
  of("also").forEach(function (f) {
    var also = el("p", f.label + ": " + f.note, "support tax-also");
    if (f.key === "care") {
      also.appendChild(document.createTextNode(" "));
      also.appendChild(
        button(
          "Mark care merchants tax eligible",
          function () {
            openFound("merchants?waiting=yes"); // the merchants whose care lines wait, not every merchant
          },
          "text",
        ),
      );
    }
    body.appendChild(also);
  });
}

// what a change in what is owed is, in words
function owedWords(v: number) {
  return v > 0.5 ? money.format(v) + " more owed" : v < -0.5 ? money.format(-v) + " less owed" : "No change";
}

function figurePanel(title: string, about: string, figures: TaxFigure[]) {
  var panel = el("section", null, "panel tax-figures");
  panel.appendChild(el("h2", title));
  panel.appendChild(el("p", about, "support"));
  figures.forEach(function (f) {
    var row = el("article", null, "tax-figure");
    row.appendChild(el("h3", f.label));
    var nums = el("dl", null, "tax-figure-nums");
    var cell = function (label: string, text: string, tone: string) {
      var box = el("div");
      box.appendChild(el("dt", label));
      box.appendChild(el("dd", text, tone));
      nums.appendChild(box);
    };
    if (f.amount != null) cell(f.amountLabel, money.format(f.amount), "");
    if (f.effect != null) cell(f.effectLabel, owedWords(f.effect), f.effect > 0.5 ? "owe" : f.effect < -0.5 ? "refund" : "");
    row.appendChild(nums);
    if (f.note) row.appendChild(el("p", f.note, "support"));
    panel.appendChild(row);
  });
  return panel;
}

// the cards with each return's bottom line: owed or refunded
function bottomLines(forms: Record<string, TaxLine[]>) {
  var summary = el("div", null, "cards tax-summary");
  Object.keys(forms).forEach(function (form) {
    var lines = forms[form] || [];
    var last = lines[lines.length - 1];
    if (!last || !/^(Refund|Amount owed)$/.test(last.label)) return;
    var v = last.label === "Refund" ? -last.value : last.value;
    var card = el("article", null, "card total " + (v > 0 ? "owe" : "refund"));
    card.appendChild(el("div", STATE_NAMES[form] || form, "support"));
    card.appendChild(el("div", signed(v), "big"));
    summary.appendChild(card);
  });
  return summary;
}

// the years a breakdown can open for: computed from their inputs (taxes.years) or as filed (taxes.filed)
function yearReturns(yr: string) {
  var computed = taxes!.years.filter(function (y) {
    return y.year === yr;
  })[0];
  if (computed) return { forms: computed.forms, filed: computed.filed, computed: true };
  var filed = taxes!.filed && taxes!.filed[yr];
  return filed ? { forms: filed, filed: false, computed: false } : null;
}

// Form 8949: each year's sales as the form lays them out, Part I short-term and Part II long-term, with
// the totals that carry to Schedule D beside the return as filed.
var f8949: F8949Page | null = null,
  f8949Year = "";
var FORM_PARTS: Record<string, string[]> = {
  short_term: ["Part I, short-term", "Schedule D line 7"],
  long_term: ["Part II, long-term", "Schedule D line 15"],
};

function centsText(n: number) {
  return cents.format(n).replace("-", "−");
}

function drawForm8949(body: HTMLElement) {
  if (!f8949) {
    var wait = el("p", "Loading…", "support");
    wait.id = "f8949-loading";
    body.appendChild(wait);
    call(
      "getForm8949",
      [],
      function (d) {
        f8949 = d;
        if (taxView === "8949") drawTaxes();
      },
      "f8949-loading",
    );
    return;
  }
  if (!f8949.years.length) {
    empty(body, "No sales yet: compute works out Form 8949 from the plan's sales and each account's activity.");
    return;
  }
  if (
    !f8949.years.some(function (y) {
      return y.year === f8949Year;
    })
  )
    f8949Year = f8949.years[0].year;
  var y = f8949.years.filter(function (x) {
    return x.year === f8949Year;
  })[0];
  var pick = el("span", null, "segmented");
  pick.setAttribute("role", "group");
  pick.setAttribute("aria-label", "Year");
  f8949.years.forEach(function (x) {
    var b = button(x.year, function () {
      f8949Year = x.year;
      drawTaxes();
    });
    b.setAttribute("aria-pressed", String(x.year === f8949Year));
    pick.appendChild(b);
  });
  var head = el("div", null, "tax-head");
  head.appendChild(el("h2", "Form 8949 for " + y.year));
  head.appendChild(pick);
  body.appendChild(head);
  // the lots these sales came from, and the ones still held, are a part of Wealth's Investments
  body.appendChild(
    button(
      "See the lots",
      function () {
        investView = "lots";
        setView("investments");
      },
      "text",
    ),
  );
  body.appendChild(
    el(
      "p",
      "Each sale as it goes on the form, wash sales worked out across every account. The box for each part " +
        "(A to F) comes from the 1099-B: A or D when the broker reported the basis to the IRS, B or E when it " +
        "didn't. A wash sale (code W) adds the disallowed loss back in column (g).",
      "support",
    ),
  );
  var gains: Record<string, number> = {};
  y.parts.forEach(function (p) {
    gains[p.term] = p.gain;
  });
  figures(body, [
    gains.short_term !== undefined ? [gains.short_term, "short-term gain (Part I)"] : null,
    gains.long_term !== undefined ? [gains.long_term, "long-term gain (Part II)"] : null,
    y.disallowed ? [y.disallowed, "wash-sale losses disallowed"] : null,
  ]);
  y.parts.forEach(function (p) {
    var names = FORM_PARTS[p.term];
    var panel = el("section", null, "panel w-wide f8949-part");
    panel.dataset.term = p.term;
    panel.appendChild(el("h3", names[0]));
    body.appendChild(panel);
    var t = wTable(
      panel,
      [
        "(a) Description",
        "(b) Acquired",
        "(c) Sold",
        "(d) Proceeds",
        "(e) Basis",
        "(f) Code",
        "(g) Adjustment",
        "(h) Gain or loss",
      ],
      [3, 4, 6, 7],
    );
    p.rows.forEach(function (r) {
      var what = el("span", +r.shares.toFixed(3) + " sh " + r.symbol);
      what.appendChild(el("span", r.account, "tag plain"));
      var acquired = el("span", r.acquired);
      if (r.holdingFrom && r.holdingFrom !== r.acquired) acquired.appendChild(el("span", "held from " + r.holdingFrom, "tag"));
      var basis = el("span", centsText(r.basis));
      if (r.reportedBasis != null && Math.abs(r.reportedBasis - (r.basis - r.washCarried)) > 0.02) {
        var tag = el("span", "1099-B: " + centsText(r.reportedBasis), "tag warn");
        tag.title =
          "The plan reported a different basis for these shares: check the 1099-B, and use code B if the basis it shows is wrong";
        basis.appendChild(tag);
      }
      t.row(
        [
          what,
          acquired,
          r.saleDate,
          centsText(r.proceeds),
          basis,
          r.code,
          r.adjustment ? centsText(r.adjustment) : "",
          centsText(r.gain),
        ],
        "",
        [null, r.acquired, r.saleDate, r.proceeds, r.basis, r.code, r.adjustment, r.gain],
      );
    });
    t.row(
      [
        "Totals",
        "",
        "",
        centsText(p.proceeds),
        centsText(p.basis),
        "",
        p.adjustment ? centsText(p.adjustment) : "",
        centsText(p.gain),
      ],
      "total",
    );
    var line =
      names[1] +
      (p.filed == null
        ? y.filedOnFile
          ? ": nothing filed"
          : ": not filed yet"
        : " as filed: " +
          centsText(p.filed) +
          (Math.abs(p.filed - p.gain) > 0.5
            ? ", " +
              centsText(Math.abs(p.filed - p.gain)) +
              (p.filed > p.gain ? " more" : " less") +
              " than these sales " +
              "(the line also takes capital gain distributions, carryovers and any sale not in the ledger)"
            : ", the same as these sales"));
    panel.appendChild(el("p", line, "support f8949-filed"));
  });
}

function drawTaxHistoryView(body: HTMLElement) {
  if (taxes!.history && taxes!.history.length) drawTaxHistory(body);
  else empty(body, "No filed returns yet: return_facts fills this in.");
  if (!historyYear || !yearReturns(historyYear)) return;
  var r = yearReturns(historyYear)!;
  var projected = taxes!.history.some(function (h) {
    return h.year === historyYear && h.projected;
  });
  var head = el("div", null, "tax-head");
  head.id = "tax-year-detail";
  head.appendChild(el("h2", historyYear + (projected ? ", projected" : " return")));
  head.appendChild(
    button(
      "Close",
      function () {
        historyYear = "";
        drawTaxes();
      },
      "text",
    ),
  );
  body.appendChild(head);
  body.appendChild(
    el(
      "p",
      projected
        ? "Projected from this year's pay stubs, vests and sales, and your estimates."
        : r.computed && r.filed
          ? "Each line computed from the W-2s and other figures on the return, beside the line you filed."
          : r.computed
            ? "The whole year from its pay stubs."
            : "The lines as filed.",
      "support",
    ),
  );
  body.appendChild(bottomLines(r.forms));
  var two = el("div", null, "two");
  var states = el("div", null, "stacked");
  Object.keys(r.forms).forEach(function (form) {
    var panel = el("section", null, "panel");
    panel.appendChild(el("h2", form === "Form 1040" ? "Federal, Form 1040" : form));
    panel.appendChild(
      formTable(r.forms[form], r.computed && r.filed, r.computed && r.filed ? "Computed" : "Amount", historyYear),
    );
    (form === "Form 1040" ? two : states).appendChild(panel);
  });
  if (states.childNodes.length) two.appendChild(states);
  body.appendChild(two);
}

// The plan's rows as numbers (budgetview.ts PlanBasis), for the two knobs' preview.
function planBasis(p: Row): PlanBasis {
  var n = function (v: string | undefined) {
    return v === "" || v === undefined || isNaN(Number(v)) ? null : Number(v);
  };
  return {
    return: p["return"],
    projected: n(p.projected) || 0,
    vest_rate: n(p.vest_rate),
    vest_wages_left: n(p.vest_wages_left) || 0,
    current_extra: n(p.current_extra) || 0,
    paychecks_left: n(p.paychecks_left) || 0,
    withheld: n(p.withheld),
    total_tax: n(p.total_tax),
    safe_harbor: n(p.safe_harbor),
  };
}

// A job's elections of the rate its supplemental pay is withheld at, in date order: each from a day on (the
// ledger's supplemental_elections, a record each), as the edits in hand leave them. The latest on or before a
// day is the one in force (jobs.elections). Empty until the editor's data is loaded. They are the elections of
// the job the stubs show supplemental pay at (vestingJob); with no such job, every one on record.
interface VestElection {
  day: string;
  rate: number;
  inHand: boolean; // staged or saved and not yet run
  key: Row; // the record's key: person, employer, effective
}

/** The job supplemental pay is withheld at, as the stubs show it (Reports' supplemental_rates): the one whose
 * stub is the latest. Null before any page has read the rates, or when no stub shows supplemental pay. */
function vestingJob(): Row | null {
  var rows = ((equityData && equityData.rates) || (taxes && taxes.rates) || []).filter(function (r) {
    return r.source === "stub" && isDate(r.from);
  });
  if (!rows.length) return null;
  var latest = rows.reduce(function (a, b) {
    return b.from > a.from ? b : a;
  });
  return { person: latest.person, employer: latest.employer };
}

function vestElections(): VestElection[] {
  if (!editor) return [];
  var job = vestingJob();
  var ids: Record<string, boolean> = {};
  Object.keys((editor.records || {}).election || {}).forEach(function (id) {
    ids[id] = true;
  });
  [staged, savedEdits].forEach(function (held) {
    Object.keys(held).forEach(function (t) {
      if (t.indexOf("election|") === 0) ids[t.slice("election|".length)] = true;
    });
  });
  var out: VestElection[] = [];
  Object.keys(ids).forEach(function (id) {
    var now = recordNow("election", id);
    var parts = id.split("|");
    var key: Row = { person: parts[0], employer: parts.slice(1, -1).join("|"), effective: parts[parts.length - 1] };
    if (!now || !isDate(key.effective)) return;
    if (job && !(key.person === job.person && sameEmployer(key.employer, job.employer))) return;
    var text = now.rate;
    var rate = text.slice(-1) === "%" ? Number(text.slice(0, -1)) / 100 : Number(text);
    if (text === "" || isNaN(rate)) return;
    out.push({ day: key.effective, rate: rate, inHand: !!edited("election|" + id), key: key });
  });
  return out.sort(function (a, b) {
    return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
  });
}

/**
 * Where the one rate supplemental pay is withheld at comes from, in words, as the plan's run found it
 * (projection.rate_in_force): the election in force, or with none recorded what the latest stub was withheld at.
 */
function supplementalSource(plan: Row[]): string {
  var mine = vestElections();
  var inHand = mine.filter(function (m) {
    return m.inHand;
  });
  if (inHand.length) return "your election from " + longDate(mine[mine.length - 1].day) + ", not yet run";
  var from = String((plan[0] || {}).supplemental_from || "");
  var day = from.slice(from.indexOf(" ") + 1);
  if (from.indexOf("election ") === 0) return "your election from " + longDate(day);
  if (from.indexOf("stub ") === 0) return "on your pay stubs since " + longDate(day);
  return "";
}

/**
 * The supplemental rate over time as the pay stubs show it (Reports' supplemental_rates, source "stub"), for the job
 * whose stubs are the latest: the first day at each rate, in date order. From whichever page has read it.
 */
function stubRates(): { day: string; rate: number }[] {
  var rows = ((equityData && equityData.rates) || (taxes && taxes.rates) || []).filter(function (r) {
    return r.source === "stub" && isDate(r.from) && !isNaN(Number(r.rate));
  });
  if (!rows.length) return [];
  var latest = rows.reduce(function (a, b) {
    return b.from > a.from ? b : a;
  });
  return rows
    .filter(function (r) {
      return r.person === latest.person && r.employer === latest.employer;
    })
    .map(function (r) {
      return { day: r.from, rate: Number(r.rate) };
    })
    .sort(function (a, b) {
      return a.day < b.day ? -1 : 1;
    });
}

/** The rate in force as the plan's run found it: on its rows (supplemental_rate), whether or not vests are left. */
function supplementalRan(plan: Row[]): number | null {
  var row = plan.filter(function (p) {
    return p.supplemental_rate !== "" && p.supplemental_rate !== undefined;
  })[0];
  if (row) return Number(row.supplemental_rate);
  var ran = plan.filter(function (p) {
    return p.vest_rate !== "" && p.vest_rate !== undefined;
  })[0];
  return ran ? Number(ran.vest_rate) : null; // a run from before the rows said it
}

// The elections, with the way to make one from a day and to take one back; the next run plans with them. One
// rate for supplemental pay, a vest or a bonus alike. ranRate is said here only where no knob beside it says it.
function vestElectionBox(ranRate: number | null, redraw: () => void, id?: string): HTMLElement {
  var box = el("div", null, "plan-setting vest-elections");
  box.id = id || "vest-elections"; // one in Taxes' plan and one in Pay, Equity's card
  // beside a knob that says the rate, this is the record behind it; alone, it says the rate too
  box.appendChild(
    el(
      "span",
      ranRate != null ? "Supplemental pay (vests, bonuses) withheld at" : "Elections on record, each from the day it starts",
      "support",
    ),
  );
  if (!editor) {
    if (ranRate != null) box.appendChild(el("strong", ratePercent(ranRate) + "%", "setting-value"));
    box.appendChild(
      button(
        "Elections and their history",
        function () {
          withEditor(redraw, box.id);
        },
        "text",
      ),
    );
    return box;
  }
  var mine = vestElections();
  // the rate over time, as the pay stubs themselves show it: no one has to write that down
  var seen = stubRates();
  if (seen.length) {
    var shown = el("ul", null, "stub-rates");
    seen.forEach(function (r, n) {
      var li = el("li");
      li.appendChild(el("strong", ratePercent(r.rate) + "%"));
      li.appendChild(document.createTextNode(" from " + longDate(r.day) + (n === seen.length - 1 ? ", to now" : "")));
      li.appendChild(el("span", " on your pay stubs", "support"));
      shown.appendChild(li);
    });
    box.appendChild(shown);
  }
  if (!mine.length)
    box.appendChild(
      el(
        "p",
        (seen.length
          ? "The history above is read from your pay stubs, so there is nothing to keep up."
          : "No election is recorded yet, so the rate is the one your latest supplemental stub was withheld at" +
            (ranRate != null ? ", " + ratePercent(ranRate) + "%." : ".")) +
          " When you change the rate at payroll, record the new rate and the day it starts: vests and bonuses from then on are planned at it before any stub shows it, and one withheld at another rate is flagged.",
        "support",
      ),
    );
  var list = el("ul", null, "election-list");
  mine.forEach(function (e, n) {
    var li = el("li");
    li.appendChild(el("strong", ratePercent(e.rate) + "%"));
    li.appendChild(
      document.createTextNode(" from " + longDate(e.day) + (n === mine.length - 1 ? ", in force from then on" : "")),
    );
    var t = "election|" + recordId("election", e.key);
    if (e.inHand) li.appendChild(el("span", stagedText(t) ? "waiting to be saved" : "applies at the next run", "tag warn"));
    li.appendChild(
      button(
        "Remove",
        function () {
          stageRecord("election", e.key, {}, "the election of " + ratePercent(e.rate) + "% from " + e.day + " removed", true);
          redraw();
        },
        "text",
      ),
    );
    list.appendChild(li);
  });
  if (mine.length) box.appendChild(list);
  // an election is made at a job: the one the stubs show supplemental pay at
  // recording one is rare (the stubs show the rate): the form comes when it is asked for
  var asks = box.id + "-form";
  if (!askedFor[asks]) {
    box.appendChild(askButton(asks, "Record an election", redraw));
    return box;
  }
  var job = vestingJob();
  if (!job) {
    var none = el(
      "p",
      "An election is recorded with the job it was made at. No pay stub shows a vest or a bonus yet, so there is no job to record one with. ",
      "support",
    );
    none.id = asks;
    none.appendChild(askClose(asks, redraw));
    box.appendChild(none);
    return box;
  }
  box.appendChild(el("p", "Recorded with " + pretty(job.person) + "'s job at " + job.employer + ".", "support"));
  var form = el("form", null, "edit inline");
  form.id = asks;
  var day = dateInput(today());
  day.setAttribute("aria-label", "The day the election starts");
  var rate = document.createElement("input");
  rate.type = "number";
  rate.step = "0.01";
  rate.min = "0";
  rate.max = "100";
  rate.placeholder = "%";
  rate.setAttribute("aria-label", "The rate, as a percent");
  var error = el("div", "", "error");
  var add = el("button", "Keep", "text");
  add.type = "submit";
  form.appendChild(day);
  form.appendChild(rate);
  form.appendChild(add);
  form.appendChild(askClose(asks, redraw, "Cancel"));
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var pct = Number(rate.value);
    if (!isDate(day.value) || rate.value === "" || isNaN(pct) || pct < 0 || pct > 100) {
      error.textContent = "Give the day it starts and the rate as a percent, like 22.";
      return;
    }
    var value = String(Math.round(pct * 100) / 10000);
    stageRecord(
      "election",
      { person: job!.person, employer: electionEmployer(job!), effective: day.value },
      { rate: value },
      "supplemental pay withheld at " + ratePercent(Number(value)) + "% from " + day.value,
    );
    askedFor[asks] = false; // the election shows in the list above, with its Undo
    redraw();
  };
  box.appendChild(form);
  box.appendChild(error);
  return box;
}

// The vest rate the plan should show: the election in force from the latest day when one was made or taken
// back since the run, else the one it ran with.
function plannedVestRate(plan: Row[]): number | null {
  var mine = vestElections();
  if (
    mine.length &&
    mine.some(function (m) {
      return m.inHand;
    })
  )
    return mine[mine.length - 1].rate;
  var ran = plan.filter(function (p) {
    return p.vest_rate !== "" && p.vest_rate !== undefined;
  })[0];
  // the rate the vests still to come were planned at; with none left, the rate in force
  return ran ? Number(ran.vest_rate) : supplementalRan(plan);
}

/** A rate as a percent to a hundredth of a point, the precision the plan works a rate out to: 31.25, 22. */
function ratePercent(rate: number) {
  return Math.round(rate * 10000) / 100;
}

function landWords(lands: number) {
  return Math.abs(lands) < 0.5 ? "no balance" : (lands > 0 ? "a refund of " : "owing ") + money.format(Math.abs(lands));
}

// what the knobs are set to, kept across redraws; the rate follows a newly staged setting
var planKnobs: { rate: number | null; base: number | null | undefined; extra: Record<string, number> } = {
  rate: null,
  base: undefined,
  extra: {},
};

var planScroll = false; // set by a link to the plan (the Equity page's tax on vests)

// The vest rate the plan stands on now (plannedVestRate), with the rate knob following it when it changes; the
// Taxes plan and the Equity page's tax on vests share the knob, so a rate tried on one shows on the other.
function knobRate(plan: Row[]): number | null {
  var planned = plannedVestRate(plan);
  if (planKnobs.base !== planned) {
    planKnobs.rate = planned;
    planKnobs.base = planned;
  }
  return planned;
}

/** The employer an election of a job is recorded under: as the job's elections on record already name it, so
 * they stay one job's; else as its stubs do. */
function electionEmployer(job: Row): string {
  var named = vestElections()[0];
  return named ? named.key.employer : job.employer;
}

/** The way to keep a rate tried on the knob; where no stub shows whose job would withhold at it, why not. */
function keepRateButton(rate: number, where: string, after: () => void): HTMLElement {
  if (!vestingJob())
    return el("span", "No pay stub shows a vest or a bonus yet, so there is no job to record this rate with.", "support");
  return button(
    "Keep " + ratePercent(rate) + "% from today",
    function () {
      keepVestRate(rate, where, after);
    },
    "tonal",
  );
}

// Keep a rate tried on the knob: the vesting job's election of it from today; the next run plans with it.
function keepVestRate(rate: number, where: string, after: () => void) {
  withEditor(function () {
    var job = vestingJob();
    if (!job) {
      after();
      return;
    }
    var value = String(Math.round(rate * 10000) / 10000);
    stageRecord(
      "election",
      { person: job.person, employer: electionEmployer(job), effective: today() },
      { rate: value },
      "supplemental pay withheld at " + ratePercent(rate) + "% from " + today(),
    );
    after();
  }, where);
}

// For each return, the extra withholding per paycheck that lands the year on a refund, on no balance, and
// on owing, from the year so far plus the projection. The two knobs, the rate future vests are withheld at
// and the extra a paycheck, preview here before a run: both move withholding only, so the plan's rows
// shift in a straight line (budgetview.ts planPreview). A vest rate kept here is staged as an election from
// today (an election of the vesting job's), and the table plans with it at once; the extra is changed at payroll.
function planCard(plan: Row[]) {
  var card = el("article", null, "card plan");
  card.appendChild(el("h2", "Withholding for the rest of the year"));
  var byReturn: Record<string, Row[]> = {};
  plan.forEach(function (p) {
    (byReturn[p["return"]] = byReturn[p["return"]] || []).push(p);
  });
  var planned = knobRate(plan);
  var ran = plan.filter(function (p) {
    return p.vest_rate !== "" && p.vest_rate !== undefined;
  })[0];
  var ranRate = ran ? Number(ran.vest_rate) : null;
  var target = "";
  var federal = (byReturn.federal || [])[0];
  var vestWages = federal ? Number(federal.vest_wages_left) || 0 : 0;
  var marginal = federal && federal.marginal_rate !== "" ? Number(federal.marginal_rate) : null;

  // the knobs
  var knobs = el("div", null, "plan-knobs");
  var result = el("div", null, "plan-result");
  result.setAttribute("aria-live", "polite");
  var tables = el("div");
  var rateInput: HTMLInputElement | null = null;
  if (vestWages > 0 && planKnobs.rate != null) {
    var rateRow = el("label", null, "plan-knob");
    rateRow.appendChild(el("span", "Supplemental pay withheld at"));
    rateInput = textInput(String(ratePercent(planKnobs.rate)), "knob-input");
    rateInput.inputMode = "decimal";
    rateInput.setAttribute("aria-label", "Rate supplemental pay to come is withheld at, percent");
    rateRow.appendChild(rateInput);
    rateRow.appendChild(el("span", "%"));
    knobs.appendChild(rateRow);
    var rateFrom = supplementalSource(plan);
    if (rateFrom) knobs.appendChild(el("p", rateFrom, "support knob-from")); // where the rate comes from, under it
  }
  var extraInputs: Record<string, HTMLInputElement> = {};
  Object.keys(byReturn).forEach(function (name) {
    var first = byReturn[name][0];
    if (first.suggested_extra === "") return; // no paychecks left to change
    if (planKnobs.extra[name] === undefined) planKnobs.extra[name] = Number(first.current_extra) || 0;
    var row = el("label", null, "plan-knob");
    row.appendChild(el("span", (PLAN_NAME[name] || name) + " extra a paycheck"));
    var input = textInput(String(planKnobs.extra[name]), "knob-input");
    input.inputMode = "decimal";
    input.setAttribute("aria-label", (PLAN_NAME[name] || name) + " extra withholding a paycheck, dollars");
    row.appendChild(input);
    row.appendChild(el("span", name === "wisconsin" ? "WT-4" : "W-4 4(c)", "support"));
    extraInputs[name] = input;
    knobs.appendChild(row);
  });
  var actions = el("div", null, "plan-actions");
  if (knobs.childNodes.length) {
    var tryIt = el("section", null, "plan-try");
    tryIt.appendChild(el("h3", "Try your two knobs"));
    tryIt.appendChild(
      el(
        "p",
        "The one rate supplemental pay is withheld at, vests and bonuses alike, and the extra a paycheck. The tables below plan with the rate.",
        "support",
      ),
    );
    tryIt.appendChild(knobs);
    tryIt.appendChild(result);
    tryIt.appendChild(actions);
    card.appendChild(tryIt);
  }

  var readKnobs = function () {
    if (rateInput) {
      var r = parseFloat(rateInput.value);
      if (!isNaN(r) && r >= 0 && r <= 100) planKnobs.rate = r / 100;
      rateInput.classList.toggle("bad", isNaN(r) || r < 0 || r > 100);
    }
    Object.keys(extraInputs).forEach(function (name) {
      var x = parseFloat(extraInputs[name].value.replace(/[$,]/g, ""));
      if (!isNaN(x) && x >= 0) planKnobs.extra[name] = x;
      extraInputs[name].classList.toggle("bad", isNaN(x) || x < 0);
    });
  };

  var drawResult = function () {
    result.textContent = "";
    var rate = planKnobs.rate == null ? 0 : planKnobs.rate;
    Object.keys(extraInputs).forEach(function (name) {
      var basis = planBasis(byReturn[name][0]);
      var now = planPreview(basis, rate, planKnobs.extra[name]);
      var line = el("p", null, "plan-lands");
      line.appendChild(el("strong", (PLAN_NAME[name] || name) + ": " + landWords(now.lands)));
      var moved = now.lands - basis.projected;
      line.appendChild(
        document.createTextNode(
          Math.abs(moved) < 0.5 ? ", as things stand" : " (as things stand, " + landWords(basis.projected) + ")",
        ),
      );
      if (now.penaltyFree === false) line.appendChild(el("span", " an underpayment penalty is possible", "off"));
      result.appendChild(line);
    });
    // as the plan ran: what the vest rate has to be, and the vest it has to change before
    var atBase =
      federal &&
      planKnobs.rate === planned &&
      Object.keys(extraInputs).every(function (name) {
        return planKnobs.extra[name] === Number(byReturn[name][0].current_extra || 0);
      });
    if (atBase && federal.suggested_rate !== "" && federal.suggested_rate !== undefined && federal.rate_by) {
      var suggested = Number(federal.suggested_rate),
        landsAt = Number(federal.rate_lands_at),
        left = Number(federal.vests_left) || 0;
      var by = el("p", null, "plan-by");
      by.appendChild(
        document.createTextNode(
          "The extra a paycheck can't reach " +
            landWords(Number(federal.target)) +
            " by itself. Vests at " +
            ratePercent(suggested) +
            "% " +
            (Math.abs(landsAt - Number(federal.target)) <= 1
              ? "do"
              : "get to " + landWords(landsAt) + ", as near as the rate goes") +
            ", if the rate changes before the " +
            longDate(federal.next_vest || federal.rate_by) +
            " vest (" +
            left +
            (left === 1 ? " vest" : " vests") +
            " left this year" +
            (federal.next_vest && federal.rate_by !== federal.next_vest
              ? "; the " + longDate(federal.rate_by) + " vest is the last it can still be reached from"
              : "") +
            "). ",
        ),
      );
      by.appendChild(
        button(
          "Try " + ratePercent(suggested) + "%",
          function () {
            planKnobs.rate = suggested;
            if (rateInput) rateInput.value = String(ratePercent(suggested));
            redraw();
          },
          "link",
        ),
      );
      result.appendChild(by);
    }
    if (vestWages > 0 && marginal != null) {
      var per = 1000;
      result.appendChild(
        el(
          "p",
          "Each " +
            money.format(per) +
            " that vests has " +
            money.format(per * rate) +
            " withheld and adds about " +
            money.format(per * marginal) +
            " to the federal tax (your top rate, " +
            Math.round(marginal * 100) +
            "%). " +
            money.format(vestWages) +
            " more vests this year.",
          "support",
        ),
      );
    }
  };

  var drawActions = function () {
    actions.textContent = "";
    var rate = planKnobs.rate;
    if (rateInput && rate != null && Math.abs(rate - (planned == null ? -1 : planned)) > 1e-9)
      actions.appendChild(keepRateButton(rate, "tax-plan", drawTaxes));
    var moved =
      (rateInput && rate !== planned) ||
      Object.keys(extraInputs).some(function (name) {
        return planKnobs.extra[name] !== Number(byReturn[name][0].current_extra || 0);
      });
    if (moved)
      actions.appendChild(
        button(
          "Put back",
          function () {
            planKnobs.rate = planned;
            planKnobs.extra = {};
            drawTaxes();
          },
          "text",
        ),
      );
    if (
      Object.keys(extraInputs).some(function (name) {
        return planKnobs.extra[name] !== Number(byReturn[name][0].current_extra || 0);
      })
    )
      actions.appendChild(el("span", "The extra is changed at payroll, on the W-4 or WT-4.", "support"));
  };

  var drawTables = function () {
    tables.textContent = "";
    var rate = planKnobs.rate == null ? 0 : planKnobs.rate;
    Object.keys(byReturn).forEach(function (name) {
      var rows = byReturn[name],
        first = rows[0];
      var section = el("div", null, "plan-row");
      section.appendChild(el("div", PLAN_NAME[name] || name, "plan-title"));
      if (first.suggested_extra === "") {
        section.appendChild(el("p", first.note, "support"));
        tables.appendChild(section);
        return;
      }
      if (first.target !== "" && first.target !== undefined) target = first.target;
      var basis = planBasis(first);
      var now = planPreview(basis, rate, basis.current_extra).lands;
      var rateMoved = name === "federal" && ranRate != null && Math.abs(rate - ranRate) > 1e-9 && vestWages > 0;
      section.appendChild(
        el(
          "p",
          (rateMoved ? "With vests at " + ratePercent(rate) + "%: " : "As things stand: ") +
            (now >= 0 ? "refund " : "owe ") +
            money.format(Math.abs(now)) +
            ". " +
            (name === "wisconsin" ? "WT-4 additional withholding" : "W-4 line 4(c)") +
            " for " +
            first.person +
            " (" +
            first.employer +
            ") is " +
            cents.format(basis.current_extra) +
            " a paycheck, with " +
            first.paychecks_left +
            " paychecks left.",
          "support",
        ),
      );
      var table = el("table", null, "plan-table");
      var head = el("tr");
      ["To land on", "Extra a paycheck", ""].forEach(function (h) {
        head.appendChild(el("th", h));
      });
      table.appendChild(el("thead")).appendChild(head);
      var body = el("tbody");
      rows.forEach(function (p) {
        var goal = Number(p.target);
        var extra = planExtra(planBasis(p), rate, goal);
        var at = planPreview(planBasis(p), rate, extra);
        var row = el("tr", null, extra === basis.current_extra ? "current" : "");
        cell(
          row,
          goal > 0 ? "a refund of " + money.format(goal) : goal < 0 ? "owing " + money.format(-goal) : "no balance",
          "text",
        );
        var use = button(
          cents.format(extra),
          function () {
            planKnobs.extra[name] = extra;
            if (extraInputs[name]) extraInputs[name].value = String(extra);
            drawResult();
            drawActions();
          },
          "text plan-use",
        );
        use.title = "Try " + cents.format(extra) + " a paycheck above";
        row.appendChild(el("td")).appendChild(use);
        var notes: string[] = [];
        if (Math.abs(at.lands - goal) > 1)
          notes.push("gets to " + (at.lands >= 0 ? "a refund of " : "owing ") + money.format(Math.abs(at.lands)) + " at most");
        if (at.penaltyFree === false) notes.push("an underpayment penalty is possible");
        else if (at.lands < -1 && name === "federal") notes.push("no underpayment penalty");
        var note = cell(row, notes.join("; "), "text plan-note" + (at.penaltyFree === false ? " off" : ""));
        // the extra can't get there (it can't go below nothing): the rate on the vests still to come is the
        // other knob, and the one that closes the rest is offered to try
        var closing = Math.abs(at.lands - goal) > 1 && rateInput ? planRate(planBasis(p), extra, goal) : null;
        if (closing != null && Math.abs(closing - rate) > 1e-9) {
          var reaches = Math.abs(planPreview(planBasis(p), closing, extra).lands - goal) <= 1;
          var tryRate = button(
            (reaches ? "vests at " : "nearest: vests at ") + ratePercent(closing) + "%",
            function () {
              planKnobs.rate = closing;
              planKnobs.extra[name] = extra;
              if (rateInput) rateInput.value = String(ratePercent(closing!));
              if (extraInputs[name]) extraInputs[name].value = String(extra);
              redraw();
            },
            "text plan-use",
          );
          tryRate.title = "Try " + ratePercent(closing) + "% above, on the supplemental pay still to come";
          note.appendChild(document.createTextNode(notes.length ? "; " : ""));
          note.appendChild(tryRate);
        }
        body.appendChild(row);
      });
      table.appendChild(body);
      section.appendChild(table);
      if (/no Wisconsin settings/.test(first.note)) section.appendChild(el("p", first.note + ".", "support"));
      tables.appendChild(section);
    });
  };

  var redraw = function () {
    readKnobs();
    drawResult();
    drawTables();
    drawActions();
  };
  if (rateInput) rateInput.oninput = redraw;
  Object.keys(extraInputs).forEach(function (name) {
    extraInputs[name].oninput = function () {
      readKnobs();
      drawResult();
      drawActions();
    };
  });
  card.appendChild(tables);
  redraw();
  card.appendChild(
    el(
      "p",
      "From the year so far plus the projection" +
        (ranRate != null && vestWages > 0 ? ", run with the vests still to come withheld at " + ratePercent(ranRate) + "%" : "") +
        ".",
      "support small-print",
    ),
  );
  // the two settings this plan rests on, changed here (evidence.ts); the next run plans with them
  var settings = el("div", null, "plan-settings");
  var refund = el("div", null, "plan-setting");
  refund.appendChild(el("span", "The refund it aims for", "support"));
  refund.appendChild(settingControl("target_refund", target, drawTaxes));
  settings.appendChild(refund);
  // said once: the knob above says the rate when vests are left, and this says it when none are
  settings.appendChild(vestElectionBox(rateInput ? null : supplementalRan(plan), drawTaxes));
  card.appendChild(settings);
  card.id = "tax-plan";
  if (planScroll) {
    planScroll = false;
    setTimeout(function () {
      card.scrollIntoView({ block: "start" });
    }, 0);
  }
  return card;
}

// the summary card's name for each form's bottom line
var STATE_NAMES: Record<string, string> = {
  "Form 1040": "Federal",
  "Wisconsin Form 1": "Wisconsin",
  "Wisconsin Form 1NPR": "Wisconsin",
  "Pennsylvania PA-40": "Pennsylvania",
};
var RATIO_KEYS = ["wi1npr_32"]; // a share, not dollars

var taxLineOpen: Record<string, boolean> = {}; // "year|key" whose parts are shown

function formTable(lines: TaxLine[], withFiled: boolean, computedHead: string, year?: string) {
  var wrap = el("div", null, "scroll");
  var table = el("table", null, "form-lines");
  var head = el("tr");
  ["Line", "", withFiled ? computedHead : "Amount"].concat(withFiled ? ["Filed", "Off by"] : []).forEach(function (h) {
    head.appendChild(el("th", h));
  });
  table.appendChild(el("thead")).appendChild(head);
  var tbody = el("tbody");
  lines.forEach(function (l) {
    var row = el(
      "tr",
      null,
      /^of which|^state and|^mortgage|^gifts/.test(l.label)
        ? "sub"
        : /^(Total tax|Adjusted gross income|Taxable income|Refund|Amount owed|Net tax|Total payments)$/.test(l.label)
          ? "key-line"
          : "",
    );
    cell(row, l.line, "line-no");
    var parts = year && taxes && taxes.parts ? taxes.parts[year + "|" + l.key] : undefined;
    var labelCell = cell(row, parts && parts.length ? "" : l.label, "text");
    if (parts && parts.length) {
      // a projected line opens to what it is made of, each part with where it comes from
      var open = year + "|" + l.key;
      var toggle = button(
        l.label,
        function () {
          taxLineOpen[open] = !taxLineOpen[open];
          toggle.setAttribute("aria-expanded", String(!!taxLineOpen[open]));
          var next = row.nextElementSibling;
          if (next && next.classList.contains("line-parts")) next.remove();
          if (taxLineOpen[open]) row.parentNode!.insertBefore(partsRow(l, parts!, withFiled ? 5 : 3, year!), row.nextSibling);
        },
        "line-why",
      );
      toggle.setAttribute("aria-expanded", String(!!taxLineOpen[open]));
      labelCell.appendChild(toggle);
    }
    var ratio = RATIO_KEYS.indexOf(l.key) >= 0;
    var show = function (v: number) {
      return ratio ? (v * 100).toFixed(2) + "%" : cents.format(v);
    };
    cell(row, show(l.value));
    if (withFiled) {
      // a line with nothing filed comes back without a filed value (null or missing)
      var has = typeof l.filed === "number" && isFinite(l.filed);
      var isOff = has && Math.abs(l.value - (l.filed as number)) > (ratio ? 0.00005 : 1);
      cell(row, has ? show(l.filed as number) : "");
      cell(row, isOff ? show(l.value - (l.filed as number)) : "", isOff ? "off" : "");
    }
    tbody.appendChild(row);
    if (parts && parts.length && taxLineOpen[year + "|" + l.key]) tbody.appendChild(partsRow(l, parts, withFiled ? 5 : 3, year!));
  });
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

// 401(k), the mega backdoor, HSA and the rest: so far, by December 31, and against the limit.
function accountsPanel(accounts: Row[]) {
  var panel = el("section", null, "panel");
  panel.appendChild(el("h2", "Retirement and health accounts"));
  panel.appendChild(
    el(
      "p",
      "So far this year from the pay stubs, and by December 31 at the same contributions. A backdoor Roth IRA is read from the IRA histories.",
      "support",
    ),
  );
  var people: Record<string, Row[]> = {};
  accounts.forEach(function (a) {
    (people[a.person] = people[a.person] || []).push(a);
  });
  Object.keys(people)
    .sort(function (a, b) {
      return Number(a === "household") - Number(b === "household") || a.localeCompare(b);
    })
    .forEach(function (person) {
      panel.appendChild(el("h3", person === "household" ? "Household" : person, "account-person"));
      people[person].forEach(function (a) {
        var row = el("div", null, "account");
        var top = el("div", null, "account-top");
        top.appendChild(el("span", a.plan + (a.employer ? ", " + a.employer : ""), "account-name"));
        top.appendChild(
          el(
            "span",
            a.status,
            "account-status " + (a.status.indexOf("over limit") === 0 ? "off" : a.status.indexOf("at limit") === 0 ? "done" : ""),
          ),
        );
        row.appendChild(top);
        if (a.limit !== "") {
          var limit = Number(a.limit) || 1,
            ytd = Number(a.ytd) || 0,
            projected = Number(a.projected) || 0;
          var meter = el("div", null, "meter");
          var by = el("span", null, "by-year-end");
          by.style.width = Math.min(100, (100 * projected) / limit) + "%";
          var so = el("span", null, "so-far");
          so.style.width = Math.min(100, (100 * ytd) / limit) + "%";
          meter.appendChild(by);
          meter.appendChild(so);
          meter.setAttribute("role", "img");
          meter.setAttribute(
            "aria-label",
            money.format(ytd) + " so far, " + money.format(projected) + " by year end, of " + money.format(limit),
          );
          row.appendChild(meter);
          var ira = a.plan === "Backdoor Roth IRA"; // nothing to project: an IRA takes what is put in
          row.appendChild(
            el(
              "div",
              money.format(ytd) +
                (ira ? " in this year" : " so far, " + money.format(projected) + " by December 31") +
                ", of " +
                money.format(limit) +
                (Number(a.gap) > 0 ? "; " + money.format(Number(a.gap)) + " of room left" : ""),
              "support",
            ),
          );
          if (a.detail) {
            // what the row was counted from: each contribution and conversion in the IRA histories
            var from = el("details", null, "election-detail");
            from.appendChild(el("summary", "What this is counted from"));
            var list = el("ul");
            a.detail.split("; ").forEach(function (d) {
              list.appendChild(el("li", d));
            });
            from.appendChild(list);
            row.appendChild(from);
          }
        }
        panel.appendChild(row);
      });
    });
  return panel;
}

function scenariosPanel(totals: ScenarioTotals[]) {
  var panel = el("section", null, "panel");
  panel.appendChild(el("h2", "Scenarios for this year"));
  panel.appendChild(el("p", "Federal as a bar from zero (refund left, owed right), Wisconsin beside it.", "support"));
  var box = el("div");
  box.id = "tax-scenarios-chart";
  panel.appendChild(box);
  drawScenarioBars(box, totals);
  return panel;
}

function drawScenarioBars(box: HTMLElement, totals: ScenarioTotals[]) {
  var biggest =
    Math.max.apply(
      null,
      totals.map(function (r) {
        return Math.abs(r.federal);
      }),
    ) || 1;
  var list = el("div", null, "scenarios");
  list.style.marginTop = "12px";
  totals.forEach(function (r) {
    var owe = r.federal > 0;
    var row = el("div", null, "scenario");
    row.appendChild(el("span", r.scenario.charAt(0).toUpperCase() + r.scenario.slice(1)));
    var axis = el("div", null, "axis");
    var bar = el("span", null, owe ? "owe" : "refund");
    bar.style.width = (50 * Math.abs(r.federal)) / biggest + "%";
    axis.appendChild(bar);
    row.appendChild(axis);
    row.appendChild(el("span", signed(r.federal), "amount " + (owe ? "owe" : "refund")));
    row.appendChild(el("span", "WI " + signed(r.wisconsin), "amount wi " + (r.wisconsin > 0 ? "owe" : "refund")));
    list.appendChild(row);
  });
  box.appendChild(list);
}

// The tax law these numbers use (tax_sources): each limit, rate and threshold with the document, page and words it
// comes from, a link to the PDF on file. Closed until opened, and drawn only then: the page has no need of it first.
function lawPanel(law: Row[]) {
  var box = el("details", null, "card law");
  var summary = el("summary");
  summary.appendChild(el("h2", "The law these numbers use"));
  summary.appendChild(
    el("span", law[0].year + ": " + countOf(law.length, "value", "values") + ", each with its source", "support"),
  );
  box.appendChild(summary);
  var drawn = false;
  box.addEventListener("toggle", function () {
    if (drawn || !(box as HTMLDetailsElement).open) return;
    drawn = true;
    var table = el("table", null, "law-lines");
    law
      .slice()
      .sort(function (a, b) {
        return a.item.localeCompare(b.item);
      })
      .forEach(function (r) {
        var row = el("tr");
        row.dataset.item = r.item;
        cell(row, r.item.replace(/_/g, " ").replace(/:/g, ": "), "text");
        cell(row, lawValue(r.item, r.value), "num");
        var from = cell(row, "", "text from");
        // a link only to an https address: a record's link comes from the data, never a script or a local file
        var safe = /^https:\/\//i.test(r.record || "");
        var doc = safe ? el("a", r.document + ", page " + r.page) : el("span", r.document + ", page " + r.page);
        if (safe) {
          (doc as HTMLAnchorElement).href = r.record;
          (doc as HTMLAnchorElement).target = "_blank";
          (doc as HTMLAnchorElement).rel = "noopener noreferrer";
        }
        from.appendChild(doc);
        if (r.quote) from.appendChild(el("div", "\u201c" + r.quote + "\u201d", "support quote"));
        table.appendChild(row);
      });
    box.appendChild(table);
  });
  return box;
}

// A law value as it reads: a rate as a percent, a dollar amount as dollars, anything else as written.
function lawValue(item: string, value: string) {
  var n = Number(value);
  if (value === "" || isNaN(n)) return value;
  if (/rate/.test(item) && n > 0 && n < 1) return (n * 100).toFixed(n * 100 < 1 ? 2 : 1).replace(/\.0$/, "") + "%";
  if (n >= 100) return money.format(n);
  return value;
}

var TAX_PART_NAMES: Record<string, string> = {
  "so far": "So far",
  paychecks: "Paychecks to come",
  vests: "Vests to come",
  "short-term": "Short-term",
  "long-term": "Long-term",
  estimate: "Your estimate",
  books: "From the books",
  household: "The household's people",
  "last year": "Last year's return",
  "loan schedule": "The loan's schedule",
  "tax bill": "The tax bill",
};

// What a projected line is made of: each part with whose it is and where it comes from, what they add up to, and
// the way to the input behind a part: a job's pay changes and end on Jobs, the sales on Form 8949.
function partsRow(l: TaxLine, parts: TaxPart[], span: number, year: string) {
  var estimated: Record<string, boolean> = {}; // the people whose estimate already has its Change
  var tr = el("tr", null, "line-parts");
  var td = el("td");
  td.colSpan = span;
  tr.appendChild(td);
  var table = el("table", null, "parts");
  var total = 0;
  parts.forEach(function (p) {
    total += p.amount;
    var r = el("tr");
    var who = cell(r, "", "text who");
    who.appendChild(el("div", TAX_PART_NAMES[p.part] || p.part));
    if (p.person || p.employer) who.appendChild(el("div", [p.person, p.employer].filter(Boolean).join(", "), "support"));
    cell(r, cents.format(p.amount), "num");
    var from = cell(r, "", "text");
    from.appendChild(el("div", p.detail, "support"));
    if (p.part === "estimate" && !estimated[p.person]) {
      // the estimate is changed where it shows, as the whole figure for its person (its parts added up)
      estimated[p.person] = true;
      var mine = parts.filter(function (x) {
        return x.part === "estimate" && x.person === p.person;
      });
      from.appendChild(
        estimateControl(
          year,
          l.key,
          l.label,
          p.person,
          mine.reduce(function (t, x) {
            return t + x.amount;
          }, 0),
          mine.length,
        ),
      );
    }
    // last year's figure is changed the same way: what is kept is the year's first estimate, replacing nothing
    if (p.part === "last year") from.appendChild(estimateControl(year, l.key, l.label, "", p.amount, 1, true));
    if (p.part === "paychecks" || p.part === "vests")
      from.appendChild(
        button(
          "Pay changes and job end, on Jobs",
          function () {
            setView("jobs");
          },
          "text",
        ),
      );
    if (p.part === "short-term" || p.part === "long-term")
      from.appendChild(
        button(
          "The sales, on Form 8949",
          function () {
            taxView = "8949";
            drawTaxes();
          },
          "text",
        ),
      );
    table.appendChild(r);
  });
  td.appendChild(table);
  var rounded = Math.abs(total - l.value) >= 0.005;
  td.appendChild(
    el(
      "p",
      "Adds up to " + cents.format(total) + (rounded ? "; the return rounds it to " + cents.format(l.value) + "." : "."),
      "parts-sum",
    ),
  );
  return tr;
}

// A tax estimate changed where the line it feeds shows it: the whole figure for its year, key and person (an
// `estimate` edit; ingest keeps it as the figure in place of the parts before it). Staged like any change, and
// said on the line until the run applies it.
function estimateControl(
  year: string,
  key: string,
  label: string,
  person: string,
  total: number,
  parts: number,
  first?: boolean,
) {
  var box = el("span", null, "setting-control estimate-control");
  box.dataset.estimate = key + (person ? "|" + person : "");
  var target = editTarget({ kind: "estimate", year: year, key: key, person: person });
  var draw = function () {
    box.textContent = "";
    var e = edited(target);
    if (e) {
      var to = String((e.edit as Record<string, string>).value);
      box.appendChild(el("strong", money.format(Number(to)), "setting-value"));
      box.appendChild(el("span", stagedText(target) ? "waiting to be saved" : "applies at the next run", "tag warn"));
    }
    var change = button(
      "Change",
      function () {
        box.textContent = "";
        var value = textInput(e ? String((e.edit as Record<string, string>).value) : String(Math.round(total * 100) / 100), "");
        value.setAttribute("aria-label", "Your estimate for " + label + (person ? ", " + person : ""));
        value.inputMode = "decimal";
        box.appendChild(value);
        box.appendChild(
          button(
            "Keep",
            function () {
              var v = value.value.trim().replace(/[$,]/g, "");
              if (!/^-?[0-9]+(\.[0-9]+)?$/.test(v)) {
                value.setCustomValidity("A number, like 1200");
                value.reportValidity();
                return;
              }
              var edit: Edit = { kind: "estimate", year: year, key: key, value: v, was: first ? null : { value: String(total) } };
              if (person) edit.person = person;
              stage(edit, "your estimate for " + label + (person ? " (" + person + ")" : "") + ", " + year + ": " + v);
              draw();
            },
            "text",
          ),
        );
        if (staged[target])
          box.appendChild(
            button(
              "Undo",
              function () {
                unstage(target);
                draw();
              },
              "text",
            ),
          );
        box.appendChild(button("Cancel", draw, "text"));
        if (parts > 1) box.appendChild(el("div", "The figure you keep stands in for its " + parts + " parts.", "support"));
        value.focus();
      },
      "text",
    );
    change.setAttribute("aria-label", "Change your estimate for " + label);
    box.appendChild(change);
  };
  draw();
  return box;
}

// The figures a household estimate feeds on Form 1040 and Wisconsin's return, each by what it is called there:
// the inputs the projection reads that no stub, vest or sale gives it (projection.ESTIMABLE; tests/test_tax_estimates.py
// holds this list to it).
var TAX_ESTIMATES: [string, string][] = [
  ["taxable_interest", "Taxable interest"],
  ["ordinary_dividends", "Ordinary dividends"],
  ["qualified_dividends", "Qualified dividends"],
  ["ira_taxable", "IRA distributions, taxable"],
  ["pension_taxable", "Pensions, taxable"],
  ["other_income", "Other income"],
  ["adjustments", "Adjustments to income"],
  ["mortgage_interest", "Mortgage interest"],
  ["real_estate_tax", "Real estate tax"],
  ["state_income_tax", "State income tax (in place of what the stubs withheld)"],
  ["charity", "Gifts to charity"],
  ["nonrefundable_credits", "Credits"],
  ["estimated_payments", "Estimated payments"],
  ["additional_tax_5329", "Additional tax on early distributions (Form 5329)"],
  ["wi_additions", "Wisconsin: other additions to income"],
  ["wi_subtractions", "Wisconsin: other subtractions from income"],
];

// Add a household estimate for a figure the year has none of: a new `estimate` edit (nothing it replaces), the
// figure then shown and changed on its line like any other estimate after the next run.
function addEstimate(year: string) {
  var box = el("div", null, "add-estimate");
  var had: Record<string, boolean> = {};
  Object.keys((taxes && taxes.parts) || {}).forEach(function (k) {
    var at = k.indexOf("|");
    if (k.slice(0, at) !== year) return;
    // a figure with any part already has its source: an estimate, the books, a loan's schedule, a tax bill
    if (taxes!.parts![k].length) had[k.slice(at + 1)] = true;
  });
  var open = TAX_ESTIMATES.filter(function (x) {
    return !had[x[0]];
  });
  var waiting = open.filter(function (x) {
    return edited(editTarget({ kind: "estimate", year: year, key: x[0], person: "" }));
  });
  waiting.forEach(function (x) {
    var t = editTarget({ kind: "estimate", year: year, key: x[0], person: "" });
    var row = el("p", null, "support");
    row.appendChild(
      document.createTextNode(
        x[1] + ": " + money.format(Number((edited(t)!.edit as Record<string, string>).value)) + ", your estimate ",
      ),
    );
    row.appendChild(el("span", stagedText(t) ? "waiting to be saved" : "applies at the next run", "tag warn"));
    if (staged[t])
      row.appendChild(
        button(
          "Undo",
          function () {
            unstage(t);
            box.replaceWith(addEstimate(year));
          },
          "text",
        ),
      );
    box.appendChild(row);
  });
  var choices = open.filter(function (x) {
    return waiting.indexOf(x) < 0;
  });
  if (!choices.length) return box;
  var again = function () {
    box.replaceWith(addEstimate(year));
  };
  if (!askedFor["add-estimate-form"]) {
    box.appendChild(askButton("add-estimate-form", "Add your estimate", again));
    return box;
  }
  var form = el("form", null, "edit inline");
  form.id = "add-estimate-form";
  var pick = document.createElement("select");
  pick.setAttribute("aria-label", "Which figure");
  choices.forEach(function (x) {
    var o = el("option", x[1]);
    o.value = x[0];
    pick.appendChild(o);
  });
  var amount = textInput("", "", "Amount");
  amount.setAttribute("aria-label", "Your estimate for " + year);
  amount.inputMode = "decimal";
  amount.oninput = function () {
    amount.setCustomValidity("");
  };
  var label = el("label", null, "move-to");
  label.appendChild(el("span", "Add your estimate"));
  label.appendChild(pick);
  form.appendChild(label);
  form.appendChild(amount);
  form.appendChild(
    button(
      "Add it",
      function () {
        var v = amount.value.trim().replace(/[$,]/g, "");
        if (!/^-?[0-9]+(\.[0-9]+)?$/.test(v)) {
          amount.setCustomValidity("A number, like 1200");
          amount.reportValidity();
          return;
        }
        var name = pick.options[pick.selectedIndex].textContent || pick.value;
        stage(
          { kind: "estimate", year: year, key: pick.value, value: v, was: null },
          "your estimate for " + name + ", " + year + ": " + v,
        );
        askedFor["add-estimate-form"] = false; // it shows above now, with its Undo
        again();
      },
      "text",
    ),
  );
  form.appendChild(askClose("add-estimate-form", again, "Cancel"));
  form.onsubmit = function (e) {
    e.preventDefault();
  };
  box.appendChild(form);
  box.appendChild(el("p", "For a figure no pay stub, vest or sale gives the projection, such as interest or gifts.", "support"));
  return box;
}
