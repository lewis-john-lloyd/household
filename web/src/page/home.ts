// Home: each property, its taxes, mortgage and improvements.

function drawHome() {
  var d = home!, // drawn once loaded
    body = byId("home-body");
  body.innerHTML = "";
  if (!d.homes.length) {
    body.appendChild(
      el(
        "p",
        "No homes yet. Add one with a properties file in the inbox (its header is the properties table's columns).",
        "support",
      ),
    );
    return;
  }
  subtabs(
    body,
    "Home",
    [
      ["overview", "Overview"],
      ["taxes", "Property tax"],
      ["mortgage", "Mortgage"],
      ["terms", "Loan terms"],
      ["improvements", "Projects"],
      ["tests", "Tests"],
    ],
    homeView,
    function (v) {
      homeView = v;
      drawHome();
    },
  );
  var isOwned = function (h: Home) {
    return h.lines.some(function (l) {
      return l.key === "status" && l.value === "owned";
    });
  };
  var owned = d.homes.filter(isOwned),
    gone = d.homes.filter(function (h) {
      return !isOwned(h);
    });
  owned.forEach(function (h) {
    var line: Record<string, HomeLine> = {};
    h.lines.forEach(function (l) {
      line[l.key] = l;
    });
    drawOneHome(
      body,
      d,
      h,
      line,
      h.lines.filter(function (l) {
        return l.key.indexOf("loan:") === 0;
      }),
    );
  });
  if (!owned.length) empty(body, "No home owned today.");
  if (gone.length && homeView === "overview")
    body.appendChild(
      el(
        "p",
        "Earlier homes (" +
          gone
            .map(function (h) {
              return h.id;
            })
            .join(", ") +
          ") count in net worth history while they were owned.",
        "support",
      ),
    );
}

function drawOneHome(body: HTMLElement, d: HomePage, h: Home, line: Record<string, HomeLine>, loans: HomeLine[]) {
  var head = el("div", null, "w-head");
  head.appendChild(el("h2", h.id));
  if (line.purchase_price && line.purchase_price.asOf)
    head.appendChild(el("span", "bought " + longDate(line.purchase_price.asOf), "support"));
  body.appendChild(head);
  if (homeView === "taxes") {
    drawHomeTaxes(body, d, h);
    return;
  }
  if (homeView === "mortgage") {
    drawMortgage(body, d, loans);
    return;
  }
  if (homeView === "terms") {
    drawLoanTerms(body, d, loans);
    return;
  }
  if (homeView === "improvements") {
    drawImprovements(body, d, h);
    return;
  }
  if (homeView === "tests") {
    drawHomeTests(body, d, h);
    return;
  }
  var owed = loans.reduce(function (s, l) {
    return s + Number(l.value || 0);
  }, 0);
  var val = function (k: string) {
    return line[k] ? Number(line[k].value) : null;
  };
  figures(body, [
    val("equity") !== null ? [val("equity") as number, "equity at the value counted"] : null,
    [owed, "owed"],
    val("value_used") !== null ? [val("value_used") as number, "value counted (" + (line.value_used.note || "") + ")"] : null,
    val("estimate_median") !== null ? [val("estimate_median") as number, "median estimate"] : null,
    val("basis") !== null ? [val("basis") as number, "adjusted basis"] : null,
  ]);
  var grid = el("div", null, "w-grid");
  body.appendChild(grid);
  var vb = panel(grid, "Value and basis");
  var vt = wTable(vb, ["", "Amount"], [1]);
  h.lines.forEach(function (l) {
    if (typeof l.value !== "number") return;
    var label = el("div", l.label);
    var more = [l.note, l.key.indexOf("estimate:") === 0 && l.asOf ? longDate(l.asOf) : ""].filter(Boolean).join(", ");
    if (more) label.appendChild(el("div", more, "support"));
    vt.row([label, money.format(l.value).replace("-", "−")], ["basis", "equity", "sale_net"].indexOf(l.key) >= 0 ? "group" : "");
  });

  // the two settings these figures rest on, changed here (evidence.ts)
  var uses = el("div", null, "plan-settings");
  [
    [
      "home_value_basis",
      "What net worth counts the home at: purchase_price (the default), median, lowest, or one source, such as county_fair_market",
    ],
    ["home_sale_cost_rate", "What selling would cost, as a fraction of the price, for what a sale would net (0.06 unless set)"],
  ].forEach(function (s) {
    var row = el("div", null, "plan-setting");
    row.appendChild(el("span", s[1], "support"));
    row.appendChild(settingControl(s[0], null));
    uses.appendChild(row);
  });
  vb.appendChild(uses);

  var es = panel(
    grid,
    "Estimates",
    "The county's assessment and its estimate of fair market value, newest first. The county " +
      "check adds them each month; any other can be added with a property_values file in the inbox.",
  );
  var mine = d.estimates.filter(function (e) {
    return e.property === h.id && e.source !== "legacy";
  });
  if (!mine.length) es.appendChild(el("p", "None yet.", "support"));
  else {
    var et = wTable(es, ["Source", "Value", "As of"], [1]);
    mine.forEach(function (e) {
      et.row([e.source.replace(/_/g, " "), money.format(e.value), longDate(e.asOf)]);
    });
  }
}

function drawHomeTaxes(body: HTMLElement, d: HomePage, h: Home) {
  var taxes = d.taxes.filter(function (t) {
    return t.property === h.id;
  });
  if (!taxes.length) empty(body, "No tax bills yet: the county check adds each one from AccessDane.");
  if (taxes.length) {
    var tx = el("section", null, "panel w-wide");
    tx.appendChild(el("h3", "Property tax"));
    var next = taxes.filter(function (t) {
      return t.estimated;
    })[0];
    tx.appendChild(
      el(
        "p",
        (next
          ? "The " +
            next.year +
            " bill, due by the end of January, is estimated at " +
            money.format(next.due) +
            ": the " +
            next.year +
            " assessment at the last bill's mill rate, credits and specials. "
          : "") + "The county sets the mill rate when it bills in December; the county check reads each bill.",
        "support",
      ),
    );
    var tt = wTable(tx, ["Tax year", "Assessed", "Mill rate", "Taxes", "Credits", "Specials", "Due"], [1, 2, 3, 4, 5, 6]);
    taxes.forEach(function (t) {
      var year = el("span", t.year);
      if (t.estimated) year.appendChild(el("span", "estimate", "tag"));
      tt.row(
        [
          year,
          money.format(t.assessed),
          (t.millRate * 1000).toFixed(3),
          money.format(t.totalTaxes),
          "\u2212" + money.format(t.credits),
          money.format(t.specials),
          money.format(t.due),
        ],
        t.estimated ? "projected" : "",
      );
    });
    body.appendChild(tx);
  }
}

// A loan's value as its kind says: money, a rate in percent, a date, a month, a term in months, or text.
function loanValue(x: LoanDetail) {
  var n = Number(String(x.value).replace(/,/g, ""));
  if (x.kind === "money" && x.value !== "" && !isNaN(n)) return cents.format(n);
  if (x.kind === "percent" && x.value !== "" && !isNaN(n)) return n + "%";
  if (x.kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(x.value)) return longDate(x.value);
  if (x.kind === "month" && /^\d{4}-\d{2}$/.test(x.value))
    return MONTH_SHORT[Number(x.value.slice(5)) - 1] + " " + x.value.slice(0, 4);
  if (x.kind === "months" && !isNaN(n) && n) return n + " months" + (n % 12 === 0 ? " (" + n / 12 + " years)" : "");
  return x.value;
}

// Loan terms: each loan's facts, from its loans row, its loan_facts and its schedule.
function drawLoanTerms(body: HTMLElement, d: HomePage, loans: HomeLine[]) {
  var ids = loans.map(function (l) {
    return l.key.slice(5);
  });
  var any = false;
  ids.forEach(function (id) {
    var facts = (d.loans || []).filter(function (x) {
      return x.loan === id;
    });
    if (!facts.length) return;
    var box = el("section", null, "panel w-wide");
    box.appendChild(el("h3", "The loan" + (ids.length > 1 ? ": " + id : "")));
    box.appendChild(
      el(
        "p",
        "Its terms from the ledger's loans row and its facts (the closing disclosure's, a servicer's " +
          "letters: add more with a loan_facts file in the inbox), and where the schedule stands.",
        "support",
      ),
    );
    var grid = el("dl", null, "loan-facts");
    facts.forEach(function (x) {
      var pair = el("div");
      pair.appendChild(el("dt", x.label));
      var dd = el("dd", loanValue(x));
      var more = [
        x.note,
        x.asOf && x.kind !== "date" && x.key !== "balance" ? "since " + (x.asOf.length === 7 ? x.asOf : longDate(x.asOf)) : "",
      ]
        .filter(Boolean)
        .join(", ");
      if (x.key === "balance" && x.asOf)
        more = "after the " + MONTH_SHORT[Number(x.asOf.slice(5)) - 1] + " " + x.asOf.slice(0, 4) + " payment";
      if (more) dd.appendChild(el("span", more, "support"));
      pair.appendChild(dd);
      grid.appendChild(pair);
    });
    box.appendChild(grid);
    body.appendChild(box);
    any = true;
  });
  if (!any) empty(body, "No loan on this home.");
}

// Mortgage: where the schedule stands, each month's payment in its parts to payoff, and the years.
function drawMortgage(body: HTMLElement, d: HomePage, loans: HomeLine[]) {
  var ids = loans.map(function (l) {
    return l.key.slice(5);
  });
  var sched = d.schedule.filter(function (p) {
    return ids.indexOf(p.loan) >= 0;
  });
  if (sched.length) {
    var am = el("section", null, "panel w-wide");
    am.appendChild(el("h3", "Amortization"));
    var ahead = sched.filter(function (p) {
      return p.month > d.month;
    });
    var paid = sched.filter(function (p) {
      return p.month <= d.month;
    });
    var thisYear = paid.filter(function (p) {
      return p.month.slice(0, 4) === d.month.slice(0, 4);
    });
    var sum = function (rows: Payment[], k: "interest") {
      return rows.reduce(function (s, p) {
        return s + p[k];
      }, 0);
    };
    am.appendChild(
      el(
        "p",
        (ahead.length
          ? "Paid off " +
            MONTH_SHORT[Number(ahead[ahead.length - 1].month.slice(5)) - 1] +
            " " +
            ahead[ahead.length - 1].month.slice(0, 4) +
            " on the current schedule, with " +
            money.format(sum(ahead, "interest")) +
            " of interest still to pay. "
          : "") +
          "Interest paid so far: " +
          money.format(sum(paid, "interest")) +
          ", " +
          money.format(sum(thisYear, "interest")) +
          " of it this year. Extra principal and recasts change " +
          "the schedule once they are in loan_events.",
        "support",
      ),
    );
    ids.forEach(function (id) {
      if (ids.length > 1) am.appendChild(el("h4", id));
      mortgageChart(am, d, id, drawHome);
      var last = (d.loans || []).filter(function (x) {
        return x.loan === id && x.key === "mortgage_insurance_last";
      })[0];
      if (last && last.value)
        am.appendChild(
          el(
            "p",
            "Mortgage insurance is paid through " +
              loanValue(last) +
              (last.note ? ", by " + last.note : "") +
              "; the payment drops by it after. Asking the servicer to end it at 80% of the original value, " +
              "or sooner after extra principal, is a step of your own.",
            "support",
          ),
        );
    });
    var years = el("details");
    years.appendChild(el("summary", "By year"));
    var yt = wTable(
      years,
      ["Year", "Payments", "Interest", "Principal", "Extra", "Escrow", "Balance at year end"],
      [1, 2, 3, 4, 5, 6],
    );
    d.years
      .filter(function (y) {
        return ids.indexOf(y.loan) >= 0;
      })
      .forEach(function (y) {
        yt.row(
          [
            y.year + (y.projected ? " (ahead)" : ""),
            String(y.payments),
            money.format(y.interest),
            money.format(y.principal),
            y.extra ? money.format(y.extra) : "–",
            money.format(y.escrow),
            money.format(y.endBalance),
          ],
          y.projected ? "projected" : "",
        );
      });
    am.appendChild(years);
    body.appendChild(am);
  }
  if (!sched.length) empty(body, "No loan on this home.");
}

// A home's projects: each project's papers (a quote, a contract, an invoice... kept in Drive, a project_document
// edit; the latest row for a home and link stands, house.documents) and its payments (work paid for, an
// improvement edit; the latest row for a home, date and description stands, house.improvements) on one timeline.
// Only what was paid adds to basis. A transaction page's "Add to a home's project" leaves its line here as a
// draft (improvementDraft), so a payment joins its project with the line as its receipt.
var improvementDraft: { date: string; description: string; cost: string; receipt: string } | null = null;
var IMPROVEMENT_WORK = ["capital", "repair", "energy_credit"];
var DOCUMENT_KINDS = ["quote", "contract", "invoice", "receipt", "permit", "other"];
var DOCUMENT_NAMES: Record<string, string> = {
  quote: "Quote",
  contract: "Contract",
  invoice: "Invoice",
  receipt: "Receipt",
  permit: "Permit",
  other: "Document",
};
var PROJECT_STATUS: Record<string, string> = { planned: "Planned", "under way": "Under way", paid: "Paid" };
var PAPER_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/heic"];
var PAPER_LIMIT = 10 * 1024 * 1024; // as the server's

function improvementTarget(property: string, date: string, description: string) {
  return editTarget({ kind: "improvement", property_id: property, date: date, description: description });
}
function documentTarget(property: string, link: string) {
  return editTarget({ kind: "project_document", property_id: property, link: link } as Edit);
}
function projectKey(name: string) {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

// a receipt as something to open: a transaction's page, or the link it was kept as
function receiptLink(receipt: string, words?: string): Node | string {
  if (!receipt) return "";
  if (/^https:\/\//.test(receipt)) {
    var a = el("a", words || "Receipt") as HTMLAnchorElement;
    a.href = receipt;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }
  return button(
    "Payment",
    function () {
      openTransaction(receipt);
    },
    "text",
  );
}

// a form's field: its label over its input; a project's name offers the home's projects as you type
function projectField(form: HTMLElement, label: string, input: HTMLElement) {
  var l = el("label", null, "improvement-field");
  l.appendChild(el("span", label, "support"));
  l.appendChild(input);
  form.appendChild(l);
  return input;
}
function projectInput(form: HTMLElement, h: Home, names: string[], value: string) {
  var input = textInput(value, "", "a new name starts a project");
  var list = document.createElement("datalist");
  list.id = "projects-of-" + h.id + "-" + Math.random().toString(36).slice(2, 8);
  names.forEach(function (n) {
    var o = document.createElement("option");
    o.value = n;
    list.appendChild(o);
  });
  input.setAttribute("list", list.id);
  projectField(form, "Project", input);
  form.appendChild(list);
  return input;
}

// A payment: start, the form's values; editing, the work it corrects, when it corrects one (a draft from a line
// is new work).
function improvementForm(h: Home, names: string[], start: Record<string, string>, editing: boolean, done: () => void) {
  var form = el("div", null, "improvement-form");
  var project = projectInput(form, h, names, start.project || "");
  var date = projectField(form, "Date paid", textInput(start.date || today(), "", "YYYY-MM-DD")) as HTMLInputElement;
  var what = projectField(
    form,
    "What was paid for",
    textInput(start.description || "", "", "deposit, final payment"),
  ) as HTMLInputElement;
  var work = projectField(form, "Kind", choice(IMPROVEMENT_WORK, start.kind || "capital", KIND_NAMES)) as HTMLSelectElement;
  var cost = projectField(form, "Paid", textInput(start.cost || "", "", "0.00")) as HTMLInputElement;
  var credit = projectField(form, "Credit", textInput(start.credit || "", "", "0.00")) as HTMLInputElement;
  var receipt = projectField(
    form,
    "Receipt",
    textInput(start.receipt || "", "", "a link, or the paying line's transaction id"),
  ) as HTMLInputElement;
  var said = el("p", null, "support");
  var creditShown = function () {
    (credit.parentNode as HTMLElement).hidden = work.value !== "energy_credit";
  };
  work.onchange = creditShown;
  creditShown();
  form.appendChild(said);
  var act = el("div", null, "form-actions");
  act.appendChild(
    button(
      editing ? "Keep" : "Add payment",
      function () {
        var wrong = [] as string[];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value.trim())) wrong.push("a date as YYYY-MM-DD");
        if (!what.value.trim()) wrong.push("what was paid for");
        if (isNaN(parseFloat(cost.value.replace(/[$,]/g, "")))) wrong.push("what was paid");
        if (project.value.trim().length > 80) wrong.push("a project name of 80 characters or fewer");
        var r = receipt.value.trim();
        if (r && /^http/.test(r) && !/^https:\/\//.test(r)) wrong.push("an https link");
        if (wrong.length) {
          said.textContent = "Needs " + wrong.join(", ") + ".";
          return;
        }
        if (editing && (start.date !== date.value.trim() || start.description.toLowerCase() !== what.value.trim().toLowerCase()))
          // a new date or name is another piece of work: the old one goes
          stage(
            { kind: "improvement", property_id: h.id, date: start.date, description: start.description, work: "removed" },
            "home " + h.id + ": " + start.description + " replaced",
          );
        var edit: Edit = {
          kind: "improvement",
          property_id: h.id,
          date: date.value.trim(),
          description: what.value.trim(),
          work: work.value,
          cost: cost.value.replace(/[$,]/g, "").trim(),
        };
        if (work.value === "energy_credit" && credit.value.trim()) edit.credit = credit.value.replace(/[$,]/g, "").trim();
        if (r) edit.receipt = r;
        if (project.value.trim()) edit.project = project.value.trim().replace(/\s+/g, " ");
        stage(
          edit,
          "home " +
            h.id +
            ": " +
            (edit.project ? edit.project + ", " : "") +
            edit.description +
            ", " +
            (KIND_NAMES[work.value] || work.value).toLowerCase() +
            " " +
            edit.cost,
        );
        done();
      },
      "tonal",
    ),
  );
  act.appendChild(button("Cancel", done, "text"));
  form.appendChild(act);
  return form;
}

// A paper: a file chosen here (kept in Drive by the server, uploadDocument) or a link to one already there.
// Editing one keeps its link, which is what the paper is.
function documentForm(h: Home, names: string[], start: Record<string, string>, editing: boolean, done: () => void) {
  var form = el("div", null, "improvement-form");
  var project = projectInput(form, h, names, start.project || "");
  var kind = projectField(form, "Kind", choice(DOCUMENT_KINDS, start.kind || "quote", DOCUMENT_NAMES)) as HTMLSelectElement;
  var date = projectField(form, "Its date", textInput(start.date || today(), "", "YYYY-MM-DD")) as HTMLInputElement;
  var vendor = projectField(form, "From", textInput(start.vendor || "", "", "who wrote it")) as HTMLInputElement;
  var amount = projectField(form, "Amount", textInput(start.amount || "", "", "its total, if it has one")) as HTMLInputElement;
  var file = document.createElement("input");
  file.type = "file";
  file.accept = PAPER_TYPES.join(",");
  var link = textInput(start.link || "", "", "https://");
  if (!editing) {
    projectField(form, "File (PDF or image)", file);
    projectField(form, "or its link", link);
  }
  var said = el("p", null, "support");
  form.appendChild(said);
  var act = el("div", null, "form-actions");
  var keep = button(
    editing ? "Keep" : "Add document",
    function () {
      var wrong = [] as string[];
      var name = project.value.trim().replace(/\s+/g, " ");
      if (!name || name.length > 80) wrong.push("a project name (80 characters or fewer)");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value.trim())) wrong.push("a date as YYYY-MM-DD");
      var sum = amount.value.replace(/[$,]/g, "").trim();
      if (sum && isNaN(Number(sum))) wrong.push("an amount that is a number");
      var chosen = file.files && file.files[0];
      var at = link.value.trim();
      if (!editing && !chosen && !/^https:\/\/\S+$/.test(at))
        wrong.push("a file (a PDF or an image, up to 10 MB), or an https link");
      if (chosen && PAPER_TYPES.indexOf(chosen.type) < 0) wrong.push("a PDF or an image (PNG, JPEG, WebP, HEIC)");
      if (chosen && chosen.size > PAPER_LIMIT) wrong.push("a file of 10 MB or less (or its link)");
      if (wrong.length) {
        said.textContent = "Needs " + wrong.join(", ") + ".";
        return;
      }
      var keepIt = function (where: string) {
        var edit: Edit = {
          kind: "project_document",
          property_id: h.id,
          project: name,
          date: date.value.trim(),
          document: kind.value,
          link: where,
        };
        if (vendor.value.trim()) edit.vendor = vendor.value.trim();
        if (sum) edit.amount = sum;
        stage(
          edit,
          "home " +
            h.id +
            ": " +
            name +
            ", " +
            (DOCUMENT_NAMES[kind.value] || kind.value).toLowerCase() +
            (sum ? " " + sum : "") +
            (edit.vendor ? " from " + edit.vendor : ""),
        );
        done();
      };
      if (editing || !chosen) {
        keepIt(editing ? start.link : at);
        return;
      }
      // the file goes to Drive now; its edit waits in the bar with the rest
      keep.disabled = true;
      said.textContent = "Uploading " + chosen.name + "…";
      var failed = function (error: Error | string) {
        keep.disabled = false;
        said.textContent = "Not uploaded: " + ((error && (error as Error).message) || error);
      };
      var reader = new FileReader();
      reader.onerror = function () {
        failed("the file could not be read");
      };
      reader.onload = function () {
        var data = String(reader.result || "");
        ask(
          "uploadDocument",
          [chosen!.name, chosen!.type, data.slice(data.indexOf(",") + 1)],
          function (kept) {
            keepIt(kept.link);
          },
          failed,
        );
      };
      reader.readAsDataURL(chosen);
    },
    "tonal",
  );
  act.appendChild(keep);
  act.appendChild(button("Cancel", done, "text"));
  form.appendChild(act);
  return form;
}

// One line of a project's timeline as the page holds it: from the books, or new and not saved.
type TimelineItem = {
  project: string;
  date: string;
  event: string; // document or payment
  kind: string;
  description: string;
  amount: number | null;
  credit: number;
  basisAdded: number;
  link: string;
  target: string; // its edit's target
  fresh: boolean;
};

function drawImprovements(body: HTMLElement, d: HomePage, h: Home) {
  var im = el("section", null, "panel w-wide");
  im.id = "improvements-" + h.id;
  im.appendChild(el("h3", "Projects"));
  im.appendChild(
    el(
      "p",
      "Each project's documents and payments, by date. Only what was paid adds to basis: capital work its cost, " +
        "energy-credit work its cost less the credit, repairs nothing. A quote or an invoice adds nothing by itself.",
      "support",
    ),
  );
  var redraw = function () {
    drawHome();
    var at = document.getElementById("improvements-" + h.id);
    if (at) at.scrollIntoView({ block: "nearest" });
  };
  // the timeline: what the books hold, then what is staged here and not in them yet
  var items: TimelineItem[] = (d.projectEvents || [])
    .filter(function (e) {
      return e.property === h.id;
    })
    .map(function (e) {
      return {
        project: e.project,
        date: e.date,
        event: e.event,
        kind: e.kind,
        description: e.description,
        amount: e.amount,
        credit: e.credit,
        basisAdded: e.basisAdded,
        link: e.link,
        target: e.event === "payment" ? improvementTarget(h.id, e.date, e.description) : documentTarget(h.id, e.link),
        fresh: false,
      };
    });
  var known: Record<string, boolean> = {};
  items.forEach(function (x) {
    known[x.target] = true;
  });
  Object.keys(staged).forEach(function (t) {
    var e = staged[t].edit as Record<string, string>;
    if (e.property_id !== h.id || known[t]) return;
    if (e.kind === "improvement" && e.work !== "removed") {
      var cost = Number(e.cost) || 0,
        credit = Number(e.credit) || 0;
      items.push({
        project: e.project || e.description,
        date: e.date,
        event: "payment",
        kind: e.work,
        description: e.description,
        amount: cost,
        credit: credit,
        basisAdded: e.work === "capital" ? cost : e.work === "energy_credit" ? cost - credit : 0,
        link: e.receipt || "",
        target: t,
        fresh: true,
      });
    } else if (e.kind === "project_document" && e.document !== "removed") {
      items.push({
        project: e.project,
        date: e.date,
        event: "document",
        kind: e.document,
        description: e.vendor || "",
        amount: e.amount ? Number(e.amount) : null,
        credit: 0,
        basisAdded: 0,
        link: e.link,
        target: t,
        fresh: true,
      });
    }
  });
  // projects by name, whatever its capitals: the books' first, a new one after
  var order: string[] = [];
  var named: Record<string, string> = {};
  var of: Record<string, TimelineItem[]> = {};
  items.forEach(function (x) {
    var k = projectKey(x.project);
    if (!of[k]) {
      of[k] = [];
      named[k] = x.project;
      order.push(k);
    }
    of[k].push(x);
  });
  var names = order.map(function (k) {
    return named[k];
  });
  var formAt = el("div");
  var bar = el("div", null, "form-actions project-actions");
  var showForm = function (form: HTMLElement) {
    formAt.textContent = "";
    formAt.appendChild(form);
    bar.hidden = true; // one form at a time; done redraws the page
    formAt.scrollIntoView({ block: "nearest" });
    var first = form.querySelector("input, select") as HTMLElement | null;
    if (first) first.focus();
  };
  var payment = function (start: Record<string, string>, editing: boolean) {
    showForm(improvementForm(h, names, start, editing, redraw));
  };
  var paper = function (start: Record<string, string>, editing: boolean) {
    showForm(documentForm(h, names, start, editing, redraw));
  };
  bar.appendChild(
    button(
      "Add a document",
      function () {
        paper({}, false);
      },
      "tonal",
    ),
  );
  bar.appendChild(
    button(
      "Add a payment",
      function () {
        payment({}, false);
      },
      "tonal",
    ),
  );
  im.appendChild(bar);
  im.appendChild(formAt);
  if (improvementDraft) {
    var draft = improvementDraft;
    improvementDraft = null;
    payment(draft, false);
  }
  if (!order.length) {
    im.appendChild(el("p", "No projects yet. Add a quote when you have one, or a payment once work is paid for.", "support"));
    body.appendChild(im);
    return;
  }
  var summaries: Record<string, HomeProject> = {};
  (d.projects || []).forEach(function (p) {
    if (p.property === h.id) summaries[projectKey(p.project)] = p;
  });
  // the newest activity first; a project not in the books yet leads
  order.sort(function (a, b) {
    var last = function (k: string) {
      return (
        (summaries[k] ? "0" : "1") +
        of[k].reduce(function (m, x) {
          return x.date > m ? x.date : m;
        }, "")
      );
    };
    return last(a) < last(b) ? 1 : -1;
  });
  var total = { paid: 0, added: 0 };
  order.forEach(function (k) {
    var p = summaries[k];
    var card = el("section", null, "project");
    card.dataset.project = named[k];
    var head = el("div", null, "project-head");
    head.appendChild(el("h4", named[k]));
    var pending = of[k].some(function (x) {
      return x.fresh || !!staged[x.target];
    });
    head.appendChild(el("span", p ? PROJECT_STATUS[p.status] || p.status : "New", "tag"));
    if (pending) head.appendChild(el("span", "changes not saved", "tag warn"));
    var acts = el("span", null, "row-acts");
    acts.appendChild(
      button(
        "Add a document",
        function () {
          paper({ project: named[k] }, false);
        },
        "text",
      ),
    );
    acts.appendChild(
      button(
        "Add a payment",
        function () {
          payment({ project: named[k] }, false);
        },
        "text",
      ),
    );
    head.appendChild(acts);
    card.appendChild(head);
    if (p) {
      total.paid += p.paid;
      total.added += p.basisAdded;
      var sums = el("dl", null, "project-sums");
      var sum = function (label: string, value: string) {
        var box = el("div");
        box.appendChild(el("dt", label));
        box.appendChild(el("dd", value));
        sums.appendChild(box);
      };
      if (p.quotedLow !== null)
        sum(
          "Quoted",
          p.quotedHigh !== null && p.quotedHigh !== p.quotedLow
            ? money.format(p.quotedLow) + " to " + money.format(p.quotedHigh)
            : money.format(p.quotedLow),
        );
      if (p.agreed !== null) sum("Agreed", money.format(p.agreed));
      if (p.invoiced !== null) sum("Invoiced", money.format(p.invoiced));
      sum("Paid", money.format(p.paid));
      sum("Adds to basis", money.format(p.basisAdded));
      card.appendChild(sums);
      if (pending) card.appendChild(el("p", "The sums are the books': they follow the changes here at the next run.", "support"));
    }
    var line = el("ol", null, "timeline");
    of[k]
      .slice()
      .sort(function (a, b) {
        return a.date < b.date ? -1 : a.date > b.date ? 1 : a.event === b.event ? 0 : a.event === "document" ? -1 : 1;
      })
      .forEach(function (x) {
        var change = !x.fresh && staged[x.target] ? (staged[x.target].edit as Record<string, string>) : null;
        var gone = !!change && (change.work === "removed" || change.document === "removed");
        var li = el("li", null, "tl-item " + (x.event === "payment" ? "pay" : "doc") + (gone ? " struck" : ""));
        li.appendChild(el("time", longDate(x.date), "tl-date"));
        li.appendChild(
          el(
            "span",
            x.event === "payment" ? "Paid" : DOCUMENT_NAMES[x.kind] || x.kind,
            "tag" + (x.event === "payment" ? " paid" : ""),
          ),
        );
        var what = el("span", null, "tl-what");
        what.appendChild(
          document.createTextNode(
            x.event === "payment"
              ? x.description + (x.kind !== "capital" ? " (" + (KIND_NAMES[x.kind] || x.kind).toLowerCase() + ")" : "")
              : x.description
                ? "from " + x.description
                : "",
          ),
        );
        if (x.event === "payment" && x.basisAdded !== (x.amount || 0))
          what.appendChild(
            el(
              "span",
              x.kind === "repair" ? " adds nothing to basis" : " adds " + money.format(x.basisAdded) + " to basis",
              "support",
            ),
          );
        li.appendChild(what);
        li.appendChild(el("span", x.amount === null ? "" : money.format(x.amount), "tl-amount"));
        var open = el("span", null, "tl-link");
        var linked = receiptLink(x.link, x.event === "document" ? "Open" : "Receipt");
        if (typeof linked === "string") open.textContent = linked;
        else open.appendChild(linked);
        li.appendChild(open);
        var row = el("span", null, "row-acts");
        if (x.fresh || change) {
          row.appendChild(el("span", x.fresh ? "new, not saved" : gone ? "removed, not saved" : "changed, not saved", "support"));
          row.appendChild(
            button(
              "Undo",
              function () {
                unstage(x.target);
                redraw();
              },
              "text",
            ),
          );
        } else {
          row.appendChild(
            button(
              "Change",
              function () {
                if (x.event === "payment")
                  payment(
                    {
                      project: x.project === x.description ? "" : x.project,
                      date: x.date,
                      description: x.description,
                      kind: x.kind,
                      cost: String(x.amount || 0),
                      credit: x.credit ? String(x.credit) : "",
                      receipt: x.link,
                    },
                    true,
                  );
                else
                  paper(
                    {
                      project: x.project,
                      date: x.date,
                      kind: x.kind,
                      vendor: x.description,
                      amount: x.amount === null ? "" : String(x.amount),
                      link: x.link,
                    },
                    true,
                  );
              },
              "text",
            ),
          );
          row.appendChild(
            button(
              "Remove",
              function () {
                if (x.event === "payment")
                  stage(
                    { kind: "improvement", property_id: h.id, date: x.date, description: x.description, work: "removed" },
                    "home " + h.id + ": " + x.description + " removed",
                  );
                else
                  stage(
                    {
                      kind: "project_document",
                      property_id: h.id,
                      project: x.project,
                      date: x.date,
                      document: "removed",
                      link: x.link,
                    },
                    "home " + h.id + ": " + x.project + ", " + (DOCUMENT_NAMES[x.kind] || x.kind).toLowerCase() + " removed",
                  );
                redraw();
              },
              "text danger",
            ),
          );
        }
        li.appendChild(row);
        line.appendChild(li);
      });
    card.appendChild(line);
    im.appendChild(card);
  });
  im.appendChild(
    el(
      "p",
      "All projects, as recorded: " + money.format(total.paid) + " paid, " + money.format(total.added) + " added to basis.",
      "project-total",
    ),
  );
  body.appendChild(im);
}
