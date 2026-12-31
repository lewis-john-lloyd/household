// Taxes, DCFSA and LPFSA: a flexible spending account a plan year at a time (nudges.fsa_detail). What was
// elected, what the administrator has paid back, what is left to claim and by when; then the deposits counted to
// the year and what the account's Line Items spent in it. A Line Item is the account's when it is marked so on
// Books, Line Items, which is where the page sends the reader to change what counts.

var FSA_NAMES: Record<string, string> = { dcfsa: "Dependent care FSA", lpfsa: "Limited-purpose FSA" };
// the mark a Line Item carries, as Books, Line Items words it
var FSA_MARKS: Record<string, string> = {
  dcfsa: "Paid back from the dependent care FSA",
  lpfsa: "Paid back from the limited-purpose FSA",
};
var fsaYear: Record<string, string> = {}; // the plan year shown for each account: the latest until another is chosen

function drawFsa(body: HTMLElement, years: FsaYear[], account: string) {
  var name = FSA_NAMES[account] || account;
  var head = el("div", null, "tax-head");
  if (!years.length) {
    head.appendChild(el("h2", name));
    body.appendChild(head);
    empty(
      body,
      "No election found.",
      "The next run reads each year's election from the pay stubs, and counts the administrator's deposits and what is filed to the Line Items marked " +
        FSA_MARKS[account] +
        ".",
    );
    return;
  }
  var y =
    years.filter(function (x) {
      return x.year === fsaYear[account];
    })[0] || years[0];
  fsaYear[account] = y.year;
  head.appendChild(el("h2", name + " in " + y.year));
  var pick = el("select") as HTMLSelectElement;
  pick.setAttribute("aria-label", "Plan year");
  years.forEach(function (x) {
    var o = el("option", x.year) as HTMLOptionElement;
    o.value = x.year;
    o.selected = x.year === y.year;
    pick.appendChild(o);
  });
  pick.onchange = function () {
    fsaYear[account] = pick.value;
    drawTaxes();
  };
  head.appendChild(pick);
  body.appendChild(head);
  // the answer first, in words, at any width: a phone's cards show their figures alone
  var open = y.left > 0.005;
  body.appendChild(
    el(
      "p",
      !open
        ? "Paid back in full."
        : cents.format(y.left) +
            " is left to claim" +
            (y.deadline ? ", by " + longDate(y.deadline) + "." : ". No claim deadline is set."),
      "fsa-status" + (open ? " warn" : ""),
    ),
  );

  var cards = el("div", null, "a2-cards");
  var card = function (label: string, value: string, note: string, cls?: string) {
    var c = el("div", null, "a2-card" + (cls ? " " + cls : ""));
    c.appendChild(el("span", label, "a2-label"));
    c.appendChild(el("span", value, "a2-big"));
    c.appendChild(el("span", note, "a2-small"));
    cards.appendChild(c);
  };
  var running = y.year === today().slice(0, 4);
  card(
    "Elected",
    cents.format(y.elected),
    running ? "The pay stubs so far and the paychecks still to come" : "From the year's pay stubs",
  );
  card(
    "Paid back",
    cents.format(y.reimbursed),
    y.paidBack.length
      ? y.paidBack.length + (y.paidBack.length === 1 ? " deposit" : " deposits") + " from the administrator"
      : "No deposit counted yet",
  );
  card(
    "Left to claim",
    cents.format(Math.max(y.left, 0)),
    !open ? "Paid back in full" : y.deadline ? "Claim by " + longDate(y.deadline) : "No claim deadline set",
    open ? "warn" : "ok",
  );
  var short = y.elected - y.spent;
  card(
    "Spent",
    cents.format(y.spent),
    !y.lineItems.length
      ? "No Line Item is marked for this account"
      : y.spent + 0.005 < y.reimbursed
        ? "Less than was paid back: a Line Item that was claimed from may not be marked"
        : short > 0.005
          ? cents.format(short) + " of the election has no spending behind it yet"
          : "Covers the election",
  );
  body.appendChild(cards);

  var lines = function (title: string, rows: FsaLine[], cls: string, none: string, withItem: boolean) {
    body.appendChild(el("h3", title));
    if (!rows.length) {
      body.appendChild(el("p", none, "support"));
      return;
    }
    var wrap = el("div", null, "scroll");
    var table = el("table", null, "bv fsa-lines " + cls);
    var top = el("tr");
    ["Date", "Payee"].concat(withItem ? ["Line Item"] : [], ["Amount"]).forEach(function (h, i, all) {
      top.appendChild(el("th", h, i < all.length - 1 ? "text" : ""));
    });
    var thead = el("thead");
    thead.appendChild(top);
    table.appendChild(thead);
    var tbody = el("tbody");
    rows.forEach(function (l) {
      var row = el("tr");
      cell(row, longDate(l.date), "text");
      var payee = cell(row, "", "text");
      if (l.txn)
        payee.appendChild(
          button(
            l.payee || "(no payee)",
            function () {
              openTransaction(l.txn);
            },
            "text",
          ),
        );
      else payee.textContent = l.payee || "(no payee)";
      if (withItem) cell(row, pretty(l.lineItem), "text");
      cell(row, cents.format(l.amount));
      tbody.appendChild(row);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    body.appendChild(wrap);
  };
  lines("Paid back", y.paidBack, "paid-back", "No deposit from the administrator is counted to " + y.year + " yet.", false);
  body.appendChild(
    el(
      "p",
      "A deposit from the administrator is counted to the year before while that plan can still be claimed and is not paid back in full, then to the year it arrived. " +
        "One that closes a year and opens the next is listed under both, with the part counted to each. " +
        "A note on the Transaction that says fsa and a year (fsa " +
        y.year +
        ") puts it in that year.",
      "support",
    ),
  );
  lines(
    "Spent in its Line Items",
    y.spentOn,
    "spent",
    y.lineItems.length ? "Nothing is filed to its Line Items in " + y.year + "." : "No Line Item is marked for this account.",
    true,
  );
  var marks = el("p", "", "support fsa-marks");
  marks.appendChild(
    document.createTextNode(
      (y.lineItems.length
        ? "This counts what is filed to the Line Items marked " +
          FSA_MARKS[account] +
          ": " +
          y.lineItems.map(pretty).join(", ") +
          ". "
        : "A Line Item counts here once it is marked " + FSA_MARKS[account] + ". ") +
        "Money back from anyone but the administrator takes away from what was spent. ",
    ),
  );
  marks.appendChild(
    button(
      "Change the marks",
      function () {
        openEdit("line_items");
      },
      "text",
    ),
  );
  if (!y.deadline)
    marks.appendChild(
      button(
        "Set the claim deadline",
        function () {
          openEdit("settings");
        },
        "text",
      ),
    );
  body.appendChild(marks);
}
