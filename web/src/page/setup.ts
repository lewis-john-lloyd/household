// Setup: how the household is set up, opened from the header. Household (people.ts) and Settings (edittabs.ts)
// are drawn by their own modules; here are the accounts as the ledger has them, and who may use the views.

var ACCOUNT_TYPE_WORDS: Record<string, string> = {
  checking: "Checking",
  savings: "Savings",
  credit_card: "Credit card",
  brokerage: "Brokerage",
  retirement: "Retirement account",
  workplace_plan: "Workplace plan",
  ira: "IRA",
  hsa: "HSA",
  education: "Education (529)",
  savings_bonds: "Savings bonds",
  loan: "Loan",
  other: "Other",
};
var TAX_TREATMENT_WORDS: Record<string, string> = {
  "": "Not said",
  taxable: "Taxable",
  pre_tax: "Pre-tax",
  roth: "Roth",
  hsa: "HSA",
  education: "Education",
  none: "None",
};
var ACCOUNT_FIELDS = ["institution", "owner", "type", "tax_treatment", "opened", "closed", "last4"];

// The id an account's rows are written with, which is the id an edit of it carries. An account shown under
// another name (its record's shown_as) keeps the id its rows were written with.
function ledgerId(a: Row): string {
  return a.ledger_id || a.account_id;
}

function accountTarget(id: string) {
  return editTarget({ kind: "account", account_id: id });
}

// The account as the page read it from the ledger, which a save holds against the ledger as it stands: null
// for a new one. What the views do not change (the files expected of it) rides along.
function accountWas(id: string): Record<string, string> | null {
  var r = ((editor && editor.accounts) || []).filter(function (x) {
    return ledgerId(x) === id;
  })[0];
  if (!r) return null;
  var was: Record<string, string> = {};
  WAS_FIELDS.account.forEach(function (f) {
    was[f] = f === "opened" || f === "closed" ? (r[f] || "").slice(0, 10) : r[f] || "";
  });
  return was;
}

// A day of an account as its form takes one. A ledger row typed by hand may give only the month, which the
// engine reads as the month's first day (it compares the text with a day); the form shows that day, since a
// date box given a month would show nothing and a change of anything else would then save the account as open.
function accountDay(text: string | null | undefined): string {
  var day = (text || "").slice(0, 10);
  return /^\d{4}-\d{2}$/.test(day) ? day + "-01" : day;
}

// The accounts as they stand with the edits in hand: a changed one in its place, a new one at the end.
function accountsNow(): (Row & { unrun: Unrun })[] {
  var rows = ((editor && editor.accounts) || []).map(function (r) {
    var out: Row & { unrun: Unrun } = Object.assign({}, r, { unrun: "" as Unrun });
    out.opened = accountDay(r.opened);
    out.closed = accountDay(r.closed);
    return out;
  });
  editsInHand().forEach(function (h) {
    var e = h.edit;
    if (e.kind !== "account") return;
    var at = rows.filter(function (r) {
      return ledgerId(r) === e.account_id;
    })[0];
    if (!at) {
      at = { account_id: e.account_id, ledger_id: e.account_id, unrun: "" as Unrun } as Row & { unrun: Unrun };
      rows.push(at);
    }
    ACCOUNT_FIELDS.forEach(function (f) {
      at[f] = e[f] || "";
    });
    // the name it is shown under is the account's own fact: an edit that gives one, or takes it away, shows at once
    if (e.shown_as !== undefined) {
      at.ledger_id = e.account_id; // the id its rows carry stays what an edit names it by
      at.account_id = e.shown_as || e.account_id;
    }
    at.unrun = h.saved ? "saved" : "staged";
  });
  return rows;
}

function drawAccountsList(body: HTMLElement) {
  masterDetail(body, {
    items: accountsNow(),
    noun: "accounts",
    unit: ["account", "accounts"],
    key: function (a) {
      return a.account_id;
    },
    title: function (a) {
      return pretty(a.account_id);
    },
    sub: function (a) {
      return [ACCOUNT_TYPE_WORDS[a.type] || a.type, a.institution, a.owner ? "for " + a.owner : ""].filter(Boolean).join(" · ");
    },
    section: function (a) {
      return a.closed && a.closed <= today() ? "Closed" : "Open";
    },
    staged: function (a) {
      return changeNote(accountTarget(ledgerId(a)));
    },
    empty: "Choose an account to change what the ledger says of it, or add one.",
    none: "No accounts yet. Add each account whose statements or downloads the inbox will be given.",
    add: [
      {
        label: "Add an account",
        form: function (panel, done) {
          panel.appendChild(accountForm(null, done));
        },
      },
    ],
    detail: function (a, panel, done) {
      var kind = el("span", ACCOUNT_TYPE_WORDS[a.type] || a.type);
      facts(panel, [
        ["Kind", unrunMark(kind, a.unrun)],
        ["With", a.institution || "Not said"],
        ["Owner", a.owner || "Not said"],
        ["Taxed as", TAX_TREATMENT_WORDS[a.tax_treatment || ""] || a.tax_treatment],
        ["Opened", a.opened ? longDay(a.opened) : "Not said"],
        ["Closed", a.closed ? longDay(a.closed) : "Open"],
        ["Last four digits", a.last4 || "Not said"],
      ]);
      var change = section(panel, "Change what the ledger says of it");
      change.appendChild(accountForm(a, done));
      foldSections(panel, "account|" + a.account_id);
    },
  });
}

// A new account, or what the ledger says of one. An account is never removed, since its lines stay in the
// books: it is closed from a day, after which no download is expected of it.
function accountForm(a: Row | null, done: () => void) {
  var form = el("form", null, "edit");
  var id = field(form, a ? "Its name" : "Its id", textInput(a ? a.account_id : "", "", "checking"));
  form.appendChild(
    el(
      "p",
      a
        ? "Lower case letters, digits and _. A new name shows everywhere from the next run; the ledger's rows keep the id they were written with."
        : "Lower case letters, digits and _: the name its Transactions carry everywhere.",
      "support",
    ),
  );
  var kind = field(form, "Kind", choice(ACCOUNT_TYPES, a ? a.type : "checking", ACCOUNT_TYPE_WORDS));
  var bank = field(form, "With", textInput(a ? a.institution : "", "wide", "the bank or broker"));
  var whose = field(form, "Owner", textInput(a ? a.owner : "", "", "a person's id, or joint"));
  // the household's people are offered, and joint: an owner is the id a person has under Household
  var known = document.createElement("datalist");
  known.id = "account-owners";
  peopleNow()
    .map(function (p) {
      return p.id;
    })
    .concat(["joint"])
    .forEach(function (n) {
      var o = document.createElement("option");
      o.value = n;
      known.appendChild(o);
    });
  form.appendChild(known);
  whose.setAttribute("list", known.id);
  var taxed = field(form, "Taxed as", choice([""].concat(TAX_TREATMENTS), a ? a.tax_treatment || "" : "", TAX_TREATMENT_WORDS));
  var opened = field(form, "Opened", dateInput(a ? a.opened : ""));
  var closed = field(form, "Closed", dateInput(a ? a.closed : ""));
  var last4 = field(form, "Last four digits", textInput(a ? a.last4 : "", "", "as its files name it"));
  last4.inputMode = "numeric";
  last4.maxLength = 4;
  form.appendChild(
    el(
      "p",
      "The last four digits are how a card's Transactions and files are matched to it. Leave blank when it has none.",
      "support",
    ),
  );
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", a ? "Keep" : "Add account", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var key = a ? ledgerId(a) : id.value.trim();
    var named = id.value.trim();
    var edit: Edit = { kind: "account", account_id: key, type: kind.value, was: accountWas(key) };
    var given: Record<string, string> = {
      institution: bank.value.trim(),
      owner: whose.value.trim().toLowerCase(),
      tax_treatment: taxed.value,
      opened: opened.value,
      closed: closed.value,
      last4: last4.value.trim(),
    };
    Object.keys(given).forEach(function (f) {
      if (given[f]) edit[f] = given[f];
    });
    // the name it is shown under, when it is not the id its rows carry: kept on the account, "" for none
    if (a) edit.shown_as = named === key ? "" : named;
    var taken = accountsNow().some(function (x) {
      return (!a || ledgerId(x) !== key) && (x.account_id === named || ledgerId(x) === named);
    });
    if (taken) {
      error.textContent = "There is already an account with that id.";
      return;
    }
    if (a && !RECORD_ID.test(named)) {
      error.textContent = "A name is lower case letters, digits and _, a letter first.";
      return;
    }
    var wrong = editProblems(edit);
    if (wrong.length) {
      error.textContent = sentence(wrong[0]);
      return;
    }
    if (given.closed && given.opened && given.closed < given.opened) {
      error.textContent = "It can't be closed before it was opened.";
      return;
    }
    var same =
      !!a &&
      a.type === kind.value &&
      ACCOUNT_FIELDS.every(function (f) {
        return f === "type" || (a[f] || "") === (given[f] || "");
      });
    var renamed = !!a && named !== a.account_id;
    if (same && !renamed) {
      error.textContent = "Nothing changed.";
      return;
    }
    // a new name is the account's own fact: the ledger's rows keep their id, and everything reads it under the name
    stage(
      edit,
      "account " +
        pretty(key) +
        ": " +
        (edit.shown_as ? "named " + edit.shown_as + ", " : "") +
        ACCOUNT_TYPE_WORDS[kind.value].toLowerCase() +
        (given.closed ? ", closed " + given.closed : ""),
    );
    if (!a) selected[editTab] = key;
    done();
  };
  if (a) {
    var target = accountTarget(ledgerId(a));
    if (staged[target])
      actions.appendChild(
        button(
          "Undo",
          function () {
            unstage(target);
            done();
          },
          "text",
        ),
      );
  }
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// A reason an edit is refused, as a sentence for a form: "closed is not a date (YYYY-MM-DD)" reads as one.
function sentence(reason: string) {
  var s = reason.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? "" : ".");
}

// Who can use the views: shown, never changed here. The list is the lock on the views, kept where only the
// owner of the script can reach it, so nothing a page does can open it to someone else.
function drawAccess(body: HTMLElement) {
  var box = el("section", null, "panel access");
  box.appendChild(el("h2", "Who can use these views"));
  var list = el("ul", null, "access-list");
  list.appendChild(el("li", "Loading…"));
  box.appendChild(list);
  box.appendChild(
    el(
      "p",
      "Only these Google accounts get a page or an answer; anyone else is refused before anything is read. To add or " +
        "remove one, open the script behind the views, Project Settings, Script properties, and change VIEWS_USERS " +
        "(emails separated by commas). It is kept there, out of reach of the views themselves, because it is the lock on them.",
      "support",
    ),
  );
  body.appendChild(box);
  call(
    "getAccess",
    [],
    function (access) {
      list.textContent = "";
      access.users.forEach(function (email) {
        var li = el("li", email);
        if (email === access.you) li.appendChild(el("span", " (you)", "support"));
        list.appendChild(li);
      });
    },
    "edit-body",
  );
}
