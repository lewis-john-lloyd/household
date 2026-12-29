// Books's Categories: the three things a line is filed by, each in its own view. A category is a budget line. A
// group is a set of categories. A type describes the thing bought, whatever line item paid (linetypes.py).
// Here a category is renamed, regrouped, counted under another or ended, and told what its lines usually are;
// a type is added, made to ask which budget line, counted as another or removed; and a group is renamed or
// folded into another.

var categoriesView = "categories";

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

// What a category's record says of it beyond its group: what it counts as, whether it is offered first, the
// day it ended. An edit of a category carries all of it, so a change to one fact leaves the others standing.
var CATEGORY_FACTS = ["counts_as", "offered", "retired"];

/** The category as the page read it from the ledger, which a save holds against the ledger as it stands. */
function categoryWas(c: Row): Row {
  var was: Row = { group: c.group || "", priority: c.priority || "" };
  CATEGORY_FACTS.forEach(function (f) {
    was[f] = c[f] || "";
  });
  return was;
}

/** A category's whole record as the edits in hand leave it. */
function categoryRecord(c: Row): Row {
  var e = edited(editTarget({ kind: "category", category: c.category }));
  var row = e ? (e.edit as Row) : c;
  var out: Row = { group: row.group || "", priority: row.priority || "" };
  CATEGORY_FACTS.forEach(function (f) {
    out[f] = row[f] !== undefined ? row[f] || "" : c[f] || "";
  });
  return out;
}

/** Stage a category with some of its record changed: the whole record goes, as it will stand. */
function stageCategory(c: Row, changes: Row, text: string) {
  var next = categoryRecord(c);
  Object.keys(changes).forEach(function (f) {
    next[f] = changes[f];
  });
  var was = categoryWas(c);
  var same = Object.keys(next).every(function (f) {
    return next[f] === was[f];
  });
  var edit: Edit = Object.assign({ kind: "category", category: c.category }, next, { was: was });
  if (same && !savedEdits[editTarget(edit)]) unstage(editTarget(edit));
  else stage(edit, text);
}

/** What a category counts as (its record's counts_as), as the edits in hand leave it. */
function countsAs(c: Row): string[] {
  return categoryRecord(c)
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

// A category's group, priority and usual type as the edits in hand leave them.
function categoryNow(c: Row) {
  var e = edited(editTarget({ kind: "category", category: c.category }));
  var t = edited(editTarget({ kind: "category_type", category: c.category }));
  var row = e ? (e.edit as Row) : c;
  return { group: row.group || "", priority: row.priority || "", type: t ? String((t.edit as Row).type) : c.type || "" };
}

// The categories that are budget lines now: one counted under another (renamed or merged) is not listed.
function categoriesNow(): Row[] {
  var merged: Record<string, boolean> = {};
  Object.keys(staged)
    .concat(Object.keys(savedEdits))
    .forEach(function (t) {
      if (t.indexOf("alias|") === 0) merged[t.slice(6)] = true;
    });
  var rows = editor!.categories.filter(function (c) {
    return !c.same_as && !merged[c.category];
  });
  // one added by an edit in hand shows at once
  Object.keys(staged).forEach(function (t) {
    var e = staged[t].edit as Row;
    if (
      e.kind === "category" &&
      !merged[e.category] &&
      !rows.some(function (c) {
        return c.category === e.category;
      })
    )
      rows.push({ category: e.category, group: e.group || "", priority: e.priority || "", use: "", type: "", same_as: "" });
  });
  return rows;
}

function drawCategories(body: HTMLElement) {
  var seg = el("span", null, "segmented");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Show");
  [
    ["categories", "Categories"],
    ["types", "Types"],
    ["groups", "Groups"],
  ].forEach(function (v) {
    var b = button(v[1], function () {
      categoriesView = v[0];
      selected[editTab] = null;
      redrawEditor();
    });
    b.dataset.view = v[0];
    b.setAttribute("aria-pressed", String(categoriesView === v[0]));
    seg.appendChild(b);
  });
  body.appendChild(seg);
  var box = el("div");
  body.appendChild(box);
  if (categoriesView === "types") drawTypes(box);
  else if (categoriesView === "groups") drawGroups(box);
  else drawCategoryList(box);
}

// ---- categories ----

var CATEGORY_USE: Record<string, string> = { owned: "asks which line item", owner: "offered first", retired: "ended" };

function drawCategoryList(body: HTMLElement) {
  // by group in the household's order, the ungrouped last, then by name
  var order = groupsNow().map(function (g) {
    return g.name;
  });
  var rank = function (c: Row) {
    var g = categoryNow(c).group;
    return [g ? order.indexOf(g) : order.length, c.category] as [number, string];
  };
  masterDetail(body, {
    items: categoriesNow().sort(function (a, b) {
      var x = rank(a),
        y = rank(b);
      return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0);
    }),
    noun: "categories",
    unit: ["category", "categories"],
    key: function (c) {
      return c.category;
    },
    title: function (c) {
      return c.category;
    },
    sub: function (c) {
      var now = categoryNow(c);
      var ended = c.category in endedDays();
      return [
        now.priority,
        now.type ? "usually " + pretty(now.type) : "",
        ended ? "ended" : CATEGORY_USE[c.use || ""] === "ended" ? "" : CATEGORY_USE[c.use || ""],
      ]
        .filter(Boolean)
        .join(", ");
    },
    section: function (c) {
      return categoryNow(c).group || "No group";
    },
    staged: function (c) {
      return [changeNote("category|" + c.category), changeNote("category_type|" + c.category)].filter(Boolean).join(" ");
    },
    empty: "Choose a category to rename it, regroup it, say what its lines usually are, count it under another or end it.",
    add: [
      {
        label: "New category",
        form: function (panel, done) {
          panel.appendChild(categoryForm(null, done));
        },
      },
    ],
    detail: function (c, panel, done) {
      var now = categoryNow(c);
      var old = editor!.aliases
        .filter(function (a) {
          return a.category === c.category;
        })
        .map(function (a) {
          return a.alias;
        });
      facts(panel, [
        ["Group", now.group],
        ["Priority", now.priority],
        ["Its lines are usually", now.type ? pretty(now.type) : "Many kinds of thing"],
        ["Old names", old.join(", ")],
      ]);
      section(panel, "The category", "Renaming keeps every line, rule and budget: the old name stays understood.").appendChild(
        categoryEditForm(c, done),
      );
      section(
        panel,
        "Count it under another",
        "Its lines, rules and budget lines follow. Nothing is deleted: its name becomes an old name of the other.",
      ).appendChild(categoryMergeForm(c, done));
      categoryEnd(panel, c, done);
      categoryRoles(panel, c, done);
      categoryWords(panel, c, done);
      section(panel, "Old names", "A name the old books used, and the category it counts as now.").appendChild(
        aliasForm(null, done),
      );
      // the card is opened for its facts far more often than to change it: each change behind its heading
      foldSections(panel, "category|" + c.category);
    },
  });
}

// Name, group, priority and what its lines usually are. A new name adds the category under it and makes the old
// one an old name of it, so everything said under the old name still lands here.
function categoryEditForm(c: Row, done: () => void) {
  var form = el("form", null, "edit");
  var now = categoryNow(c);
  var name = field(form, "Name", textInput(c.category, "", "lower_case"));
  var group = field(form, "Group", textInput(now.group));
  var groups = el("datalist");
  groups.id = "category-groups";
  groupsNow().forEach(function (g) {
    var o = document.createElement("option");
    o.value = g.name;
    groups.appendChild(o);
  });
  form.appendChild(groups);
  group.setAttribute("list", groups.id);
  var priority = field(form, "Priority", choice(PRIORITIES, now.priority));
  var kind = typeNames().length ? field(form, "Its lines are usually", typeChoice(now.type, "(many kinds of thing)")) : null;
  if (kind)
    form.appendChild(
      el(
        "p",
        "Set a type only when everything filed here is one kind of thing. A line or its merchant can still say otherwise.",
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
    var renamed = to !== c.category;
    if (
      renamed &&
      editor!.categories.some(function (x) {
        return x.category === to;
      })
    ) {
      error.textContent = "That category exists. To fold this one into it, count it under it below.";
      return;
    }
    if (!renamed && g === now.group && priority.value === now.priority && t === now.type) {
      error.textContent = "Nothing changed.";
      return;
    }
    if (renamed) {
      stage(
        { kind: "category", category: to, group: g, priority: priority.value, was: null },
        "category " + to + ": new, in " + (g || "no group"),
      );
      stage(
        { kind: "alias", alias: c.category, category: to, note: "renamed", was: null },
        "category " + c.category + ": renamed " + to,
      );
      if (t) stage({ kind: "category_type", category: to, type: t }, "category " + to + ": its lines are usually " + pretty(t));
      selected[editTab] = to;
    } else {
      if (g !== now.group || priority.value !== now.priority)
        stageCategory(
          c,
          { group: g, priority: priority.value },
          "category " + c.category + ": group " + (g || "(none)") + ", priority " + (priority.value || "(none)"),
        );
      if (t !== now.type)
        stage(
          { kind: "category_type", category: c.category, type: t },
          "category " + c.category + ": " + (t ? "its lines are usually " + pretty(t) : "no usual type"),
        );
    }
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

function categoryMergeForm(c: Row, done: () => void) {
  var form = el("form", null, "edit");
  var into = field(form, "Count " + c.category + " under", categoryChoice("", "(choose a category)"));
  Array.prototype.slice.call(into.options).forEach(function (o: HTMLOptionElement) {
    if (o.value === c.category) into.removeChild(o);
  });
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var merge = el("button", "Merge", "filled");
  merge.type = "submit";
  actions.appendChild(merge);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    if (!into.value) {
      error.textContent = "Choose the category it counts under.";
      return;
    }
    stage(
      { kind: "alias", alias: c.category, category: into.value, note: "merged", was: null },
      "category " + c.category + ": counted under " + into.value,
    );
    selected[editTab] = into.value;
    done();
  };
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// The categories no longer used, each with the day it ended, from each category's own record.
function endedDays(): Record<string, string> {
  var out: Record<string, string> = {};
  ((editor && editor.categories) || []).forEach(function (c) {
    var day = categoryRecord(c).retired;
    if (day) out[c.category] = day.slice(0, 10);
  });
  return out;
}

// Ending a category: from its own day its lines are asked about again (owners.retire); earlier lines stay.
function categoryEnd(panel: HTMLElement, c: Row, done: () => void) {
  var days = endedDays();
  var is = c.category in days;
  var box = section(
    panel,
    is ? "Ended" : "End it",
    is
      ? "No longer a line item from " +
          (days[c.category] || "a day not yet given") +
          ": its lines from that day are asked about again in Review."
      : "Stop using it as a line item from a day. Lines from that day filed under it are asked about again in Review; earlier lines stay where they are.",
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
        stageCategory(
          c,
          { retired: is ? "" : day!.value },
          "category " + c.category + ": " + (is ? "a line item again" : "ended from " + day!.value),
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
  categories: number;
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
      categories: Number(r.categories) || 0,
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
      "A type describes the thing bought, whatever line item paid. A line gets one from itself, its merchant or its category. A line nothing gives a type is untyped, and no one is asked.",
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
        t.asks ? "asks which line item" : "",
        t.lines ? (t.lines === 1 ? "1 line" : t.lines + " lines") + ", " + cents.format(t.total) : "",
      ]
        .filter(Boolean)
        .join(" · ");
    },
    empty:
      "Choose a type to change it, or add one. Keep the list short: a type is worth having when you would compare it across line items.",
    none: "No types yet. Add the first: a kind of thing you would like to see across line items, like petrol.",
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
        ["Lines since review began", t.lines ? t.lines + ", " + cents.format(t.total) : "None yet"],
        ["Categories whose lines are usually it", t.categories ? String(t.categories) : ""],
        ["Merchants said to be it", t.merchants ? String(t.merchants) : ""],
      ]);
      section(
        panel,
        "Which line item",
        "A type that asks is not a line item itself: each line of it is asked which line item it belongs to, once for a merchant that is always the same one, or line by line.",
      ).appendChild(typeAskForm(t, done));
      section(
        panel,
        "Rename, merge or remove",
        t.asks
          ? "A type that asks is also a category: rename or merge it in Categories, and the type follows."
          : "Counted as another type, everything said to be this one is read as the other. Removed, its lines are untyped.",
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
  field(form, "Ask which line item each time", ask);
  // the asking starts on one day for the household: asked for here only while it has none
  var from = dateInput("");
  if (!t.asks && !settingNow("owned_from")) field(form, "Starting from (lines before stay where they are)", from);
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
    var isCategory = categoriesNow().some(function (c) {
      return c.category === t.name;
    });
    if (ask.checked && !isCategory) {
      error.textContent =
        "Add " +
        t.name +
        " as a category first, under Categories: a merchant is given a type that asks the way it is given a category.";
      return;
    }
    if (ask.checked && !settingNow("owned_from")) {
      // the day the asking starts is one day for the household: given here when it has none
      if (!isDate(from.value)) {
        error.textContent = "Give the day the asking starts: lines before it stay where they are.";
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
        "type " + t.name + ": asks which line item",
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

// ---- groups ----

interface GroupRow {
  name: string;
  members: Row[];
}

function groupsNow(): GroupRow[] {
  var by: Record<string, Row[]> = {};
  categoriesNow().forEach(function (c) {
    var g = categoryNow(c).group;
    (by[g] = by[g] || []).push(c);
  });
  // in the order the household put them, the rest by name, what has no group last
  var names = Object.keys(by).sort(function (a, b) {
    return (a ? 0 : 1) - (b ? 0 : 1) || (a < b ? -1 : a > b ? 1 : 0);
  });
  return inSavedOrder(names, groupOrderNow()).map(function (name) {
    return { name: name, members: by[name] };
  });
}

// Move every category of a group to another name: a rename when the name is new, a merge when it is a group.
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
    var now = categoryNow(c);
    stageCategory(
      c,
      { group: to },
      "category " + c.category + ": group " + (to || "(none)") + ", priority " + (now.priority || "(none)"),
    );
  });
}

function drawGroups(body: HTMLElement) {
  // the order the pages list the groups in: drag one, or move it with Alt and an arrow key
  var named = groupsNow().filter(function (g) {
    return g.name;
  });
  if (named.length > 1) {
    body.appendChild(
      el("p", "Drag a group to where the pages should list it. Budget and this page follow the order.", "support"),
    );
    var strip = el("div", null, "group-order");
    strip.setAttribute("aria-label", "The groups in order");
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
    noun: "groups",
    unit: ["group", "groups"],
    key: function (g) {
      return g.name;
    },
    title: function (g) {
      return g.name || "No group";
    },
    sub: function (g) {
      return g.members.length === 1 ? "1 category" : g.members.length + " categories";
    },
    empty:
      "Choose a group to rename it or fold it into another. A group is the categories that name it: a category is moved between groups under Categories.",
    detail: function (g, panel, done) {
      facts(panel, [
        [
          "Categories",
          g.members
            .map(function (c) {
              return c.category;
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
      var into = field(form, "Or fold it into", choice([""].concat(others), "", { "": "(keep it a group)" }));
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
        regroup(g, to);
        selected[editTab] = to;
        done();
      };
      form.appendChild(actions);
      form.appendChild(error);
      section(
        panel,
        "Rename or fold",
        "Each of its categories moves to the new name. A name that is already a group folds this one into it.",
      ).appendChild(form);
      foldSections(panel, "group|" + g.name);
    },
  });
}

// What a category counts as, shown and changed on the category itself: each is a fact on the category's own
// record (what it counts as, whether it is offered first), but the one that is a choice about the retirement
// plan, which stays the plan's setting. A list no category is in yet stands at its default, so ticking one
// here starts from that default.
var CATEGORY_ROLES: string[][] = [
  ["medical", "Medical care"],
  ["out_of_pocket", "Counts toward the health plan's out-of-pocket maximum"],
  ["setting:hsa_spending_categories", "The HSA pays for it in retirement"],
  ["dcfsa", "Paid back from the dependent care FSA"],
  ["lpfsa", "Paid back from the limited-purpose FSA"],
  ["care", "Care for a child: its lines marked tax eligible count toward the care credit"],
  ["interest", "Bank interest received, for the return"],
  ["mortgage_interest", "Mortgage interest paid, for a home with no loan schedule"],
  ["property_tax", "Property tax paid, for a home with no tax bill"],
  ["offered", "Offered first when a line asks which line item"],
];
var ROLE_DEFAULTS: Record<string, string[]> = {
  medical: ["medical", "dental", "vision"],
  out_of_pocket: ["medical"],
  "setting:hsa_spending_categories": ["medical"],
};

// The categories a role names as it stands with the edits in hand (its default when none is in it): the
// categories whose record says so, or for the one that is a setting, the setting's list.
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
    named = ((editor && editor.categories) || [])
      .filter(function (c) {
        return role === "offered" ? categoryRecord(c).offered === "yes" : countsAs(c).indexOf(role) >= 0;
      })
      .map(function (c) {
        return c.category;
      });
  if (named.length) return named;
  return role === "care" ? roleList("dcfsa") : (ROLE_DEFAULTS[role] || []).slice();
}

// Whether a role's list is the one in force by default: no category's record, and no setting, names any.
function roleUnset(role: string): boolean {
  if (role === "offered") return false;
  if (role.indexOf("setting:") === 0) return !settingNow(role.slice(8)).trim();
  return !((editor && editor.categories) || []).some(function (c) {
    return countsAs(c).indexOf(role) >= 0;
  });
}

function categoryRoles(panel: HTMLElement, c: Row, done: () => void) {
  var box = section(
    panel,
    "What it counts as",
    "Where the engine treats a category in a way of its own. Each is kept on the category's own record.",
  );
  var form = el("form", null, "edit");
  var list = el("div", null, "role-list");
  var boxes: { key: string; words: string; input: HTMLInputElement; was: boolean }[] = [];
  CATEGORY_ROLES.forEach(function (role) {
    var label = el("label");
    var input = document.createElement("input");
    input.type = "checkbox";
    input.checked = roleList(role[0]).indexOf(c.category) >= 0;
    label.appendChild(input);
    label.appendChild(el("span", role[1]));
    list.appendChild(label);
    boxes.push({ key: role[0], words: role[1], input: input, was: input.checked });
  });
  form.appendChild(list);
  var note = changeNote(editTarget({ kind: "category", category: c.category }));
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
    var all = (editor && editor.categories) || [];
    changed.forEach(function (b) {
      var words = "category " + c.category + ": " + (b.input.checked ? "" : "no longer ") + lowerFirst(b.words);
      var names = roleList(b.key).filter(function (n) {
        return n !== c.category;
      });
      if (b.input.checked) names.push(c.category);
      if (b.key.indexOf("setting:") === 0) {
        stageSetting(b.key.slice(8), names.join(", "), words);
        return;
      }
      if (b.key === "offered") {
        stageCategory(c, { offered: b.input.checked ? "yes" : "" }, words);
        return;
      }
      // a list at its default is in no category's record yet: the categories it stood at take it with this one,
      // so writing the first down changes nothing else
      (roleUnset(b.key) ? names : [c.category]).forEach(function (name) {
        var row = all.filter(function (x) {
          return x.category === name;
        })[0];
        if (!row) return;
        var tags = countsAs(row).filter(function (t) {
          return t !== b.key;
        });
        if (name !== c.category || b.input.checked) tags.push(b.key);
        stageCategory(
          row,
          { counts_as: tags.join(", ") },
          name === c.category ? words : "category " + name + ": " + lowerFirst(b.words),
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

// The words of one source (bank, store) as they stand with the edits in hand: {the word: the category it means}.
// Each is a record of its own (the ledger's category_words).
function wordsNow(source: string): Record<string, string> {
  var out: Record<string, string> = {};
  var ids: Record<string, boolean> = {};
  Object.keys((editor && editor.records && editor.records.category_word) || {}).forEach(function (id) {
    ids[id] = true;
  });
  [staged, savedEdits].forEach(function (held) {
    Object.keys(held).forEach(function (t) {
      if (t.indexOf("category_word|") === 0) ids[t.slice("category_word|".length)] = true;
    });
  });
  Object.keys(ids).forEach(function (id) {
    var at = id.indexOf("|");
    if (id.slice(0, at) !== source) return;
    var now = recordNow("category_word", id);
    if (now && now.category) out[id.slice(at + 1)] = now.category;
  });
  return out;
}

// What banks and stores call the category: a bank's own word for a line is a guess for Review, and a store's
// department files an order's items. The household's own words, each kept as a record and shown on the category.
function categoryWords(panel: HTMLElement, c: Row, done: () => void) {
  var box = section(
    panel,
    "What banks and stores call it",
    "A bank's download may carry its own word for a line: that word is a guess for Review, never a decision. A store's order " +
      "history names a department for each item: the item is filed under the category that department means.",
  );
  WORD_KINDS.forEach(function (kind) {
    var words = wordsNow(kind[0]);
    var mine = Object.keys(words)
      .filter(function (k) {
        return words[k] === c.category;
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
            "category_word",
            { source: kind[0], word: k },
            {},
            lowerFirst(kind[1]) + " " + word + ": no longer " + c.category,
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
    if (all[key] === c.category) {
      error.textContent = "It already means " + pretty(c.category) + ".";
      return;
    }
    stageRecord(
      "category_word",
      { source: kindPick.value, word: key },
      { category: c.category },
      lowerFirst(labels[kindPick.value]) +
        " " +
        key.replace(/_/g, " ") +
        ": " +
        c.category +
        (all[key] ? " (it meant " + all[key] + ")" : ""),
    );
    done();
  };
  form.appendChild(error);
  box.appendChild(form);
}
