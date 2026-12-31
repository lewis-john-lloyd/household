// Books's Line Items: the three things a line is filed by, each in its own view. A Line Item is a budget line. A
// Group is a set of Line Items. A type describes the thing bought, whatever line item paid (linetypes.py).
// Here a Line Item is renamed, regrouped, counted under another or ended, and told what its lines usually are;
// a type is added, made to ask which budget line, counted as another or removed; and a Group is renamed or
// folded into another.

var lineItemsView = "line_items";

// ---- what stands now, with the edits in hand ----

// The types the household keeps, each a record (the ledger's types), as the edits in hand leave them.
function typeRecords(): { name: string; asks: boolean }[] {
  if (!editor) return [];
  var names: Record<string, boolean> = {};
  Object.keys((editor.records || {}).type || {}).forEach(function (id) {
    names[id] = true;
  });
  [staged, savedEdits].forEach(function (held) {
    Object.keys(held).forEach(function (t) {
      if (t.indexOf("type|") === 0) names[t.slice(5)] = true;
    });
  });
  var out: { name: string; asks: boolean }[] = [];
  Object.keys(names)
    .sort()
    .forEach(function (name) {
      var now = recordNow("type", name);
      if (now) out.push({ name: name, asks: now.asks.toLowerCase() === "yes" });
    });
  return out;
}

// A list the page works with by name: the types that only describe ("types") and the ones that ask
// ("owned_types") from their records, any other from the setting of that name.
function listSetting(key: string): string[] {
  if (key === "types" || key === "owned_types")
    return typeRecords()
      .filter(function (t) {
        return t.asks === (key === "owned_types");
      })
      .map(function (t) {
        return t.name;
      });
  return editor ? orderKeys(settingNow(key)) : [];
}

// What a Line Item's record says of it beyond its Group: what it counts as, whether it is offered first, the
// day it ended. An edit of a Line Item carries all of it, so a change to one fact leaves the others standing.
var LINE_ITEM_FACTS = ["counts_as", "offered", "retired"];

/** The Line Item as the page read it from the ledger, which a save holds against the ledger as it stands. */
function lineItemWas(c: Row): Row {
  var was: Row = { group: c.group || "", priority: c.priority || "" };
  LINE_ITEM_FACTS.forEach(function (f) {
    was[f] = c[f] || "";
  });
  return was;
}

/** A Line Item's whole record as the edits in hand leave it. */
function lineItemRecord(c: Row): Row {
  var e = edited(editTarget({ kind: "line_item", line_item: c.line_item }));
  var row = e ? (e.edit as Row) : c;
  var out: Row = { group: row.group || "", priority: row.priority || "" };
  LINE_ITEM_FACTS.forEach(function (f) {
    out[f] = row[f] !== undefined ? row[f] || "" : c[f] || "";
  });
  return out;
}

/** Stage a Line Item with some of its record changed: the whole record goes, as it will stand. */
function stageLineItem(c: Row, changes: Row, text: string) {
  var next = lineItemRecord(c);
  Object.keys(changes).forEach(function (f) {
    next[f] = changes[f];
  });
  var was = lineItemWas(c);
  var same = Object.keys(next).every(function (f) {
    return next[f] === was[f];
  });
  var edit: Edit = Object.assign({ kind: "line_item", line_item: c.line_item }, next, { was: was });
  if (same && !savedEdits[editTarget(edit)]) unstage(editTarget(edit));
  else stage(edit, text);
}

/** What a Line Item counts as (its record's counts_as), as the edits in hand leave it. */
function countsAs(c: Row): string[] {
  return lineItemRecord(c)
    .counts_as.split(",")
    .map(function (t) {
      return t.trim().toLowerCase();
    })
    .filter(Boolean);
}

// Every type the household keeps: the asking ones first.
function typeNames(): string[] {
  return inSavedOrder(listSetting("owned_types").concat(listSetting("types")), []);
}

// A picker of the types that only describe: an asking type comes from how a line is categorized.
function typeChoice(value: string, blank: string) {
  var asking = listSetting("owned_types");
  var names = typeNames().filter(function (t) {
    return asking.indexOf(t) < 0 || t === value;
  });
  var labels: Record<string, string> = { "": blank };
  names.forEach(function (n) {
    labels[n] = pretty(n);
  });
  if (value && names.indexOf(value) < 0) {
    names.push(value);
    labels[value] = value + " (not a type)";
  }
  return choice([""].concat(names), value, labels);
}

// A Line Item's Group, priority and usual type as the edits in hand leave them.
function lineItemNow(c: Row) {
  var e = edited(editTarget({ kind: "line_item", line_item: c.line_item }));
  var t = edited(editTarget({ kind: "line_item_type", line_item: c.line_item }));
  var row = e ? (e.edit as Row) : c;
  return { group: row.group || "", priority: row.priority || "", type: t ? String((t.edit as Row).type) : c.type || "" };
}

// A Line Item and a Group may not share a name: a setting or a page that names one could not tell which is
// meant (owners.shared_names; the engine refuses a change set that makes one). Why these would, in the page's
// words, or "". names: Line Items being made or renamed to; group: a Group being named or moved to ("" when
// it is not changing); leaving: a Line Item whose old name stops being one. A name the books already share is
// not asked about here: the Status page says it.
function sharesName(names: string[], group: string, leaving?: string): string {
  var isItem: Record<string, boolean> = {},
    isGroup: Record<string, boolean> = {};
  lineItemsNow().forEach(function (c) {
    if (c.line_item === leaving || c.line_item in endedDays()) return;
    isItem[c.line_item] = true;
    var g = lineItemNow(c).group;
    if (g) isGroup[g] = true;
  });
  var hit = names.filter(function (n) {
    return isGroup[n] || n === group;
  })[0];
  if (hit) return pretty(hit) + " is a Group. A Line Item needs a name no Group has.";
  if (group && isItem[group]) return pretty(group) + " is a Line Item. A Group needs a name no Line Item has.";
  return "";
}

// The Line Items that are budget lines now: one counted under another (renamed or merged) is not listed.
function lineItemsNow(): Row[] {
  var merged: Record<string, boolean> = {};
  Object.keys(staged)
    .concat(Object.keys(savedEdits))
    .forEach(function (t) {
      if (t.indexOf("alias|") === 0) merged[t.slice(6)] = true;
    });
  var rows = editor!.line_items.filter(function (c) {
    return !c.same_as && !merged[c.line_item];
  });
  // one added by an edit in hand shows at once
  Object.keys(staged).forEach(function (t) {
    var e = staged[t].edit as Row;
    if (
      e.kind === "line_item" &&
      !merged[e.line_item] &&
      !rows.some(function (c) {
        return c.line_item === e.line_item;
      })
    )
      rows.push({ line_item: e.line_item, group: e.group || "", priority: e.priority || "", use: "", type: "", same_as: "" });
  });
  return rows;
}

function drawLineItems(body: HTMLElement) {
  var seg = el("span", null, "segmented");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Show");
  [
    ["line_items", "Line Items"],
    ["types", "Types"],
    ["groups", "Groups"],
  ].forEach(function (v) {
    var b = button(v[1], function () {
      lineItemsView = v[0];
      selected[editTab] = null;
      redrawEditor();
    });
    b.dataset.view = v[0];
    b.setAttribute("aria-pressed", String(lineItemsView === v[0]));
    seg.appendChild(b);
  });
  body.appendChild(seg);
  var box = el("div");
  body.appendChild(box);
  if (lineItemsView === "types") drawTypes(box);
  else if (lineItemsView === "groups") drawGroups(box);
  else drawLineItemList(box);
}

// ---- Line Items ----

var LINE_ITEM_USE: Record<string, string> = { owned: "asks which Line Item", owner: "offered first", retired: "ended" };

function drawLineItemList(body: HTMLElement) {
  // by Group in the household's order, the ungrouped last, then by name
  var order = groupsNow().map(function (g) {
    return g.name;
  });
  var rank = function (c: Row) {
    var g = lineItemNow(c).group;
    return [g ? order.indexOf(g) : order.length, c.line_item] as [number, string];
  };
  masterDetail(body, {
    items: lineItemsNow().sort(function (a, b) {
      var x = rank(a),
        y = rank(b);
      return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0);
    }),
    noun: "Line Items",
    unit: ["Line Item", "Line Items"],
    key: function (c) {
      return c.line_item;
    },
    title: function (c) {
      return c.line_item;
    },
    sub: function (c) {
      var now = lineItemNow(c);
      var ended = c.line_item in endedDays();
      return [
        !ended && c.line_item.indexOf(NEEDS_NAME) === 0 ? "Needs a name" : "",
        !ended && !now.group ? "Needs a Group" : "",
        now.priority,
        now.type ? "usually " + pretty(now.type) : "",
        ended ? "ended" : LINE_ITEM_USE[c.use || ""] === "ended" ? "" : LINE_ITEM_USE[c.use || ""],
      ]
        .filter(Boolean)
        .join(", ");
    },
    section: function (c) {
      return lineItemNow(c).group || "No Group";
    },
    staged: function (c) {
      return [changeNote("line_item|" + c.line_item), changeNote("line_item_type|" + c.line_item)].filter(Boolean).join(" ");
    },
    empty:
      "Choose a Line Item to rename it, regroup it, say what its Transactions usually are, count it under another or end it.",
    add: [
      {
        label: "New Line Item",
        form: function (panel, done) {
          panel.appendChild(lineItemForm(null, done));
        },
      },
    ],
    detail: function (c, panel, done) {
      var now = lineItemNow(c);
      var old = editor!.aliases
        .filter(function (a) {
          return a.line_item === c.line_item;
        })
        .map(function (a) {
          return a.alias;
        });
      facts(panel, [
        ["Group", now.group],
        ["Priority", now.priority],
        ["Its Transactions are usually", now.type ? pretty(now.type) : "Many kinds of thing"],
        ["Old names", old.join(", ")],
      ]);
      section(
        panel,
        "The Line Item",
        "Renaming keeps every Transaction, rule and budget: the old name stays understood.",
      ).appendChild(lineItemEditForm(c, done));
      section(
        panel,
        "Count it under another",
        "Its Transactions, rules and budgets follow. Nothing is deleted: its name becomes an old name of the other.",
      ).appendChild(lineItemMergeForm(c, done));
      section(
        panel,
        "Split it into several",
        "Each new Line Item is in this one's Group and counts as it does; a budget it holds goes with the one you give it to. Transactions stay where they are until they are filed again.",
      ).appendChild(lineItemSplitForm(c, done));
      lineItemEnd(panel, c, done);
      lineItemRoles(panel, c, done);
      lineItemWords(panel, c, done);
      section(panel, "Old names", "A name the old books used, and the Line Item it counts as now.").appendChild(
        aliasForm(null, done),
      );
      // the card is opened for its facts far more often than to change it: each change behind its heading
      foldSections(panel, "line_item|" + c.line_item);
    },
  });
}

// One Line Item becomes several from a day: each new one is added in this one's Group with what this one counts
// as, a budget this one holds goes to the new one it is given to (ended here that day, started there, its dated
// amounts from that day with it), and this one ends that day unless it is kept for what is left. Nothing sits
// below a Line Item, so this is how a Line Item that held several budgets comes to hold one each. Its
// Transactions from that day are asked about again once it has ended, a merchant at a time.
function lineItemSplitForm(c: Row, done: () => void) {
  var form = el("form", null, "edit split-line-item");
  var now = lineItemNow(c);
  var record = lineItemRecord(c);
  var held = linesFor(c.line_item).filter(function (l) {
    return l.in_force === "yes";
  });
  var from = field(form, "From", dateInput(today().slice(0, 4) + "-01-01"));
  var rows = el("div", null, "split-rows");
  form.appendChild(rows);
  var parts: { name: HTMLInputElement; budget: HTMLSelectElement }[] = [];
  var slug = function (text: string) {
    var s = text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return /^[a-z]/.test(s) ? s : "";
  };
  var addRow = function (budgetLine: string) {
    var row = el("div", null, "split-row");
    var name = textInput(budgetLine ? slug(budgetLine) : "", "", "lower_case");
    name.setAttribute("aria-label", "New Line Item " + (parts.length + 1));
    var labels: Record<string, string> = { "": "(no budget)" };
    held.forEach(function (l) {
      labels[l.line] = l.line === c.line_item ? "its budget" : l.line;
    });
    var budget = choice(
      [""].concat(
        held.map(function (l) {
          return l.line;
        }),
      ),
      budgetLine,
      labels,
    );
    budget.setAttribute("aria-label", "The budget it takes");
    row.appendChild(name);
    row.appendChild(budget);
    rows.appendChild(row);
    parts.push({ name: name, budget: budget });
  };
  (held.length > 1
    ? held.map(function (l) {
        return l.line;
      })
    : ["", ""]
  ).forEach(addRow);
  var more = el("div", null, "actions");
  more.appendChild(
    button(
      "Another",
      function () {
        addRow("");
      },
      "text",
    ),
  );
  form.appendChild(more);
  var keepOld = el("input");
  keepOld.type = "checkbox";
  var keepLabel = el("label", null, "check");
  keepLabel.appendChild(keepOld);
  keepLabel.appendChild(document.createTextNode(" Keep " + pretty(c.line_item) + " for what is left"));
  form.appendChild(keepLabel);
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Split", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.appendChild(actions);
  form.appendChild(error);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var made = parts
      .map(function (p) {
        // a part left without a name is made anyway and says it needs one
        return { name: p.name.value.trim(), budget: p.budget.value, typed: !!p.name.value.trim() };
      })
      .filter(function (p) {
        return p.typed || p.budget;
      });
    var unnamed = 0;
    var taken = function (n: string) {
      return editor!.line_items.some(function (x) {
        return x.line_item === n;
      });
    };
    made.forEach(function (p) {
      if (p.typed) return;
      do unnamed += 1;
      while (taken(NEEDS_NAME + "_" + unnamed));
      p.name = NEEDS_NAME + "_" + unnamed;
    });
    var names = made.map(function (p) {
      return p.name;
    });
    var budgets = made
      .map(function (p) {
        return p.budget;
      })
      .filter(Boolean);
    var wrong =
      made.length < 2
        ? "Name at least two Line Items to split it into."
        : !isDate(from.value)
          ? "Pick the day it starts."
          : names.some(function (n) {
                return !/^[a-z][a-z0-9_]*$/.test(n);
              })
            ? "Use lower case letters, digits and _ for each name."
            : names.some(function (n, i) {
                  return names.indexOf(n) !== i;
                })
              ? "Each new Line Item needs its own name."
              : names.some(taken)
                ? "One of those Line Items exists: give each a new name, or count this one under it instead."
                : sharesName(names, "")
                  ? sharesName(names, "")
                  : budgets.some(function (b, i) {
                        return budgets.indexOf(b) !== i;
                      })
                    ? "A budget goes to one Line Item."
                    : "";
    if (wrong) {
      error.textContent = wrong;
      return;
    }
    made.forEach(function (p) {
      stage(
        {
          kind: "line_item",
          line_item: p.name,
          group: now.group,
          priority: now.priority,
          counts_as: record.counts_as || "",
          offered: record.offered || "",
          retired: "",
          was: null,
        },
        "Line Item " + p.name + ": new, split from " + c.line_item + ", in " + (now.group || "no Group"),
      );
      if (now.type)
        stage(
          { kind: "line_item_type", line_item: p.name, type: now.type },
          "Line Item " + p.name + ": its Transactions are usually " + pretty(now.type),
        );
      // what the retirement plan was told about the one being split goes with each part where it says the
      // spending stops (every amount 0), or the plan would count the parts as spending that goes on. An amount
      // is one figure for the whole, so it is left for the owner to share out (the run says so); and a Line Item
      // with its Group's name leaves its setting to the Group, which covers the parts.
      var later = settingNow("retirement_spending:" + c.line_item);
      var stops =
        !!later &&
        later.split(";").every(function (step) {
          return Number(step.trim().split(/\s+/)[0]) === 0;
        });
      if (stops && now.group !== c.line_item)
        stage(
          { kind: "parameter", key: "retirement_spending:" + p.name, value: later, was: null },
          "Line Item " + p.name + ": in retirement, " + later + " a year, as " + c.line_item + " was set",
        );
      var bl = held.filter(function (l) {
        return l.line === p.budget;
      })[0];
      if (!bl) return;
      stage(
        { kind: "budget_line", line: bl.line, effective: from.value, rule: "end", was: budgetWas(bl) },
        "budget of " + c.line_item + (bl.line === c.line_item ? "" : " (" + bl.line + ")") + ": ends " + from.value,
      );
      stage(
        {
          kind: "budget_line",
          line: p.name,
          effective: from.value,
          rule: bl.rule,
          line_item: p.name,
          account: bl.account,
          priority: bl.priority,
          amount: bl.amount,
          per: bl.per,
          note: bl.note,
          was: null,
        },
        "budget of " + p.name + ": " + bl.rule + (bl.amount ? " " + bl.amount + " " + bl.per : "") + " from " + from.value,
      );
      (editor!.scheduled || []).forEach(function (sc) {
        // a dated amount from that day on goes with the budget: cancelled where it was, kept on the new one
        if (sc.line !== bl.line || String(sc.effective).slice(0, 10) < from.value) return;
        var day = String(sc.effective).slice(0, 10);
        stage(
          {
            kind: "budget_line",
            line: bl.line,
            effective: day,
            rule: "scheduled",
            line_item: c.line_item,
            amount: "0",
            was: rowWas(sc),
          },
          "budget of " + c.line_item + ": the amount scheduled " + day + " goes to " + p.name,
        );
        stage(
          {
            kind: "budget_line",
            line: p.name,
            effective: day,
            rule: "scheduled",
            line_item: p.name,
            amount: sc.amount,
            was: null,
          },
          "budget of " + p.name + ": " + sc.amount + " scheduled " + day,
        );
      });
    });
    if (!keepOld.checked)
      stageLineItem(
        c,
        { retired: from.value },
        "Line Item " + c.line_item + ": split into " + names.join(", ") + ", and no longer a Line Item from " + from.value,
      );
    done();
  };
  return form;
}

// Name, Group, priority and what its lines usually are. A new name adds the Line Item under it and makes the old
// one an old name of it, so everything said under the old name still lands here.
function lineItemEditForm(c: Row, done: () => void) {
  var form = el("form", null, "edit");
  var now = lineItemNow(c);
  var name = field(form, "Name", textInput(c.line_item, "", "lower_case"));
  var group = field(form, "Group", textInput(now.group));
  var groups = el("datalist");
  groups.id = "line-item-groups";
  groupsNow().forEach(function (g) {
    var o = document.createElement("option");
    o.value = g.name;
    groups.appendChild(o);
  });
  form.appendChild(groups);
  group.setAttribute("list", groups.id);
  var priority = field(form, "Priority", choice(PRIORITIES, now.priority));
  var kind = typeNames().length
    ? field(form, "Its Transactions are usually", typeChoice(now.type, "(many kinds of thing)"))
    : null;
  if (kind)
    form.appendChild(
      el(
        "p",
        "Set a type only when everything filed here is one kind of thing. A Transaction or its merchant can still say otherwise.",
        "support",
      ),
    );
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var to = name.value.trim(),
      g = group.value.trim(),
      t = kind ? kind.value : now.type;
    if (!/^[a-z][a-z0-9_]*$/.test(to)) {
      error.textContent = "Use lower case letters, digits and _ for the name.";
      return;
    }
    var renamed = to !== c.line_item;
    if (
      renamed &&
      editor!.line_items.some(function (x) {
        return x.line_item === to;
      })
    ) {
      error.textContent = "That Line Item exists. To fold this one into it, count it under it below.";
      return;
    }
    var shares = sharesName(renamed ? [to] : [], g !== now.group ? g : "", renamed ? c.line_item : undefined);
    if (shares) {
      error.textContent = shares;
      return;
    }
    if (!renamed && g === now.group && priority.value === now.priority && t === now.type) {
      error.textContent = "Nothing changed.";
      return;
    }
    if (renamed) {
      stage(
        { kind: "line_item", line_item: to, group: g, priority: priority.value, was: null },
        "Line Item " + to + ": new, in " + (g || "no Group"),
      );
      stage(
        { kind: "alias", alias: c.line_item, line_item: to, note: "renamed", was: null },
        "Line Item " + c.line_item + ": renamed " + to,
      );
      if (t)
        stage(
          { kind: "line_item_type", line_item: to, type: t },
          "Line Item " + to + ": its Transactions are usually " + pretty(t),
        );
      selected[editTab] = to;
    } else {
      if (g !== now.group || priority.value !== now.priority)
        stageLineItem(
          c,
          { group: g, priority: priority.value },
          "Line Item " + c.line_item + ": Group " + (g || "(none)") + ", priority " + (priority.value || "(none)"),
        );
      if (t !== now.type)
        stage(
          { kind: "line_item_type", line_item: c.line_item, type: t },
          "Line Item " + c.line_item + ": " + (t ? "its Transactions are usually " + pretty(t) : "no usual type"),
        );
    }
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

function lineItemMergeForm(c: Row, done: () => void) {
  var form = el("form", null, "edit");
  var into = field(form, "Count " + c.line_item + " under", lineItemChoice("", "(choose a Line Item)"));
  Array.prototype.slice.call(into.options).forEach(function (o: HTMLOptionElement) {
    if (o.value === c.line_item) into.removeChild(o);
  });
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var merge = el("button", "Merge", "filled");
  merge.type = "submit";
  actions.appendChild(merge);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    if (!into.value) {
      error.textContent = "Choose the Line Item it counts under.";
      return;
    }
    stage(
      { kind: "alias", alias: c.line_item, line_item: into.value, note: "merged", was: null },
      "Line Item " + c.line_item + ": counted under " + into.value,
    );
    selected[editTab] = into.value;
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// The Line Items no longer used, each with the day it ended, from each Line Item's own record.
function endedDays(): Record<string, string> {
  var out: Record<string, string> = {};
  ((editor && editor.line_items) || []).forEach(function (c) {
    var day = lineItemRecord(c).retired;
    if (day) out[c.line_item] = day.slice(0, 10);
  });
  return out;
}

// Ending a Line Item: from its own day its lines are asked about again (owners.retire); earlier lines stay.
function lineItemEnd(panel: HTMLElement, c: Row, done: () => void) {
  var days = endedDays();
  var is = c.line_item in days;
  var box = section(
    panel,
    is ? "Ended" : "End it",
    is
      ? "No longer a Line Item from " +
          (days[c.line_item] || "a day not yet given") +
          ": its Transactions from that day are asked about again in Review."
      : "Stop using it as a Line Item from a day. Transactions from that day filed under it are asked about again in Review; earlier Transactions stay where they are.",
  );
  var form = el("form", null, "edit");
  var day = is ? null : field(form, "Its last day was the day before", dateInput(settingNow("owned_from")));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(
      is ? "Bring it back" : "End it",
      function () {
        if (day && !isDate(day.value)) {
          error.textContent = "Give the day it ends.";
          return;
        }
        stageLineItem(
          c,
          { retired: is ? "" : day!.value },
          "Line Item " + c.line_item + ": " + (is ? "a Line Item again" : "ended from " + day!.value),
        );
        done();
      },
      is ? "text" : "text danger",
    ),
  );
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
}

// ---- types ----

interface TypeRow {
  name: string;
  asks: boolean;
  lines: number;
  total: number;
  line_items: number;
  merchants: number;
}

function typesNow(): TypeRow[] {
  var asking = listSetting("owned_types");
  var counted: Record<string, Row> = {};
  ((editor && editor.types) || []).forEach(function (r) {
    counted[r.type] = r;
  });
  return typeNames().map(function (name) {
    var r = counted[name] || {};
    return {
      name: name,
      asks: asking.indexOf(name) >= 0,
      lines: Number(r.lines) || 0,
      total: Number(r.total) || 0,
      line_items: Number(r.line_items) || 0,
      merchants: Number(r.merchants) || 0,
    };
  });
}

// Keep the types as given, the ones that only describe and the ones that ask: each type is a record of its own,
// so what changed is staged type by type, and one in neither list is taken out.
function setTypes(plain: string[], asking: string[], text: string) {
  var now: Record<string, boolean> = {};
  typeRecords().forEach(function (t) {
    now[t.name] = t.asks;
  });
  var next: Record<string, boolean> = {};
  plain.forEach(function (n) {
    next[n] = false;
  });
  asking.forEach(function (n) {
    next[n] = true;
  });
  Object.keys(next).forEach(function (n) {
    if (now[n] !== next[n]) stageRecord("type", { type: n }, { asks: next[n] ? "yes" : "no" }, text);
  });
  Object.keys(now).forEach(function (n) {
    if (!(n in next)) stageRecord("type", { type: n }, {}, text, true);
  });
}

function drawTypes(body: HTMLElement) {
  body.appendChild(
    el(
      "p",
      "A type describes the thing bought, whatever Line Item paid. A Transaction gets one from itself, its merchant or its Line Item. A Transaction nothing gives a type is untyped, and no one is asked.",
      "support",
    ),
  );
  var box = el("div");
  body.appendChild(box);
  masterDetail(box, {
    items: typesNow(),
    noun: "types",
    unit: ["type", "types"],
    key: function (t) {
      return t.name;
    },
    title: function (t) {
      return pretty(t.name);
    },
    sub: function (t) {
      return [
        t.asks ? "asks which Line Item" : "",
        t.lines ? (t.lines === 1 ? "1 Transaction" : t.lines + " Transactions") + ", " + cents.format(t.total) : "",
      ]
        .filter(Boolean)
        .join(" · ");
    },
    empty:
      "Choose a type to change it, or add one. Keep the list short: a type is worth having when you would compare it across Line Items.",
    none: "No types yet. Add the first: a kind of thing you would like to see across Line Items, like petrol.",
    add: [
      {
        label: "New type",
        form: function (panel, done) {
          panel.appendChild(typeAddForm(done));
        },
      },
    ],
    detail: function (t, panel, done) {
      facts(panel, [
        ["Transactions since review began", t.lines ? t.lines + ", " + cents.format(t.total) : "None yet"],
        ["Line Items whose Transactions are usually it", t.line_items ? String(t.line_items) : ""],
        ["Merchants said to be it", t.merchants ? String(t.merchants) : ""],
      ]);
      section(
        panel,
        "Which Line Item",
        "A type that asks is not a Line Item itself: each Transaction of it is asked which Line Item it belongs to, once for a merchant that is always the same one, or Transaction by Transaction.",
      ).appendChild(typeAskForm(t, done));
      section(
        panel,
        "Rename, merge or remove",
        t.asks
          ? "A type that asks is also a Line Item: rename or merge it in Line Items, and the type follows."
          : "Counted as another type, everything said to be this one is read as the other. Removed, its Transactions are untyped.",
      ).appendChild(typeChangeForm(t, done));
      foldSections(panel, "type|" + t.name);
    },
  });
}

function typeAddForm(done: () => void) {
  var form = el("form", null, "edit");
  var name = field(form, "Type", textInput("", "", "lower_case"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var add = el("button", "Add type", "filled");
  add.type = "submit";
  actions.appendChild(add);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var n = name.value.trim();
    if (!/^[a-z][a-z0-9_]*$/.test(n)) {
      error.textContent = "Use lower case letters, digits and _.";
      return;
    }
    if (typeNames().indexOf(n) >= 0) {
      error.textContent = "That type exists.";
      return;
    }
    setTypes(listSetting("types").concat([n]), listSetting("owned_types"), "type " + n + ": added");
    selected[editTab] = n;
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

function typeAskForm(t: TypeRow, done: () => void) {
  var form = el("form", null, "edit");
  var ask = document.createElement("input");
  ask.type = "checkbox";
  ask.checked = t.asks;
  field(form, "Ask which Line Item each time", ask);
  // the asking starts on one day for the household: asked for here only while it has none
  var from = dateInput("");
  if (!t.asks && !settingNow("owned_from")) field(form, "Starting from (Transactions before stay where they are)", from);
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    if (ask.checked === t.asks) {
      error.textContent = "Nothing changed.";
      return;
    }
    var isLineItem = lineItemsNow().some(function (c) {
      return c.line_item === t.name;
    });
    if (ask.checked && !isLineItem) {
      error.textContent =
        "Add " +
        t.name +
        " as a Line Item first, under Line Items: a merchant is given a type that asks the way it is given a Line Item.";
      return;
    }
    if (ask.checked && !settingNow("owned_from")) {
      // the day the asking starts is one day for the household: given here when it has none
      if (!isDate(from.value)) {
        error.textContent = "Give the day the asking starts: Transactions before it stay where they are.";
        return;
      }
      stageSetting("owned_from", from.value, "types that ask start on " + from.value);
    }
    var without = function (list: string[]) {
      return list.filter(function (x) {
        return x !== t.name;
      });
    };
    if (ask.checked)
      setTypes(
        without(listSetting("types")),
        listSetting("owned_types").concat([t.name]),
        "type " + t.name + ": asks which Line Item",
      );
    else
      setTypes(listSetting("types").concat([t.name]), without(listSetting("owned_types")), "type " + t.name + ": only describes");
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

function typeChangeForm(t: TypeRow, done: () => void) {
  var form = el("form", null, "edit");
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var without = function (list: string[]) {
    return list.filter(function (x) {
      return x !== t.name;
    });
  };
  if (!t.asks) {
    var name = field(form, "Name", textInput(t.name, "", "lower_case"));
    var others = typeNames().filter(function (x) {
      return x !== t.name;
    });
    var into = field(form, "Or count it as", choice([""].concat(others), "", { "": "(its own type)" }));
    var keep = el("button", "Keep", "filled");
    keep.type = "submit";
    actions.appendChild(keep);
    form.onsubmit = function (ev) {
      ev.preventDefault();
      var to = into.value || name.value.trim();
      if (!/^[a-z][a-z0-9_]*$/.test(to)) {
        error.textContent = "Use lower case letters, digits and _.";
        return;
      }
      if (to === t.name) {
        error.textContent = "Nothing changed.";
        return;
      }
      if (!into.value && typeNames().indexOf(to) >= 0) {
        error.textContent = "That type exists: choose it under Or count it as.";
        return;
      }
      var plain = without(listSetting("types"));
      setTypes(
        into.value ? plain : plain.concat([to]),
        listSetting("owned_types"),
        "type " + t.name + ": " + (into.value ? "counted as " : "renamed ") + to,
      );
      stage({ kind: "type_merge", type: t.name, same_as: to }, "type " + t.name + ": counted as " + to);
      selected[editTab] = to;
      done();
    };
  }
  actions.appendChild(
    button(
      "Remove type",
      function () {
        setTypes(without(listSetting("types")), without(listSetting("owned_types")), "type " + t.name + ": removed");
        selected[editTab] = null;
        done();
      },
      "text danger",
    ),
  );
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// ---- Groups ----

interface GroupRow {
  name: string;
  members: Row[];
}

function groupsNow(): GroupRow[] {
  var by: Record<string, Row[]> = {};
  lineItemsNow().forEach(function (c) {
    var g = lineItemNow(c).group;
    (by[g] = by[g] || []).push(c);
  });
  // in the order the household put them, the rest by name, what has no Group last
  var names = Object.keys(by).sort(function (a, b) {
    return (a ? 0 : 1) - (b ? 0 : 1) || (a < b ? -1 : a > b ? 1 : 0);
  });
  return inSavedOrder(names, groupOrderNow()).map(function (name) {
    return { name: name, members: by[name] };
  });
}

// Move every Line Item of a Group to another name: a rename when the name is new, a merge when it is a Group.
function regroup(g: GroupRow, to: string) {
  // its place in the order goes with it: under the new name, or to the group it folds into
  var order = groupOrderNow();
  if (order.indexOf(g.name) >= 0)
    setGroupOrder(
      order
        .map(function (n) {
          return n === g.name ? to : n;
        })
        .filter(function (n, i, all) {
          return all.indexOf(n) === i;
        }),
    );
  g.members.forEach(function (c) {
    var now = lineItemNow(c);
    stageLineItem(
      c,
      { group: to },
      "Line Item " + c.line_item + ": Group " + (to || "(none)") + ", priority " + (now.priority || "(none)"),
    );
  });
}

function drawGroups(body: HTMLElement) {
  // the order the pages list the Groups in: drag one, or move it with Alt and an arrow key
  var named = groupsNow().filter(function (g) {
    return g.name;
  });
  if (named.length > 1) {
    body.appendChild(
      el("p", "Drag a Group to where the pages should list it. Budget and this page follow the order.", "support"),
    );
    var strip = el("div", null, "group-order");
    strip.setAttribute("aria-label", "The Groups in order");
    named.forEach(function (g) {
      var b = el("button", g.name);
      b.type = "button";
      b.dataset.tab = g.name; // what the reorder reads as its key
      strip.appendChild(b);
    });
    reorderable(strip, function (keys) {
      setGroupOrder(keys);
      redrawEditor();
    });
    body.appendChild(strip);
  }
  masterDetail(body, {
    items: groupsNow(),
    noun: "Groups",
    unit: ["Group", "Groups"],
    key: function (g) {
      return g.name;
    },
    title: function (g) {
      return g.name || "No Group";
    },
    sub: function (g) {
      return g.members.length === 1 ? "1 Line Item" : g.members.length + " Line Items";
    },
    empty:
      "Choose a Group to rename it or fold it into another. A Group is the Line Items that name it: a Line Item is moved between Groups under Line Items.",
    detail: function (g, panel, done) {
      facts(panel, [
        [
          "Line Items",
          g.members
            .map(function (c) {
              return c.line_item;
            })
            .join(", "),
        ],
      ]);
      var form = el("form", null, "edit");
      var name = field(form, "Name", textInput(g.name));
      var others = groupsNow()
        .map(function (x) {
          return x.name;
        })
        .filter(function (x) {
          return x && x !== g.name;
        });
      var into = field(form, "Or fold it into", choice([""].concat(others), "", { "": "(keep it a Group)" }));
      var error = el("div", "", "error");
      var actions = el("div", null, "actions");
      var keep = el("button", "Keep", "filled");
      keep.type = "submit";
      actions.appendChild(keep);
      form.onsubmit = function (ev) {
        ev.preventDefault();
        var to = into.value || name.value.trim();
        if (!to || to === g.name) {
          error.textContent = "Nothing changed.";
          return;
        }
        var shares = into.value ? "" : sharesName([], to);
        if (shares) {
          error.textContent = shares;
          return;
        }
        regroup(g, to);
        selected[editTab] = to;
        done();
      };
      form.appendChild(actions);
      form.appendChild(error);
      section(
        panel,
        "Rename or fold",
        "Each of its Line Items moves to the new name. A name that is already a Group folds this one into it.",
      ).appendChild(form);
      foldSections(panel, "group|" + g.name);
    },
  });
}

// What a Line Item counts as, shown and changed on the Line Item itself: each is a fact on the Line Item's own
// record (what it counts as, whether it is offered first), but the one that is a choice about the retirement
// plan, which stays the plan's setting. A list no Line Item is in yet stands at its default, so ticking one
// here starts from that default.
var LINE_ITEM_ROLES: string[][] = [
  ["medical", "Medical care"],
  ["out_of_pocket", "Counts toward the health plan's out-of-pocket maximum"],
  ["setting:hsa_spending_line_items", "The HSA pays for it in retirement"],
  ["dcfsa", "Paid back from the dependent care FSA"],
  ["lpfsa", "Paid back from the limited-purpose FSA"],
  ["care", "Care for a child: its Transactions marked tax eligible count toward the care credit"],
  ["interest", "Bank interest received, for the return"],
  ["tuition", "Tuition: what an education account's withdrawals are set beside"],
  ["mortgage_interest", "Mortgage interest paid, for a home with no loan schedule"],
  ["property_tax", "Property tax paid, for a home with no tax bill"],
  ["offered", "Offered first when a Transaction asks which Line Item"],
];
var ROLE_DEFAULTS: Record<string, string[]> = {
  medical: ["medical", "dental", "vision"],
  out_of_pocket: ["medical"],
  "setting:hsa_spending_line_items": ["medical"],
};

// The Line Items a role names as it stands with the edits in hand (its default when none is in it): the
// Line Items whose record says so, or for the one that is a setting, the setting's list.
function roleList(role: string): string[] {
  var named: string[];
  if (role.indexOf("setting:") === 0)
    named = settingNow(role.slice(8))
      .split(",")
      .map(function (n) {
        return n.trim();
      })
      .filter(Boolean);
  else
    named = ((editor && editor.line_items) || [])
      .filter(function (c) {
        return role === "offered" ? lineItemRecord(c).offered === "yes" : countsAs(c).indexOf(role) >= 0;
      })
      .map(function (c) {
        return c.line_item;
      });
  if (named.length) return named;
  return role === "care" ? roleList("dcfsa") : (ROLE_DEFAULTS[role] || []).slice();
}

// Whether a role's list is the one in force by default: no Line Item's record, and no setting, names any.
function roleUnset(role: string): boolean {
  if (role === "offered") return false;
  if (role.indexOf("setting:") === 0) return !settingNow(role.slice(8)).trim();
  return !((editor && editor.line_items) || []).some(function (c) {
    return countsAs(c).indexOf(role) >= 0;
  });
}

function lineItemRoles(panel: HTMLElement, c: Row, done: () => void) {
  var box = section(
    panel,
    "What it counts as",
    "Where the engine treats a Line Item in a way of its own. Each is kept on the Line Item's own record.",
  );
  var form = el("form", null, "edit");
  var list = el("div", null, "role-list");
  var boxes: { key: string; words: string; input: HTMLInputElement; was: boolean }[] = [];
  LINE_ITEM_ROLES.forEach(function (role) {
    var label = el("label");
    var input = document.createElement("input");
    input.type = "checkbox";
    input.checked = roleList(role[0]).indexOf(c.line_item) >= 0;
    label.appendChild(input);
    label.appendChild(el("span", role[1]));
    list.appendChild(label);
    boxes.push({ key: role[0], words: role[1], input: input, was: input.checked });
  });
  form.appendChild(list);
  var note = changeNote(editTarget({ kind: "line_item", line_item: c.line_item }));
  if (note) form.appendChild(el("span", note, "tag warn"));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var changed = boxes.filter(function (b) {
      return b.input.checked !== b.was;
    });
    if (!changed.length) {
      error.textContent = "Nothing changed.";
      return;
    }
    var all = (editor && editor.line_items) || [];
    changed.forEach(function (b) {
      var words = "Line Item " + c.line_item + ": " + (b.input.checked ? "" : "no longer ") + lowerFirst(b.words);
      var names = roleList(b.key).filter(function (n) {
        return n !== c.line_item;
      });
      if (b.input.checked) names.push(c.line_item);
      if (b.key.indexOf("setting:") === 0) {
        stageSetting(b.key.slice(8), names.join(", "), words);
        return;
      }
      if (b.key === "offered") {
        stageLineItem(c, { offered: b.input.checked ? "yes" : "" }, words);
        return;
      }
      // a list at its default is in no Line Item's record yet: the Line Items it stood at take it with this one,
      // so writing the first down changes nothing else
      (roleUnset(b.key) ? names : [c.line_item]).forEach(function (name) {
        var row = all.filter(function (x) {
          return x.line_item === name;
        })[0];
        if (!row) return;
        var tags = countsAs(row).filter(function (t) {
          return t !== b.key;
        });
        if (name !== c.line_item || b.input.checked) tags.push(b.key);
        stageLineItem(
          row,
          { counts_as: tags.join(", ") },
          name === c.line_item ? words : "Line Item " + name + ": " + lowerFirst(b.words),
        );
      });
    });
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
}

function lowerFirst(s: string) {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

// A bank's or a store's word as a setting names it (categorize.settings_key): lower case, the rest _.
function wordKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

var WORD_KINDS: string[][] = [
  ["bank", "A bank's word", "a guess offered in Review"],
  ["store", "A store's department", "an order's items are filed under it"],
];

// The words of one source (bank, store) as they stand with the edits in hand: {the word: the Line Item it means}.
// Each is a record of its own (the ledger's line_item_words).
function wordsNow(source: string): Record<string, string> {
  var out: Record<string, string> = {};
  var ids: Record<string, boolean> = {};
  Object.keys((editor && editor.records && editor.records.line_item_word) || {}).forEach(function (id) {
    ids[id] = true;
  });
  [staged, savedEdits].forEach(function (held) {
    Object.keys(held).forEach(function (t) {
      if (t.indexOf("line_item_word|") === 0) ids[t.slice("line_item_word|".length)] = true;
    });
  });
  Object.keys(ids).forEach(function (id) {
    var at = id.indexOf("|");
    if (id.slice(0, at) !== source) return;
    var now = recordNow("line_item_word", id);
    if (now && now.line_item) out[id.slice(at + 1)] = now.line_item;
  });
  return out;
}

// What banks and stores call the Line Item: a bank's own word for a line is a guess for Review, and a store's
// department files an order's items. The household's own words, each kept as a record and shown on the Line Item.
function lineItemWords(panel: HTMLElement, c: Row, done: () => void) {
  var box = section(
    panel,
    "What banks and stores call it",
    "A bank's download may carry its own word for a Transaction: that word is a guess for Review, never a decision. A store's order " +
      "history names a department for each item: the item is filed under the Line Item that department means.",
  );
  WORD_KINDS.forEach(function (kind) {
    var words = wordsNow(kind[0]);
    var mine = Object.keys(words)
      .filter(function (k) {
        return words[k] === c.line_item;
      })
      .sort();
    if (!mine.length) return;
    var chips = el("div", null, "search-chips");
    chips.appendChild(el("span", kind[1] + ":", "support"));
    mine.forEach(function (k) {
      var word = k.replace(/_/g, " ");
      var chip = el("span", null, "fchip");
      chip.appendChild(el("span", word, "fchip-body"));
      var x = button(
        "",
        function () {
          stageRecord(
            "line_item_word",
            { source: kind[0], word: k },
            {},
            lowerFirst(kind[1]) + " " + word + ": no longer " + c.line_item,
            true,
          );
          done();
        },
        "x",
      );
      x.appendChild(icon("close"));
      x.setAttribute("aria-label", "Remove " + word);
      chip.appendChild(x);
      chips.appendChild(chip);
    });
    box.appendChild(chips);
  });
  var form = el("form", null, "edit inline-form");
  var labels: Record<string, string> = {};
  WORD_KINDS.forEach(function (k) {
    labels[k[0]] = k[1];
  });
  var kindPick = field(
    form,
    "Whose word",
    choice(
      WORD_KINDS.map(function (k) {
        return k[0];
      }),
      "bank",
      labels,
    ),
  );
  var word = field(form, "The word", textInput("", "", "as the download has it"));
  var error = el("div", "", "error");
  var add = el("button", "Keep", "text");
  add.type = "submit";
  form.appendChild(add);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var key = wordKey(word.value);
    if (!key || key.length > 60) {
      error.textContent = "Give the word as the bank or the store writes it.";
      return;
    }
    var all = wordsNow(kindPick.value);
    if (all[key] === c.line_item) {
      error.textContent = "It already means " + pretty(c.line_item) + ".";
      return;
    }
    stageRecord(
      "line_item_word",
      { source: kindPick.value, word: key },
      { line_item: c.line_item },
      lowerFirst(labels[kindPick.value]) +
        " " +
        key.replace(/_/g, " ") +
        ": " +
        c.line_item +
        (all[key] ? " (it meant " + all[key] + ")" : ""),
    );
    done();
  };
  form.appendChild(error);
  box.appendChild(form);
}
