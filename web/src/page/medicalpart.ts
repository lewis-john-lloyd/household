// Taxes, Medical: care paid out of pocket and kept for a later HSA withdrawal (getMedical: medical.ts, from
// medical.py). Each line is a payment in the books; here it gets its papers (the itemized bill, the plan's
// explanation of benefits, a receipt) and where it stands, as medical_line and medical_document edits.
// A change in hand (staged, or saved and waiting for a run) shows in every figure that follows from it, worked
// out by the engine's rule (medicalAfter) and marked as not yet run.

var medical: MedicalPage | null = null,
  medicalYear = "all",
  medicalOpen = "",
  medicalPicked: Record<string, boolean> = {},
  medicalSort = { key: "date", dir: "desc" },
  medicalQuery: ListQuery = { filters: [], groupBy: "", draft: "", typed: "" };

var MEDICAL_RULE = "https://www.irs.gov/pub/irs-drop/n-04-50.pdf";
var PAPER_NAMES: Record<string, string> = { bill: "Bill", eob: "EOB", receipt: "Receipt", other: "Other" };
var MEDICAL_STATUS: Record<string, string> = {
  open: "Kept for the HSA",
  hsa: "Paid back from the HSA",
  fsa: "Claimed from the FSA",
  other: "Paid back another way",
};
var MEDICAL_GROUPS: [string, string][] = [
  ["papers", "needs papers"],
  ["ready", "ready to pay back"],
  ["done", "paid back or claimed"],
  ["out", "can't be paid back"],
];

// Which of the views a line falls in, by where it stands.
function medicalGroup(l: MedicalLine) {
  if (l.status !== "open") return "done";
  if (l.stands === "documented") return "ready";
  if (l.stands === "needs papers") return "papers";
  return "out";
}

// The papers a line still lacks, in words.
function medicalMissing(l: MedicalLine) {
  var have: Record<string, boolean> = {};
  l.papers.forEach(function (p) {
    have[p.kind] = true;
  });
  var lacks = [] as string[];
  if (!have.bill && !have.receipt) lacks.push("a bill");
  if (!have.eob && l.insurance !== "none") lacks.push("an EOB");
  return lacks.join(" and ") || "papers";
}

// Where a line stands as a status, in the one grammar every view uses, with what it rests on.
function medicalStatus(l: MedicalLine, d: MedicalPage): LineStatus {
  if (l.status === "hsa")
    return { text: "Paid back from the HSA" + (l.reimbursedOn ? " on " + longDate(l.reimbursedOn) : ""), tone: "" };
  if (l.status === "fsa") return { text: "Claimed from the FSA", tone: "" };
  if (l.status === "other") return { text: "Paid back another way", tone: "" };
  if (l.stands === "documented") return { text: "Ready to pay back", tone: "ok" };
  if (l.stands === "needs papers") return { text: "Needs " + medicalMissing(l), tone: "check" };
  if (l.stands === "before the HSA was established")
    return { text: "Before the HSA" + (d.established ? " (established " + longDate(d.established) + ")" : ""), tone: "" };
  return { text: "Deducted on the " + l.year + " return", tone: "" };
}

// A line's fields as an edit carries them: every one, since the latest row for a line stands whole. l is the
// line as the changes in hand leave it, so a second change builds on the first.
function stageMedicalLine(l: MedicalLine, change: Record<string, string>) {
  var now: Record<string, string> = {
    status: l.status,
    service_date: l.serviceDate,
    person: l.person,
    insurance: l.insurance,
    reimbursed_on: l.reimbursedOn,
    note: l.note.indexOf("from the views ") === 0 ? "" : l.note,
  };
  var e: Record<string, string> = { kind: "medical_line", txn_id: l.txn, status: change.status || now.status || "open" };
  ["service_date", "person", "insurance", "reimbursed_on", "note"].forEach(function (k) {
    var v = change[k] !== undefined ? change[k] : now[k] || "";
    if (k === "reimbursed_on" && e.status !== "hsa") v = "";
    if (v) e[k] = v;
  });
  stage(
    e as Edit,
    "medical: " +
      l.payee +
      " of " +
      l.date +
      ", " +
      MEDICAL_STATUS[e.status].toLowerCase() +
      (e.reimbursed_on ? " on " + e.reimbursed_on : ""),
  );
}

// The fields the lines are found by, as Search's bar.
function medicalFields(): ListField<MedicalLine>[] {
  return [
    { key: "payee", label: "Paid to", hint: "who was paid", kind: "text", group: false, of: (l) => l.payee },
    { key: "person", label: "For", hint: "whose care", kind: "text", group: false, of: (l) => l.person },
    { key: "amount", label: "Amount", hint: "what was paid", kind: "amount", of: (l) => String(l.paid) },
    {
      key: "stands",
      label: "Where it stands",
      hint: "needs papers, ready, paid back",
      kind: "choice",
      choices: MEDICAL_GROUPS,
      of: medicalGroup,
    },
    { key: "line_item", label: "Line Item", hint: "medical, dental", kind: "text", group: false, of: (l) => l.line_item },
  ];
}

function medicalFilter(group: string) {
  var words = MEDICAL_GROUPS.filter(function (g) {
    return g[0] === group;
  })[0][1];
  medicalQuery.filters = medicalQuery.filters
    .filter(function (f) {
      return f.field !== "stands";
    })
    .concat([{ field: "stands", kind: "choice", value: group, text: "Where it stands", shown: words }]);
  medicalYear = "all";
}

function drawMedical(body: HTMLElement) {
  if (!medical) {
    var wait = el("p", "Loading…", "support");
    wait.id = "medical-loading";
    body.appendChild(wait);
    call(
      "getMedical",
      [],
      function (got) {
        medical = got;
        if (taxView === "medical") drawTaxes();
      },
      "medical-loading",
    );
    return;
  }
  var engine = medical; // as the last run left it
  var after = medicalAfter(engine, editsInHand());
  var d = after.page; // as the next run will leave it
  var redraw = function () {
    drawTaxes();
  };
  var head = el("div", null, "tax-head");
  head.appendChild(el("h2", "Medical"));
  body.appendChild(head);
  if (!d.lines.length) {
    empty(
      body,
      "No medical Transactions yet.",
      "The next compute lists every payment in the medical Line Items: the ones marked medical on Books, Line Items.",
    );
    return;
  }
  var t = d.total,
    was = engine.total;
  var differs = function (key: keyof MedicalYear): Unrun {
    return t && was && t[key] !== was[key] ? after.unrun : "";
  };
  var count = function (group: string) {
    return d.lines.filter(function (l) {
      return after.gone[l.txn] === undefined && medicalGroup(l) === group;
    }).length;
  };
  var cards = el("div", null, "cards med-summary");
  var card = function (label: string, big: string, unrun: Unrun, detail: string, cls?: string) {
    var c = el("article", null, "card total" + (cls ? " " + cls : ""));
    c.appendChild(el("div", label, "support"));
    c.appendChild(unrunMark(el("div", big, "big"), unrun));
    if (detail) c.appendChild(el("div", detail, "detail"));
    cards.appendChild(c);
    return c;
  };
  var showThese = function (group: string) {
    return button(
      "Show these Transactions",
      function () {
        medicalFilter(group);
        redraw();
      },
      "text card-link",
    );
  };
  if (t) {
    var ready = card(
      "Could be paid back today",
      money.format(t.withdrawable),
      differs("withdrawable"),
      count("ready") +
        (count("ready") === 1 ? " Transaction" : " Transactions") +
        " with papers, tax-free from the HSA whenever you choose",
      "refund",
    );
    if (count("ready")) ready.appendChild(showThese("ready"));
    var needs = card(
      "Needs papers",
      money.format(t.needsPapers),
      differs("needsPapers"),
      count("papers") + (count("papers") === 1 ? " Transaction" : " Transactions") + " without a bill and an EOB",
    );
    if (count("papers")) needs.appendChild(showThese("papers"));
    var oop = card(
      "Paid in " + (d.year || "this year"),
      money.format(t.oopPaid),
      differs("oopPaid"),
      t.oopMax
        ? t.oopPaid >= t.oopMax
          ? "past the " + money.format(t.oopMax) + " out-of-pocket maximum: check for bills the plan should have paid"
          : money.format(t.oopMax - t.oopPaid) + " to the " + money.format(t.oopMax) + " out-of-pocket maximum"
        : "against no maximum yet: set the plan's below",
    );
    if (t.oopMax) {
      var meter = el("div", null, "meter");
      meter.setAttribute("role", "img");
      meter.setAttribute("aria-label", Math.round((t.oopPaid / t.oopMax) * 100) + "% of the out-of-pocket maximum");
      var fill = el("span", null, "so-far");
      fill.style.width = Math.min((t.oopPaid / t.oopMax) * 100, 100) + "%";
      meter.appendChild(fill);
      oop.insertBefore(meter, oop.lastChild);
    }
    if (d.year)
      d.oopLineItems.forEach(function (c) {
        var link = searchLink("line_item", c, d.year + "-01-01", d.year + "-12-31");
        link.classList.add("card-link");
        if (d.oopLineItems.length > 1) link.textContent = "Find the " + pretty(c).toLowerCase() + " Transactions in Search";
        oop.appendChild(link);
      });
  }
  body.appendChild(cards);
  if (after.unrun) body.appendChild(unrunKey(after.unrun));
  if (t) body.appendChild(medicalWorking(d, t, differs));

  // what the figures rest on: the rule, and the two settings, changed here
  var rests = el("section", null, "med-rests");
  var rule = el(
    "p",
    "Care paid out of pocket can be paid back from the HSA in any later year, with no time limit, when it came " +
      "after the HSA was established, nothing else paid it back, it was not deducted, and the papers show it. ",
    "support med-rule",
  );
  var src = el("a", "IRS Notice 2004-50, Q&A 39") as HTMLAnchorElement;
  src.href = MEDICAL_RULE;
  src.target = "_blank";
  src.rel = "noopener noreferrer";
  rule.appendChild(src);
  rests.appendChild(rule);
  var setting = function (label: string, key: string, shown: string) {
    var row = el("div", null, "med-setting");
    row.appendChild(el("span", label, "support"));
    row.appendChild(settingControl(key, shown, redraw));
    rests.appendChild(row);
  };
  setting("The HSA was established on", "hsa_established", engine.established);
  setting(
    "The plan's out-of-pocket maximum for " + (d.year || "this year"),
    "out_of_pocket_max",
    was && was.oopMax ? String(was.oopMax) : "",
  );
  body.appendChild(rests);
  var guards = [] as string[];
  if (!d.established) guards.push("Until the day the HSA was established is set, no Transaction is ruled out as too early.");
  d.years.forEach(function (y) {
    if (y.hsaWithdrawn > y.hsaMarked + 0.005)
      guards.push(
        "In " +
          y.year +
          " the HSA paid out " +
          cents.format(y.hsaWithdrawn) +
          " and the Transactions marked as paid back come to " +
          cents.format(y.hsaMarked) +
          ": mark the Transactions that withdrawal covered.",
      );
  });
  if (guards.length) {
    var notes = el("ul", null, "med-guards");
    guards.forEach(function (g) {
      notes.appendChild(el("li", g));
    });
    body.appendChild(notes);
  }

  var panel = el("section", null, "panel w-wide med-lines");
  var controls = el("div", null, "med-controls");
  var pick = el("span", null, "segmented");
  pick.setAttribute("role", "group");
  pick.setAttribute("aria-label", "Year");
  var years = ["all"].concat(
    d.years
      .filter(function (y) {
        return d.lines.some(function (l) {
          return l.year === y.year;
        });
      })
      .map(function (y) {
        return y.year;
      }),
  );
  if (years.indexOf(medicalYear) < 0) medicalYear = "all";
  years.forEach(function (y) {
    var b = button(y === "all" ? "All" : y, function () {
      medicalYear = y;
      redraw();
    });
    b.setAttribute("aria-pressed", String(y === medicalYear));
    pick.appendChild(b);
  });
  controls.appendChild(pick);
  var said = el("span", null, "support med-count");
  controls.appendChild(said);
  panel.appendChild(controls);
  var fields = medicalFields();
  var inYear = d.lines.filter(function (l) {
    return medicalYear === "all" || l.year === medicalYear;
  });
  var barAt = el("div", null, "med-bar");
  panel.appendChild(barAt);
  var bulk = el("div", null, "med-bulk");
  panel.appendChild(bulk);
  var listAt = el("div");
  panel.appendChild(listAt);
  var shown: MedicalLine[] = [];
  var all = document.createElement("input");

  // the lines ticked, to mark together: one withdrawal usually pays back many. Drawn alone, so a tick keeps
  // its place and the keyboard's.
  var drawBulk = function () {
    var picked = shown.filter(function (l) {
      return medicalPicked[l.txn];
    });
    all.checked = shown.length > 0 && picked.length === shown.length;
    all.indeterminate = picked.length > 0 && picked.length < shown.length;
    bulk.textContent = "";
    bulk.hidden = !picked.length;
    if (!picked.length) return;
    var sum = picked.reduce(function (a, l) {
      return a + l.paid;
    }, 0);
    bulk.appendChild(el("b", picked.length + (picked.length === 1 ? " Transaction, " : " Transactions, ") + cents.format(sum)));
    var on = textInput(today(), "", "YYYY-MM-DD");
    on.setAttribute("aria-label", "Day of the HSA withdrawal");
    bulk.appendChild(on);
    var wrong = el("span", null, "support");
    var mark = function (status: string) {
      if (status === "hsa" && !/^\d{4}-\d{2}-\d{2}$/.test(on.value.trim())) {
        wrong.textContent = "Needs the day of the withdrawal as YYYY-MM-DD.";
        return;
      }
      picked.forEach(function (l) {
        stageMedicalLine(l, status === "hsa" ? { status: status, reimbursed_on: on.value.trim() } : { status: status });
      });
      medicalPicked = {};
      redraw();
    };
    bulk.appendChild(
      button(
        "Paid back from the HSA",
        function () {
          mark("hsa");
        },
        "tonal",
      ),
    );
    bulk.appendChild(
      button(
        "Claimed from the FSA",
        function () {
          mark("fsa");
        },
        "text",
      ),
    );
    bulk.appendChild(
      button(
        "Clear",
        function () {
          medicalPicked = {};
          listAt.querySelectorAll<HTMLInputElement>(".ml-box input").forEach(function (b) {
            b.checked = false;
          });
          drawBulk();
        },
        "text",
      ),
    );
    bulk.appendChild(wrong);
  };

  var SORTS: Record<string, (l: MedicalLine) => string | number> = {
    date: function (l) {
      return l.serviceDate || l.date;
    },
    payee: function (l) {
      return l.payee.toLowerCase();
    },
    person: function (l) {
      return l.person.toLowerCase();
    },
    paid: function (l) {
      return l.paid;
    },
    stands: function (l) {
      return ["papers", "ready", "done", "out"].indexOf(medicalGroup(l));
    },
  };

  var drawList = function () {
    listAt.textContent = "";
    shown = inYear.filter(function (l) {
      return listMatches(l, medicalQuery.filters, fields);
    });
    var of = SORTS[medicalSort.key] || SORTS.date;
    var sign = medicalSort.dir === "asc" ? 1 : -1;
    shown.sort(function (a, b) {
      var x = of(a),
        y = of(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sign || (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
    });
    var sum = shown.reduce(function (a, l) {
      return a + l.paid;
    }, 0);
    said.textContent =
      (shown.length === inYear.length ? "" : shown.length.toLocaleString() + " of ") +
      inYear.length.toLocaleString() +
      (inYear.length === 1 ? " Transaction, " : " Transactions, ") +
      cents.format(sum);
    if (!shown.length) {
      empty(listAt, "No Transactions here.", "Remove a filter, or choose another year.");
      drawBulk();
      return;
    }
    var lines = el("div", null, "med-list");
    lines.setAttribute("role", "table");
    lines.setAttribute("aria-label", "Medical Transactions");
    var hr = el("div", null, "med-line med-head");
    hr.setAttribute("role", "row");
    all.type = "checkbox";
    all.setAttribute("aria-label", "Choose every Transaction shown");
    all.onchange = function () {
      shown.forEach(function (l) {
        if (all.checked) medicalPicked[l.txn] = true;
        else delete medicalPicked[l.txn];
      });
      listAt.querySelectorAll<HTMLInputElement>(".ml-box input").forEach(function (b) {
        if (b !== all) b.checked = all.checked;
      });
      drawBulk();
    };
    var h0 = el("span", null, "ml-box");
    h0.setAttribute("role", "columnheader");
    h0.appendChild(all);
    hr.appendChild(h0);
    [
      ["when", "Date", "date"],
      ["payee", "Paid to", "payee"],
      ["who", "For", "person"],
      ["paid", "Paid", "paid"],
      ["papers", "Papers", ""],
      ["status", "Where it stands", "stands"],
    ].forEach(function (h) {
      var th = el("span", h[2] ? null : h[1], "ml-" + h[0]);
      th.setAttribute("role", "columnheader");
      if (h[2])
        sortHead(th, h[1], medicalSort.key === h[2] ? medicalSort.dir : "", function () {
          var first = h[2] === "paid" || h[2] === "date" ? "desc" : "asc";
          medicalSort = { key: h[2], dir: medicalSort.key === h[2] ? (medicalSort.dir === "asc" ? "desc" : "asc") : first };
          drawList();
        });
      hr.appendChild(th);
    });
    lines.appendChild(hr);
    shown.forEach(function (l) {
      var unrun: Unrun = after.lines[l.txn] || "";
      var leaves = after.gone[l.txn];
      var li = el("div", null, "med-line" + (leaves !== undefined ? " leaving" : ""));
      li.setAttribute("role", "row");
      li.dataset.txn = l.txn;
      var cellOf = function (cls: string, text?: string) {
        var c = el("span", text === undefined ? null : text, cls);
        c.setAttribute("role", "cell");
        li.appendChild(c);
        return c;
      };
      var box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !!medicalPicked[l.txn];
      box.setAttribute("aria-label", "Choose " + l.payee + " of " + l.date);
      box.onchange = function () {
        if (box.checked) medicalPicked[l.txn] = true;
        else delete medicalPicked[l.txn];
        drawBulk();
      };
      cellOf("ml-box").appendChild(box);
      cellOf("ml-when", longDate(l.serviceDate || l.date));
      cellOf("ml-payee").appendChild(
        button(
          l.payee || "(no payee)",
          function () {
            openTransaction(l.txn);
          },
          "text med-payee",
        ),
      );
      cellOf("ml-who", l.person);
      cellOf("ml-paid", cents.format(l.paid));
      var pc = cellOf("ml-papers");
      var before = (engine.lines.filter(function (x) {
        return x.txn === l.txn;
      })[0] || l) as MedicalLine;
      var paperLink = function (p: MedicalPaper, cls: string, mark: Unrun) {
        var a = receiptLink(p.link, PAPER_NAMES[p.kind] || "Paper");
        var span = el("span", null, cls);
        if (typeof a === "string") span.textContent = a;
        else span.appendChild(a);
        pc.appendChild(unrunMark(span, mark));
      };
      l.papers.forEach(function (p) {
        var had = before.papers.some(function (x) {
          return x.link === p.link;
        });
        paperLink(p, "", had ? "" : unrun);
      });
      before.papers.forEach(function (p) {
        if (
          !l.papers.some(function (x) {
            return x.link === p.link;
          })
        )
          paperLink(p, "struck", "");
      });
      var st = cellOf("ml-status");
      if (leaves !== undefined) st.appendChild(unrunMark(el("span", "Moves to " + pretty(leaves), "st st-fact"), unrun));
      else st.appendChild(unrunMark(statusTag(medicalStatus(l, d)), unrun));
      cellOf("ml-act").appendChild(
        button(
          medicalOpen === l.txn ? "Close" : "Papers and status",
          function () {
            medicalOpen = medicalOpen === l.txn ? "" : l.txn;
            redraw();
          },
          "text",
        ),
      );
      lines.appendChild(li);
      if (medicalOpen === l.txn) {
        var er = el("div", null, "med-editor");
        er.appendChild(medicalEditor(d, l, before, redraw));
        lines.appendChild(er);
      }
    });
    listAt.appendChild(lines);
    drawBulk();
  };
  if (inYear.length > 8 || medicalQuery.filters.length)
    listBar(
      barAt,
      fields,
      medicalQuery,
      function () {
        return inYear;
      },
      function (n) {
        return n.toLocaleString() + (n === 1 ? " Transaction" : " Transactions");
      },
      drawList,
    );
  drawList();
  body.appendChild(panel);

  // each year's lines by where they stand
  var by = el("section", null, "panel w-wide med-years");
  by.appendChild(el("h3", "By year"));
  var yt = wTable(
    by,
    ["Year", "Paid", "Ready", "Needs papers", "From the HSA", "From the FSA", "Another way", "Can't be"],
    [1, 2, 3, 4, 5, 6, 7],
  );
  var KEYS: (keyof MedicalYear)[] = ["paid", "documented", "needsPapers", "hsaMarked", "fsaMarked", "other", "out"];
  d.years.forEach(function (y) {
    var old = engine.years.filter(function (x) {
      return x.year === y.year;
    })[0];
    yt.row(
      ([y.year] as (string | Node)[]).concat(
        KEYS.map(function (k) {
          var v = y[k] as number;
          return unrunMark(el("span", v ? cents.format(v) : ""), (old ? old[k] : 0) !== v ? after.unrun : "");
        }),
      ),
      "",
      ([y.year] as SortKey[]).concat(
        KEYS.map(function (k) {
          return y[k] as number;
        }),
      ),
    );
  });
  body.appendChild(by);
  if (medicalOpen) {
    var at = body.querySelector(".med-editor");
    if (at) at.scrollIntoView({ block: "nearest" });
  }
}

// How what could be paid back was worked out: the ready lines, less the money that came back and that no line
// accounts for, each of those opening its line in the books.
function medicalWorking(d: MedicalPage, t: MedicalYear, differs: (key: keyof MedicalYear) => Unrun) {
  var box = document.createElement("details");
  box.className = "med-working";
  box.appendChild(el("summary", "How this was worked out"));
  var sums = el("table", null, "med-sum");
  var row = function (label: string, value: number, key: keyof MedicalYear, cls?: string) {
    var tr = el("tr", null, cls || "");
    cell(tr, label);
    tr.appendChild(unrunMark(el("td", cents.format(value || 0).replace("-", "−"), "num"), differs(key)));
    sums.appendChild(tr);
  };
  row("Transactions with their papers, still open", t.documented, "documented");
  row("Refunds in the medical Line Items", -t.refunds, "refunds");
  row("FSA deposits no Transaction marked as claimed accounts for", -t.fsaUnmatched, "fsaUnmatched");
  row("Could be paid back", t.withdrawable, "withdrawable", "total");
  box.appendChild(sums);
  var list = function (title: string, kind: string, next: string) {
    var mine = d.back.filter(function (b) {
      return b.kind === kind;
    });
    if (!mine.length) return;
    box.appendChild(el("h4", title));
    box.appendChild(el("p", next, "support"));
    var ul = el("ul", null, "med-back");
    mine.forEach(function (b) {
      var li = el("li");
      li.appendChild(el("span", longDate(b.date), "mb-date"));
      li.appendChild(
        button(
          b.payee || "(no payee)",
          function () {
            openTransaction(b.txn);
          },
          "text med-payee",
        ),
      );
      li.appendChild(el("span", cents.format(b.amount), "mb-amount"));
      ul.appendChild(li);
    });
    box.appendChild(ul);
  };
  list("Refunds", "refund", "A refund that is not for care is moved to its own Line Item on its page.");
  var fsa = d.years
    .filter(function (y) {
      return y.fsaReimbursed > 0;
    })
    .map(function (y) {
      return (
        y.year +
        ": " +
        cents.format(y.fsaReimbursed) +
        " came in, Transactions marked as claimed come to " +
        cents.format(y.fsaMarked)
      );
    });
  list(
    "FSA deposits",
    "fsa",
    "Each year's deposits are set against the Transactions marked as claimed from the FSA. " + fsa.join("; ") + ".",
  );
  return box;
}

// A line's papers and where it stands, changed in place. l: the line as the changes in hand leave it; before:
// as the last run left it.
function medicalEditor(d: MedicalPage, l: MedicalLine, before: MedicalLine, redraw: () => void) {
  var box = el("div", null, "med-edit");
  var lineTarget = editTarget({ kind: "medical_line", txn_id: l.txn } as Edit);
  var paperTarget = function (link: string) {
    return editTarget({ kind: "medical_document", txn_id: l.txn, link: link } as Edit);
  };
  // its papers, each with a way out
  var list = el("ul", null, "med-paper-list");
  var item = function (p: MedicalPaper, gone: boolean, fresh: boolean) {
    var t = paperTarget(p.link);
    var li = el("li", null, gone ? "struck" : "");
    var a = receiptLink(p.link, PAPER_NAMES[p.kind] || "Paper");
    if (typeof a === "string") li.appendChild(document.createTextNode(a));
    else li.appendChild(a);
    li.appendChild(el("span", p.date ? " " + longDate(p.date) : "", "support"));
    if (staged[t]) {
      li.appendChild(el("span", gone ? "removed, not saved" : "added, not saved", "support"));
      li.appendChild(
        button(
          "Undo",
          function () {
            unstage(t);
            redraw();
          },
          "text",
        ),
      );
    } else if (gone || fresh) {
      li.appendChild(el("span", (gone ? "removed" : "added") + ", applies at the next run", "support"));
    } else
      li.appendChild(
        button(
          "Remove",
          function () {
            stage(
              { kind: "medical_document", txn_id: l.txn, document: "removed", link: p.link } as Edit,
              "medical: " + l.payee + " of " + l.date + ", " + (PAPER_NAMES[p.kind] || "paper").toLowerCase() + " removed",
            );
            redraw();
          },
          "text danger",
        ),
      );
    list.appendChild(li);
  };
  l.papers.forEach(function (p) {
    item(
      p,
      false,
      !before.papers.some(function (x) {
        return x.link === p.link;
      }),
    );
  });
  before.papers.forEach(function (p) {
    if (
      !l.papers.some(function (x) {
        return x.link === p.link;
      })
    )
      item(p, true, false);
  });
  box.appendChild(el("h4", "Papers"));
  if (list.children.length) box.appendChild(list);
  else box.appendChild(el("p", "None yet. It takes the itemized bill and the plan's explanation of benefits (EOB).", "support"));
  var add = el("div", null, "improvement-form");
  var has = function (kind: string) {
    return l.papers.some(function (p) {
      return p.kind === kind;
    });
  };
  var kind = projectField(
    add,
    "Add a paper",
    choice(["bill", "eob", "receipt", "other"], has("bill") || has("receipt") ? "eob" : "bill", {
      bill: "Itemized bill",
      eob: "EOB from the plan",
      receipt: "Receipt",
      other: "Something else",
    }),
  ) as HTMLSelectElement;
  var paper = paperFields(add, true);
  var said = el("p", null, "support");
  add.appendChild(said);
  var acts = el("div", null, "form-actions");
  var attach = button(
    "Attach",
    function () {
      if (paper.problem()) {
        said.textContent = "Needs " + paper.problem() + ".";
        return;
      }
      paper.link("medical", said, attach, function (link) {
        stage(
          { kind: "medical_document", txn_id: l.txn, document: kind.value, link: link } as Edit,
          "medical: " + l.payee + " of " + l.date + ", " + (PAPER_NAMES[kind.value] || "paper").toLowerCase() + " attached",
        );
        redraw();
      });
    },
    "tonal",
  );
  acts.appendChild(attach);
  add.appendChild(acts);
  box.appendChild(add);

  // where it stands
  box.appendChild(el("h4", "Where it stands"));
  var form = el("div", null, "improvement-form");
  var status = projectField(
    form,
    "Status",
    choice(["open", "hsa", "fsa", "other"], l.status || "open", MEDICAL_STATUS),
  ) as HTMLSelectElement;
  var on = projectField(form, "Paid back on", textInput(l.reimbursedOn || today(), "", "YYYY-MM-DD")) as HTMLInputElement;
  var service = projectField(form, "Date of service", textInput(l.serviceDate || "", "", l.date)) as HTMLInputElement;
  var person = textInput(l.person || "", "", "whose care");
  var names = document.createElement("datalist");
  names.id = "med-people-" + Math.random().toString(36).slice(2, 8);
  d.people.forEach(function (p) {
    var o = document.createElement("option");
    o.value = p;
    names.appendChild(o);
  });
  person.setAttribute("list", names.id);
  projectField(form, "For", person);
  form.appendChild(names);
  var plan = projectField(
    form,
    "Was the plan billed?",
    choice(["", "none"], l.insurance === "none" ? "none" : "", {
      "": "Yes, so it needs an EOB",
      none: "No, there is no EOB",
    }),
  ) as HTMLSelectElement;
  var note = projectField(
    form,
    "Note",
    textInput(l.note.indexOf("from the views ") === 0 ? "" : l.note, "", "claim number, what it was for"),
  ) as HTMLInputElement;
  var shownOn = function () {
    (on.parentNode as HTMLElement).hidden = status.value !== "hsa";
  };
  status.onchange = shownOn;
  shownOn();
  var said2 = el("p", null, "support");
  form.appendChild(said2);
  var acts2 = el("div", null, "form-actions");
  acts2.appendChild(
    button(
      "Keep",
      function () {
        var wrong = [] as string[];
        var day = /^\d{4}-\d{2}-\d{2}$/;
        if (status.value === "hsa" && !day.test(on.value.trim())) wrong.push("the day of the withdrawal as YYYY-MM-DD");
        if (service.value.trim() && !day.test(service.value.trim())) wrong.push("a date of service as YYYY-MM-DD");
        if (person.value.trim().length > 60) wrong.push("a name of 60 characters or fewer");
        if (note.value.trim().length > 200) wrong.push("a note of 200 characters or fewer");
        if (wrong.length) {
          said2.textContent = "Needs " + wrong.join(", ") + ".";
          return;
        }
        stageMedicalLine(l, {
          status: status.value,
          reimbursed_on: status.value === "hsa" ? on.value.trim() : "",
          service_date: service.value.trim(),
          person: person.value.trim(),
          insurance: plan.value,
          note: note.value.trim(),
        });
        medicalOpen = "";
        redraw();
      },
      "tonal",
    ),
  );
  if (staged[lineTarget])
    acts2.appendChild(
      button(
        "Undo",
        function () {
          unstage(lineTarget);
          redraw();
        },
        "text",
      ),
    );
  else if (edited(lineTarget)) acts2.appendChild(el("span", "Saved, applies at the next run", "support"));
  acts2.appendChild(
    button(
      "Close",
      function () {
        medicalOpen = "";
        redraw();
      },
      "text",
    ),
  );
  form.appendChild(acts2);
  box.appendChild(form);

  // the payment itself, with the fixes every line has: not medical after all, it is moved from here
  box.appendChild(el("h4", "The payment"));
  box.appendChild(
    lineList(
      [
        {
          id: l.txn,
          date: l.date,
          account: l.account,
          payee: l.payee,
          line_item: l.line_item.split(", ")[0],
          type: l.line_item.split(", ")[0],
          typeBy: "",
          ownerBy: "",
          event: "",
          eventName: "",
          amount: -l.paid,
          split: l.split ? "its parts are changed on its page" : "",
          items: [],
          key: "",
          note: "",
          one_off: false,
        },
      ],
      redraw,
    ),
  );

  // what was said of it, and when: the ledger keeps every row
  var past = d.history[l.txn] || [];
  if (past.length) {
    box.appendChild(el("h4", "History"));
    var ol = el("ol", null, "med-history");
    past
      .slice()
      .reverse()
      .forEach(function (h) {
        var li = el("li");
        li.appendChild(el("time", h.at ? longDate(h.at.slice(0, 10)) : "", "support"));
        li.appendChild(el("span", h.what));
        ol.appendChild(li);
      });
    box.appendChild(ol);
  }
  return box;
}
