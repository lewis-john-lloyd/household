// Taxes, Medical: care paid out of pocket and kept for a later HSA withdrawal (getMedical: medical.ts, from
// medical.py). Each line is a payment in the books; here it gets its papers (the itemized bill, the plan's
// explanation of benefits, a receipt) and where it stands, as medical_line and medical_document edits. What
// could be paid back, and why a line can't be, are the engine's: a change here is judged at the next run.

var medical: MedicalPage | null = null,
  medicalYear = "all",
  medicalShow = "all",
  medicalOpen = "",
  medicalPicked: Record<string, boolean> = {};

var MEDICAL_RULE = "https://www.irs.gov/pub/irs-drop/n-04-50.pdf";
var PAPER_NAMES: Record<string, string> = { bill: "Bill", eob: "EOB", receipt: "Receipt", other: "Other" };
var MEDICAL_STATUS: Record<string, string> = {
  open: "Kept for the HSA",
  hsa: "Paid back from the HSA",
  fsa: "Claimed from the FSA",
  other: "Paid back another way",
};
var MEDICAL_SHOWS: string[][] = [
  ["all", "All lines"],
  ["papers", "Needs papers"],
  ["ready", "Ready to pay back"],
  ["done", "Paid back or claimed"],
  ["out", "Can't be paid back"],
];

function medicalLineEdit(l: MedicalLine): Record<string, string> | null {
  var s = staged[editTarget({ kind: "medical_line", txn_id: l.txn } as Edit)];
  return s ? (s.edit as Record<string, string>) : null;
}

// Which of the views a line falls in, by where the engine says it stands.
function medicalGroup(l: MedicalLine) {
  if (l.status !== "open") return "done";
  if (l.stands === "documented") return "ready";
  if (l.stands === "needs papers") return "papers";
  return "out";
}

// Where a line stands as a status, in the one grammar every view uses.
function medicalStatus(l: MedicalLine): LineStatus {
  if (l.status === "hsa")
    return { text: "Paid back from the HSA" + (l.reimbursedOn ? " on " + longDate(l.reimbursedOn) : ""), tone: "" };
  if (l.status === "fsa") return { text: "Claimed from the FSA", tone: "" };
  if (l.status === "other") return { text: "Paid back another way", tone: "" };
  if (l.stands === "documented") return { text: "Ready to pay back", tone: "ok" };
  if (l.stands === "needs papers") return { text: "Needs " + medicalMissing(l), tone: "check" };
  if (l.stands === "before the HSA was established") return { text: "Before the HSA", tone: "" };
  return { text: "Deducted on its year's return", tone: "" };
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

// A line's fields as an edit carries them: every one, since the latest row for a line stands whole.
function medicalLineWith(l: MedicalLine, change: Record<string, string>): Edit {
  var now = medicalLineEdit(l) || {
    status: l.status,
    service_date: l.serviceDate,
    person: l.person,
    insurance: l.insurance,
    reimbursed_on: l.reimbursedOn,
    note: l.note,
  };
  var e: Record<string, string> = { kind: "medical_line", txn_id: l.txn, status: change.status || now.status || "open" };
  ["service_date", "person", "insurance", "reimbursed_on", "note"].forEach(function (k) {
    var v = change[k] !== undefined ? change[k] : now[k] || "";
    if (k === "reimbursed_on" && e.status !== "hsa") v = "";
    if (v) e[k] = v;
  });
  return e as Edit;
}

function stageMedicalLine(l: MedicalLine, change: Record<string, string>) {
  var e = medicalLineWith(l, change) as Record<string, string>;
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

// The papers staged for a line and not yet saved: those added, and the links of those removed.
function medicalStagedPapers(l: MedicalLine) {
  var added: { paper: MedicalPaper; target: string }[] = [],
    removed: Record<string, string> = {};
  Object.keys(staged).forEach(function (t) {
    var e = staged[t].edit as Record<string, string>;
    if (e.kind !== "medical_document" || e.txn_id !== l.txn) return;
    if (e.document === "removed") removed[e.link] = t;
    else if (
      !l.papers.some(function (p) {
        return p.link === e.link;
      })
    )
      added.push({ paper: { kind: e.document, link: e.link, date: e.date || "" }, target: t });
  });
  return { added: added, removed: removed };
}

function drawMedical(body: HTMLElement) {
  if (!medical) {
    var wait = el("p", "Loading…", "support");
    wait.id = "medical-loading";
    body.appendChild(wait);
    call(
      "getMedical",
      [],
      function (d) {
        medical = d;
        if (taxView === "medical") drawTaxes();
      },
      "medical-loading",
    );
    return;
  }
  var d = medical;
  var head = el("div", null, "tax-head");
  head.appendChild(el("h2", "Medical"));
  body.appendChild(head);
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
  body.appendChild(rule);
  if (!d.lines.length) {
    empty(
      body,
      "No medical lines yet: the next compute lists every payment in the medical categories (medical_categories in Settings).",
    );
    return;
  }
  var t = d.total;
  var cards = el("div", null, "cards med-summary");
  var card = function (label: string, big: string, detail: string, cls?: string) {
    var c = el("article", null, "card total" + (cls ? " " + cls : ""));
    c.appendChild(el("div", label, "support"));
    c.appendChild(el("div", big, "big"));
    if (detail) c.appendChild(el("div", detail, "detail"));
    cards.appendChild(c);
    return c;
  };
  var count = function (group: string) {
    return d.lines.filter(function (l) {
      return medicalGroup(l) === group;
    }).length;
  };
  if (t) {
    card(
      "Could be paid back today",
      money.format(t.withdrawable),
      count("ready") + (count("ready") === 1 ? " line" : " lines") + " with papers, tax-free from the HSA whenever you choose",
      "refund",
    );
    card(
      "Needs papers",
      money.format(t.needsPapers),
      count("papers") + (count("papers") === 1 ? " line" : " lines") + " without a bill and an EOB",
    );
    var oop = card(
      "Paid this year",
      money.format(t.oopPaid),
      t.oopMax
        ? t.oopPaid >= t.oopMax
          ? "past the " + money.format(t.oopMax) + " out-of-pocket maximum: check for bills the plan should have paid"
          : money.format(t.oopMax - t.oopPaid) + " to the " + money.format(t.oopMax) + " out-of-pocket maximum"
        : "set out_of_pocket_max in Settings to see it against the plan's limit",
    );
    if (t.oopMax) {
      var meter = el("div", null, "meter");
      meter.setAttribute("role", "img");
      meter.setAttribute("aria-label", Math.round((t.oopPaid / t.oopMax) * 100) + "% of the out-of-pocket maximum");
      var bar = el("span", null, "so-far");
      bar.style.width = Math.min((t.oopPaid / t.oopMax) * 100, 100) + "%";
      meter.appendChild(bar);
      oop.insertBefore(meter, oop.lastChild);
    }
  }
  body.appendChild(cards);
  // what holds the total down, or would
  var guards = [] as string[];
  if (!d.established)
    guards.push(
      "The day the HSA was established is not set (hsa_established in Settings): until it is, no line is ruled out as too early.",
    );
  if (t && t.fsaUnmatched > 0)
    guards.push(
      cents.format(t.fsaUnmatched) +
        " came back from the FSA that no line marked as claimed from it accounts for. It is taken off what could be paid back until those lines are marked.",
    );
  if (t && t.refunds > 0)
    guards.push(cents.format(t.refunds) + " of refunds in the medical categories is taken off what could be paid back.");
  d.years.forEach(function (y) {
    if (y.hsaWithdrawn > y.hsaMarked + 0.005)
      guards.push(
        "In " +
          y.year +
          " the HSA paid out " +
          cents.format(y.hsaWithdrawn) +
          " and the lines marked as paid back come to " +
          cents.format(y.hsaMarked) +
          ": mark the lines that withdrawal covered.",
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
  var bar2 = el("div", null, "med-controls");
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
      drawTaxes();
    });
    b.setAttribute("aria-pressed", String(y === medicalYear));
    pick.appendChild(b);
  });
  bar2.appendChild(pick);
  var labels: Record<string, string> = {};
  MEDICAL_SHOWS.forEach(function (s) {
    labels[s[0]] = s[1];
  });
  var show = choice(
    MEDICAL_SHOWS.map(function (s) {
      return s[0];
    }),
    medicalShow,
    labels,
  );
  show.setAttribute("aria-label", "Show");
  show.onchange = function () {
    medicalShow = show.value;
    drawTaxes();
  };
  bar2.appendChild(show);
  panel.appendChild(bar2);

  var shown = d.lines.filter(function (l) {
    return (medicalYear === "all" || l.year === medicalYear) && (medicalShow === "all" || medicalGroup(l) === medicalShow);
  });
  // the lines ticked, to mark together: one withdrawal usually pays back many
  var picked = shown.filter(function (l) {
    return medicalPicked[l.txn];
  });
  var bulk = el("div", null, "med-bulk");
  bulk.hidden = !picked.length;
  if (picked.length) {
    var sum = picked.reduce(function (a, l) {
      return a + l.paid;
    }, 0);
    bulk.appendChild(el("b", picked.length + (picked.length === 1 ? " line, " : " lines, ") + cents.format(sum)));
    var on = textInput(today(), "", "YYYY-MM-DD");
    on.setAttribute("aria-label", "Day of the HSA withdrawal");
    bulk.appendChild(on);
    var said = el("span", null, "support");
    var mark = function (status: string) {
      if (status === "hsa" && !/^\d{4}-\d{2}-\d{2}$/.test(on.value.trim())) {
        said.textContent = "Needs the day of the withdrawal as YYYY-MM-DD.";
        return;
      }
      picked.forEach(function (l) {
        stageMedicalLine(l, status === "hsa" ? { status: status, reimbursed_on: on.value.trim() } : { status: status });
      });
      medicalPicked = {};
      drawTaxes();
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
          drawTaxes();
        },
        "text",
      ),
    );
    bulk.appendChild(said);
  }
  panel.appendChild(bulk);

  if (!shown.length) {
    panel.appendChild(el("p", "No lines here.", "support"));
  } else {
    var lines = el("ul", null, "med-list");
    var hr = el("li", null, "med-line med-head");
    var all = document.createElement("input");
    all.type = "checkbox";
    all.setAttribute("aria-label", "Choose every line shown");
    all.checked = picked.length === shown.length;
    all.onchange = function () {
      shown.forEach(function (l) {
        if (all.checked) medicalPicked[l.txn] = true;
        else delete medicalPicked[l.txn];
      });
      drawTaxes();
    };
    var h0 = el("span", null, "ml-box");
    h0.appendChild(all);
    hr.appendChild(h0);
    [
      ["when", "Date"],
      ["payee", "Paid to"],
      ["who", "For"],
      ["paid", "Paid"],
      ["papers", "Papers"],
      ["status", "Where it stands"],
    ].forEach(function (h) {
      hr.appendChild(el("span", h[1], "ml-" + h[0]));
    });
    lines.appendChild(hr);
    shown.forEach(function (l) {
      var change = medicalLineEdit(l);
      var papers = medicalStagedPapers(l);
      var pending = !!change || papers.added.length > 0 || Object.keys(papers.removed).length > 0;
      var li = el("li", null, "med-line" + (pending ? " changed" : ""));
      li.dataset.txn = l.txn;
      var box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !!medicalPicked[l.txn];
      box.setAttribute("aria-label", "Choose " + l.payee + " of " + l.date);
      box.onchange = function () {
        if (box.checked) medicalPicked[l.txn] = true;
        else delete medicalPicked[l.txn];
        drawTaxes();
      };
      var b0 = el("span", null, "ml-box");
      b0.appendChild(box);
      li.appendChild(b0);
      li.appendChild(el("span", longDate(l.serviceDate || l.date), "ml-when"));
      var who = el("span", null, "ml-payee");
      who.appendChild(
        button(
          l.payee || "(no payee)",
          function () {
            openTransaction(l.txn);
          },
          "text med-payee",
        ),
      );
      li.appendChild(who);
      li.appendChild(el("span", (change ? change.person || "" : l.person) || "", "ml-who"));
      li.appendChild(el("span", cents.format(l.paid), "ml-paid"));
      var pc = el("span", null, "ml-papers");
      l.papers.forEach(function (p) {
        var a = receiptLink(p.link, PAPER_NAMES[p.kind] || "Paper");
        var span = el("span", null, papers.removed[p.link] ? "struck" : "");
        if (typeof a === "string") span.textContent = a;
        else span.appendChild(a);
        pc.appendChild(span);
      });
      papers.added.forEach(function (x) {
        var a = receiptLink(x.paper.link, (PAPER_NAMES[x.paper.kind] || "Paper") + " (new)");
        var span = el("span");
        if (typeof a === "string") span.textContent = a;
        else span.appendChild(a);
        pc.appendChild(span);
      });
      li.appendChild(pc);
      var st = el("span", null, "ml-status");
      if (change && change.status !== l.status)
        st.appendChild(
          statusTag({
            text: MEDICAL_STATUS[change.status] + (change.reimbursed_on ? " on " + longDate(change.reimbursed_on) : ""),
            tone: "",
          }),
        );
      else st.appendChild(statusTag(medicalStatus(l)));
      if (pending) st.appendChild(el("span", "not saved", "tag warn"));
      li.appendChild(st);
      var acts = el("span", null, "ml-act");
      acts.appendChild(
        button(
          medicalOpen === l.txn ? "Close" : "Papers and status",
          function () {
            medicalOpen = medicalOpen === l.txn ? "" : l.txn;
            drawTaxes();
          },
          "text",
        ),
      );
      li.appendChild(acts);
      lines.appendChild(li);
      if (medicalOpen === l.txn) {
        var er = el("li", null, "med-editor");
        er.appendChild(medicalEditor(d, l));
        lines.appendChild(er);
      }
    });
    panel.appendChild(lines);
  }
  body.appendChild(panel);

  // each year's lines by where they stand
  var by = el("section", null, "panel w-wide med-years");
  by.appendChild(el("h3", "By year"));
  var yt = wTable(
    by,
    ["Year", "Paid", "Ready", "Needs papers", "From the HSA", "From the FSA", "Another way", "Can't be"],
    [1, 2, 3, 4, 5, 6, 7],
  );
  d.years.forEach(function (y) {
    yt.row(
      [y.year].concat(
        [y.paid, y.documented, y.needsPapers, y.hsaMarked, y.fsaMarked, y.other, y.out].map(function (v) {
          return v ? cents.format(v) : "";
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

// A line's papers and where it stands, changed in place.
function medicalEditor(d: MedicalPage, l: MedicalLine) {
  var box = el("div", null, "med-edit");
  var now = (medicalLineEdit(l) || {
    status: l.status,
    service_date: l.serviceDate,
    person: l.person,
    insurance: l.insurance,
    reimbursed_on: l.reimbursedOn,
  }) as Record<string, string>;
  var redraw = function () {
    drawTaxes();
  };
  // its papers, each with a way out
  var papers = medicalStagedPapers(l);
  var list = el("ul", null, "med-paper-list");
  l.papers.forEach(function (p) {
    var gone = papers.removed[p.link];
    var li = el("li", null, gone ? "struck" : "");
    var a = receiptLink(p.link, PAPER_NAMES[p.kind] || "Paper");
    if (typeof a === "string") li.appendChild(document.createTextNode(a));
    else li.appendChild(a);
    li.appendChild(el("span", p.date ? " " + longDate(p.date) : "", "support"));
    li.appendChild(
      gone
        ? button(
            "Undo",
            function () {
              unstage(gone);
              redraw();
            },
            "text",
          )
        : button(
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
  });
  papers.added.forEach(function (x) {
    var li = el("li");
    var a = receiptLink(x.paper.link, PAPER_NAMES[x.paper.kind] || "Paper");
    if (typeof a === "string") li.appendChild(document.createTextNode(a));
    else li.appendChild(a);
    li.appendChild(el("span", " new, not saved", "support"));
    li.appendChild(
      button(
        "Undo",
        function () {
          unstage(x.target);
          redraw();
        },
        "text",
      ),
    );
    list.appendChild(li);
  });
  box.appendChild(el("h4", "Papers"));
  if (list.children.length) box.appendChild(list);
  else box.appendChild(el("p", "None yet. It takes the itemized bill and the plan's explanation of benefits (EOB).", "support"));
  if (l.note) box.appendChild(el("p", "Note: " + l.note, "support"));
  var add = el("div", null, "improvement-form");
  var kind = projectField(
    add,
    "Add a paper",
    choice(["bill", "eob", "receipt", "other"], l.papers.length ? "eob" : "bill", {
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
    choice(["open", "hsa", "fsa", "other"], now.status || "open", MEDICAL_STATUS),
  ) as HTMLSelectElement;
  var on = projectField(form, "Paid back on", textInput(now.reimbursed_on || today(), "", "YYYY-MM-DD")) as HTMLInputElement;
  var service = projectField(form, "Date of service", textInput(now.service_date || "", "", l.date)) as HTMLInputElement;
  var person = textInput(now.person || "", "", "whose care");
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
    choice(["", "none"], now.insurance === "none" ? "none" : "", {
      "": "Yes, so it needs an EOB",
      none: "No, there is no EOB",
    }),
  ) as HTMLSelectElement;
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
        });
        medicalOpen = "";
        redraw();
      },
      "tonal",
    ),
  );
  var change = editTarget({ kind: "medical_line", txn_id: l.txn } as Edit);
  if (staged[change])
    acts2.appendChild(
      button(
        "Undo the change",
        function () {
          unstage(change);
          redraw();
        },
        "text",
      ),
    );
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
  return box;
}
