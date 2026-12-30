// Taxes, Education: what went into each education account in a year and what came out, with the tuition paid that
// year beside the withdrawals, and what Wisconsin's Schedule CS makes of it for each beneficiary (education.py):
// what carried in, what was withdrawn within 365 days of its deposit and is added back, what the year subtracts
// and what carries on. The projection uses the year's subtraction and what it adds back. Two of the figures can
// be typed from a return, and then stand ahead of what is worked out.

var educationYear = ""; // the year shown: the latest until another is chosen

function drawEducation(body: HTMLElement, years: EducationYear[]) {
  var head = el("div", null, "tax-head");
  if (!years.length) {
    head.appendChild(el("h2", "Education"));
    body.appendChild(head);
    empty(
      body,
      "No education savings yet.",
      "The next compute lists each education account's contributions and withdrawals by year, and the tuition paid in the Line Items marked Tuition on Books, Line Items.",
    );
    return;
  }
  var y =
    years.filter(function (x) {
      return x.year === educationYear;
    })[0] || years[0];
  educationYear = y.year;
  head.appendChild(el("h2", "Education in " + y.year));
  var pick = el("select") as HTMLSelectElement;
  pick.setAttribute("aria-label", "Year");
  years.forEach(function (x) {
    var o = el("option", x.year) as HTMLOptionElement;
    o.value = x.year;
    o.selected = x.year === y.year;
    pick.appendChild(o);
  });
  pick.onchange = function () {
    educationYear = pick.value;
    drawTaxes();
  };
  head.appendChild(pick);
  body.appendChild(head);
  // the year in four figures, drawn as the Budget page draws its own
  var cards = el("div", null, "a2-cards");
  var card = function (label: string, value: string, note: string) {
    var c = el("div", null, "a2-card");
    c.appendChild(el("span", label, "a2-label"));
    c.appendChild(el("span", value, "a2-big"));
    c.appendChild(el("span", note, "a2-small"));
    cards.appendChild(c);
  };
  card(
    "Put in",
    money.format(y.contributed),
    y.rolledIn ? "and " + money.format(y.rolledIn) + " rolled in from another plan" : "New money, every account",
  );
  card("Taken out", money.format(y.withdrawn), "Withdrawals, every account");
  card(
    "Tuition paid",
    money.format(y.tuitionPaid),
    y.withdrawn > y.tuitionPaid + 0.5
      ? money.format(y.withdrawn - y.tuitionPaid) + " more was taken out than the books show paid"
      : y.withdrawn
        ? "Covers what was taken out"
        : "In the Line Items marked Tuition",
  );
  if (y.subtraction != null)
    card(
      "Wisconsin subtracts",
      money.format(y.subtraction),
      y.addedBack ? "and adds back " + money.format(y.addedBack) : "Schedule CS, every beneficiary",
    );
  body.appendChild(cards);
  var wrap = el("div", null, "scroll");
  var table = el("table", null, "bv education");
  var top = el("tr");
  ["Account", "Whose", "Put in", "Rolled in", "Taken out"].forEach(function (h, i) {
    top.appendChild(el("th", h, i < 2 ? "text" : ""));
  });
  var thead = el("thead");
  thead.appendChild(top);
  table.appendChild(thead);
  var tbody = el("tbody");
  y.accounts.forEach(function (a) {
    var row = el("tr");
    cell(row, pretty(a.account), "text");
    cell(row, a.owner ? pretty(a.owner) : "", "text");
    cell(row, money.format(a.contributed));
    cell(row, a.rolledIn ? money.format(a.rolledIn) : "");
    cell(row, a.withdrawn ? money.format(a.withdrawn) : "");
    tbody.appendChild(row);
  });
  if (!y.accounts.length) {
    var none = el("tr");
    var td = cell(none, "No education account moved this year.", "text");
    td.colSpan = 5;
    tbody.appendChild(none);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  body.appendChild(wrap);
  var filed = y.accounts.filter(function (a) {
    return a.cs;
  });
  if (!filed.length) {
    drawSchool(body, y);
    return;
  }
  // Schedule CS, a row for each beneficiary of one of Wisconsin's own plans
  body.appendChild(el("h3", "Wisconsin's Schedule CS"));
  var wrap2 = el("div", null, "scroll");
  var cs = el("table", null, "bv schedule-cs");
  var csTop = el("tr");
  ["Whose", "Carried in", "Put in", "Withdrawn within 365 days", "Added back", "Limit", "Subtracted", "Carries on"].forEach(
    function (h, i) {
      csTop.appendChild(el("th", h, i ? "" : "text"));
    },
  );
  var thead2 = el("thead");
  thead2.appendChild(csTop);
  cs.appendChild(thead2);
  var body2 = el("tbody");
  filed.forEach(function (a) {
    var c = a.cs!;
    var who = a.owner || a.account;
    var row = el("tr");
    row.dataset.beneficiary = who;
    cell(row, pretty(who), "text");
    collegeFigure(
      cell(row, ""),
      y.year,
      "wi_college_carryover",
      "the carryover into " + y.year,
      who,
      c.carryoverIn,
      c.typedCarryover,
    );
    cell(row, money.format(a.contributed));
    cell(row, c.within365 ? money.format(c.within365) : "");
    cell(row, c.addedBack ? money.format(c.addedBack) : "", c.addedBack ? "over" : "");
    cell(row, a.limit == null ? "" : money.format(a.limit));
    collegeFigure(
      cell(row, ""),
      y.year,
      "wi_college_savings",
      "what " + y.year + "'s return subtracts",
      who,
      c.subtraction,
      c.typedSubtraction,
    );
    cell(row, c.carryoverOut ? money.format(c.carryoverOut) : "");
    body2.appendChild(row);
  });
  cs.appendChild(body2);
  wrap2.appendChild(cs);
  body.appendChild(wrap2);
  body.appendChild(
    el(
      "p",
      "Wisconsin subtracts from income what a year puts into one of its own plans, up to the limit for each beneficiary on a joint return, and what a year puts in above the limit carries on to later years. " +
        "A withdrawal is taken from the oldest money first: what it takes from money put in less than 365 days before is added back to income where an earlier return subtracted it, and leaves the carryover where none did. " +
        "The tax projection subtracts the year's figure and adds back what is added back (Taxes, Return).",
      "support",
    ),
  );
  body.appendChild(
    el(
      "p",
      "What this supposes: money rolled in from another plan is money already saved, so a withdrawal takes it in its turn, oldest first, and it counts neither toward the subtraction nor as put in within 365 days; every earlier year's subtraction was claimed in full; and earnings are left out of the balance a withdrawal is taken from. " +
        "Where a return says otherwise, change the carryover or the subtraction here: your figure stands ahead of what is worked out, from the next run.",
      "support",
    ),
  );
  drawSchool(body, y);
}

// Private school tuition (Wisconsin's Schedule PS): a row for each child with tuition in the year, from the
// tuition Line Items that are the child's own. What a return subtracted can be typed, as on Schedule CS.
function drawSchool(body: HTMLElement, y: EducationYear) {
  if (!y.school.length) return;
  body.appendChild(el("h3", "Private school tuition"));
  var wrap = el("div", null, "scroll");
  var table = el("table", null, "bv school-tuition");
  var top = el("tr");
  ["Whose", "Paid", "From a Wisconsin plan", "Limit", "Subtracted"].forEach(function (h, i) {
    top.appendChild(el("th", h, i ? "" : "text"));
  });
  var thead = el("thead");
  thead.appendChild(top);
  table.appendChild(thead);
  var rows = el("tbody");
  var unowned = false;
  y.school.forEach(function (s) {
    var row = el("tr");
    row.dataset.person = s.person;
    if (!s.person) unowned = true;
    cell(row, s.person ? pretty(s.person) : "No child named", "text");
    cell(row, money.format(s.paid));
    cell(row, s.fromPlan ? money.format(s.fromPlan) : "");
    cell(row, s.limit ? money.format(s.limit) : "");
    if (s.person)
      collegeFigure(
        cell(row, ""),
        y.year,
        "wi_private_tuition",
        "the tuition " + y.year + "'s return subtracts",
        s.person,
        s.subtraction,
        s.typedSubtraction,
      );
    else cell(row, money.format(0)).appendChild(el("span", "Needs a child", "tag warn"));
    rows.appendChild(row);
  });
  table.appendChild(rows);
  wrap.appendChild(table);
  body.appendChild(wrap);
  body.appendChild(
    el(
      "p",
      "Wisconsin subtracts the tuition paid for a child at a private school, up to a limit for each child: one through grade 8 and a higher one from grade 9, going by the child's birth date. " +
        "Tuition paid with money taken out of one of Wisconsin's own college savings plans does not count, so what came out of the child's plan that year is taken off first. " +
        "The figures are the Transactions in the Line Items marked Tuition that are the child's own (Books, Line Items, and Setup, Household). The tax projection subtracts the year's figure (Taxes, Return).",
      "support",
    ),
  );
  if (unowned)
    body.appendChild(
      el(
        "p",
        "Tuition in a Line Item that names no child is not subtracted. Say whose the Line Item is under Setup, Household.",
        "support",
      ),
    );
}

// One Schedule CS figure the household can type from a return: the carryover into a year, or what the year's
// return subtracts, for one beneficiary. It shows the figure in use, says when it is the household's own, and
// keeps a new one as an estimate for the year and person (return_facts), which the next run reads.
function collegeFigure(
  td: HTMLElement,
  year: string,
  key: string,
  label: string,
  who: string,
  value: number,
  typed: number | null,
) {
  var target = editTarget({ kind: "estimate", year: year, key: key, person: who });
  var draw = function () {
    td.textContent = "";
    var e = edited(target);
    td.appendChild(document.createTextNode(money.format(e ? Number((e.edit as Record<string, string>).value) : value)));
    if (e) td.appendChild(el("span", stagedText(target) ? "waiting to be saved" : "applies at the next run", "tag warn"));
    else if (typed != null) td.appendChild(el("span", "yours", "tag"));
    var change = button(
      "Change",
      function () {
        td.textContent = "";
        var input = textInput(String(Math.round((typed != null ? typed : value) * 100) / 100), "");
        input.setAttribute("aria-label", "Your figure for " + label + ", " + pretty(who));
        input.inputMode = "decimal";
        td.appendChild(input);
        td.appendChild(
          button(
            "Keep",
            function () {
              var v = input.value.trim().replace(/[$,]/g, "");
              if (!/^[0-9]+(\.[0-9]+)?$/.test(v)) {
                input.setCustomValidity("A number, like 1200");
                input.reportValidity();
                return;
              }
              stage(
                {
                  kind: "estimate",
                  year: year,
                  key: key,
                  person: who,
                  value: v,
                  was: typed == null ? null : { value: String(typed) },
                },
                "your figure for " + label + " (" + who + "): " + v,
              );
              draw();
            },
            "text",
          ),
        );
        td.appendChild(button("Cancel", draw, "text"));
        input.focus();
      },
      "text",
    );
    change.setAttribute("aria-label", "Change " + label + ", " + pretty(who));
    td.appendChild(change);
    if (staged[target])
      td.appendChild(
        button(
          "Undo",
          function () {
            unstage(target);
            draw();
          },
          "text",
        ),
      );
  };
  draw();
}
