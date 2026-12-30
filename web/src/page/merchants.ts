// Books's Merchants: every merchant seen since review began (merchants.py), how its lines are decided and what
// was said of it. Here a merchant's answer is changed or taken back, the merchant is switched between one
// Line Item for every line and a question for each line, and keys that are one merchant are merged or split.

var merchantRows: Row[] | null = null; // the Reports rows, loaded when the part is first opened

var MERCHANT_ANSWERS: Record<string, string> = {
  every: "One Line Item for every Transaction",
  ask: "Asked Transaction by Transaction",
  "": "No standing answer",
};

// The merchants as they stand with the edits in hand (afteredits.ts merchantsAfter), most lines first.
function merchantsNow(): MerchantAfter[] {
  return merchantsAfter(merchantRows || [], editsInHand());
}

var MERCHANT_FIELDS: ListField<MerchantAfter>[] = [
  {
    key: "key",
    label: "Merchant",
    hint: "its key, or a payee it is seen as",
    kind: "text",
    of: function (m) {
      return m.key + " " + m.example + " " + m.merged.join(" ");
    },
  },
  {
    key: "filed",
    label: "Filed as",
    hint: "",
    kind: "text",
    group: true,
    of: function (m) {
      return m.line_item || m.filed;
    },
  },
  {
    key: "answer",
    label: "Decided",
    hint: "how its Transactions are decided",
    kind: "choice",
    choices: [
      ["every", "One Line Item for every Transaction"],
      ["ask", "Asked Transaction by Transaction"],
      ["none", "No standing answer"],
    ],
    of: function (m) {
      return m.answer || "none";
    },
  },
  {
    key: "owner",
    label: "Line Item",
    hint: "the Line Item its Transactions belong to",
    kind: "text",
    group: true,
    of: function (m) {
      return m.owner;
    },
  },
  {
    key: "tax",
    label: "Tax eligible",
    hint: "for merchants whose Transactions are asked",
    kind: "choice",
    choices: [
      ["yes", "Yes"],
      ["no", "No"],
      ["unsaid", "Not said yet"],
    ],
    of: function (m) {
      return m.taxUse ? m.taxEligible || "unsaid" : "";
    },
  },
  {
    key: "waiting",
    label: "Transactions waiting",
    hint: "this tax year's Transactions not yet marked tax eligible or not",
    kind: "choice",
    choices: [["yes", "To mark for taxes"]],
    of: function (m) {
      return merchantWaiting(m) ? "yes" : "";
    },
  },
  {
    key: "amount",
    label: "Total",
    hint: "50, >50, <20 or 20..100 dollars",
    kind: "amount",
    of: function (m) {
      return String(Math.abs(m.total));
    },
  },
];

/** How many of a merchant's lines of this tax year wait to be marked tax eligible or not: none once the merchant
 * itself is marked, in hand or saved, since its answer is every such line's. */
function merchantWaiting(m: MerchantAfter): number {
  return m.taxEligible ? 0 : m.taxWaiting;
}

function merchantLines(m: MerchantAfter) {
  return (m.lines === 1 ? "1 Transaction" : m.lines.toLocaleString("en-US") + " Transactions") + ", " + cents.format(m.total);
}

function drawMerchants(body: HTMLElement) {
  if (!merchantRows) {
    body.textContent = "Loading…";
    call(
      "getMerchants",
      [],
      function (rows) {
        merchantRows = rows;
        if (editTab === "merchants") redrawEditor();
      },
      "edit-body",
    );
    return;
  }
  masterDetail(body, {
    items: merchantsNow(),
    noun: "merchants",
    unit: ["merchant", "merchants"],
    fields: MERCHANT_FIELDS,
    key: function (m) {
      return m.key;
    },
    title: function (m) {
      return m.key;
    },
    sub: function (m) {
      var how =
        m.answer === "every"
          ? "Every Transaction: " + pretty(m.line_item)
          : m.answer === "ask"
            ? "Asked Transaction by Transaction"
            : m.filed
              ? "Mostly " + pretty(m.filed)
              : "";
      var waits = merchantWaiting(m);
      return [how, merchantLines(m), waits ? waits + (waits === 1 ? " Transaction" : " Transactions") + " to mark for taxes" : ""]
        .filter(Boolean)
        .join(" · ");
    },
    section: function (m) {
      return MERCHANT_ANSWERS[m.answer] || MERCHANT_ANSWERS[""];
    },
    staged: function (m) {
      return ["merchant", "owner", "payee", "merchant_merge", "tax_eligible", "merchant_type"]
        .map(function (kind) {
          return changeNote(kind + "|" + m.key);
        })
        .filter(Boolean)
        .join(" ");
    },
    empty:
      "Choose a merchant to change how its Transactions are decided, or to say it is the same merchant as another. " +
      "The list is every merchant with a Transaction since review began.",
    none: "No merchants yet: the list is written by the engine's next run.",
    detail: function (m, panel, done) {
      var how = el("span", MERCHANT_ANSWERS[m.answer] + (m.answer === "every" ? ": " + pretty(m.line_item) : ""));
      facts(panel, [
        ["Decided", unrunMark(how, m.unrun)],
        [
          "Transactions",
          m.lines ? merchantLines(m) + (m.open ? ", " + m.open + " waiting in review" : "") : "None since review began",
        ],
        [
          "Its answer decides",
          m.answer && m.byAnswer < m.lines
            ? m.byAnswer + " of them: a Transaction's own answer, a payee rule or an order history decides the rest"
            : "",
        ],
        ["Seen", m.first ? (m.first === m.last ? m.first : m.first + " to " + m.last) : ""],
        ["Mostly filed as", m.filed ? pretty(m.filed) + " (" + m.decided + ")" : ""],
        ["Line Item", m.owner ? pretty(m.owner) : ""],
        ["Seen as", m.example],
        ["Type", m.type ? pretty(m.type) : ""],
        ["Tax eligible", m.taxUse ? TAX_ELIGIBLE[m.taxEligible] || TAX_ELIGIBLE[""] : ""],
        ["Also counts", m.merged.join(", ")],
        ["Given over its Transactions' own answers", m.swept],
      ]);
      if (m.lines)
        panel.appendChild(
          button(
            "Find its Transactions in Search",
            function () {
              searchState.query = { text: {}, direction: "any", recurring: "any", oneOff: "any", split: "any", status: "any" };
              searchState.query.text.key = "^" + searchEscape(m.key);
              searchState.range = { unit: "all", days: 90, end: "today" } as SearchRange;
              searchState.groupBy = "";
              searchState.shown = SEARCH_PAGE;
              openPart("flows", "search");
            },
            "text",
          ),
        );
      section(
        panel,
        "How its Transactions are decided",
        "One Line Item for every Transaction, past and to come, or a question in Review for each Transaction.",
      ).appendChild(merchantAnswerForm(m, done));
      if (ownedTypes().length)
        section(
          panel,
          "Which Line Item its Transactions belong to",
          "For its Transactions of a type that asks, until a Transaction says otherwise.",
        ).appendChild(merchantOwnerForm(m, done));
      if (typeNames().length)
        section(
          panel,
          "What its Transactions are",
          "A type describes the thing bought, whatever Line Item paid. A Transaction can say otherwise.",
        ).appendChild(merchantTypeForm(m, done));
      if (m.taxUse)
        section(
          panel,
          "Tax eligible",
          "Whether what this merchant is paid counts as care for taxes: paid so the adults could work, and not an overnight camp. A Transaction can say otherwise on its own page.",
        ).appendChild(merchantTaxForm(m, done));
      merchantSame(panel, m, done);
      foldSections(panel, "merchant|" + m.key);
    },
  });
}

// How a merchant's lines are decided: every line one Line Item, each line asked about, or nothing standing.
// Going to line by line reopens the lines the one answer decided; going to one Line Item can be given over the
// lines answered one by one, so the whole history is filed the one way.
function merchantAnswerForm(m: MerchantAfter, done: () => void) {
  var form = el("form", null, "edit");
  var answer = field(
    form,
    "Its Transactions",
    choice(["every", "ask", "none"], m.answer || "none", {
      every: "Are all one Line Item",
      ask: "Are asked about one by one",
      none: "Have no standing answer",
    }),
  );
  var line_item = field(form, "Line Item", lineItemChoice(m.line_item, "(choose)"));
  var over = document.createElement("input");
  over.type = "checkbox";
  over.checked = m.answer === "ask";
  var overLabel = field(
    form,
    "Also the " + (m.byHand === 1 ? "1 Transaction" : m.byHand + " Transactions") + " answered one by one",
    over,
  ).closest("label");
  var note = el("p", "", "support");
  form.appendChild(note);
  var show = function () {
    var a = answer.value;
    (line_item.closest("label") as HTMLElement).hidden = a === "none";
    if (overLabel) (overLabel as HTMLElement).hidden = !(a === "every" && m.byHand > 0);
    note.textContent =
      a === "ask" && m.answer !== "ask"
        ? (m.byAnswer === 1 ? "The 1 Transaction" : "The " + m.byAnswer + " Transactions") +
          " its answer decides will each be asked about in Review after the next run. The Line Item stays as the guess."
        : a === "every" && m.byHand > 0
          ? over.checked
            ? "Every Transaction is filed under the Line Item, the ones answered one by one too. An answer given to a Transaction later still stands."
            : "Transactions answered one by one keep their answers."
          : a === "none" && m.answer
            ? "Its Transactions go back to the engine's own guess, and Review asks about the merchant when the guess is unsure."
            : "";
  };
  answer.addEventListener("change", show);
  over.addEventListener("change", show);
  show();
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  var target = "merchant|" + m.key;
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
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var a = answer.value;
    var sweep = a === "every" && m.byHand > 0 && over.checked;
    if (a === "every" && !line_item.value) {
      error.textContent = "Pick the Line Item.";
      return;
    }
    if (a === (m.answer || "none") && (a === "none" || line_item.value === m.line_item) && !sweep) {
      error.textContent = "Nothing changed.";
      return;
    }
    var edit: Edit = { kind: "merchant", key: m.key, answer: a };
    if (a !== "none" && line_item.value) edit.line_item = line_item.value;
    if (sweep) edit.sweep = "TRUE";
    stage(
      edit,
      "merchant " +
        m.key +
        ": " +
        (a === "every"
          ? "every Transaction " + pretty(line_item.value) + (sweep ? ", the Transactions answered one by one too" : "")
          : a === "ask"
            ? "asked Transaction by Transaction"
            : "no standing answer"),
    );
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// What a merchant's lines are (linetypes.py): one of the household's types, or none of its own.
function merchantTypeForm(m: MerchantAfter, done: () => void) {
  var form = el("form", null, "edit");
  var pick = field(form, "Its Transactions are", typeChoice(m.type, "(no type of its own)"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    if (pick.value === m.type) {
      error.textContent = "Nothing changed.";
      return;
    }
    stage(
      { kind: "merchant_type", key: m.key, type: pick.value },
      "merchant " + m.key + ": " + (pick.value ? "its Transactions are " + pretty(pick.value) : "no type of its own"),
    );
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

var TAX_ELIGIBLE: Record<string, string> = { yes: "Yes", no: "No", "": "Not said yet" };

// Whether a merchant's lines count for taxes where that is asked (taxuse.py): yes, no, or not said.
function merchantTaxForm(m: MerchantAfter, done: () => void) {
  var form = el("form", null, "edit");
  var said = field(form, "Tax eligible", choice(["", "yes", "no"], m.taxEligible, TAX_ELIGIBLE));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    if (said.value === m.taxEligible) {
      error.textContent = "Nothing changed.";
      return;
    }
    stage(
      { kind: "tax_eligible", key: m.key, eligible: said.value },
      "merchant " +
        m.key +
        ": " +
        (said.value === "yes" ? "tax eligible" : said.value === "no" ? "not tax eligible" : "tax eligibility not said"),
    );
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// Who a merchant's lines of an owned type are for (the owner edit Review makes); blank asks again.
function merchantOwnerForm(m: MerchantAfter, done: () => void) {
  var form = el("form", null, "edit");
  var who = field(form, "Line Item", ownerChoice(m.owner, "(ask in Review)"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    if (who.value === m.owner) {
      error.textContent = "Nothing changed.";
      return;
    }
    stage(
      { kind: "owner", key: m.key, owner: who.value },
      "every " + m.key + " Transaction: " + (who.value ? "for " + pretty(who.value) : "its Line Item is asked again"),
    );
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// The same merchant under several keys: the keys counted under this one, each split off again with a tap, and
// a picker to count this one under another.
function merchantSame(panel: HTMLElement, m: MerchantAfter, done: () => void) {
  var box = section(
    panel,
    "The same merchant",
    "Keys that are one merchant count under one of them everywhere: one question in Review, one answer, one recurring charge.",
  );
  if (m.merged.length) {
    var list = el("ul", null, "merged-keys");
    m.merged.forEach(function (key) {
      var li = el("li");
      li.appendChild(el("span", key));
      li.appendChild(
        button(
          "Split off",
          function () {
            stage({ kind: "merchant_merge", key: key, same_as: "" }, "merchant " + key + ": on its own");
            done();
          },
          "text",
        ),
      );
      list.appendChild(li);
    });
    box.appendChild(list);
  }
  var form = el("form", null, "edit");
  var others = merchantsNow()
    .map(function (o) {
      return o.key;
    })
    .filter(function (k) {
      return k !== m.key;
    })
    .sort();
  var into = field(form, "Count " + m.key + " under", choice([""].concat(others), "", { "": "(choose a merchant)" }));
  typeToChoose(into);
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var merge = el("button", "Merge", "filled");
  merge.type = "submit";
  actions.appendChild(merge);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    if (!into.value) {
      error.textContent = "Choose the merchant it is the same as.";
      return;
    }
    stage({ kind: "merchant_merge", key: m.key, same_as: into.value }, "merchant " + m.key + ": the same as " + into.value);
    selected[editTab] = into.value;
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
}
