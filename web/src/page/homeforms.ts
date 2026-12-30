// Home's forms for the records the ledger holds about a home: a tax bill and the day it was paid, what the home
// was worth on a day, a loan's terms, what happened to the loan (extra principal, a recast, a new rate), and
// what its payment splits into as the escrow changes. Each stages an edit like any other; the page shows the
// edits in hand under the form, each taken back from there until it is saved.

var LOAN_EVENT_WORDS: Record<string, string> = { prepayment: "Extra principal", recast: "A recast", rate_change: "A new rate" };
var VALUE_SOURCE_WORDS: Record<string, string> = { hand: "My own figure", appraisal: "An appraisal" };

// The edits in hand of one kind that pick lets through, each said in words with Undo while it is only staged.
function inHandList(parent: HTMLElement, kind: string, pick: (e: Record<string, string>) => boolean) {
  var mine = editsInHand().filter(function (h) {
    return h.edit.kind === kind && pick(h.edit);
  });
  if (!mine.length) return;
  var list = el("ul", null, "in-hand");
  mine.forEach(function (h) {
    var t = editTarget(h.edit as Edit);
    var li = el("li", stagedText(t) || savedText(t));
    li.appendChild(el("span", h.saved ? "applies at the next run" : "waiting to be saved", "tag warn"));
    if (!h.saved)
      li.appendChild(
        button(
          "Undo",
          function () {
            unstage(t);
            drawHome();
          },
          "text",
        ),
      );
    list.appendChild(li);
  });
  parent.appendChild(list);
}

// A form's amount as an edit carries it: digits and a point, no $ or commas; "" for a blank box.
function typedAmount(input: HTMLInputElement): string {
  return input.value.replace(/[$,\s]/g, "");
}

function amountInput(value: string | number | null | undefined, placeholder?: string) {
  var i = textInput(value == null || value === "" ? "" : String(value), "", placeholder);
  i.inputMode = "decimal";
  return i;
}

// Property tax: the day each bill was paid, and a bill added or corrected by hand.
function homeTaxForms(body: HTMLElement, d: HomePage, h: Home) {
  var box = el("section", null, "panel w-wide");
  box.appendChild(el("h3", "Change a bill"));
  body.appendChild(box);
  withEditor(function () {
    var billed = d.taxes.filter(function (t) {
      return t.property === h.id && !t.estimated;
    });
    if (billed.length) {
      box.appendChild(
        el(
          "p",
          "A bill counts on the return of the year it was paid. With no day here it counts in its own year, as when " +
            "the loan's escrow pays it in December; a bill paid in January counts the year after.",
          "support",
        ),
      );
      var days = el("div", null, "job-fields");
      billed.forEach(function (t) {
        // the day a bill was paid is the bill's own fact: kept with it, for this home and year, and changed
        // like any other field of a record
        var paid: Row = { property_id: h.id, tax_year: String(t.year) };
        days.appendChild(fieldControl("tax_paid", paid, "paid", "the day the " + t.year + " bill was paid", null, drawHome));
      });
      box.appendChild(days);
    }
    var billWaits = editsInHand().some(function (x) {
      return x.edit.kind === "tax_bill" && x.edit.property_id === h.id;
    });
    if (!askedFor["home-bill-form"] && !billWaits) {
      box.appendChild(askButton("home-bill-form", "Add or correct a bill", drawHome));
      return;
    }
    var billHead = el("div", null, "item-panel-head");
    billHead.id = "home-bill-form";
    billHead.appendChild(el("h4", "Add a bill, or correct one"));
    if (!billWaits) billHead.appendChild(askClose("home-bill-form", drawHome));
    box.appendChild(billHead);
    box.appendChild(
      el(
        "p",
        "The county check reads each bill when it is issued. A bill entered here stands over the one it read for that year.",
        "support",
      ),
    );
    var form = el("form", null, "edit");
    var year = field(form, "Tax year", textInput("", "", "2001"));
    year.inputMode = "numeric";
    var due = field(form, "Amount due", amountInput(""));
    var total = field(form, "Total taxes", amountInput(""));
    var credits = field(form, "Credits", amountInput(""));
    var specials = field(form, "Special charges", amountInput(""));
    var assessed = field(form, "Assessed value", amountInput(""));
    var mill = field(form, "Mill rate, per 1,000", amountInput(""));
    // choosing a year the page has fills the form with that bill, to correct
    year.addEventListener("change", function () {
      var have = billed.filter(function (t) {
        return t.year === year.value.trim();
      })[0];
      if (!have) return;
      due.value = String(have.due);
      total.value = String(have.totalTaxes);
      credits.value = String(have.credits);
      specials.value = String(have.specials);
      assessed.value = String(have.assessed);
      mill.value = (have.millRate * 1000).toFixed(3);
    });
    var error = el("div", "", "error");
    var actions = el("div", null, "actions");
    var keepBill = el("button", "Keep", "filled");
    keepBill.type = "submit";
    actions.appendChild(keepBill);
    form.onsubmit = function (ev) {
      ev.preventDefault();
      var edit: Edit = { kind: "tax_bill", property_id: h.id, tax_year: year.value.trim(), amount_due: typedAmount(due) };
      var more: Record<string, string> = {
        total_taxes: typedAmount(total),
        credits: typedAmount(credits),
        specials: typedAmount(specials),
        assessed: typedAmount(assessed),
        mill_rate: typedAmount(mill) ? String(Number((Number(typedAmount(mill)) / 1000).toFixed(9))) : "",
      };
      Object.keys(more).forEach(function (f) {
        if (more[f] && more[f] !== "NaN") edit[f] = more[f];
      });
      var wrong = editProblems(edit);
      if (wrong.length || typedAmount(mill) === "NaN" || isNaN(Number(typedAmount(mill) || 0))) {
        error.textContent = wrong.length ? sentence(wrong[0]) : "The mill rate is not a number.";
        return;
      }
      stage(edit, "the " + edit.tax_year + " property tax bill: " + cents.format(Number(edit.amount_due)) + " due");
      drawHome();
    };
    form.appendChild(actions);
    form.appendChild(error);
    box.appendChild(form);
    inHandList(box, "tax_bill", function (e) {
      return e.property_id === h.id;
    });
  }, "home-body");
}

// What the home was worth on a day, added by hand: an appraisal, or a figure of your own.
function homeValueForm(body: HTMLElement, h: Home) {
  var waiting = editsInHand().some(function (x) {
    return x.edit.kind === "home_value" && x.edit.property_id === h.id;
  });
  if (!askedFor["home-value-form"] && !waiting) return; // asked for from the estimates (askButton)
  var box = el("section", null, "panel");
  box.id = "home-value-form";
  var head = el("div", null, "item-panel-head");
  head.appendChild(el("h3", "Add a reading"));
  if (!waiting) head.appendChild(askClose("home-value-form", drawHome));
  box.appendChild(head);
  box.appendChild(
    el(
      "p",
      "What the home was worth on a day, from an appraisal or by your own figure. It joins the estimates above at the next run.",
      "support",
    ),
  );
  var form = el("form", null, "edit");
  var day = field(form, "On", dateInput(today()));
  var value = field(form, "Value", amountInput(""));
  var source = field(form, "From", choice(VALUE_SOURCES.slice().reverse(), "hand", VALUE_SOURCE_WORDS));
  var note = field(form, "Note", textInput("", "wide"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var edit: Edit = { kind: "home_value", property_id: h.id, as_of: day.value, value: typedAmount(value), source: source.value };
    if (note.value.trim()) edit.note = note.value.trim();
    var wrong = editProblems(edit);
    if (wrong.length || day.value > today()) {
      error.textContent = wrong.length ? sentence(wrong[0]) : "Give a day that is not still to come.";
      return;
    }
    stage(
      edit,
      h.id +
        " worth " +
        money.format(Number(edit.value)) +
        " on " +
        day.value +
        " (" +
        VALUE_SOURCE_WORDS[source.value].toLowerCase() +
        ")",
    );
    drawHome();
  };
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
  inHandList(box, "home_value", function (e) {
    return e.property_id === h.id;
  });
  body.appendChild(box);
}

// A loan's own row as the page read it from the ledger, which a save holds against the ledger as it stands.
function loanWas(id: string): Record<string, string> | null {
  var r = ((editor && editor.loans) || []).filter(function (x) {
    return x.loan_id === id;
  })[0];
  if (!r) return null;
  var was: Record<string, string> = {};
  WAS_FIELDS.loan.forEach(function (f) {
    was[f] = f === "originated" ? (r[f] || "").slice(0, 10) : r[f] || "";
  });
  return was;
}

// The loan's terms as they stand with the edits in hand.
function loanNow(id: string): Record<string, string> {
  var now: Record<string, string> = Object.assign({ loan_id: id }, loanWas(id) || {});
  editsInHand().forEach(function (h) {
    if (h.edit.kind === "loan" && h.edit.loan_id === id)
      WAS_FIELDS.loan.forEach(function (f) {
        now[f] = h.edit[f] || "";
      });
  });
  return now;
}

// The loan: its terms, what happened to it, and what its payment splits into.
function loanForms(body: HTMLElement, id: string) {
  var box = el("section", null, "panel w-wide loan-forms");
  box.appendChild(el("h3", "Change the loan"));
  body.appendChild(box);
  withEditor(function () {
    loanTermsForm(box, id);
    loanEventsForm(box, id);
    loanSplitForm(box, id);
  }, "home-body");
}

function loanTermsForm(box: HTMLElement, id: string) {
  var now = loanNow(id);
  box.appendChild(el("h4", "Its terms"));
  box.appendChild(
    el("p", "The schedule, the interest that counts on the return and the payoff date are all worked out from these.", "support"),
  );
  var termsWait = editsInHand().some(function (x) {
    return x.edit.kind === "loan" && x.edit.loan_id === id;
  });
  if (!askedFor["loan-terms-form"] && !termsWait) {
    box.appendChild(askButton("loan-terms-form", "Change the terms", drawHome));
    return;
  }
  var form = el("form", null, "edit");
  form.id = "loan-terms-form";
  var lender = field(form, "Lender", textInput(now.lender, "wide"));
  var closed = field(form, "Closed on", dateInput(now.originated));
  var amount = field(form, "Loan amount", amountInput(now.principal));
  var rate = field(form, "Interest rate, percent a year", amountInput(now.rate));
  var term = field(form, "Term, in months", amountInput(now.term_months));
  var escrow = field(form, "Escrow a month", amountInput(now.escrow));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  if (!termsWait) actions.appendChild(askClose("loan-terms-form", drawHome, "Cancel"));
  var target = editTarget({ kind: "loan", loan_id: id });
  if (staged[target])
    actions.appendChild(
      button(
        "Undo",
        function () {
          unstage(target);
          drawHome();
        },
        "text",
      ),
    );
  var note = changeNote(target);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var edit: Edit = {
      kind: "loan",
      loan_id: id,
      originated: closed.value,
      principal: typedAmount(amount),
      rate: typedAmount(rate),
      term_months: typedAmount(term),
      was: loanWas(id),
    };
    if (lender.value.trim()) edit.lender = lender.value.trim();
    if (typedAmount(escrow)) edit.escrow = typedAmount(escrow);
    var wrong = editProblems(edit);
    if (wrong.length) {
      error.textContent = sentence(wrong[0]);
      return;
    }
    var same = WAS_FIELDS.loan.every(function (f) {
      return String(edit[f] || "") === (now[f] || "");
    });
    if (same) {
      error.textContent = "Nothing changed.";
      return;
    }
    stage(
      edit,
      "loan " + id + ": " + cents.format(Number(edit.principal)) + " at " + edit.rate + "% for " + edit.term_months + " months",
    );
    drawHome();
  };
  form.appendChild(actions);
  if (note) form.appendChild(el("div", note, "tag warn"));
  form.appendChild(error);
  box.appendChild(form);
}

// What has happened to the loan besides its payments, as it stands with the edits in hand.
function loanEventsNow(id: string): { date: string; event: string; amount: string; unrun: Unrun }[] {
  var rows = ((editor && editor.loanEvents) || [])
    .filter(function (e) {
      return e.loan_id === id;
    })
    .map(function (e) {
      return { date: (e.date || "").slice(0, 10), event: e.kind, amount: e.amount, unrun: "" as Unrun };
    });
  editsInHand().forEach(function (h) {
    var e = h.edit;
    if (e.kind !== "loan_event" || e.loan_id !== id) return;
    rows = rows.filter(function (r) {
      return !(r.date === e.date && r.event === e.event);
    });
    if (e.amount) rows.push({ date: e.date, event: e.event, amount: e.amount, unrun: h.saved ? "saved" : "staged" });
  });
  return rows.sort(function (a, b) {
    return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  });
}

function loanEventWords(event: string, amount: string) {
  return LOAN_EVENT_WORDS[event] + (event === "rate_change" ? " of " + amount + "%" : " of " + cents.format(Number(amount)));
}

function loanEventsForm(box: HTMLElement, id: string) {
  box.appendChild(el("h4", "What has happened to it"));
  box.appendChild(
    el(
      "p",
      "Extra principal paid on a day, a recast (a sum paid down, and the payment worked out again), or a new rate. " +
        "The schedule follows from the month each falls in.",
      "support",
    ),
  );
  var events = loanEventsNow(id);
  if (events.length) {
    var list = el("ul", null, "in-hand");
    events.forEach(function (e) {
      var li = el("li", longDate(e.date) + ": " + loanEventWords(e.event, e.amount));
      if (e.unrun)
        li.appendChild(el("span", e.unrun === "saved" ? "applies at the next run" : "waiting to be saved", "tag warn"));
      var t = editTarget({ kind: "loan_event", loan_id: id, date: e.date, event: e.event });
      li.appendChild(
        button(
          staged[t] ? "Undo" : "Remove",
          function () {
            if (staged[t]) unstage(t);
            else
              stage(
                { kind: "loan_event", loan_id: id, date: e.date, event: e.event, amount: "" },
                "loan " + id + ": " + LOAN_EVENT_WORDS[e.event].toLowerCase() + " of " + e.date + " removed",
              );
            drawHome();
          },
          "text",
        ),
      );
      list.appendChild(li);
    });
    box.appendChild(list);
  }
  if (!askedFor["loan-event-form"]) {
    box.appendChild(askButton("loan-event-form", "Add what happened", drawHome));
    return;
  }
  var form = el("form", null, "edit");
  form.id = "loan-event-form";
  var day = field(form, "On", dateInput(today()));
  var what = field(form, "What", choice(LOAN_EVENTS, "prepayment", LOAN_EVENT_WORDS));
  var amount = field(form, "Amount, or the new rate in percent", amountInput(""));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  actions.appendChild(askClose("loan-event-form", drawHome, "Cancel"));
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var edit: Edit = { kind: "loan_event", loan_id: id, date: day.value, event: what.value, amount: typedAmount(amount) };
    var wrong = editProblems(edit);
    if (wrong.length || !edit.amount) {
      error.textContent = wrong.length ? sentence(wrong[0]) : "Give the amount.";
      return;
    }
    stage(edit, "loan " + id + ": " + loanEventWords(what.value, String(edit.amount)).toLowerCase() + " on " + day.value);
    askedFor["loan-event-form"] = false; // it is in the list above now, with its Undo
    drawHome();
  };
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
}

// A loan's parts as they stand with the edits in hand, as the text splitSteps reads: the opening step, then each
// later one after "; from YYYY-MM:". The ledger keeps each step as its own rows (loan_parts), and an edit
// changes one step (kind loan_split); inHand false leaves out what is only staged, for what a change is held to.
function loanSplitText(id: string, inHand: boolean): string {
  var by: Record<string, string> = {};
  var of = (editor && editor.records && editor.records.loan_split) || {};
  Object.keys(of).forEach(function (k) {
    if (of[k].loan_id === id) by[of[k].from_month || ""] = of[k].parts || "";
  });
  var apply = function (held: Record<string, StagedEdit>) {
    Object.keys(held).forEach(function (t) {
      var e = held[t].edit as Row;
      if (e.kind === "loan_split" && e.loan_id === id) by[e.from_month || ""] = e.parts || "";
    });
  };
  apply(savedEdits);
  if (inHand) apply(staged);
  if (!by[""]) return "";
  return Object.keys(by)
    .filter(function (m) {
      return by[m];
    })
    .sort()
    .map(function (m) {
      return m ? "from " + m + ": " + by[m] : by[m];
    })
    .join("; ");
}

// One step's parts as its edit carries them: the opening names interest and principal, a later one the escrow alone.
function splitStepText(s: SplitStep, opening: boolean): string {
  var words = s.parts.map(function (p) {
    return p.line_item + "=" + p.amount;
  });
  return (opening ? [s.interest + "=interest", s.principal + "=principal"] : []).concat(words).join(", ");
}

// Stage what changed of a loan's parts, a step an edit: a step that reads as it stands again takes its edit back.
function stageSplit(id: string, next: SplitStep[], text: string) {
  var standing: Record<string, string> = {};
  splitSteps(loanSplitText(id, false)).forEach(function (s, i) {
    standing[s.from] = splitStepText(s, i === 0);
  });
  var wanted: Record<string, string> = {};
  next.forEach(function (s, i) {
    wanted[s.from] = splitStepText(s, i === 0);
  });
  var months: Record<string, boolean> = {};
  Object.keys(standing)
    .concat(Object.keys(wanted))
    .forEach(function (m) {
      months[m] = true;
    });
  Object.keys(staged).forEach(function (t) {
    var e = staged[t].edit as Row;
    if (e.kind === "loan_split" && e.loan_id === id) months[e.from_month || ""] = true;
  });
  Object.keys(months).forEach(function (m) {
    var edit: Edit = { kind: "loan_split", loan_id: id, from_month: m, parts: wanted[m] || "" };
    if ((wanted[m] || "") === (standing[m] || "")) unstage(editTarget(edit));
    else stage(edit, text + (m ? ", from " + monthName(m) : "") + (wanted[m] ? "" : ": taken back"));
  });
}

// What a payment splits into (the loan's parts): interest and principal each to a Line Item, and the escrow
// shared across its parts by their monthly amounts, as they stood from each month the escrow changed.
function loanSplitForm(box: HTMLElement, id: string) {
  var steps = splitSteps(loanSplitText(id, true));
  box.appendChild(el("h4", "What a payment splits into"));
  box.appendChild(
    el(
      "p",
      "Interest and principal come from the schedule. What is left of a payment is the escrow, shared across its parts " +
        "by these monthly amounts. When the escrow changes, add what it is from that month on: earlier payments keep the split they had.",
      "support",
    ),
  );
  var changed = Object.keys(staged)
    .concat(Object.keys(savedEdits))
    .filter(function (t) {
      return t.indexOf("loan_split|" + id + "|") === 0;
    });
  var note = changed.length ? changeNote(changed[0]) : "";
  if (note) box.appendChild(el("div", note, "tag warn"));
  var first = steps.length ? steps[0] : { from: "", interest: "", principal: "", parts: [] as SplitPart[] };
  if (steps.length) {
    var list = el("ul", null, "in-hand");
    steps.forEach(function (s, i) {
      var words = s.parts
        .map(function (p) {
          return pretty(p.line_item) + " " + cents.format(p.amount);
        })
        .join(", ");
      var li = el("li", (s.from ? "From " + monthName(s.from) : "At first") + ": " + (words || "no escrow parts"));
      if (i > 0)
        li.appendChild(
          button(
            "Remove",
            function () {
              var left = steps.filter(function (_x, n) {
                return n !== i;
              });
              stageSplit(id, left, "loan " + id + ": what a payment splits into");
              drawHome();
            },
            "text",
          ),
        );
      list.appendChild(li);
    });
    box.appendChild(list);
    box.appendChild(
      el(
        "p",
        "Interest is " +
          (pretty(first.interest) || "not said") +
          ", principal is " +
          (pretty(first.principal) || "not said") +
          ".",
        "support split-says",
      ),
    );
  }
  if (!askedFor["loan-split-form"]) {
    box.appendChild(askButton("loan-split-form", steps.length ? "Change the split" : "Say what a payment splits into", drawHome));
    return;
  }
  var form = el("form", null, "edit");
  form.id = "loan-split-form";
  var interest = field(form, "Interest is", lineItemChoice(first.interest, "Choose a Line Item…"));
  var principal = field(form, "Principal is", lineItemChoice(first.principal, "Choose a Line Item…"));
  var from = steps.length ? field(form, "Escrow from the month", monthInput(today().slice(0, 7))) : null;
  var latest = steps.length ? steps[steps.length - 1].parts : [];
  var rows = el("div", null, "split-rows");
  var parts: { line_item: HTMLSelectElement; amount: HTMLInputElement }[] = [];
  var addRow = function (line_item: string, amount: string) {
    var row = el("div", null, "split-row");
    var c = lineItemChoice(line_item, "A part of the escrow…");
    c.setAttribute("aria-label", "A part of the escrow");
    var a = amountInput(amount, "a month");
    a.setAttribute("aria-label", "Its monthly amount");
    row.appendChild(c);
    row.appendChild(a);
    rows.appendChild(row);
    parts.push({ line_item: c, amount: a });
  };
  latest.forEach(function (p) {
    addRow(p.line_item, String(p.amount));
  });
  addRow("", "");
  form.appendChild(rows);
  form.appendChild(
    button(
      "Add a part",
      function () {
        addRow("", "");
      },
      "text",
    ),
  );
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  actions.appendChild(askClose("loan-split-form", drawHome, "Cancel"));
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var given: SplitPart[] = [];
    var bad = "";
    parts.forEach(function (p) {
      if (!p.line_item.value && !p.amount.value.trim()) return;
      var n = Number(typedAmount(p.amount));
      if (!p.line_item.value || typedAmount(p.amount) === "" || isNaN(n) || n < 0)
        bad = "Give each escrow part a Line Item and a monthly amount.";
      else given.push({ line_item: p.line_item.value, amount: n });
    });
    if (!interest.value || !principal.value) bad = "Say which Line Item interest is and which principal is.";
    if (!bad && from && steps.length && from.value <= steps[steps.length - 1].from) bad = "Give a month after the last change.";
    if (bad) {
      error.textContent = bad;
      return;
    }
    var next = steps.slice();
    if (!next.length) next = [{ from: "", interest: interest.value, principal: principal.value, parts: given }];
    else {
      next[0] = { from: "", interest: interest.value, principal: principal.value, parts: next[0].parts };
      var sameAsLatest =
        JSON.stringify(given) === JSON.stringify(latest) &&
        interest.value === first.interest &&
        principal.value === first.principal;
      if (sameAsLatest) {
        error.textContent = "Nothing changed.";
        return;
      }
      if (JSON.stringify(given) !== JSON.stringify(latest))
        next.push({ from: from!.value, interest: interest.value, principal: principal.value, parts: given });
    }
    stageSplit(id, next, "loan " + id + ": what a payment splits into");
    askedFor["loan-split-form"] = false; // the steps above say it now
    drawHome();
  };
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
}

interface SplitPart {
  line_item: string;
  amount: number;
}
interface SplitStep {
  from: string; // the month it starts, "" for how the split first was
  interest: string;
  principal: string;
  parts: SplitPart[];
}

// A loan_split value as its steps (mortgage.steps_of): [] when it is unset or does not read.
function splitSteps(value: string): SplitStep[] {
  var out: SplitStep[] = [];
  var segments = String(value || "")
    .split(";")
    .map(function (s) {
      return s.trim();
    })
    .filter(Boolean);
  var interest = "",
    principal = "";
  for (var i = 0; i < segments.length; i++) {
    var m = /^from\s+(\d{4}-\d{2})(?:-\d{2})?\s*:\s*(.*)$/i.exec(segments[i]);
    if ((i === 0) === !!m) return [];
    var parts: SplitPart[] = [];
    var pieces = (m ? m[2] : segments[i]).split(",");
    for (var j = 0; j < pieces.length; j++) {
      if (!pieces[j].trim()) continue;
      var pair = pieces[j].split("=");
      if (pair.length !== 2) return [];
      var line_item = pair[0].trim(),
        part = pair[1].trim();
      if (part === "interest" && i === 0) interest = line_item;
      else if (part === "principal" && i === 0) principal = line_item;
      else if (isNaN(Number(part)) || part === "") return [];
      else parts.push({ line_item: line_item, amount: Number(part) });
    }
    out.push({ from: m ? m[1] : "", interest: interest, principal: principal, parts: parts });
  }
  return out.length && interest && principal ? out : [];
}

function monthInput(value: string) {
  var i = document.createElement("input");
  i.type = "month";
  i.value = value || "";
  return i;
}
