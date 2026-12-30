// The editor's forms: budget lines, payee rules, Line Items, jobs, settings.

// Each editor part lives on the page it is about: review, merchants, rules, Line Items and duplicates (and a
// transaction's own page) on Books, withholding on Pay, alerts and saved changes on Status, and how the
// household is set up (its people, accounts and settings, and who may use the views) under Setup. Each page's
// submenu lists its own parts and its editor parts together; an "edit:" part opens the editor under that page.
var EDIT_HOME: Record<string, string> = {
  review: "books",
  rules: "books",
  duplicates: "books",
  events: "books",
  merchants: "books",
  transaction: "books",
  line_items: "books",
  withholding: "pay",
  waiting: "status",
  alerts: "status",
  people: "setup",
  accounts: "setup",
  settings: "setup",
  access: "setup",
};
var PAGE_NAMES: Record<string, string> = {
  flows: "Cashflow",
  books: "Books",
  status: "Status",
  budget: "Budget",
  taxes: "Taxes",
  pay: "Pay",
  wealth: "Wealth",
  setup: "Setup",
};

var PAGE_PARTS: Record<string, string[][]> = {
  flows: [
    ["sankey", "Sankey"],
    ["table", "Table"],
    ["overtime", "Over time"],
  ],
  // the lines themselves and how each gets filed. Search is drawn by the Cashflow view (it shares its lines and
  // drawer) but is a part of Books: openPart("flows", "search") still opens it, for the links that say so
  books: [
    ["edit:review", "Review"],
    ["search", "Search"],
    ["edit:events", "Events"],
    ["edit:merchants", "Merchants"],
    ["edit:rules", "Payee rules"],
    ["edit:line_items", "Line Items"],
    ["edit:duplicates", "Duplicates"],
  ],
  status: [
    ["overview", "Overview"],
    ["edit:alerts", "Alerts"],
    ["log", "Engine log"],
    ["speed", "Speed"],
    ["edit:waiting", "Saved changes"],
  ],
  budget: [
    ["lines", "Budgets"],
    ["recurring", "Recurring"],
  ],
  taxes: [
    ["overview", "Overview"],
    ["year", "Return"],
    ["history", "History"],
    ["8949", "Form 8949"],
    ["medical", "Medical"],
  ],
  // what you are paid, what vests, what is held back from both, and next year's paychecks: Jobs and Equity are
  // views of their own, Withholding an editor part, and Next year is drawn by the Taxes view
  pay: [
    ["jobs", "Jobs"],
    ["equity", "Equity"],
    ["edit:withholding", "Withholding"],
    ["nextyear", "Next year"],
  ],
  // what the household owns and where it is headed: two views, each with parts of its own beneath
  wealth: [
    ["investments", "Investments"],
    ["retirement", "Retirement"],
  ],
  // how the household is set up, opened from the header: none of it is looked at day to day
  setup: [
    ["edit:people", "Household"],
    ["edit:accounts", "Accounts"],
    ["edit:settings", "Settings"],
    ["edit:access", "Who can use it"],
  ],
};

// The pages that are a row of whole views, and the page a view is found under.
var VIEW_GROUPS = ["pay", "wealth"];

// The page along the top that what is open belongs to.
function topOf(): string {
  if (view === "edit") return EDIT_HOME[editTab] || "books";
  if (view === "flows" && flowsTab === "search") return "books";
  if (view === "jobs" || view === "equity" || (view === "taxes" && taxView === "nextyear")) return "pay";
  if (view === "investments" || view === "retirement") return "wealth";
  return view;
}

// The row of views under Pay or Wealth, above the one that is open (the editor draws its own row).
function drawGroupTabs() {
  var bar = byId("group-tabs");
  var top = topOf();
  bar.hidden = VIEW_GROUPS.indexOf(top) < 0 || view === "edit";
  if (bar.hidden) return;
  tabBar(bar, PAGE_NAMES[top], PAGE_PARTS[top], view === "taxes" ? "nextyear" : view, function (part) {
    openPart(top, part);
  });
}

// Open an editor part where it belongs (an older name for one is still understood).
function openEdit(tab: string) {
  if (!EDIT_HOME[tab]) tab = "review";
  editTab = tab;
  if (view !== "edit") setView("edit");
  else {
    drawEditTabs();
    redrawEditor();
  }
}

// Go to a page's own part from its submenu.
function openPart(page: string, part: string) {
  if (part.indexOf("edit:") === 0) {
    openEdit(part.slice(5));
    return;
  }
  if (page === "status") {
    setView("status");
    setStatusTab(part);
    return;
  }
  if (page === "budget") {
    budget.tab = part;
    budget.open = null;
    setView("budget");
    return;
  }
  if (page === "taxes" || part === "nextyear") {
    taxView = part;
    setView("taxes");
    return;
  }
  if (page === "pay" || page === "wealth") {
    setView(part);
    return;
  }
  if (page === "flows" || page === "books") {
    flowsTab = part;
    setView("flows");
    setFlowsTab(part);
    return;
  }
  setView(page);
}

// The editor's submenu: the parts of the page the open editor part belongs to.
function drawEditTabs() {
  var home = EDIT_HOME[editTab] || "flows";
  tabBar(byId("edit-tabs"), PAGE_NAMES[home], PAGE_PARTS[home], "edit:" + editTab, function (p) {
    openPart(home, p);
  });
}

function loadEditor() {
  if (editor) {
    redrawEditor();
    return;
  }
  byId("edit-body").textContent = "Loading…";
  call(
    "getEditor",
    [],
    function (data) {
      editor = data;
      redrawEditor();
    },
    "edit-body",
  );
}

function redrawEditor() {
  if (!editor || view !== "edit") return;
  var body = byId("edit-body");
  body.textContent = "";
  if (editTab === "waiting") {
    drawWaiting(body);
    return;
  }
  if (editTab === "transaction") {
    drawTransactionPage(body);
    return;
  }
  if (!editor.baseRun) {
    body.appendChild(el("div", "No compute run with editor tables yet: run ingest and compute once with this release.", "note"));
    return;
  }
  (
    ({
      review: drawReview,
      rules: drawRules,
      line_items: drawLineItems,
      settings: drawSettings,
      alerts: drawAlerts,
      withholding: drawWithholding,
      duplicates: drawDuplicates,
      events: drawEvents,
      merchants: drawMerchants,
      people: drawPeople,
      accounts: drawAccountsList,
      access: drawAccess,
    }) as Record<string, (body: HTMLElement) => void>
  )[editTab](body);
}

// The name a recurring charge shows by: one saved or waiting to be saved, else the one you gave it, else its key.
function chargeName(r: Row): string {
  var s = edited("recurring_name|" + String(r.key).toUpperCase());
  if (s) return (s.edit.name as string) || r.key;
  return r.name || r.key;
}

// A recurring charge's name, with a pencil that turns it into a box to rename it in place (Enter or
// Save stages the rename, Escape or Cancel puts the name back). The key stays below a name you gave.
function chargeTitle(r: Row, redraw: () => void, tag?: keyof HTMLElementTagNameMap) {
  var box = el("span", null, "charge-name");
  var shown = chargeName(r);
  box.appendChild(el(tag || "strong", shown));
  var pencil = button("", null, "icon-button");
  pencil.appendChild(icon("edit"));
  pencil.setAttribute("aria-label", "Rename " + shown);
  pencil.title = "Rename";
  box.appendChild(pencil);
  if (shown !== r.key) box.appendChild(el("span", r.key + " on the statement", "support key"));
  pencil.onclick = function (ev) {
    ev.stopPropagation();
    box.textContent = "";
    var input = textInput(shown === r.key ? "" : shown, "rename", r.key);
    input.maxLength = 60;
    input.setAttribute("aria-label", "Name for " + r.key);
    var save = function () {
      var name = input.value.trim().replace(/\s+/g, " ");
      var t = "recurring_name|" + String(r.key).toUpperCase();
      unstage(t);
      if (name === r.key) name = "";
      if (name !== (r.name || "")) {
        stage({ kind: "recurring_name", key: r.key, name: name }, r.key + (name ? ": shown as " + name : ": shown by its key"));
      }
      redraw();
    };
    input.onkeydown = function (e) {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        save();
      }
      if (e.key === "Escape") {
        e.preventDefault();
        redraw();
      }
    };
    input.onclick = function (e) {
      e.stopPropagation();
    };
    box.appendChild(input);
    var ok = button(
      "Save",
      function (e) {
        e.stopPropagation();
        save();
      },
      "text",
    );
    var no = button(
      "Cancel",
      function (e) {
        e.stopPropagation();
        redraw();
      },
      "text",
    );
    box.appendChild(ok);
    box.appendChild(no);
    input.focus();
  };
  return box;
}

// What is staged for a setting (and, with a prefix ending in "|", for everything under it), in words.
function stagedText(t: string) {
  return stagedOrder
    .filter(function (k) {
      return k === t || k.indexOf(t + "|") === 0;
    })
    .map(function (k) {
      return staged[k].text;
    })
    .join("; ");
}

// What is saved for a setting (and everything under it) that no run has applied yet, in words; a setting
// with a newer edit waiting to be saved is left to stagedText.
function savedText(t: string) {
  return Object.keys(savedEdits)
    .filter(function (k) {
      return (k === t || k.indexOf(t + "|") === 0) && !staged[k];
    })
    .map(function (k) {
      return savedEdits[k].text;
    })
    .join("; ");
}

// Whether a setting has a change in hand, saved or not, in words: what marks it changed on the page.
function changedText(t: string) {
  return [stagedText(t), savedText(t)].filter(Boolean).join("; ");
}

// A setting's change in hand as a note: what waits to be saved, and what is saved and waits for a run.
function changeNote(t: string) {
  var waiting = stagedText(t),
    saved = savedText(t);
  return [waiting && "Waiting to be saved: " + waiting, saved && "Saved, applies at the next run: " + saved]
    .filter(Boolean)
    .join(" ");
}

// Every field an edit can change, as the page showed it (WAS_FIELDS in edits.ts and changes.py).
function budgetWas(l: Row) {
  return l.in_force === "scheduled only" ? null : rowWas(l);
}

function rowWas(l: Row): Row {
  return {
    effective: l.effective,
    line_item: l.line_item,
    account: l.account,
    priority: l.priority,
    rule: l.rule,
    amount: l.amount,
    per: l.per,
    note: l.note,
  };
}

// The scheduled amount in force on this line and date (editor_scheduled), which a new one replaces, or null.
function scheduledOn(line: string, date: string) {
  return (
    (editor!.scheduled || []).filter(function (x) {
      return x.line === line && x.effective.slice(0, 10) === date;
    })[0] || null
  );
}

// The budget line a recurring charge pays: one saved or waiting to be saved, else the one it is linked to ("" for none).
function chargeLine(key: string): string {
  var s = edited("recurring_line|" + key.toUpperCase());
  if (s) return (s.edit.line as string) || "";
  var r = (editor!.subscriptions || []).filter(function (x) {
    return x.key === key;
  })[0];
  return (r && r.line) || "";
}

// Links a recurring charge to the budget line it pays ("" unlinks it); a charge that pays a line is tracked.
function linkCharge(r: Row, line: string) {
  stage({ kind: "recurring_line", key: r.key, line: line }, r.key + (line ? ": pays budget " + line : ": pays no budget"));
  if (line && r.marked !== "yes" && !edited("subscription|" + r.key.toUpperCase()))
    stage({ kind: "subscription", key: r.key, subscription: "yes" }, r.key + ": track as recurring");
}

// A budget line's change from a date, its end, or a scheduled amount. A "recurring" line's target is the
// charges picked as the ones it pays (else its Line Item's tracked charges) plus the amount, an allowance for
// the rest, shown added up as it is typed.
function budgetForm(given: Row | null, done: () => void, preset?: string) {
  var form = el("form", null, "edit");
  var isNew = !given;
  var l: Row = given || {
    line: preset || "",
    effective: "",
    line_item: preset || "",
    account: "",
    priority: "",
    rule: "fixed",
    amount: "",
    per: "monthly",
    note: "",
    in_force: "new",
  };
  var name = isNew ? field(form, "Budget", textInput(preset || "", "", "groceries")) : null;
  var effective = field(form, "From", dateInput(firstOfMonth()));
  var rule = field(form, "Target from", choice(RULES, l.rule === "end" ? "fixed" : l.rule, RULE_NAMES));
  var amount = field(form, "Amount", textInput(l.amount, "amount"));
  var per = field(form, "Per", choice(PERS, l.per || "monthly"));
  var line_item = field(form, "Line Item", lineItemChoice(l.line_item || l.spends_from));
  var named = l.line_item || l.spends_from;
  if (
    named &&
    !(editor!.line_items || []).some(function (c) {
      return c.line_item === named;
    })
  )
    form.appendChild(
      el("p", named + " isn't a Line Item: pick one, or add it under Line Items, before keeping a change.", "error field-note"),
    );
  var charges = el("div", null, "recurring-sum");
  form.appendChild(charges);
  // the charges this line pays: picked here, or linked already (a recurring line counts these alone)
  var ongoing = (editor!.subscriptions || []).filter(function (r) {
    return r.status !== "stopped" && r.marked !== "no";
  });
  var paid: Record<string, boolean> = {};
  ongoing.forEach(function (r) {
    paid[r.key] = !isNew && chargeLine(r.key) === l.line;
  });
  var picked: Record<string, boolean> = Object.assign({}, paid);
  var showCharges = function () {
    var recurring = rule.value === "recurring";
    // an averaged bill's amount is how many of its bills to average
    var averaged = rule.value === "billed_average";
    amount.parentNode!.firstChild!.textContent = recurring
      ? "Allowance for the rest (blank for none)"
      : averaged
        ? "Bills averaged"
        : "Amount";
    amount.placeholder = averaged ? "3" : "";
    charges.textContent = "";
    charges.hidden = !recurring;
    if (!recurring) return;
    var anyPicked = ongoing.some(function (r) {
      return picked[r.key];
    });
    var mine = anyPicked
      ? ongoing.filter(function (r) {
          return picked[r.key];
        })
      : ongoing.filter(function (r) {
          return r.marked === "yes" && r.line_item === line_item.value && !chargeLine(r.key);
        });
    var total = 0;
    mine.forEach(function (r) {
      total += (Number(r.yearly) || 0) / 12;
    });
    var pick = el("fieldset", null, "charge-pick");
    pick.appendChild(el("legend", "Recurring charges this budget pays"));
    ongoing
      .slice()
      .sort(function (a, b) {
        var rank = function (r: Row) {
          return picked[r.key] ? 0 : r.line_item === line_item.value ? 1 : 2;
        };
        return rank(a) - rank(b) || chargeName(a).localeCompare(chargeName(b));
      })
      .forEach(function (r) {
        var other = chargeLine(r.key);
        var box = el("input");
        box.type = "checkbox";
        box.checked = !!picked[r.key];
        box.addEventListener("change", function () {
          picked[r.key] = box.checked;
          showCharges();
        });
        var label = el("label", null, "sum-row");
        var name = el("span");
        name.appendChild(box);
        name.appendChild(
          document.createTextNode(" " + chargeName(r) + (other && other !== lineName() ? " (pays " + other + ")" : "")),
        );
        label.appendChild(name);
        label.appendChild(el("span", cents.format((Number(r.yearly) || 0) / 12) + " a month"));
        pick.appendChild(label);
      });
    if (!ongoing.length) pick.appendChild(el("div", "No recurring charges found yet.", "support"));
    charges.appendChild(pick);
    if (!anyPicked)
      charges.appendChild(
        el(
          "div",
          mine.length
            ? "None picked: the budget counts the tracked charges in " + line_item.value + " that pay no other budget."
            : "None picked, and no tracked charges in " + (line_item.value || "this Line Item") + ": pick the ones it pays.",
          "support",
        ),
      );
    var allowance = isAmount(amount.value.trim()) ? Number(amount.value.replace(/,/g, "")) * (PER_MONTH[per.value] || 1) : 0;
    var a = el("div", null, "sum-row");
    a.appendChild(el("span", "Allowance for the rest"));
    a.appendChild(el("span", cents.format(allowance) + " a month"));
    charges.appendChild(a);
    var t = el("div", null, "sum-row total");
    t.appendChild(el("strong", "Monthly target"));
    t.appendChild(el("strong", cents.format(total + allowance)));
    charges.appendChild(t);
    charges.appendChild(el("div", "A charge's new price moves the target with it.", "support"));
  };
  [rule, per, line_item].forEach(function (c) {
    c.addEventListener("change", showCharges);
  });
  amount.addEventListener("input", showCharges);
  showCharges();
  var priority = field(form, "Priority", choice(PRIORITIES, l.priority));
  var account = field(form, "Paid from", textInput(l.account));
  var note = field(form, "Note", textInput(l.note, "wide"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  function lineName() {
    return isNew ? name!.value.trim() : l.line;
  }
  actions.appendChild(
    button(isNew ? "Add budget" : l.in_force === "ended" ? "Start again" : "Keep", function () {
      var e = {
        kind: "budget_line",
        line: lineName(),
        effective: effective.value,
        rule: rule.value,
        line_item: line_item.value,
        account: account.value.trim(),
        priority: priority.value,
        amount: amount.value.trim().replace(/,/g, ""),
        per: per.value,
        note: note.value.trim(),
        was: isNew ? null : budgetWas(l),
      };
      var wrong = !e.line
        ? "Name the budget."
        : !isDate(e.effective)
          ? "Pick the date it starts."
          : !e.line_item
            ? "Pick a Line Item."
            : e.amount && !isAmount(e.amount)
              ? "The amount is not a number."
              : !e.amount && (e.rule === "fixed" || e.rule === "billed" || e.rule === "sinking_fund")
                ? "A " + e.rule + " budget needs an amount."
                : "";
      if (wrong) {
        error.textContent = wrong;
        return;
      }
      stage(
        e,
        "budget " +
          e.line +
          ": " +
          e.rule +
          (e.amount ? " " + e.amount + " " + e.per : "") +
          " for " +
          e.line_item +
          " from " +
          e.effective,
      );
      if (e.rule === "recurring")
        ongoing.forEach(function (r) {
          if (picked[r.key] !== paid[r.key]) linkCharge(r, picked[r.key] ? e.line : "");
        });
      done();
    }),
  );
  if (!isNew && l.in_force === "yes") {
    // ending a line is the one step here that stops a budget, so it is quiet and asks once, in place
    var asked = false;
    var end = button(
      "End budget",
      function () {
        if (!isDate(effective.value)) {
          error.textContent = "Pick the date it ends.";
          return;
        }
        if (!asked) {
          asked = true;
          end.textContent = "End it on " + longDay(effective.value) + "?";
          end.classList.add("asking");
          return;
        }
        stage(
          { kind: "budget_line", line: l.line, effective: effective.value, rule: "end", was: budgetWas(l) },
          "budget " + l.line + ": ends " + effective.value,
        );
        done();
      },
      "text danger",
    );
    actions.appendChild(end);
  }
  form.appendChild(actions);
  if (!isNew) {
    var part = el("div", null, "form-part");
    part.appendChild(el("h4", "Schedule an amount"));
    part.appendChild(
      el("p", "One amount in one month, on top of the budget's own; 0 on a date cancels the amount there.", "support"),
    );
    form.appendChild(part);
    var on = field(form, "Scheduled on", dateInput(""));
    var much = field(form, "Amount that month", textInput("", "amount"));
    var add = el("div", null, "actions");
    add.appendChild(
      button("Schedule it", function () {
        if (!isDate(on.value) || !isAmount(much.value.trim())) {
          error.textContent = "A scheduled amount needs a date and an amount.";
          return;
        }
        var before = scheduledOn(l.line, on.value); // a new amount on a date replaces the one there
        stage(
          {
            kind: "budget_line",
            line: l.line,
            effective: on.value,
            rule: "scheduled",
            line_item: l.line_item || l.spends_from,
            amount: much.value.trim().replace(/,/g, ""),
            was: before ? rowWas(before) : null,
          },
          "budget " +
            l.line +
            ": " +
            much.value.trim() +
            " scheduled " +
            on.value +
            (before ? ", replacing " + before.amount : ""),
        );
        done();
      }),
    );
    form.appendChild(add);
  }
  form.appendChild(error);
  return form;
}

function ruleWas(r: Row) {
  return { line_item: r.line_item, precedence: r.precedence, effective: r.effective, ask: r.ask };
}

function ruleForm(given: Row | null, done: () => void) {
  var form = el("form", null, "edit");
  var isNew = !given;
  var r: Row = given || { pattern: "", line_item: "", precedence: "", effective: "", ask: "FALSE" };
  var pattern = isNew ? field(form, "Pattern (matches the payee)", textInput("", "wide", "ACME GROCER")) : null;
  var line_item = field(form, "Line Item", lineItemChoice(r.line_item, isNew ? "(choose)" : "(none: only asks)"));
  var precedence = field(form, "Precedence (lower wins)", textInput(r.precedence, "amount"));
  var ask = document.createElement("input");
  ask.type = "checkbox";
  ask.checked = r.ask === "TRUE";
  field(form, "Ask about each Transaction", ask);
  var effective = field(form, "From", dateInput(today()));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(isNew ? "Add rule" : "Keep", function () {
      var text = isNew ? pattern!.value.trim() : r.pattern;
      try {
        new RegExp(text);
      } catch (err) {
        error.textContent = "The pattern does not read: " + (err as Error).message;
        return;
      }
      var e = {
        kind: "payee_rule",
        pattern: text,
        line_item: line_item.value,
        effective: effective.value,
        precedence: precedence.value.trim(),
        ask: ask.checked ? "TRUE" : "FALSE",
        was: isNew ? null : ruleWas(r),
      };
      var wrong = !text
        ? "Write a pattern."
        : text.length > 200
          ? "Keep the pattern under 200 characters."
          : !isDate(e.effective)
            ? "Pick the date it starts."
            : e.precedence && !isAmount(e.precedence)
              ? "Precedence is a number."
              : !e.line_item && !ask.checked
                ? "Pick a Line Item, or tick ask."
                : "";
      if (wrong) {
        error.textContent = wrong;
        return;
      }
      stage(
        e,
        "payee rule " +
          text +
          ": " +
          (e.line_item || "(no guess)") +
          (ask.checked ? ", asks each Transaction" : "") +
          " from " +
          e.effective,
      );
      done();
    }),
  );
  if (!isNew && r.status !== "stopped") {
    actions.appendChild(
      button("Stop rule", function () {
        if (!isDate(effective.value)) {
          error.textContent = "Pick the date it stops.";
          return;
        }
        stage(
          {
            kind: "payee_rule",
            pattern: r.pattern,
            line_item: "",
            effective: effective.value,
            precedence: r.precedence,
            ask: "FALSE",
            was: ruleWas(r),
          },
          "payee rule " + r.pattern + ": stopped from " + effective.value,
        );
        done();
      }),
    );
  }
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

function lineItemForm(given: Row | null, done: () => void) {
  var form = el("form", null, "edit");
  var isNew = !given;
  var c: Row = given || { line_item: "", group: "", priority: "" };
  var name = isNew ? field(form, "Line Item", textInput("", "", "lower_case")) : null;
  var group = field(form, "Group", textInput(c.group));
  var priority = field(form, "Priority", choice(PRIORITIES, c.priority));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(isNew ? "Add Line Item" : "Keep", function () {
      var e = {
        kind: "line_item",
        line_item: isNew ? name!.value.trim() : c.line_item,
        group: group.value.trim(),
        priority: priority.value,
        was: isNew ? null : lineItemWas(c),
      };
      if (!/^[a-z][a-z0-9_]*$/.test(e.line_item)) {
        error.textContent = "Use lower case letters, digits and _.";
        return;
      }
      if (
        isNew &&
        editor!.line_items.some(function (x) {
          return x.line_item === e.line_item;
        })
      ) {
        error.textContent = "That Line Item exists.";
        return;
      }
      stage(e, "Line Item " + e.line_item + ": Group " + (e.group || "(none)") + ", priority " + (e.priority || "(none)"));
      done();
    }),
  );
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

function aliasForm(given: Row | null, done: () => void) {
  var form = el("form", null, "edit");
  var isNew = !given;
  var a: Row = given || { alias: "", line_item: "", note: "" };
  var name = isNew ? field(form, "Old name", textInput("")) : null;
  var line_item = field(form, "Counts as", lineItemChoice(a.line_item));
  var note = field(form, "Note", textInput(a.note, "wide"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(isNew ? "Add alias" : "Keep", function () {
      var e = {
        kind: "alias",
        alias: isNew ? name!.value.trim() : a.alias,
        line_item: line_item.value,
        note: note.value.trim(),
        was: isNew ? null : { line_item: a.line_item, note: a.note },
      };
      if (!e.alias || !e.line_item) {
        error.textContent = "An alias needs a name and a Line Item.";
        return;
      }
      stage(e, "alias " + e.alias + " counts as " + e.line_item);
      done();
    }),
  );
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// A pay change for comp_events: a raise, a new job or a change of hours. j holds what to start from (a row
// to correct, or what the paychecks suggest); a row for the same date, person and employer corrects it.
function jobForm(given: Row | null, done: () => void, label?: string) {
  var form = el("form", null, "edit");
  var j: Row = given || {};
  var people = Array.from(
    new Set(
      editor!.jobs.map(function (r) {
        return r.person;
      }),
    ),
  ).sort();
  var effective = field(form, "From", dateInput(j.effective || today()));
  var person = field(form, "Person", people.length ? choice(people, j.person || people[0]) : textInput(j.person || ""));
  var employer = field(form, "Employer", textInput(j.employer || "", "", "the name comp_events uses"));
  var salary = field(form, "Salary, full time, a year", textInput(j.salary || "", "", "70000"));
  var fte = field(form, "Share of full time", textInput(j.fte || "", "", "blank for full time, 0.6 for 60%"));
  var band = field(form, "Band", textInput(j.band || ""));
  var rating = field(form, "Rating", textInput(j.rating || ""));
  var note = field(form, "Note", textInput(j.note || "", "wide"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(
      label || "Keep",
      function () {
        var e: { kind: string; [field: string]: string } = {
          kind: "job",
          effective: effective.value,
          person: person.value.trim(),
          employer: employer.value.trim(),
          salary: salary.value.replace(/,/g, "").trim(),
          fte: fte.value.trim(),
          band: band.value.trim(),
          rating: rating.value.trim(),
          note: note.value.trim(),
        };
        ["salary", "fte", "band", "rating", "note"].forEach(function (f) {
          if (!e[f]) delete e[f];
        });
        if (!isDate(e.effective)) {
          error.textContent = "Give the date the change took effect.";
          return;
        }
        if (!/^[a-z][a-z0-9_]*$/.test(e.person)) {
          error.textContent = "Use the lower case name the pay stubs use.";
          return;
        }
        if (!e.employer) {
          error.textContent = "Name the employer.";
          return;
        }
        if (e.salary && !isAmount(e.salary)) {
          error.textContent = "The salary is a number a year.";
          return;
        }
        if (e.fte && !(Number(e.fte) > 0 && Number(e.fte) <= 1.5)) {
          error.textContent = "Share of full time is like 0.6 for 60%.";
          return;
        }
        stage(
          e,
          "job: " +
            e.person +
            " at " +
            e.employer +
            (e.salary ? " at " + e.salary : "") +
            (e.fte ? ", " + e.fte + " FTE" : "") +
            " from " +
            e.effective,
        );
        done();
      },
      "filled",
    ),
  );
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// Pay over time, one chart per person, from comp_events: pay a year (salary times share of full time) as a
// step line colored by employer (the same employer the same color in every chart), a marker at each change
// with a callout (the new employer, a change of hours, or the raise in percent), and the detail on hover.
