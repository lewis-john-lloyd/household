// Taxes, Giving: who the year's gifts went to under each giving Line Item, and whether gifts to each count
// toward the deduction. The Budget page keeps the giving Line Items with what was budgeted and spent; who was
// given what is a question of the tax year, so it is answered here, beside Medical.

var givingYear = ""; // the year shown: this year until another is chosen

function redrawGiving(key: string) {
  drawTaxes();
  document.querySelectorAll<HTMLElement>("#taxes-body [data-fold]").forEach(function (n) {
    if (n.dataset.fold === key) n.focus({ preventScroll: true });
  });
}

function drawGiving(body: HTMLElement) {
  if (!budget.data) {
    var wait = el("p", "Loading…", "support");
    wait.id = "giving-loading";
    body.appendChild(wait);
    call(
      "getBudgetBook",
      [],
      function (d) {
        budget.data = d;
        if (taxView === "giving") drawTaxes();
      },
      "giving-loading",
    );
    return;
  }
  var now = today().slice(0, 4);
  var years: Record<string, boolean> = {};
  years[now] = true;
  (budget.data.gifts || []).forEach(function (g) {
    years[g.month.slice(0, 4)] = true;
  });
  if (!givingYear || !years[givingYear]) givingYear = now;
  var head = el("div", null, "tax-head");
  head.appendChild(el("h2", "Giving in " + givingYear));
  var pick = el("select") as HTMLSelectElement;
  pick.setAttribute("aria-label", "Year");
  Object.keys(years)
    .sort()
    .reverse()
    .forEach(function (y) {
      var o = el("option", y) as HTMLOptionElement;
      o.value = y;
      o.selected = y === givingYear;
      pick.appendChild(o);
    });
  pick.onchange = function () {
    givingYear = pick.value;
    drawTaxes();
  };
  head.appendChild(pick);
  body.appendChild(head);
  var v = budgetView(budget.data.book, givingYear, "", false, today());
  var giving: ViewLine[] = [];
  v.groups.forEach(function (g) {
    g.lines.forEach(function (l) {
      if (l.recipients.length) giving.push(l);
    });
  });
  if (!giving.length) {
    empty(
      body,
      "No gifts in " + givingYear + ".",
      "A gift is a Transaction in a giving Line Item: one in the Group the giving_group setting names.",
    );
    return;
  }
  if (v.deductible)
    body.appendChild(
      el(
        "p",
        money.format(v.deductible.given) +
          " given in " +
          v.deductible.year +
          (v.deductible.year === now ? " so far" : "") +
          " to recipients marked deductible" +
          (v.deductible.unsaid ? "; " + countOf(v.deductible.unsaid, "recipient", "recipients") + " not marked yet." : "."),
        "support giving-deductible",
      ),
    );
  var wrap = el("div", null, "scroll");
  var table = el("table", null, "bv giving");
  var top = el("tr");
  ["Recipient", "Gifts", "Given", "Deductible"].forEach(function (h, i) {
    top.appendChild(el("th", h, i === 2 ? "" : "text"));
  });
  var thead = el("thead");
  thead.appendChild(top);
  table.appendChild(thead);
  var tbody = el("tbody");
  giving.forEach(function (l) {
    var gr = el("tr", null, "group");
    cell(gr, pretty(l.line_item), "text");
    cell(gr, countOf(l.recipients.length, "recipient", "recipients"), "text");
    cell(gr, money.format(l.actual));
    cell(gr, "", "text");
    tbody.appendChild(gr);
    l.recipients.forEach(function (r) {
      tbody.appendChild(recipientRow(r, givingYear, l.line_item, v.through));
      if (giftsOpen[l.line_item + "|" + r.key]) tbody.appendChild(recipientGifts(r, l.line_item, v.through, "", l.recipients));
    });
  });
  table.appendChild(tbody);
  wrap.appendChild(table);
  body.appendChild(wrap);
}

// A recipient of gifts under its giving line item: what it was given in the year so far, and whether gifts
// to it count toward the deduction, marked here (a recipient edit, saved like any other).
var giftsOpen: Record<string, boolean> = {}; // "Line Item|key": a recipient whose gifts are shown

function recipientRow(r: Recipient, year: string, line_item: string, through: string) {
  var t = "recipient|" + r.key.toUpperCase();
  var e = edited(t);
  var said = e ? String((e.edit as Record<string, string>).deductible || "") : r.deductible;
  var row = el("tr", null, "rec recipient");
  // the name opens the recipient's gifts, each with its fixes: a gift that isn't one moves to another Line Item
  var open = line_item + "|" + r.key;
  var name = cell(row, "");
  var toggle = button(
    r.name,
    function () {
      giftsOpen[open] = !giftsOpen[open];
      redrawGiving("gifts:" + open);
    },
    "fold-name",
  );
  toggle.dataset.fold = "gifts:" + open;
  toggle.setAttribute("aria-expanded", String(!!giftsOpen[open]));
  name.appendChild(toggle);
  if (changedText(t)) name.appendChild(el("span", "changed", "tag warn"));
  cell(row, countOf(r.gifts, "gift", "gifts") + " in " + year, "text");
  cell(row, money.format(r.given));
  var sc = cell(row, "", "text status");
  if (!r.key) {
    // a gift whose line names no payee (a check, say): there is no one to mark
    sc.appendChild(el("span", "No payee to mark", "muted"));
    return row;
  }
  var pick = el("select", null, "deductible-pick") as HTMLSelectElement;
  pick.setAttribute("aria-label", "Whether gifts to " + r.name + " are deductible");
  pick.dataset.fold = t;
  [
    ["", "Deductible?"],
    ["yes", "Deductible"],
    ["no", "Not deductible"],
  ].forEach(function (o) {
    if (o[0] === "" && said) return; // once said, it is yes or no
    var opt = el("option", o[1]) as HTMLOptionElement;
    opt.value = o[0];
    opt.selected = o[0] === said;
    pick.appendChild(opt);
  });
  pick.onclick = function (ev) {
    ev.stopPropagation();
  };
  pick.onchange = function () {
    if (pick.value === r.deductible && staged[t]) unstage(t);
    else if (pick.value)
      stage(
        { kind: "recipient", key: r.key, deductible: pick.value },
        r.name + ": " + (pick.value === "yes" ? "deductible" : "not deductible"),
      );
    redrawGiving(t);
  };
  sc.appendChild(pick);
  if (said === "") row.classList.add("unsaid");
  return row;
}

// A recipient's gifts this year, so far as the period goes: the lines giving.py summed under it (gift_lines),
// read in one call for the giving line item's year, each with its fixes (evidence.ts).
function recipientGifts(r: Recipient, line_item: string, through: string, nest: string, all: Recipient[]) {
  var tr = el("tr", null, "rec gift-lines" + nest);
  var td = el("td");
  td.colSpan = 4;
  tr.appendChild(td);
  var year = through.slice(0, 4);
  var ids: Record<string, boolean> = {};
  ((budget.data && budget.data.gifts) || []).forEach(function (g) {
    if (g.key === r.key && g.line_item === line_item && g.month.slice(0, 4) === year && g.month <= through.slice(0, 7))
      ids[g.txn_id] = true;
  });
  var id = "gifts-" + (line_item + "-" + r.key).replace(/[^a-z0-9]+/gi, "-");
  td.id = id;
  td.appendChild(el("span", "Loading…", "support"));
  call(
    "getLines",
    [year + "-01-01", through, [line_item], []],
    function (list) {
      var mine = list.filter(function (t) {
        return ids[t.id] && t.line_item === line_item;
      });
      var draw = function () {
        td.textContent = "";
        td.appendChild(sameRecipient(r, line_item, through, all, draw));
        td.appendChild(lineList(mine, draw));
      };
      draw();
    },
    id,
  );
  return tr;
}

// Whether a recipient is another one under a second key (a store's round-up spelled two ways, a gift with no
// payee): said here with Same as, a `recipient_merge` edit, so their gifts count as one recipient's after the
// next run. The keys already counted with it are named, each with Separate to take it back out.
function sameRecipient(r: Recipient, line_item: string, through: string, all: Recipient[], redraw: () => void) {
  var box = el("div", null, "same-recipient");
  var year = through.slice(0, 4);
  var target = editTarget({ kind: "recipient_merge", key: r.key });
  var e = edited(target);
  if (e) {
    var into = String((e.edit as Record<string, string>).same_as);
    box.appendChild(
      el("span", into ? "Counts as " + nameOf(into, all) + " after the next run" : "On its own after the next run", "tag warn"),
    );
    if (into) box.appendChild(el("span", mergeDeductible(r, into, all), "support merge-after"));
    if (staged[target])
      box.appendChild(
        button(
          "Undo",
          function () {
            unstage(target);
            redraw();
          },
          "text",
        ),
      );
  } else {
    var others = all.filter(function (x) {
      return x.key !== r.key;
    });
    if (others.length) {
      var label = el("label", null, "move-to");
      label.appendChild(el("span", "Same recipient as"));
      var pick = document.createElement("select");
      pick.appendChild(el("option", "Choose\u2026"));
      (pick.firstChild as HTMLOptionElement).value = "";
      others.forEach(function (x) {
        var o = el("option", x.name);
        o.value = x.key;
        pick.appendChild(o);
      });
      label.appendChild(pick);
      box.appendChild(label);
      box.appendChild(
        button(
          "Count as one",
          function () {
            if (!pick.value) return;
            stage(
              { kind: "recipient_merge", key: r.key, same_as: pick.value },
              r.name + " is the same recipient as " + nameOf(pick.value, all),
            );
            redraw();
          },
          "text",
        ),
      );
    }
  }
  // the keys counted with this recipient, each with the way back out
  var joined: Record<string, boolean> = {};
  ((budget.data && budget.data.gifts) || []).forEach(function (g) {
    if (g.key === r.key && g.from_key && g.line_item === line_item && g.month.slice(0, 4) === year) joined[g.from_key] = true;
  });
  Object.keys(joined).forEach(function (k) {
    var t = editTarget({ kind: "recipient_merge", key: k });
    var row = el("div", null, "joined-key support");
    row.appendChild(document.createTextNode("Includes gifts under " + k + " "));
    if (edited(t)) row.appendChild(el("span", "on its own after the next run", "tag warn"));
    if (staged[t] || !edited(t))
      row.appendChild(
        button(
          staged[t] ? "Undo" : "Separate",
          function () {
            if (staged[t]) unstage(t);
            else stage({ kind: "recipient_merge", key: k, same_as: "" }, k + " is a recipient of its own");
            redraw();
          },
          "text",
        ),
      );
    box.appendChild(row);
  });
  return box;
}

function nameOf(key: string, all: Recipient[]) {
  var hit = all.filter(function (x) {
    return x.key === key;
  })[0];
  return hit ? hit.name : key;
}

// What saying a recipient is another does to the year's deductible gifts under its line item: its gifts take
// the other's deductible answer (a change to that answer in hand counted too).
function mergeDeductible(r: Recipient, into: string, all: Recipient[]) {
  var said = function (x: Recipient) {
    var e = edited("recipient|" + x.key.toUpperCase());
    return e ? String((e.edit as Record<string, string>).deductible) : x.deductible;
  };
  var now = all.reduce(function (t, x) {
    return t + (said(x) === "yes" ? x.given : 0);
  }, 0);
  var target = all.filter(function (x) {
    return x.key === into;
  })[0];
  var after = now - (said(r) === "yes" ? r.given : 0) + (target && said(target) === "yes" ? r.given : 0);
  return Math.abs(after - now) < 0.5
    ? "The year's deductible gifts under it stay " + money.format(now) + "."
    : "The year's deductible gifts under it go from " + money.format(now) + " to about " + money.format(after) + ".";
}
