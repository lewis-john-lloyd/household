// Forms for records kept outside Home: the allocation targets (Investments) and a grant (Equity).

// The allocation targets as one line, the way an edit carries them (allocation.as_text).
function allocationText(nodes: { node: string; parent: string; weight: number }[]): string {
  return nodes
    .map(function (n) {
      return (n.parent ? n.node + "<" + n.parent : n.node) + "=" + Number(n.weight.toFixed(4));
    })
    .join("; ");
}

// The targets as they stand with the edit in hand: the tree the ledger has, under the weights staged or saved.
function allocationNow(): { node: string; parent: string; weight: number }[] {
  var rows = ((editor && editor.allocation) || []).map(function (r) {
    return { node: r.node, parent: r.parent || "", weight: Number(r.weight) || 0 };
  });
  var e = edited(editTarget({ kind: "allocation" }));
  if (!e) return rows;
  var given: Record<string, number> = {};
  String((e.edit as Record<string, string>).weights)
    .split(";")
    .forEach(function (part) {
      var m = /^\s*([A-Za-z_]+)(?:<[A-Za-z_]+)?=([0-9.]+)\s*$/.exec(part);
      if (m) given[m[1]] = Number(m[2]);
    });
  return rows.map(function (r) {
    return { node: r.node, parent: r.parent, weight: r.node in given ? given[r.node] : r.weight };
  });
}

// The targets, each node's weight under the node above it, changed here: the weights under one node add to 100.
function allocationTargetsForm(parent: HTMLElement, labels: Record<string, string>) {
  var box = el("div", null, "targets-edit");
  parent.appendChild(box);
  var open = button(
    "Change the targets",
    function () {
      withEditor(function () {
        open.hidden = true;
        drawTargets();
      }, "investments-body");
    },
    "text",
  );
  box.appendChild(open);
  var note = changeNote(editTarget({ kind: "allocation" }));
  if (note) box.appendChild(el("div", note, "tag warn"));
  var drawTargets = function () {
    var nodes = allocationNow();
    var form = el("form", null, "edit");
    form.appendChild(
      el("p", "Each class's share of the class above it, in percent. The shares under one class add up to 100.", "support"),
    );
    var inputs: Record<string, HTMLInputElement> = {};
    var depth = function (n: { parent: string }): number {
      var up = nodes.filter(function (x) {
        return x.node === n.parent;
      })[0];
      return up ? 1 + depth(up) : 0;
    };
    nodes.forEach(function (n) {
      var input = textInput(String(Number(n.weight.toFixed(4))), "");
      input.inputMode = "decimal";
      var label = field(form, labels[n.node] || pretty(n.node), input);
      (label.parentElement as HTMLElement).style.paddingLeft = depth(n) * 16 + "px";
      inputs[n.node] = input;
    });
    var error = el("div", "", "error");
    var actions = el("div", null, "actions");
    var keep = el("button", "Keep", "filled");
    keep.type = "submit";
    actions.appendChild(keep);
    var target = editTarget({ kind: "allocation" });
    if (staged[target])
      actions.appendChild(
        button(
          "Undo",
          function () {
            unstage(target);
            drawInvestments();
          },
          "text",
        ),
      );
    form.onsubmit = function (ev) {
      ev.preventDefault();
      var next = nodes.map(function (n) {
        return { node: n.node, parent: n.parent, weight: Number(inputs[n.node].value.replace(/[%,\s]/g, "")) };
      });
      if (
        next.some(function (n) {
          return isNaN(n.weight) || n.weight < 0 || n.weight > 100 || inputs[n.node].value.trim() === "";
        })
      ) {
        error.textContent = "Give each class a share from 0 to 100.";
        return;
      }
      var text = allocationText(next);
      var why = allocationProblem(text);
      if (why) {
        error.textContent = sentence(
          why.replace(/under ([A-Za-z_]+) add/, function (_m, node) {
            return "under " + (labels[node] || pretty(node)) + " add";
          }),
        );
        return;
      }
      var ledger = (editor!.allocation[0] || { weights: "" }).weights;
      var saved = savedEdits[target];
      var was = saved ? String((saved.edit as Record<string, string>).weights) : ledger;
      if (text === was) {
        unstage(target);
        error.textContent = "Nothing changed.";
        return;
      }
      var top = next
        .filter(function (n) {
          return !n.parent;
        })
        .map(function (n) {
          return (labels[n.node] || pretty(n.node)) + " " + Number(n.weight.toFixed(4)) + "%";
        });
      stage({ kind: "allocation", weights: text, was: { weights: was } }, "allocation targets: " + top.join(", "));
      drawInvestments();
    };
    form.appendChild(actions);
    form.appendChild(error);
    box.appendChild(form);
  };
}

var VEST_EVERY_WORDS: Record<string, string> = {
  "1": "Every month",
  "3": "Every quarter",
  "6": "Every six months",
  "12": "Every year",
};

// Adding a grant or taking one out is rare, so its card is not on the page until it is asked for from the Grants
// section; it stays while it is in use, or while a grant added or taken out is waiting, so that can be undone.
/** The button, in a Grants section, that brings the card up and takes the reader to it. */
function grantFormsButton(redraw: () => void): HTMLElement {
  var open = askButton("grant-forms", "Add or remove a grant", redraw);
  open.classList.add("grant-forms-open");
  return open;
}

// A grant added by hand, for the months before the plan's own awards page reaches the inbox (which then stands
// over it), and a grant taken out.
function grantForms(parent: HTMLElement, grants: { id: string }[], redraw: () => void) {
  var waiting = editsInHand().some(function (h) {
    return h.edit.kind === "grant";
  });
  if (!askedFor["grant-forms"] && !waiting) return;
  var box = el("section", null, "panel w-wide");
  box.id = "grant-forms";
  var head = el("div", null, "item-panel-head");
  head.appendChild(el("h3", "Add a grant"));
  if (!waiting) head.appendChild(askClose("grant-forms", redraw));
  box.appendChild(head);
  box.appendChild(
    el(
      "p",
      "A new award and when it vests, in equal parts from its first vest. The plan's own awards page, once it is in " +
        "the inbox, stands over what is entered here for the same grant.",
      "support",
    ),
  );
  var form = el("form", null, "edit");
  var id = field(form, "Grant id, as the plan names it", textInput("", "", "C123456"));
  var awarded = field(form, "Awarded on", dateInput(""));
  var symbol = field(form, "Symbol", textInput("", "", "ACME"));
  var kind = field(form, "Kind", choice(["RSU", "PSU", "RS"], "RSU"));
  var shares = field(form, "Shares", amountInput(""));
  var first = field(form, "First vest on", dateInput(""));
  var vests = field(form, "Number of vests", amountInput(""));
  var every = field(form, "Vesting", choice(VEST_EVERY, "1", VEST_EVERY_WORDS));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var edit: Edit = {
      kind: "grant",
      grant_id: id.value.trim(),
      award_date: awarded.value,
      symbol: symbol.value.trim().toUpperCase(),
      award_type: kind.value,
      shares: typedAmount(shares),
      first_vest: first.value,
      vests: typedAmount(vests),
      every_months: every.value,
    };
    var wrong = editProblems(edit);
    if (wrong.length) {
      error.textContent = sentence(wrong[0]);
      return;
    }
    stage(
      edit,
      "grant " +
        edit.grant_id +
        ": " +
        edit.shares +
        " " +
        edit.symbol +
        " in " +
        edit.vests +
        " vests, " +
        VEST_EVERY_WORDS[every.value].toLowerCase() +
        " from " +
        first.value,
    );
    redraw();
  };
  form.appendChild(actions);
  form.appendChild(error);
  box.appendChild(form);
  var mine = editsInHand().filter(function (h) {
    return h.edit.kind === "grant";
  });
  if (mine.length || grants.length) {
    box.appendChild(el("h4", "Take a grant out"));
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
              redraw();
            },
            "text",
          ),
        );
      list.appendChild(li);
    });
    grants
      .filter(function (g) {
        return !mine.some(function (h) {
          return h.edit.grant_id === g.id;
        });
      })
      .forEach(function (g) {
        var li = el("li", g.id);
        li.appendChild(
          button(
            "Remove",
            function () {
              stage({ kind: "grant", grant_id: g.id, remove: "yes" }, "grant " + g.id + ": removed");
              redraw();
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
        "A grant taken out stays out until a later awards page lists it again. Shares already vested are not touched.",
        "support",
      ),
    );
  }
  parent.appendChild(box);
}
