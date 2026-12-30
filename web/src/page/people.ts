// Setup's Household: the people in the household (people.py), each an adult or a child, with a birth date and
// the line items that are theirs alone. The list is what a rule that turns on a person reads: a child's age on
// a day, or who a line filed under someone's own line item was for. Nothing is worked out from it on this page.

var ROLE_WORDS: Record<string, string> = { adult: "Adult", child: "Child" };

// The people as they stand with the edits in hand (afteredits.ts peopleAfter), adults first.
function peopleNow(): PersonAfter[] {
  var rows = ((editor && editor.people) || []).map(function (r) {
    return {
      id: r.person_id,
      name: r.name || r.person_id,
      role: r.role,
      born: (r.birth_date || "").slice(0, 10),
      lineItems: lineItemsOf(r.line_items || ""),
      email: r.email || "",
    };
  });
  return peopleAfter(rows, editsInHand());
}

// The person as the page read them from the ledger, which a save holds against the ledger as it stands: null
// for someone new.
function personWas(id: string): Record<string, string> | null {
  var r = ((editor && editor.people) || []).filter(function (x) {
    return x.person_id === id;
  })[0];
  if (!r) return null;
  return {
    name: r.name || "",
    role: r.role || "",
    birth_date: (r.birth_date || "").slice(0, 10),
    line_items: lineItemsOf(r.line_items || "").join(", "),
    email: r.email || "",
  };
}

// The person's whole record as an edit, with one address in place of theirs: the address is the person's own
// fact, so it is kept with them. "" takes it away.
function stagePersonEmail(p: PersonAfter, email: string) {
  if (email === p.email) return;
  var edit: Edit = { kind: "person", person_id: p.id, name: p.name, role: p.role, email: email, was: personWas(p.id) };
  if (p.born) edit.birth_date = p.born;
  if (p.lineItems.length) edit.line_items = p.lineItems.join(", ");
  stage(edit, email ? "email " + p.name + " at " + email : "stop emailing " + p.name);
}

function personTarget(id: string) {
  return editTarget({ kind: "person", person_id: id });
}

// "12" for someone with a birth date behind them, "" otherwise
function personAge(p: PersonAfter): string {
  var age = ageOn(p.born, today());
  return age == null ? "" : String(age);
}

function drawPeople(body: HTMLElement) {
  masterDetail(body, {
    items: peopleNow(),
    noun: "people",
    unit: ["person", "people"],
    key: function (p) {
      return p.id;
    },
    title: function (p) {
      return p.name;
    },
    sub: function (p) {
      var age = personAge(p);
      return [(ROLE_WORDS[p.role] || p.role) + (age ? ", " + age : ""), p.lineItems.map(pretty).join(", ")]
        .filter(Boolean)
        .join(" · ");
    },
    section: function (p) {
      return p.role === "adult" ? "Adults" : "Children";
    },
    staged: function (p) {
      return changeNote(personTarget(p.id));
    },
    empty: "Choose a person to change what is recorded about them, or add one.",
    none:
      "No one is listed yet. Add each person in the household: the adults, and each child with a birth date, " +
      "since the rules about children turn on age.",
    add: [
      {
        label: "Add a person",
        form: function (panel, done) {
          panel.appendChild(memberForm(null, done));
        },
      },
    ],
    detail: function (p, panel, done) {
      var age = personAge(p);
      var born = el("span", p.born ? p.born + (age ? " (" + age + ")" : "") : "");
      var who = el("span", ROLE_WORDS[p.role] || p.role);
      facts(panel, [
        ["Role", unrunMark(who, p.unrun)],
        ["Born", p.born ? born : "Not given"],
        ["Email", p.email || "Not given"],
        ["Their own Line Items", p.lineItems.map(pretty).join(", ") || "None"],
      ]);
      var change = section(panel, "Change what is recorded");
      change.appendChild(memberForm(p, done));
      foldSections(panel, "person|" + p.id);
    },
  });
}

// The line items that are one person's own: those chosen as chips, each removed with its x, and a picker to
// add another. A line item someone else already has is not offered.
function lineItemsPicker(chosen: string[], others: string[]) {
  var box = el("div", null, "line-items-pick");
  var chips = el("div", null, "search-chips");
  var draw = function () {
    chips.textContent = "";
    chosen.forEach(function (name) {
      var chip = el("span", null, "fchip");
      chip.appendChild(el("span", pretty(name), "fchip-body"));
      var x = button(
        "",
        function () {
          chosen.splice(chosen.indexOf(name), 1);
          draw();
        },
        "x",
      );
      x.appendChild(icon("close"));
      x.setAttribute("aria-label", "Remove " + pretty(name));
      chip.appendChild(x);
      chips.appendChild(chip);
    });
    chips.hidden = !chosen.length;
  };
  var pick = lineItemChoice("", "Add a Line Item…");
  Array.prototype.slice.call(pick.options).forEach(function (o: HTMLOptionElement) {
    if (others.indexOf(o.value) >= 0) pick.removeChild(o);
  });
  pick.setAttribute("aria-label", "Add a Line Item");
  setTimeout(function () {
    var typed = box.querySelector("input.pick-input"); // the box typeToChoose puts over the picker
    if (typed) typed.setAttribute("aria-label", "Add a Line Item");
  }, 0);
  pick.addEventListener("change", function () {
    if (pick.value && chosen.indexOf(pick.value) < 0) chosen.push(pick.value);
    pick.value = "";
    draw();
  });
  draw();
  box.appendChild(chips);
  box.appendChild(pick);
  return box;
}

// A new person, or what is recorded about one. Removing a person takes them off the list; nothing filed under
// their line items moves.
function memberForm(p: PersonAfter | null, done: () => void) {
  var form = el("form", null, "edit");
  var everyone = peopleNow();
  var name = field(form, "Name", textInput(p ? p.name : "", "wide"));
  var role = field(form, "Role", choice(["adult", "child"], p ? p.role : "adult", ROLE_WORDS));
  var born = field(form, "Birth date", dateInput(p ? p.born : ""));
  var mail = field(form, "Email", textInput(p ? p.email : "", "wide", "sam@example.com"));
  mail.type = "email";
  (form as HTMLFormElement).noValidate = true; // what is wrong with an address is said here, in the page's own words
  form.appendChild(el("p", "Where the weekly emails reach them, when they are sent any. Leave it blank for none.", "support"));
  form.appendChild(el("p", "A child's birth date is needed: which care counts for taxes turns on their age.", "support"));
  var mine = p ? p.lineItems.slice() : [];
  var taken: string[] = [];
  everyone.forEach(function (o) {
    if (!p || o.id !== p.id) taken = taken.concat(o.lineItems);
  });
  // a Group, not a label: a label around the chips would pass a tap on one chip's x to the first chip's
  var theirs = el("div", null, "field-group");
  theirs.setAttribute("role", "group");
  theirs.setAttribute("aria-label", "Their own Line Items");
  theirs.appendChild(el("span", "Their own Line Items"));
  theirs.appendChild(lineItemsPicker(mine, taken));
  form.appendChild(theirs);
  form.appendChild(
    el("p", "The Line Items that are this person's alone, so a Transaction filed under one is known to be theirs.", "support"),
  );
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", p ? "Keep" : "Add person", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var n = name.value.trim().replace(/\s+/g, " ");
    if (!n || n.length > 60) {
      error.textContent = "Give a name of 60 characters or fewer.";
      return;
    }
    if (born.value && (!isDate(born.value) || born.value > today())) {
      error.textContent = "Give a birth date that is not still to come.";
      return;
    }
    if (role.value === "child" && !born.value) {
      error.textContent = "Give the child's birth date.";
      return;
    }
    if (valueProblem("email", mail.value.trim())) {
      error.textContent = "Give one email address, or leave it blank.";
      return;
    }
    if (
      p &&
      n === p.name &&
      role.value === p.role &&
      born.value === p.born &&
      mail.value.trim() === p.email &&
      mine.join(",") === p.lineItems.join(",")
    ) {
      error.textContent = "Nothing changed.";
      return;
    }
    var id = p
      ? p.id
      : newPersonId(
          n,
          everyone.map(function (x) {
            return x.id;
          }),
        );
    var edit: Edit = { kind: "person", person_id: id, name: n, role: role.value, email: mail.value.trim(), was: personWas(id) };
    if (born.value) edit.birth_date = born.value;
    if (mine.length) edit.line_items = mine.join(", ");
    stage(edit, "person " + n + ": " + ROLE_WORDS[role.value].toLowerCase() + (born.value ? ", born " + born.value : ""));
    if (!p) selected[editTab] = id;
    done();
  };
  if (p) {
    var target = personTarget(p.id);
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
    actions.appendChild(
      button(
        "Remove person",
        function () {
          stage(
            { kind: "person", person_id: p.id, name: p.name, role: p.role, email: p.email, remove: "TRUE", was: personWas(p.id) },
            "person " + p.name + ": removed",
          );
          selected[editTab] = null;
          done();
        },
        "text danger",
      ),
    );
  }
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}
