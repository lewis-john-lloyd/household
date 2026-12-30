// One transaction's page: its facts, split and items.

// --- one transaction -------------------------------------------------------------------------------
function openTransaction(id: string) {
  txnPage = { id: id, from: view, part: view === "flows" ? flowsTab : "" }; // where Back returns to
  openEdit("transaction");
}

function loadTransaction(id: string, panel: HTMLElement, done: () => void) {
  var where = el("p", "Loading…", "support");
  where.id = "txn-" + Math.random().toString(36).slice(2);
  panel.appendChild(where);
  call(
    "getTransaction",
    [id],
    function (t) {
      where.remove();
      if (!t) {
        panel.appendChild(el("p", "No Transaction " + id + " in the last compute.", "error"));
        return;
      }
      transactionEditor(panel, t, done);
    },
    where.id,
  );
}

function amountText(cents: number) {
  return (cents / 100).toFixed(2);
}

// Line Item, split, note and flags for one line, each kept as its own change.
function transactionEditor(panel: HTMLElement, t: Line, done: () => void) {
  var said = t.date + " " + t.payee + " " + cents.format(t.amount);
  var id = el("code", t.id);
  id.title = "the Transaction's txn_id";
  // what came from the bank, as it came: never changed here (a correction is kept beside it, not over it)
  facts(panel, [
    ["Date", t.date],
    ["Account", t.account],
    ["Amount", cents.format(t.amount)],
    ["Bank's text", t.payeeRaw],
    ["Read from", (t.source || "") + (t.doc ? " (file " + t.doc + ")" : "")],
    ["Transaction", id],
  ]);
  facts(panel, [
    ["Called", t.payee !== t.payeeRaw ? t.payee : ""],
    ["Merchant key", t.key],
    ["Line Item", t.parts.length ? "split" : t.line_item],
    // what was bought, where the line is asks which line item and not under what it is
    ["Type", !t.parts.length && t.type && t.type !== t.line_item ? t.type : ""],
    ["Owner", OWNER_WORDS[t.ownerBy] || ""],
    ["Event", t.event ? eventName(t.event) : ""],
    ["Decided by", t.decidedBy],
    ["Recurring", t.recurring ? (t.recurringName || t.recurring) + (t.recurringCounts ? "" : " (listed, not counted)") : ""],
    ["Note", t.note],
  ]);
  // each item's Line Item as it stands, a change not yet saved included; the split below follows them
  var itemCats = t.items.map(function (i) {
    var s = i.id && edited("item|" + i.id);
    return s ? (s.edit.line_item as string) : i.line_item;
  });
  var splitter: { fromItems(): void } | null = null;
  if (t.items.length) {
    var personSplit = /^you, split/.test(t.decidedBy);
    var bought = section(
      panel,
      "What it bought",
      "From the store's order history or receipt. Change an item's Line Item " +
        "and the split below follows; the Line Item is kept with the item, so this Transaction splits by it once ingest and compute run." +
        (personSplit
          ? " This Transaction has a split you set, which wins over its items: keep the split below to replace it."
          : ""),
    );
    var list = el("ul", null, "bought");
    t.items.forEach(function (i, n) {
      var li = el("li");
      li.appendChild(el("span", i.name));
      if (i.id) {
        var pick = lineItemChoice(itemCats[n], "(Line Item)");
        pick.setAttribute("aria-label", "Line Item for " + i.name);
        pick.onchange = function () {
          if (!pick.value) {
            pick.value = itemCats[n];
            return;
          }
          itemCats[n] = pick.value;
          if (pick.value === i.line_item) unstage("item|" + i.id);
          else stage({ kind: "item", item_id: i.id, line_item: pick.value }, i.name + ": " + pretty(pick.value));
          li.classList.toggle("changed", pick.value !== i.line_item);
          if (splitter) splitter.fromItems();
        };
        li.classList.toggle("changed", itemCats[n] !== i.line_item);
        li.appendChild(pick);
      } else {
        li.appendChild(el("span", i.line_item, "support"));
      }
      li.appendChild(el("span", cents.format(i.amount), "n"));
      list.appendChild(li);
    });
    bought.appendChild(list);
  }
  var pending = stagedText("line|" + t.id),
    kept = savedText("line|" + t.id);
  if (pending) panel.appendChild(el("p", "Not saved yet: " + pending, "staged-banner"));
  if (kept) panel.appendChild(el("p", "Saved, applies at the next run: " + kept, "staged-banner saved"));

  var one = section(
    panel,
    "One Line Item",
    ownedTypes().length ? "What the Transaction is. Which Line Item it belongs to is asked below, for the types that ask." : "",
  );
  var oneForm = el("form", null, "edit");
  var line_item = field(oneForm, "Line Item", lineItemChoice(t.parts.length ? "" : t.type || t.line_item));
  var merchant = document.createElement("input");
  merchant.type = "checkbox";
  if (t.key) field(oneForm, "For every Transaction from " + t.key, merchant);
  var oneActions = el("div", null, "actions");
  var oneError = el("div", "", "error");
  oneActions.appendChild(
    button(
      "Keep Line Item",
      function () {
        if (!line_item.value) {
          oneError.textContent = "Pick a Line Item.";
          return;
        }
        if (merchant.checked && t.key)
          stage(
            { kind: "payee", key: t.key, line_item: line_item.value },
            "every " + t.key + " Transaction: " + pretty(line_item.value),
          );
        else
          stage(
            { kind: "line", txn_id: t.id, field: "line_item", value: line_item.value },
            said + ": " + pretty(line_item.value),
          );
        done();
      },
      "filled",
    ),
  );
  oneForm.appendChild(oneActions);
  oneForm.appendChild(oneError);
  one.appendChild(oneForm);

  var split = section(
    panel,
    "Split",
    "Give each part a Line Item and an amount. One part may leave its amount blank to take what's left.",
  );
  splitter = splitEditor(split, t, said, done, function () {
    return itemCats;
  });
  if (
    itemCats.some(function (c, n) {
      return c !== t.items[n].line_item;
    })
  )
    splitter!.fromItems();

  whoseSection(panel, t, said, done);
  if (typeNames().length && t.typeBy !== "asked") typeSection(panel, t, said, done);
  if (t.taxUse) taxSection(panel, t, said, done);

  var more = section(panel, "Note and flags");
  var moreForm = el("form", null, "edit");
  var note = field(moreForm, "Note", textInput(t.note, "wide"));
  var oneOff = document.createElement("input");
  oneOff.type = "checkbox";
  oneOff.checked = t.oneOff;
  field(moreForm, "One-off (left out of budget averages and recurring charges)", oneOff);
  var moreActions = el("div", null, "actions");
  moreActions.appendChild(
    button("Keep note and flags", function () {
      if (note.value.trim() !== t.note) {
        stage(
          { kind: "line", txn_id: t.id, field: "note", value: note.value.trim() },
          said + ": note " + (note.value.trim() || "(cleared)"),
        );
      }
      if (oneOff.checked !== t.oneOff) {
        stage(
          { kind: "line", txn_id: t.id, field: "one_off", value: oneOff.checked ? "TRUE" : "FALSE" },
          said + ": " + (oneOff.checked ? "one-off" : "not a one-off"),
        );
      }
      done();
    }),
  );
  moreActions.appendChild(
    button(
      "Drop this Transaction (a duplicate)",
      function () {
        stage({ kind: "line", txn_id: t.id, field: "void", value: "TRUE" }, said + ": dropped");
        done();
      },
      "text danger",
    ),
  );
  moreForm.appendChild(moreActions);
  more.appendChild(moreForm);
  recurringSection(panel, t, said, done);
  if (t.amount < 0) {
    // a payment for work on a home: its date, payee and amount carried to the Home page's form, this line its receipt
    var work = section(panel, "Work on a home", "Capital improvements and energy-credit work add to the home's basis.");
    work.appendChild(
      button(
        "Add to a home's project",
        function () {
          improvementDraft = { date: t.date, description: t.payee, cost: amountText(Math.round(-t.amount * 100)), receipt: t.id };
          homeView = "improvements";
          setView("home");
        },
        "tonal",
      ),
    );
  }
}

var OWNER_WORDS: Record<string, string> = {
  you: "you said",
  merchant: "its merchant's standing answer",
  default: "the default Line Item (no one has said)",
  ask: "no one has said yet: asked in Review",
};

// Who the line was for and the event it was part of: two facts beside what it is, each its own change. An
// owner given here holds for this line whatever its type; one for the merchant stands for its lines of an owned
// type from now on. Taking the answer back leaves the line to its merchant's answer, the default, or Review.
// What the line was (linetypes.py): its own type, over its merchant's and its Line Item's.
function typeSection(panel: HTMLElement, t: Line, said: string, done: () => void) {
  var from = (
    { you: "said for this Transaction", merchant: "from its merchant", line_item: "from its Line Item" } as Record<string, string>
  )[t.typeBy];
  var box = section(
    panel,
    "What it is",
    "A type describes the thing bought, whatever Line Item paid. Now: " +
      (from ? pretty(t.type) + " (" + from + ")" : "untyped") +
      ".",
  );
  var form = el("form", null, "edit");
  var mine = t.typeBy === "you" ? t.type : "";
  var pick = field(form, "This Transaction", typeChoice(mine, "(as its merchant or Line Item says)"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(
      "Keep",
      function () {
        if (pick.value === mine) {
          error.textContent = "Nothing changed.";
          return;
        }
        stage(
          { kind: "line", txn_id: t.id, field: "type", value: pick.value },
          said + ": " + (pick.value ? "is " + pretty(pick.value) : "its type as its merchant or Line Item says"),
        );
        done();
      },
      "filled",
    ),
  );
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
}

// Whether a care line counts for taxes (taxuse.py): this line's own answer, over its merchant's.
function taxSection(panel: HTMLElement, t: Line, said: string, done: () => void) {
  var from =
    t.taxEligibleBy === "merchant" ? " (from its merchant)" : t.taxEligibleBy === "you" ? " (said for this Transaction)" : "";
  var box = section(
    panel,
    "Tax eligible",
    "Care counts for taxes when it was paid so the adults could work, and not for an overnight camp. Now: " +
      ({ yes: "yes", no: "no" }[t.taxEligible] || "not said yet") +
      from +
      ".",
  );
  var form = el("form", null, "edit");
  var mine = t.taxEligibleBy === "you" ? t.taxEligible : "";
  var pick = field(
    form,
    "This Transaction",
    choice(["", "yes", "no"], mine, { "": "As its merchant says", yes: "Yes", no: "No" }),
  );
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(
      "Keep",
      function () {
        if (pick.value === mine) {
          error.textContent = "Nothing changed.";
          return;
        }
        stage(
          { kind: "line", txn_id: t.id, field: "tax_eligible", value: pick.value },
          said +
            ": " +
            (pick.value === "yes"
              ? "tax eligible"
              : pick.value === "no"
                ? "not tax eligible"
                : "tax eligible as its merchant says"),
        );
        done();
      },
      "filled",
    ),
  );
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
}

function whoseSection(panel: HTMLElement, t: Line, said: string, done: () => void) {
  var owned = ownedTypes();
  var box = section(
    panel,
    "Which Line Item",
    owned.length
      ? "The Line Item that pays for it. These kinds of spending are filed under who they were for: " +
          owned.map(pretty).join(", ") +
          ". Any other kind of thing is its own Line Item unless you say otherwise here."
      : "The Line Item that pays for it, when that is not what the Transaction is.",
  );
  var form = el("form", null, "edit");
  var ownerEdit = edited("line|" + t.id + "|owner");
  var owner = field(
    form,
    "Line Item",
    ownerChoice(ownerEdit ? String(ownerEdit.edit.value) : t.owner, "(no answer for this Transaction)"),
  );
  var chips = ownerChips(owner, function () {});
  if (chips) form.insertBefore(chips, form.firstChild);
  var merchant = document.createElement("input");
  merchant.type = "checkbox";
  if (t.key) field(form, "For every Transaction from " + t.key + ", now and later", merchant);
  var eventEdit = edited("line|" + t.id + "|event");
  var event = field(form, "Part of an event", eventChoice(t.date, eventEdit ? String(eventEdit.edit.value) : t.event));
  var actions = el("div", null, "actions");
  var error = el("div", "", "error");
  actions.appendChild(
    button(
      "Keep Line Item and event",
      function () {
        var n = 0;
        if (merchant.checked && t.key) {
          if (!owner.value) {
            error.textContent = "Say who " + t.key + "'s Transactions are for.";
            return;
          }
          stage({ kind: "owner", key: t.key, owner: owner.value }, "every " + t.key + " Transaction: for " + pretty(owner.value));
          n++;
        } else if (owner.value !== (ownerEdit ? String(ownerEdit.edit.value) : t.owner)) {
          stage(
            { kind: "line", txn_id: t.id, field: "owner", value: owner.value },
            said + ": " + (owner.value ? "for " + pretty(owner.value) : "asked which Line Item again"),
          );
          n++;
        }
        if (event.value !== (eventEdit ? String(eventEdit.edit.value) : t.event)) {
          stage(
            { kind: "line", txn_id: t.id, field: "event", value: event.value },
            said + ": " + (event.value ? "part of " + eventName(event.value) : "no event"),
          );
          n++;
        }
        if (!n) {
          error.textContent = "Nothing changed.";
          return;
        }
        done();
      },
      "filled",
    ),
  );
  // a merchant's standing answer is taken back where it shows: its lines are then asked about again
  if (t.ownerBy === "merchant" && t.key) {
    var standing = editTarget({ kind: "owner", key: t.key, owner: "" });
    var gone = edited(standing) && !String(edited(standing)!.edit.owner);
    actions.appendChild(
      button(
        gone ? "Keep " + t.key + "'s standing answer" : "Stop filing " + t.key + "'s Transactions under " + pretty(t.line_item),
        function () {
          if (gone) unstage(standing);
          else stage({ kind: "owner", key: t.key, owner: "" }, "every " + t.key + " Transaction: asked which Line Item again");
          done();
        },
        "text",
      ),
    );
  }
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
}

// Rows of Line Item and amount, adding up live against the line. A part of an owned type can name who it was for;
// left blank it takes the line's owner.
function splitEditor(box: HTMLElement, t: Line, said: string, done: () => void, itemLineItems?: () => string[]) {
  var total = Math.round(Math.abs(t.amount) * 100);
  var current = edited("line|" + t.id + "|line_item");
  var start =
    current && current.edit.field === "split"
      ? (current.edit.value as string).split("; ").map(function (p) {
          var m = /^(\S+)(?: (\S+))?$/.exec(p) || [];
          return [m[1] || "", m[2] || ""];
        })
      : (t.typeParts || t.parts).length
        ? (t.typeParts || t.parts).map(function (p) {
            return [p[0], amountText(Math.round(Math.abs(p[1]) * 100))];
          })
        : [
            [t.type || t.line_item, ""],
            ["", ""],
          ];
  var table = el("div", null, "split-rows");
  var status = el("p", "", "split-status");
  var rows: { pick: HTMLSelectElement; much: HTMLInputElement; whose: HTMLSelectElement }[] = [];
  function addRow(named: string, amount: string) {
    var r = el("div", null, "split-row");
    var line_item = named.split("@")[0];
    var pick = lineItemChoice(line_item, "(Line Item)");
    pick.setAttribute("aria-label", "Line Item");
    var much = textInput(amount, "amount", "the rest");
    much.setAttribute("aria-label", "Amount");
    // who this part was for, where its Line Item is filed that way: blank takes the line's owner
    var whose = ownerChoice(named.split("@")[1] || "", "(as the Transaction)");
    whose.setAttribute("aria-label", "Which Line Item for this part");
    var showWhose = function () {
      var on = lineItemUse(pick.value) === "owned";
      var holder = (whose.closest(".pick-box") || whose) as HTMLElement;
      holder.hidden = !on;
      if (!on) whose.value = "";
    };
    var remove = button(
      "Remove",
      function () {
        rows.splice(rows.indexOf(entry), 1);
        r.remove();
        check();
      },
      "text",
    );
    var entry = { pick: pick, much: much, whose: whose };
    pick.onchange = function () {
      showWhose();
      check();
    };
    whose.onchange = check;
    much.oninput = check;
    r.appendChild(pick);
    r.appendChild(whose);
    r.appendChild(much);
    r.appendChild(remove);
    table.appendChild(r);
    rows.push(entry);
    showWhose();
    setTimeout(showWhose, 0); // once its search box stands over it (typeToChoose)
  }
  function parts() {
    return rows.map(function (r) {
      var text = r.much.value.trim().replace(/,/g, "").replace(/^-/, "");
      return {
        line_item: r.pick.value + (r.pick.value && r.whose.value ? "@" + r.whose.value : ""),
        cents: text === "" ? null : isAmount(text) ? Math.round(Number(text) * 100) : NaN,
      };
    });
  }
  function check() {
    var p = parts(),
      wrong = "";
    var given = p.reduce(function (a, x) {
      return a + (x.cents || 0);
    }, 0);
    var blanks = p.filter(function (x) {
      return x.cents == null;
    }).length;
    var names = p.map(function (x) {
      return x.line_item;
    });
    if (p.length < 2) wrong = "A split needs two parts or more.";
    else if (names.indexOf("") >= 0) wrong = "Give every part a Line Item.";
    else if (
      names.some(function (n) {
        return !known(n);
      })
    )
      wrong =
        names.filter(function (n) {
          return !known(n);
        })[0] + " is not a Line Item.";
    else if (
      names.some(function (n, i) {
        return names.indexOf(n) !== i;
      })
    )
      wrong = "Each Line Item can be one part only, or one part for each Line Item it belongs to.";
    else if (
      p.some(function (x) {
        return isNaN(x.cents as number);
      })
    )
      wrong = "An amount is not a number.";
    else if (
      p.some(function (x) {
        return x.cents === 0;
      })
    )
      wrong = "A part can't be zero.";
    else if (blanks > 1) wrong = "Only one part can leave its amount blank.";
    else if (blanks === 1 && given >= total)
      wrong = "The parts come to " + money2(given) + ", leaving nothing for the blank one.";
    else if (blanks === 0 && given !== total)
      wrong =
        "The parts come to " +
        money2(given) +
        " of " +
        money2(total) +
        (given < total
          ? "; " + money2(total - given) + " is left to place."
          : "; that's " + money2(given - total) + " too much.");
    status.className = "split-status" + (wrong ? " error" : " ok");
    status.textContent =
      wrong ||
      "The parts come to the Transaction's " +
        money2(total) +
        (blanks ? ", with " + money2(total - given) + " in the blank one." : ".");
    keep.disabled = !!wrong;
    return wrong
      ? null
      : p
          .map(function (x) {
            return x.line_item + (x.cents == null ? "" : " " + amountText(x.cents));
          })
          .join("; ");
  }
  function money2(c: number) {
    return cents.format(c / 100);
  }
  function known(n: string) {
    return n.split("@").every(function (half) {
      return (editor ? editor.line_items : []).some(function (c) {
        return c.line_item === half;
      });
    });
  }
  start.forEach(function (s) {
    addRow(s[0], s[1]);
  });
  box.appendChild(table);
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(
      "Add a part",
      function () {
        addRow("", "");
        check();
      },
      "text",
    ),
  );
  // the parts the items' Line Items make, biggest first; the last takes what's left (tax, shipping, rounding)
  function fromItems() {
    var cats = itemLineItems
      ? itemLineItems()
      : t.items.map(function (i) {
          return i.line_item;
        });
    var byLineItem: Record<string, number> = {};
    t.items.forEach(function (i, n) {
      byLineItem[cats[n]] = (byLineItem[cats[n]] || 0) + Math.round(Math.abs(i.amount) * 100);
    });
    var names = Object.keys(byLineItem)
      .filter(Boolean)
      .sort(function (a, b) {
        return byLineItem[b] - byLineItem[a];
      });
    table.textContent = "";
    rows.length = 0;
    names.forEach(function (c, n) {
      addRow(c, n === names.length - 1 && names.length > 1 ? "" : amountText(byLineItem[c]));
    });
    check();
  }
  if (t.items.length) actions.appendChild(button("Split by what it bought", fromItems, "text"));
  var keep = button(
    "Keep split",
    function () {
      var value = check();
      if (!value) return;
      stage({ kind: "line", txn_id: t.id, field: "split", value: value }, said + ": split " + value);
      done();
    },
    "filled",
  );
  actions.appendChild(keep);
  box.appendChild(status);
  box.appendChild(actions);
  check();
  return { fromItems: fromItems };
}

// The recurring charge a line counts toward, and the ways to change that: leave this line out (one-off), track its
// merchant, stop tracking the charge, or count its merchant with another charge (a recurring_merge). Every one is a
// change in the pending bar; the charges you track come with Search's page, made once a visit (kept.ts readSearch).
function recurringSection(panel: HTMLElement, t: Line, said: string, done: () => void) {
  if (t.amount >= 0 && !t.recurring) return;
  var part = section(
    panel,
    "Recurring",
    t.recurring
      ? "Part of " +
          (t.recurringName || t.recurring) +
          (t.recurringCounts
            ? ", and counts toward its price and cadence."
            : ", listed but not counted: it is one-off or a purchase an order history shows.")
      : t.key
        ? "Not part of a recurring charge you track."
        : "No merchant key, so it can't be part of a recurring charge.",
  );
  var acts = el("div", null, "actions");
  part.appendChild(acts);
  var once = edited(editTarget({ kind: "line", txn_id: t.id, field: "one_off" }));
  if (t.recurring && t.recurringCounts && !once)
    acts.appendChild(
      button("Mark one-off: leave it out of the charge and of budget averages", function () {
        stage({ kind: "line", txn_id: t.id, field: "one_off", value: "TRUE" }, said + ": one-off");
        done();
      }),
    );
  if (t.recurring && !edited("subscription|" + t.recurring.toUpperCase()))
    acts.appendChild(
      button(
        "Stop tracking " + (t.recurringName || t.recurring),
        function () {
          stage({ kind: "subscription", key: t.recurring, subscription: "no" }, t.recurring + ": don't track");
          done();
        },
        "text",
      ),
    );
  if (!t.recurring && t.key) {
    acts.appendChild(
      button("Track " + t.key + " as recurring", function () {
        stage({ kind: "subscription", key: t.key, subscription: "yes" }, t.key + ": track as recurring");
        done();
      }),
    );
    var join = el("span", null, "recurring-join");
    acts.appendChild(join);
    join.appendChild(
      button(
        "Count it with another charge\u2026",
        function () {
          join.textContent = "Loading…";
          join.id = "join-" + t.id;
          var show = function (charges: { key: string; name: string }[]) {
            join.textContent = "";
            if (!charges.length) {
              join.appendChild(el("span", "You track no recurring charges yet.", "support"));
              return;
            }
            var names: Record<string, string> = { "": "Pick the charge" };
            charges.forEach(function (c) {
              names[c.key] = c.name;
            });
            var which = choice(
              [""].concat(
                charges.map(function (c) {
                  return c.key;
                }),
              ),
              "",
              names,
            );
            which.setAttribute("aria-label", "The recurring charge " + t.key + " is part of");
            join.appendChild(which);
            join.appendChild(
              button("Count it", function () {
                if (!which.value) return;
                stage({ kind: "recurring_merge", key: t.key, same_as: which.value }, t.key + ": part of " + names[which.value]);
                done();
              }),
            );
          };
          if (searchData) show(searchData.charges);
          else
            readSearch(function (d) {
              searchData = d;
              show(d.charges);
            }, join.id);
        },
        "text",
      ),
    );
  }
  var waiting = [
    stagedText("subscription|" + (t.recurring || t.key).toUpperCase()),
    stagedText("recurring_merge|" + t.key.toUpperCase()),
  ].filter(Boolean);
  if (waiting.length) part.appendChild(el("p", "Not saved yet: " + waiting.join("; "), "staged-banner"));
}
