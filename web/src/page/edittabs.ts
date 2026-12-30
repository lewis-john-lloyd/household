// Transactions' parts: review, payee rules, Line Items, settings, withholding, duplicates.

// --- the tabs ---------------------------------------------------------------------------------------
// A merchant question split into its lines leaves the list once each of those lines has a Line Item
// waiting to be saved; undoing one brings the question back. splits: question key -> its open line ids.
var splits: Record<string, string[]> = {};
function splitAnswered(r: Row) {
  var ids = splits[r.key];
  var field = reviewWho(r) ? "owner" : "line_item";
  return !!(
    ids &&
    ids.length &&
    ids.every(function (id) {
      return edited("line|" + id + "|" + field);
    })
  );
}

// A question that asks who a line of an owned type was for (owners.py), not what it is: a merchant's lines
// ("owner") or one line ("owner_line"). Its key is "who:" and the merchant's key or the line's id.
function reviewWho(r: Row) {
  return r.kind === "owner" || r.kind === "owner_line";
}
function whoKey(r: Row) {
  return r.key.replace(/^who:/, "");
}
function reviewOne(r: Row) {
  return r.kind === "line" || r.kind === "owner_line";
}

// --- Review -----------------------------------------------------------------------------------------
// Answering is meant to go quickly: the model's guess is already chosen, Enter keeps the answer and opens the
// next question that has none, and a single line is answered from what the question itself says, with no
// wait for the server. The last answer kept can be taken back from the question that follows it.
var reviewFocus = false; // the next draw puts the cursor on the answer: set when an answer moved on to a question
var reviewKept: { targets: string[]; words: string; key: string } | null = null; // the last answer, for its undo

function reviewTarget(r: Row) {
  if (r.kind === "owner_line") return "line|" + whoKey(r) + "|owner";
  if (r.kind === "owner") return "owner|" + whoKey(r).toUpperCase();
  return r.kind === "line" ? "line|" + r.key + "|line_item" : "payee|" + r.key.toUpperCase();
}

function reviewAnswered(r: Row) {
  return !!edited(reviewTarget(r)) || (!reviewOne(r) && splitAnswered(r));
}

function reviewOpen() {
  return editor!.review.filter(function (r) {
    return reviewOne(r) || !splitAnswered(r);
  });
}

/** The question to answer after this one: the next in the list with no answer, from the top again if need be. */
function reviewNext(key: string): string | null {
  var open = reviewOpen();
  var at = open.findIndex(function (r) {
    return r.key === key;
  });
  for (var i = 1; i <= open.length; i++) {
    var r = open[(at + i) % open.length];
    if (r.key !== key && !reviewAnswered(r)) return r.key;
  }
  return null;
}

function reviewMoveOn(key: string, done: () => void) {
  selected[editTab] = reviewNext(key);
  reviewFocus = true;
  done();
}

/** A single line's text without what a store's order history added after it ("| maybe: ..."). */
function reviewText(r: Row) {
  return String(r.example || "")
    .split(" | ")[0]
    .trim();
}

// Lines asked about one by one that read the same but for their numbers (a payment app's lines differ only
// in a reference), from the same account: offered beside the line being answered, to be given its answer too.
function reviewShape(r: Row) {
  return (
    reviewText(r)
      .replace(/[\d*#]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toUpperCase() +
    "|" +
    r.accounts
  );
}

function reviewAlike(r: Row): Row[] {
  var shape = reviewShape(r);
  return editor!.review.filter(function (q) {
    return q.kind === "line" && q.key !== r.key && !reviewAnswered(q) && reviewShape(q) === shape;
  });
}

// The answer's control: the usual list of Line Items, the guess chosen. Typing a Line Item's first letters
// picks it, Enter keeps the answer and Shift+Enter passes to the next question.
function reviewPick(form: HTMLFormElement, label: string, value: string, skip: () => void, control?: HTMLSelectElement) {
  var pick = field(form, label, control || lineItemChoice(value));
  pick.onkeydown = function (e) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (e.shiftKey) skip();
    else form.requestSubmit();
  };
  if (reviewFocus) {
    reviewFocus = false;
    setTimeout(function () {
      pick.focus();
    }, 0);
  }
  return pick;
}

function reviewActions(form: HTMLFormElement, r: Row, done: () => void, more: HTMLElement[]) {
  var target = reviewTarget(r);
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  if (reviewNext(r.key))
    actions.appendChild(
      button(
        "Answer later",
        function () {
          reviewMoveOn(r.key, done); // nothing kept: the question stays in the list
        },
        "text",
      ),
    );
  if (edited(target))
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
  more.forEach(function (b) {
    actions.appendChild(b);
  });
  form.appendChild(actions);
  form.appendChild(
    el(
      "p",
      "Enter keeps the answer and opens the next question; Shift+Enter leaves this one in the list for later.",
      "support keys",
    ),
  );
  return keep;
}

// The answer just kept, with its undo, in the list's head beside the count, so it reads as the queue's last
// answer and not as part of the question now open. On a phone the list is hidden under the open question, so a
// copy says the same at the question's top, named as the previous one (CSS shows one or the other).
function reviewLast(panel: HTMLElement, done: () => void, where: "list" | "phone" = "list") {
  var kept = reviewKept;
  if (
    !kept ||
    !kept.targets.every(function (t) {
      return !!staged[t];
    })
  )
    return;
  var p = el("p", (where === "phone" ? "Previous question kept: " : "Kept: ") + kept.words + ". ", "review-kept " + where);
  p.setAttribute("role", "status");
  p.appendChild(
    button(
      "Undo",
      function () {
        kept!.targets.forEach(unstage);
        selected[editTab] = kept!.key;
        reviewKept = null;
        reviewFocus = true;
        done();
      },
      "text",
    ),
  );
  if (where === "list") panel.insertBefore(p, panel.querySelector(".md-filter, .search-bar"));
  else panel.appendChild(p);
}

function reviewKeep(r: Row, edits: { edit: Edit; text: string }[], words: string, done: () => void) {
  var targets = edits.map(function (e) {
    return stage(e.edit, e.text);
  });
  reviewKept = { targets: targets, words: words, key: r.key };
  reviewMoveOn(r.key, done);
}

// What a long review is found by: the merchant, the Line Item guessed, the account, the amount, and the kind of
// question; grouping by the guess answers a run of alike questions together.
var REVIEW_FIELDS: ListField<Row>[] = [
  {
    key: "merchant",
    label: "Merchant",
    hint: "what the bank calls it",
    kind: "text",
    of: function (r) {
      return reviewOne(r) ? r.example : whoKey(r);
    },
  },
  {
    key: "guess",
    label: "Guess",
    hint: "the Line Item guessed",
    kind: "text",
    group: true,
    of: function (r) {
      return r.guess || "";
    },
  },
  {
    key: "account",
    label: "Account",
    hint: "",
    kind: "text",
    group: true,
    of: function (r) {
      return r.accounts || "";
    },
  },
  {
    key: "amount",
    label: "Amount",
    hint: "50, >50, <20 or 20..100 dollars, in or out",
    kind: "amount",
    of: function (r) {
      return r.total || "0";
    },
  },
  {
    key: "asks",
    label: "Asks for",
    hint: "a Line Item, or which Line Item",
    kind: "choice",
    group: true,
    choices: [
      ["line_item", "A Line Item"],
      ["owner", "A Line Item"],
    ],
    of: function (r) {
      return reviewWho(r) ? "owner" : "line_item";
    },
  },
  {
    key: "kind",
    label: "Kind",
    hint: "a merchant, a single Transaction, or which Line Item something belongs to",
    kind: "choice",
    group: true,
    choices: [
      ["payee", "Merchant"],
      ["line", "Single Transaction"],
      ["owner", "Which Line Item"],
    ],
    of: function (r) {
      return reviewWho(r) ? "owner" : r.kind === "line" ? "line" : "payee";
    },
  },
];

function drawReview(body: HTMLElement) {
  var open = reviewOpen();
  var answered = open.filter(reviewAnswered).length;
  var advanced = reviewFocus; // an answer or a skip brought this draw: on a phone the next question stays open
  masterDetail(body, {
    items: open,
    noun: "questions" + (answered ? ", " + answered.toLocaleString() + " answered" : ""),
    unit: ["question", "questions"],
    open: advanced,
    fields: REVIEW_FIELDS,
    key: function (r) {
      return r.key;
    },
    title: function (r) {
      return reviewOne(r) ? r.example : whoKey(r);
    },
    sub: function (r) {
      return (
        (reviewOne(r) ? "one Transaction, " + r.first : r.lines === "1" ? "1 Transaction" : r.lines + " Transactions") +
        ", " +
        cents.format(Number(r.total) || 0) +
        (reviewWho(r) ? ", " + pretty(r.guessed_by) : r.guess ? ", guess " + r.guess : "")
      );
    },
    section: function (r) {
      return reviewWho(r) ? "Which Line Item" : r.kind === "line" ? "Single Transactions" : "Merchants";
    },
    staged: function (r) {
      return changeNote(reviewTarget(r));
    },
    empty:
      "Choose a question on the left to answer it. A merchant is answered once for all its Transactions; a single Transaction can also be split. " +
      "Each answer opens the next question, so Enter after Enter goes through the list.",
    none: "No questions: every Transaction is filed.",
    detail: function (r, panel, done) {
      reviewLast(panel, done, "phone");
      if (reviewWho(r)) reviewWhose(r, panel, done);
      else if (r.kind === "line") reviewLine(r, panel, done);
      else reviewMerchant(r, panel, done);
    },
  });
  var head = body.querySelector<HTMLElement>(".md-head");
  if (head) reviewLast(head, redrawEditor);
  if (advanced && !selected[editTab] && open.length) {
    // the last question was answered: say so where the next one would have been
    var panel = body.querySelector<HTMLElement>(".md-detail");
    var wrap = body.querySelector<HTMLElement>(".md");
    if (panel && wrap) {
      panel.textContent = "";
      panel.appendChild(
        button(
          "Back to the list",
          function () {
            wrap!.classList.remove("showing");
          },
          "text md-back",
        ),
      );
      panel.appendChild(el("h2", "Every question has an answer", "md-heading"));
      reviewLast(panel, redrawEditor, "phone");
      panel.appendChild(
        el("p", "Save the changes below; the next run of the engine applies them and asks about whatever is new.", "support"),
      );
      wrap.classList.add("showing"); // on a phone, said where the next question would have been
    }
    reviewFocus = false;
  }
}

function reviewMerchant(r: Row, panel: HTMLElement, done: () => void) {
  facts(panel, [
    ["Transactions", r.lines],
    ["Total", cents.format(Number(r.total) || 0)],
    ["Dates", r.first === r.last ? r.first : r.first + " to " + r.last],
    ["Accounts", r.accounts],
    ["Spelled", r.example],
    ["Guess", r.guess ? r.guess + " (" + r.guessed_by + ")" : ""],
  ]);
  if (r.note) panel.appendChild(el("p", r.note, "error"));
  var target = reviewTarget(r);
  var now = edited(target) ? edited(target)!.edit : null;
  var form = el("form", null, "edit");
  var key = field(form, "Merchant (shorten it to cover more spellings)", textInput(now ? (now.key as string) : r.key, "wide"));
  var pick = reviewPick(form, "Line Item", now ? (now.line_item as string) : r.guess, function () {
    reviewMoveOn(r.key, done);
  });
  // whom the answer is for: the merchant, now and later, or only the lines asked about now
  var scope = el("fieldset", null, "review-scope");
  scope.appendChild(el("legend", "This answer is for"));
  var n = Number(r.lines) || 0;
  var scopes: [string, string][] = [
    ["merchant", "Every " + r.key + " Transaction, now and later"],
    [
      "lines",
      (n === 1 ? "Only this Transaction" : "Only these " + n + " Transactions") + "; the next one from it is asked about again",
    ],
    [
      "ask",
      (n === 1 ? "This Transaction" : "These " + n + " Transactions") + ", and ask about each of its Transactions from now on",
    ],
  ];
  var radios = scopes.map(function (s, i) {
    var label = el("label");
    var radio = el("input") as HTMLInputElement;
    radio.type = "radio";
    radio.name = "review-scope";
    radio.value = s[0];
    radio.checked = i === 0;
    radio.onchange = function () {
      key.disabled = s[0] !== "merchant"; // a merchant's spelling matters only to an answer for the merchant
    };
    label.appendChild(radio);
    label.appendChild(document.createTextNode(" " + s[1]));
    scope.appendChild(label);
    return radio;
  });
  form.appendChild(scope);
  var error = el("div", "", "error");
  form.onsubmit = function (e) {
    e.preventDefault();
    if (!radios[0].checked) {
      if (!pick.value) {
        error.textContent = "Choose a Line Item.";
        return;
      }
      reviewOnlyLines(r, pick.value, error, done, radios[2].checked);
      return;
    }
    if (!pick.value || !key.value.trim()) {
      error.textContent = "Give the merchant and a Line Item.";
      return;
    }
    unstage(target);
    var words = "every " + key.value.trim() + " Transaction: " + pretty(pick.value);
    reviewKeep(r, [{ edit: { kind: "payee", key: key.value.trim(), line_item: pick.value }, text: words }], words, done);
  };
  reviewActions(form, r, done, [
    button(
      "Split into its Transactions",
      function () {
        form.remove();
        splitIntoLines(r, panel, done);
      },
      "text",
    ),
  ]);
  form.appendChild(error);
  panel.appendChild(form);
}

// One line, answered from what its question says. Lines that read the same can be ticked to take the same
// answer; the whole line (its split, note and flags) opens below when asked for.
function reviewLine(r: Row, panel: HTMLElement, done: () => void) {
  facts(panel, [
    ["Date", r.first],
    ["Amount", cents.format(Number(r.total) || 0)],
    ["Account", r.accounts],
    ["Bank's text", r.example],
    ["Guess", r.guess ? r.guess + (r.confidence ? " (" + Math.round(Number(r.confidence) * 100) + "% sure)" : "") : ""],
    ["Asked by itself", /^model$|^$/.test(r.guessed_by) ? "" : r.guessed_by],
  ]);
  if (r.note) panel.appendChild(el("p", r.note, "error"));
  var target = reviewTarget(r);
  var now = edited(target) ? edited(target)!.edit : null;
  var form = el("form", null, "edit");
  var pick = reviewPick(form, "Line Item", now ? (now.value as string) : r.guess, function () {
    reviewMoveOn(r.key, done);
  });
  // what the money was for, kept on the line itself (its note), for this line alone
  var noted = edited("line|" + r.key + "|note");
  var note = field(form, "Note (what it was for)", textInput(noted ? String(noted.edit.value) : "", "wide"));
  note.onkeydown = function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      form.requestSubmit();
    }
  };
  var alike = reviewAlike(r);
  var ticks: [Row, HTMLInputElement][] = [];
  var error = el("div", "", "error");
  var keep: HTMLButtonElement;
  function count() {
    var n = ticks.filter(function (t) {
      return t[1].checked;
    }).length;
    keep.textContent = n ? "Keep for " + (n + 1) + " Transactions" : "Keep";
  }
  if (alike.length) {
    var same = el("fieldset", null, "review-alike");
    same.appendChild(
      el("legend", alike.length === 1 ? "1 more Transaction reads the same" : alike.length + " more Transactions read the same"),
    );
    same.appendChild(
      el("p", "From the same account, differing only in their numbers. Tick the ones this answer is also for.", "support"),
    );
    var quick = el("div", null, "actions");
    var tick = function (which: (q: Row) => boolean) {
      return function () {
        ticks.forEach(function (t) {
          t[1].checked = which(t[0]);
        });
        count();
      };
    };
    var guessed = alike.filter(function (q) {
      return q.guess === r.guess;
    });
    quick.appendChild(
      button(
        "All " + alike.length,
        tick(function () {
          return true;
        }),
        "small",
      ),
    );
    if (r.guess && guessed.length && guessed.length < alike.length)
      quick.appendChild(
        button(
          "The " + guessed.length + " guessed " + r.guess,
          tick(function (q) {
            return q.guess === r.guess;
          }),
          "small",
        ),
      );
    quick.appendChild(
      button(
        "None",
        tick(function () {
          return false;
        }),
        "small",
      ),
    );
    same.appendChild(quick);
    var list = el("ul", null, "review-alike-list");
    alike.forEach(function (q) {
      var box = document.createElement("input");
      box.type = "checkbox";
      box.onchange = count;
      var l = el("label");
      l.appendChild(box);
      l.appendChild(
        document.createTextNode(
          " " + q.first + ", " + cents.format(Number(q.total) || 0) + (q.guess ? ", guess " + q.guess : ""),
        ),
      );
      list.appendChild(el("li")).appendChild(l);
      ticks.push([q, box]);
    });
    same.appendChild(list);
    form.appendChild(same);
  }
  form.onsubmit = function (e) {
    e.preventDefault();
    if (!pick.value) {
      error.textContent = "Choose a Line Item.";
      return;
    }
    var rows = [r].concat(
      ticks
        .filter(function (t) {
          return t[1].checked;
        })
        .map(function (t) {
          return t[0];
        }),
    );
    var edits = rows.map(function (q) {
      return {
        edit: { kind: "line", txn_id: q.key, field: "line_item", value: pick.value } as Edit,
        text: reviewText(q) + " " + q.first + ": " + pretty(pick.value),
      };
    });
    if (note.value.trim())
      edits.push({
        edit: { kind: "line", txn_id: r.key, field: "note", value: note.value.trim() } as Edit,
        text: reviewText(r) + " " + r.first + ": note " + note.value.trim(),
      });
    var words =
      rows.length > 1
        ? rows.length + " Transactions reading " + reviewText(r) + ": " + pretty(pick.value)
        : reviewText(r) + " " + r.first + ": " + pretty(pick.value);
    reviewKeep(r, edits, words, done);
  };
  keep = reviewActions(form, r, done, [
    button(
      "Open the whole Transaction",
      function () {
        form.remove();
        loadTransaction(r.key, panel, done);
      },
      "text",
    ),
  ]);
  form.appendChild(error);
  panel.appendChild(form);
}

// A merchant question's lines, each with its own Line Item: the answers are line edits, so the merchant
// stays unanswered and its later lines are asked again. With every line answered the question leaves
// the list (splits); with some left on (choose) it stays, for the rest.
// A merchant's open lines, less those asked about one by one (they are questions of their own).
function reviewLinesOf(r: Row, then: (lines: ReviewLine[]) => void, failed: (why: string) => void) {
  var who = reviewWho(r);
  var alone = editor!.review
    .filter(function (q) {
      return q.kind === (who ? "owner_line" : "line");
    })
    .map(whoKey);
  ask(
    "getReviewLines",
    who ? [whoKey(r), true] : [r.key],
    function (lines) {
      then(
        lines.filter(function (l) {
          return alone.indexOf(l.id) < 0;
        }),
      );
    },
    function (e) {
      failed(String((e && e.message) || e));
    },
  );
}

// Who a line of an owned type was for. What it is has been settled (a meal out, a hotel night); the answer is
// the line item that pays. A merchant's answer stands for its lines from now on, or covers only the lines
// asked about, or each line gets its own; one line can be tagged with an event in the same step.
function reviewWhose(r: Row, panel: HTMLElement, done: () => void) {
  var one = r.kind === "owner_line";
  var name = whoKey(r);
  facts(
    panel,
    one
      ? [
          ["Date", r.first],
          ["Amount", cents.format(Number(r.total) || 0)],
          ["Account", r.accounts],
          ["Bank's text", r.example],
          ["What it is", pretty(r.guessed_by)],
        ]
      : [
          ["Transactions", r.lines],
          ["Total", cents.format(Number(r.total) || 0)],
          ["Dates", r.first === r.last ? r.first : r.first + " to " + r.last],
          ["Accounts", r.accounts],
          ["Spelled", r.example],
          ["What it is", pretty(r.guessed_by)],
        ],
  );
  if (r.note) panel.appendChild(el("p", r.note, "error"));
  var target = reviewTarget(r);
  var now = edited(target) ? edited(target)!.edit : null;
  var form = el("form", null, "edit");
  var held = now ? String(one ? now.value : now.owner) : "";
  var pick = reviewPick(
    form,
    "Which Line Item?",
    held,
    function () {
      reviewMoveOn(r.key, done);
    },
    ownerChoice(held),
  );
  var chips = ownerChips(pick, function () {
    form.requestSubmit();
  });
  if (chips) form.insertBefore(chips, form.firstChild);
  var tagged = one ? edited("line|" + name + "|event") : null;
  var event = one
    ? field(form, "Part of an event (optional)", eventChoice(r.first, tagged ? String(tagged.edit.value) : ""))
    : null;
  var n = Number(r.lines) || 0;
  var radios: HTMLInputElement[] = [];
  if (!one) {
    var scope = el("fieldset", null, "review-scope");
    scope.appendChild(el("legend", "This answer is for"));
    (
      [
        ["merchant", "Every " + name + " Transaction, now and later"],
        [
          "lines",
          (n === 1 ? "Only this Transaction" : "Only these " + n + " Transactions") +
            "; the next one from it is asked about again",
        ],
      ] as [string, string][]
    ).forEach(function (s, i) {
      var label = el("label");
      var radio = el("input") as HTMLInputElement;
      radio.type = "radio";
      radio.name = "review-scope";
      radio.value = s[0];
      radio.checked = i === 0;
      label.appendChild(radio);
      label.appendChild(document.createTextNode(" " + s[1]));
      scope.appendChild(label);
      radios.push(radio);
    });
    form.appendChild(scope);
  }
  var error = el("div", "", "error");
  form.onsubmit = function (e) {
    e.preventDefault();
    if (!pick.value) {
      error.textContent = "Choose the Line Item.";
      return;
    }
    var owner = pick.value;
    if (one) {
      var edits = [
        {
          edit: { kind: "line", txn_id: name, field: "owner", value: owner } as Edit,
          text: reviewText(r) + " " + r.first + ": for " + pretty(owner),
        },
      ];
      if (event && event.value)
        edits.push({
          edit: { kind: "line", txn_id: name, field: "event", value: event.value } as Edit,
          text: reviewText(r) + " " + r.first + ": part of " + eventName(event.value),
        });
      reviewKeep(r, edits, reviewText(r) + " " + r.first + ": for " + pretty(owner), done);
      return;
    }
    if (radios[0].checked) {
      unstage(target);
      var words = "every " + name + " Transaction: for " + pretty(owner);
      reviewKeep(r, [{ edit: { kind: "owner", key: name, owner: owner }, text: words }], words, done);
      return;
    }
    error.textContent = "Getting its Transactions…";
    reviewLinesOf(
      r,
      function (lines) {
        if (!lines.length) {
          error.textContent = "No Transactions of " + name + " are waiting in the latest compute.";
          return;
        }
        error.textContent = "";
        var next = reviewNext(r.key);
        unstage(target);
        var targets = lines.map(function (l) {
          return stage(
            { kind: "line", txn_id: l.id, field: "owner", value: owner },
            l.payee + " " + l.date + ": for " + pretty(owner),
          );
        });
        splits[r.key] = lines.map(function (l) {
          return l.id;
        });
        var which = lines.length === 1 ? "the " + name + " Transaction" : "the " + lines.length + " " + name + " Transactions";
        reviewKept = { targets: targets, words: which + " only: for " + pretty(owner), key: r.key };
        selected[editTab] = next;
        reviewFocus = true;
        done();
      },
      function (why) {
        error.textContent = "Could not get its Transactions: " + why;
      },
    );
  };
  reviewActions(
    form,
    r,
    done,
    one
      ? [
          button(
            "Open the whole Transaction",
            function () {
              form.remove();
              loadTransaction(name, panel, done);
            },
            "text",
          ),
        ]
      : [
          button(
            "Answer each Transaction",
            function () {
              form.remove();
              whoseLines(r, panel, done);
            },
            "text",
          ),
        ],
  );
  form.appendChild(error);
  panel.appendChild(form);
}

// A merchant's lines waiting for an owner, each given its own, and an event where it was part of one. A line
// left on (choose) stays a question.
function whoseLines(r: Row, panel: HTMLElement, done: () => void) {
  var name = whoKey(r);
  var box = el("div", "Loading its Transactions…", "support");
  box.id = "split-lines";
  panel.appendChild(box);
  reviewLinesOf(
    r,
    function (lines) {
      box.textContent = "";
      box.className = "";
      if (!lines.length) {
        empty(box, "No Transactions of " + name + " are waiting in the latest compute.");
        return;
      }
      section(
        box,
        lines.length === 1 ? "1 Transaction" : lines.length + " Transactions",
        "Say which Line Item each Transaction belongs to, and the event it was part of if any; a Transaction left on (choose) stays a question.",
      );
      var form = el("form", null, "edit");
      // each line its facts on one row and its two answers under them, so a phone shows both
      var table = el("div", null, "whose-lines");
      var picks = lines.map(function (l) {
        var row = el("div", null, "whose-line");
        var what = el("div", null, "whose-what");
        what.appendChild(el("span", l.date));
        what.appendChild(el("span", l.payee, "whose-payee"));
        what.appendChild(el("span", cents.format(l.amount), "num"));
        row.appendChild(what);
        var answers = el("div", null, "whose-answers");
        var now = edited("line|" + l.id + "|owner");
        var pick = ownerChoice(now ? String(now.edit.value) : "");
        pick.setAttribute("aria-label", "Which Line Item for " + l.payee + " on " + l.date);
        answers.appendChild(pick);
        var tag = edited("line|" + l.id + "|event");
        var event = eventChoice(l.date, tag ? String(tag.edit.value) : "");
        event.setAttribute("aria-label", "Event " + l.payee + " on " + l.date + " was part of");
        answers.appendChild(event);
        row.appendChild(answers);
        table.appendChild(row);
        return { line: l, pick: pick, event: event };
      });
      form.appendChild(table);
      var error = el("div", "", "error");
      var actions = el("div", null, "actions");
      actions.appendChild(
        button(
          "Keep",
          function () {
            var chosen = picks.filter(function (p) {
              return p.pick.value;
            });
            if (!chosen.length) {
              error.textContent = "Say the Line Item for at least one Transaction.";
              return;
            }
            chosen.forEach(function (p) {
              var l = p.line;
              stage(
                { kind: "line", txn_id: l.id, field: "owner", value: p.pick.value },
                l.payee + " " + l.date + ": for " + pretty(p.pick.value),
              );
              if (p.event.value)
                stage(
                  { kind: "line", txn_id: l.id, field: "event", value: p.event.value },
                  l.payee + " " + l.date + ": part of " + eventName(p.event.value),
                );
            });
            splits[r.key] = lines.map(function (l) {
              return l.id;
            });
            if (splitAnswered(r)) selected[editTab] = null;
            done();
          },
          "filled",
        ),
      );
      form.appendChild(actions);
      form.appendChild(error);
      box.appendChild(form);
    },
    function (why) {
      box.textContent = "Could not get its Transactions: " + why;
      box.className = "error";
    },
  );
}

// A payee rule's pattern for a merchant's key: its words in order, whatever stands between them in the bank's
// text ("AV KL RF" finds "PAYPAL *AV-KL-RF-GL"), as whole words.
function reviewKeyPattern(key: string) {
  return (
    "\\b" +
    key
      .trim()
      .split(/\s+/)
      .map(function (w) {
        return w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      })
      .join("\\W*") +
    "\\b"
  );
}

// A merchant's answer for its lines asked about now, and not for the merchant: each line gets the Line Item as
// a line's own correction, so the merchant's next line is asked about again. With ask, a payee rule that asks
// about each of the merchant's lines from today, the Line Item its guess, so it is never answered for the
// merchant as a whole.
function reviewOnlyLines(r: Row, line_item: string, error: HTMLElement, done: () => void, ask?: boolean) {
  error.textContent = "Getting its Transactions…";
  reviewLinesOf(
    r,
    function (lines) {
      if (!lines.length) {
        error.textContent = "No open Transactions for " + r.key + " in the latest compute.";
        return;
      }
      error.textContent = "";
      var next = reviewNext(r.key); // before its lines are answered and the question leaves the list
      unstage(reviewTarget(r));
      var targets = lines.map(function (l) {
        return stage(
          { kind: "line", txn_id: l.id, field: "line_item", value: line_item },
          l.payee + " " + l.date + ": " + pretty(line_item),
        );
      });
      splits[r.key] = lines.map(function (l) {
        return l.id;
      });
      var which = lines.length === 1 ? "the " + r.key + " Transaction" : "the " + lines.length + " " + r.key + " Transactions";
      var words = which + " only: " + pretty(line_item);
      if (ask) {
        var pattern = reviewKeyPattern(r.key);
        var held = editor!.payeeRules.filter(function (p) {
          return p.pattern === pattern;
        })[0];
        targets.push(
          stage(
            {
              kind: "payee_rule",
              pattern: pattern,
              line_item: line_item,
              effective: today(),
              precedence: held ? held.precedence : "",
              ask: "TRUE",
              was: held ? ruleWas(held) : null,
            },
            "payee rule " + pattern + ": asks about each Transaction, guessing " + pretty(line_item),
          ),
        );
        words = which + ": " + pretty(line_item) + ", and each of its Transactions asked about from now on";
      }
      reviewKept = { targets: targets, words: words, key: r.key };
      selected[editTab] = next;
      reviewFocus = true;
      done();
    },
    function (why) {
      error.textContent = "Could not get its Transactions: " + why;
    },
  );
}

function splitIntoLines(r: Row, panel: HTMLElement, done: () => void) {
  var box = el("div", "Loading its Transactions…", "support");
  box.id = "split-lines";
  panel.appendChild(box);
  var alone = editor!.review
    .filter(function (q) {
      return q.kind === "line";
    })
    .map(function (q) {
      return q.key;
    });
  call(
    "getReviewLines",
    [r.key],
    function (lines) {
      box.textContent = "";
      box.className = "";
      lines = lines.filter(function (l) {
        return alone.indexOf(l.id) < 0;
      });
      if (!lines.length) {
        empty(box, "No open Transactions for " + r.key + " in the latest compute.");
        return;
      }
      section(
        box,
        lines.length === 1 ? "1 Transaction" : lines.length + " Transactions",
        "Give each Transaction its own Line Item; a Transaction left on (choose) stays a question.",
      );
      var form = el("form", null, "edit");
      var table = el("table", null, "split-lines");
      var picks = lines.map(function (l) {
        var row = el("tr");
        cell(row, l.date);
        cell(row, l.payee);
        cell(row, l.account);
        cell(row, cents.format(l.amount), "num");
        var now = edited("line|" + l.id + "|line_item");
        var pick = lineItemChoice(now ? (now.edit.value as string) : r.guess || "");
        pick.setAttribute("aria-label", "Line Item for " + l.payee + " on " + l.date);
        row.appendChild(el("td")).appendChild(pick);
        table.appendChild(row);
        return [l, pick] as [ReviewLine, HTMLSelectElement];
      });
      form.appendChild(table);
      var error = el("div", "", "error");
      var actions = el("div", null, "actions");
      actions.appendChild(
        button(
          "Keep",
          function () {
            var chosen = picks.filter(function (p) {
              return p[1].value;
            });
            if (!chosen.length) {
              error.textContent = "Choose a Line Item for at least one Transaction.";
              return;
            }
            chosen.forEach(function (p) {
              var l = p[0];
              stage(
                { kind: "line", txn_id: l.id, field: "line_item", value: p[1].value },
                l.payee + " " + l.date + ": " + pretty(p[1].value),
              );
            });
            splits[r.key] = lines.map(function (l) {
              return l.id;
            });
            if (splitAnswered(r)) selected[editTab] = null; // its question is gone, so nothing stays open
            done();
          },
          "filled",
        ),
      );
      form.appendChild(actions);
      form.appendChild(error);
      box.appendChild(form);
    },
    "split-lines",
  );
}

// What a long list of payee rules is found by.
var RULE_FIELDS: ListField<Row>[] = [
  {
    key: "pattern",
    label: "Pattern",
    hint: "what the rule matches",
    kind: "text",
    of: function (r) {
      return r.pattern;
    },
  },
  {
    key: "line_item",
    label: "Line Item",
    hint: "",
    kind: "text",
    group: true,
    of: function (r) {
      return r.line_item || "";
    },
  },
  {
    key: "asks",
    label: "Asks each Transaction",
    hint: "yes or no",
    kind: "choice",
    choices: [
      ["yes", "Yes"],
      ["no", "No"],
    ],
    of: function (r) {
      return r.ask === "TRUE" ? "yes" : "no";
    },
  },
];

function drawRules(body: HTMLElement) {
  masterDetail(body, {
    items: editor!.payeeRules,
    noun: "payee rules",
    unit: ["rule", "rules"],
    fields: RULE_FIELDS,
    key: function (r) {
      return r.pattern;
    },
    title: function (r) {
      return r.pattern;
    },
    sub: function (r) {
      return (r.line_item || "no guess") + (r.ask === "TRUE" ? ", asks each Transaction" : "") + ", since " + r.effective;
    },
    section: function (r) {
      return r.status === "stopped" ? "Stopped" : "In force";
    },
    staged: function (r) {
      return changeNote("payee_rule|" + r.pattern);
    },
    empty: "Choose a payee rule to change or stop it.",
    add: [
      {
        label: "New payee rule",
        form: function (panel, done) {
          panel.appendChild(ruleForm(null, done));
        },
      },
    ],
    detail: function (r, panel, done) {
      facts(panel, [
        ["Line Item", r.line_item || "(none)"],
        ["Precedence", r.precedence],
        ["Since", r.effective],
        ["Asks each Transaction", r.ask === "TRUE" ? "yes" : "no"],
        ["Status", r.status],
      ]);
      section(panel, "Change the rule").appendChild(ruleForm(r, done));
      foldSections(panel, "rule|" + r.pattern);
    },
  });
}

// The Groups the settings are listed under, in the engine's order (settings.GROUPS); one with no Group yet
// (a run before Groups were published) falls under Other.
var SETTING_GROUPS = [
  "Pay and withholding",
  "Taxes and benefits",
  "Books",
  "Home",
  "Investments and equity",
  "Retirement",
  "Email and alerts",
  "The views",
  "Other",
];
// Settings kept where the thing they describe is, and so left out of the list: a bank's or a store's word for a
// Line Item is on that Line Item (Books, Line Items).
var SETTINGS_ELSEWHERE = ["bank_word:", "store_word:"];

function settingGroup(p: Row): string {
  return SETTING_GROUPS.indexOf(p.group) >= 0 ? p.group : "Other";
}

function drawSettings(body: HTMLElement) {
  var listed = editor!.parameters
    .filter(function (p) {
      return !SETTINGS_ELSEWHERE.some(function (prefix) {
        return p.key.indexOf(prefix) === 0;
      });
    })
    .sort(function (a, b) {
      return SETTING_GROUPS.indexOf(settingGroup(a)) - SETTING_GROUPS.indexOf(settingGroup(b)) || a.key.localeCompare(b.key);
    });
  masterDetail(body, {
    items: listed,
    noun: "settings",
    key: function (p) {
      return p.key;
    },
    section: settingGroup,
    title: function (p) {
      return p.key;
    },
    sub: function (p) {
      return p.source === "not set" ? "not set: " + p.about : p.value;
    },
    staged: function (p) {
      return changeNote("parameter|" + p.key);
    },
    empty:
      "Household settings, such as the account transfers come from, the links in the weekly email and " +
      "the FSA claim deadlines. Choose one to change it. A fact about a job, a grant, an account, a Line Item, " +
      "a person or a fund is not a setting: it is changed where it shows, on Pay, Setup's Accounts and " +
      "Household, Books' Line Items and Wealth's Investments.",
    add: [
      {
        label: "New setting",
        form: function (panel, done) {
          panel.appendChild(parameterForm(null, done));
        },
      },
    ],
    detail: function (p, panel, done) {
      facts(
        panel,
        (
          [
            ["What it's for", p.about || ""],
            ["Value", p.source === "not set" ? "not set" : p.value],
            ["Source", p.source === "not set" ? "" : sourceWords(p.source)],
          ] as Fact[]
        ).filter(function (f) {
          return f[1];
        }),
      );
      panel.appendChild(parameterForm(p, done));
      var history = settingHistory(p.key);
      if (history) panel.appendChild(history);
    },
  });
}

function drawWithholding(body: HTMLElement) {
  masterDetail(body, {
    items: editor!.withholding,
    noun: "stubs unexplained",
    key: function (w) {
      return w.jurisdiction + "|" + w.stub_id;
    },
    title: function (w) {
      return w.pay_date + ", " + w.person;
    },
    sub: function (w) {
      return (
        (w.jurisdiction === "wi" ? "Wisconsin" : "Federal") +
        ", withheld " +
        cents.format(Number(w.withheld) || 0) +
        " of " +
        cents.format(Number(w.expected) || 0) +
        " expected"
      );
    },
    staged: function (w) {
      return changeNote("explanation|" + w.jurisdiction + "|" + w.stub_id);
    },
    empty: "Choose a stub to say why its withholding differs from the tables (an extra amount asked for, a bonus).",
    none: "Every stub's withholding is explained.",
    detail: function (w, panel, done) {
      facts(panel, [
        ["Employer", w.employer],
        ["Tax", w.jurisdiction === "wi" ? "Wisconsin" : "Federal"],
        ["Withheld", cents.format(Number(w.withheld) || 0)],
        ["Expected", cents.format(Number(w.expected) || 0)],
        ["Off by", cents.format(Number(w.residual) || 0)],
        ["The check says", w.explanation],
      ]);
      var target = "explanation|" + w.jurisdiction + "|" + w.stub_id;
      var form = el("form", null, "edit");
      var why = field(
        form,
        "Why",
        textInput(edited(target) ? (edited(target)!.edit.note as string) : "", "wide", "extra withholding asked for"),
      );
      var error = el("div", "", "error");
      var actions = el("div", null, "actions");
      actions.appendChild(
        button(
          "Keep",
          function () {
            if (!why.value.trim()) {
              error.textContent = "Say why.";
              return;
            }
            stage(
              { kind: "explanation", jurisdiction: w.jurisdiction, stub_id: w.stub_id, note: why.value.trim() },
              w.jurisdiction + " withholding " + w.pay_date + " " + w.person + ": " + why.value.trim(),
            );
            done();
          },
          "filled",
        ),
      );
      form.appendChild(actions);
      form.appendChild(error);
      panel.appendChild(form);
    },
  });
}

// Jobs: the pay history in comp_events, with the runs of paychecks that disagree with it on top. A run that
// disagrees offers the row the paychecks suggest: the date its first period began, its pay on a yearly
// footing, the employer of the row in force.
// Merge one charge into another, so their charges are one history; or separate a key merged into this one.
function mergeForm(r: Row, items: Row[], done: () => void) {
  var box = el("div");
  section(
    box,
    "Same charge as another entry?",
    "Merge it into the entry it is part of: their charges become one history, under that entry's name.",
  );
  var form = el("form", null, "edit");
  box.appendChild(form);
  var others = items
    .map(function (i) {
      return i.key;
    })
    .filter(function (k) {
      return k !== r.key;
    });
  var into = field(form, "Merge into", choice([""].concat(others), "", { "": "(choose an entry)" }));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  actions.appendChild(
    button("Merge", function () {
      if (!into.value) {
        error.textContent = "Choose the entry this one is part of.";
        return;
      }
      unstage("recurring_merge|" + r.key.toUpperCase());
      stage({ kind: "recurring_merge", key: r.key, same_as: into.value }, r.key + ": part of " + into.value);
      done();
    }),
  );
  (r.merged ? String(r.merged).split(", ") : []).forEach(function (k) {
    actions.appendChild(
      button(
        "Separate " + k,
        function () {
          unstage("recurring_merge|" + k.toUpperCase());
          stage({ kind: "recurring_merge", key: k, same_as: "" }, k + ": on its own again");
          done();
        },
        "text",
      ),
    );
  });
  form.appendChild(actions);
  form.appendChild(error);
  return box;
}

function subscriptionForm(r: Row | null, done: () => void) {
  var form = el("form", null, "edit");
  var key = r ? null : field(form, "Merchant, as review names it", textInput("", "wide", "APPLE ONE"));
  var note = field(form, "Note", textInput(r ? r.note : "", "wide"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var mark = function (yes: boolean) {
    var name = r ? r.key : key!.value.trim().toUpperCase();
    if (!name) {
      error.textContent = "Name the merchant as review does.";
      return;
    }
    var e: Edit = { kind: "subscription", key: name, subscription: yes ? "yes" : "no" };
    if (note.value.trim()) e.note = note.value.trim();
    unstage("subscription|" + name);
    stage(e, name + (yes ? ": track as recurring" : ": don't track"));
    done();
  };
  if (!r || r.marked !== "yes")
    actions.appendChild(
      button(
        "Track it",
        function () {
          mark(true);
        },
        "filled",
      ),
    );
  if (!r || r.marked !== "no")
    actions.appendChild(
      button(
        "Don't track",
        function () {
          mark(false);
        },
        r ? "" : "text",
      ),
    );
  if (r && r.marked === "yes")
    actions.appendChild(
      button(
        "Keep note",
        function () {
          mark(true);
        },
        "text",
      ),
    );
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// What a long list of possible duplicates is found by.
var DUPLICATE_FIELDS: ListField<Row>[] = [
  {
    key: "payee",
    label: "Payee",
    hint: "",
    kind: "text",
    of: function (d) {
      return d.payee_a;
    },
  },
  {
    key: "account",
    label: "Account",
    hint: "",
    kind: "text",
    group: true,
    of: function (d) {
      return d.account_id;
    },
  },
  {
    key: "amount",
    label: "Amount",
    hint: "50, >50, <20 or 20..100 dollars, in or out",
    kind: "amount",
    of: function (d) {
      return d.amount || "0";
    },
  },
  {
    key: "date",
    label: "Date",
    hint: "YYYY-MM-DD, or part of one",
    kind: "text",
    of: function (d) {
      return d.date_a + " " + d.date_b;
    },
  },
];

function drawDuplicates(body: HTMLElement) {
  masterDetail(body, {
    items: editor!.duplicates,
    noun: "possible duplicates",
    unit: ["pair", "pairs"],
    fields: DUPLICATE_FIELDS,
    key: function (d) {
      return d.txn_a + "|" + d.txn_b;
    },
    title: function (d) {
      return d.payee_a;
    },
    sub: function (d) {
      return cents.format(Number(d.amount) || 0) + ", " + d.date_a + " and " + d.date_b + ", " + d.account_id;
    },
    staged: function (d) {
      return [
        changeNote("not_duplicate|" + [d.txn_a, d.txn_b].sort().join("|")),
        changeNote("line|" + d.txn_a + "|void"),
        changeNote("line|" + d.txn_b + "|void"),
      ]
        .filter(Boolean)
        .join(" ");
    },
    empty: "Choose a pair that looks like one charge recorded twice, then keep both or drop one.",
    none: "No possible duplicates.",
    detail: function (d, panel, done) {
      [
        ["First", d.txn_a, d.date_a, d.payee_a],
        ["Second", d.txn_b, d.date_b, d.payee_b],
      ].forEach(function (x) {
        var link = button(
          x[2] + " " + x[3],
          function () {
            openTransaction(x[1]);
          },
          "link",
        );
        facts(panel, [[x[0], link]]);
      });
      facts(panel, [
        ["Account", d.account_id],
        ["Amount", cents.format(Number(d.amount) || 0)],
      ]);
      var targets = [
        "not_duplicate|" + [d.txn_a, d.txn_b].sort().join("|"),
        "line|" + d.txn_a + "|void",
        "line|" + d.txn_b + "|void",
      ];
      function only(edit: Edit, text: string) {
        targets.forEach(unstage);
        stage(edit, text);
        done();
      }
      var actions = el("div", null, "actions");
      actions.appendChild(
        button(
          "Both are real",
          function () {
            only(
              { kind: "not_duplicate", txn_a: d.txn_a, txn_b: d.txn_b },
              d.payee_a + " " + d.date_a + " and " + d.date_b + ": both real",
            );
          },
          "filled",
        ),
      );
      actions.appendChild(
        button("Drop the first", function () {
          only(
            { kind: "line", txn_id: d.txn_a, field: "void", value: "TRUE" },
            d.payee_a + " " + d.date_a + ": dropped as a duplicate",
          );
        }),
      );
      actions.appendChild(
        button("Drop the second", function () {
          only(
            { kind: "line", txn_id: d.txn_b, field: "void", value: "TRUE" },
            d.payee_b + " " + d.date_b + ": dropped as a duplicate",
          );
        }),
      );
      panel.appendChild(actions);
    },
  });
}

function drawTransactionPage(body: HTMLElement) {
  var page = el("section", null, "panel txn-page");
  if (txnPage && txnPage.from && txnPage.from !== "edit") {
    var from = txnPage.from;
    page.appendChild(
      button(
        "Back to " +
          ((txnPage.part === "search" ? "Search" : txnPage.part === "overtime" ? "Over time" : "") ||
            (
              { budget: "Budget", flows: "Cashflow", status: "Status", home: "Home", taxes: "Taxes", equity: "Equity" } as Record<
                string,
                string
              >
            )[from] ||
            "where you were"),
        function () {
          setView(from);
        },
        "text",
      ),
    );
  }
  if (!txnPage) {
    page.appendChild(el("p", "Open a Transaction from Budget against actual.", "support"));
    body.appendChild(page);
    return;
  }
  page.appendChild(el("h2", "Transaction", "md-heading"));
  body.appendChild(page);
  loadTransaction(txnPage.id, page, function () {
    redrawEditor();
  });
}
