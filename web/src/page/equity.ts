// The Equity page: the grants' shares held and still to vest, what is still to vest at the last vest's price
// and a share of it either side (the equity_price_range setting), each grant with its price at grant (set per
// grant, on the grant's own record), and the value vesting each month over the grants' lives.
// The numbers are compute's (equity.py); the page moves the price, the same arithmetic as equity.py.

var equityData: EquityPage | null = null;

function loadEquity() {
  if (equityData) {
    drawEquity();
    return;
  }
  byId("equity-body").textContent = "Loading…";
  call(
    "getEquity",
    [],
    function (d) {
      equityData = d;
      drawEquity();
    },
    "equity-body",
  );
}

function drawEquity() {
  var body = byId("equity-body");
  body.textContent = "";
  var d = equityData!;
  if (!d.grants.length) {
    body.appendChild(
      el(
        "p",
        "No grants yet. Copy the award page (each grant and its vesting schedule) as text into the inbox, then run " +
          "compute, or add one here.",
        "support",
      ),
    );
    body.appendChild(grantFormsButton(drawEquity));
    grantForms(body, [], drawEquity);
    return;
  }
  var rateShown = false;
  d.symbols.forEach(function (s) {
    var grants = d.grants.filter(function (g) {
      return g.symbol === s.symbol;
    });
    var box = el("section", null, "equity-symbol");
    box.appendChild(equityHead(s, grants));
    if (s.price == null) empty(box, "No price for " + s.symbol + " yet: compute values the shares once prices has a close.");
    else box.appendChild(equityRangePanel(s, grants, d));
    // supplemental withholding is one card on the page: its rate and elections with the first symbol that has
    // vests still to come, and for any other such symbol only the table, at the same rate
    var tax = vestTaxPanel(s, grants, d, !rateShown);
    if (tax) {
      box.appendChild(tax);
      rateShown = true;
    }
    box.appendChild(grantsPanel(s, grants));
    box.appendChild(
      vestingChart(
        s,
        grants,
        d.months.filter(function (m) {
          return m.symbol === s.symbol;
        }),
      ),
    );
    body.appendChild(box);
  });
  // a grant with no ticker (a private company's options) has no price and no shares held to show: its own
  // section, under the company's name when its record gives one, with the grants alone
  var untraded = d.grants.filter(function (g) {
    return !g.symbol;
  });
  if (untraded.length) {
    var named = untraded
      .map(function (g) {
        return fieldNow("grant_about", { grant_id: g.grant_id }, "name") || g.name;
      })
      .filter(function (n, i, all) {
        return n && all.indexOf(n) === i;
      });
    var apart = el("section", null, "equity-symbol equity-untraded");
    var top = el("section", null, "a2-head");
    var titles = el("div", null, "a2-titles");
    titles.appendChild(el("span", named.length ? named.join(", ") : "No ticker", "a2-eyebrow"));
    var toVest = untraded.reduce(function (t, g) {
      return t + g.unvested;
    }, 0);
    titles.appendChild(el("h2", shares(toVest) + " still to vest, not publicly traded", "a2-headline"));
    top.appendChild(titles);
    apart.appendChild(top);
    empty(
      apart,
      "These have no ticker, so there is no price to value them at. Their schedule and what they cost to exercise are below.",
    );
    apart.appendChild(
      grantsPanel(
        {
          symbol: "",
          price: null,
          price_date: "",
          held: 0,
          basis: 0,
          value: null,
          gain: null,
          unvested: toVest,
          unvested_value: null,
        },
        untraded,
      ),
    );
    body.appendChild(apart);
  }
  // with no vests left this year there is no table to put it with: the rate and its elections alone, once
  if (!rateShown) {
    var held = el("section", null, "panel w-wide");
    held.id = "equity-supplemental";
    held.appendChild(el("h2", "Supplemental withholding"));
    held.appendChild(
      el(
        "p",
        "Vests and bonuses are supplemental pay, and federal tax is withheld from both at one rate, the one you elect at payroll.",
        "support",
      ),
    );
    var nowRate = plannedVestRate(d.plan || []);
    if (nowRate != null) {
      var now = el("p", null, "supplemental-now");
      now.appendChild(el("strong", ratePercent(nowRate) + "%"));
      var from = supplementalSource(d.plan || []);
      if (from) now.appendChild(el("span", " " + from, "support"));
      held.appendChild(now);
    }
    held.appendChild(vestElectionBox(null, drawEquity, "vest-elections-pay"));
    body.appendChild(held);
  }
  grantForms(
    body,
    d.grants.map(function (g) {
      return { id: g.grant_id };
    }),
    drawEquity,
  );
}

var SHARE_AWARD_TYPES = ["RSU", "PSU", "RS"]; // schwab_awards.SHARE_AWARDS: shares delivered at vest, so a vest is pay

// Supplemental withholding, and the federal tax on this year's vests still to come: what each has withheld at
// the one rate supplemental pay is withheld at (the knob the Taxes plan shares, knobRate in taxes.ts) beside
// what it adds to the tax at the household's top federal rate (withholding_plan's marginal_rate). The gap comes
// back as a refund or is owed at filing. With the rate (first), the card holds the knob, where the rate comes
// from and the elections; a second symbol's card is its table alone, at the same rate.
function vestTaxPanel(s: EquitySymbol, grants: EquityGrant[], d: EquityPage, withRate: boolean): HTMLElement | null {
  var plan = d.plan || [];
  if (!plan.length || plan[0].marginal_rate === "" || plan[0].marginal_rate === undefined) return null;
  var year = plan[0].year || today().slice(0, 4);
  var shareGrants: Record<string, boolean> = {};
  grants.forEach(function (g) {
    if (SHARE_AWARD_TYPES.indexOf(g.award_type.toUpperCase()) >= 0) shareGrants[g.grant_id] = true;
  });
  var byMonth: Record<string, number> = {};
  d.months.forEach(function (m) {
    if (m.symbol === s.symbol && shareGrants[m.grant_id] && m.basis === "latest" && m.month.slice(0, 4) === year)
      byMonth[m.month] = (byMonth[m.month] || 0) + m.value;
  });
  var months = Object.keys(byMonth).sort();
  if (!months.length) return null;
  knobRate(plan);
  var marginal = Number(plan[0].marginal_rate);
  var panel = el("section", null, "panel equity-tax");
  panel.id = "equity-tax-" + s.symbol.replace(/[^a-z0-9]+/gi, "-");
  panel.appendChild(el("h2", withRate ? "Supplemental withholding" : "Tax on " + s.symbol + "'s vests still to come"));
  panel.appendChild(
    el(
      "p",
      "Vests and bonuses are supplemental pay. Federal tax is withheld from both at one rate, the one you elect at " +
        "payroll, but what they add to the tax is your top rate, " +
        Math.round(marginal * 100) +
        "%. The difference comes back as a refund, or is owed, when you file.",
      "support",
    ),
  );
  var knob = el("label", null, "plan-knob");
  knob.appendChild(el("span", "Withheld at"));
  var input = textInput(String(ratePercent(planKnobs.rate || 0)), "knob-input");
  input.inputMode = "decimal";
  input.setAttribute("aria-label", "Rate supplemental pay to come is withheld at, percent");
  knob.appendChild(input);
  knob.appendChild(el("span", "%"));
  var from = supplementalSource(plan);
  if (withRate) {
    panel.appendChild(knob);
    if (from) panel.appendChild(el("p", from, "support knob-from")); // where the rate comes from, under it
  }
  var actions = el("div", null, "plan-actions");
  panel.appendChild(actions);
  panel.appendChild(el("h3", year + "'s vests still to come", "equity-tax-vests"));
  var wrap = el("div", null, "scroll");
  panel.appendChild(wrap);
  var words = el("p", null, "support");
  words.setAttribute("aria-live", "polite");
  panel.appendChild(words);
  var draw = function () {
    var rate = planKnobs.rate || 0;
    wrap.textContent = "";
    var table = el("table", null, "equity-table");
    var head = el("tr");
    [
      ["Month", ""],
      ["Vests", "num"],
      ["Withheld at " + ratePercent(rate) + "%", "num"],
      ["Tax it adds at " + Math.round(marginal * 100) + "%", "num"],
      ["Over or under withheld", "num"],
    ].forEach(function (h) {
      head.appendChild(el("th", h[0], h[1]));
    });
    table.appendChild(el("thead")).appendChild(head);
    var body = el("tbody");
    var total = { value: 0, withheld: 0, adds: 0 };
    var row = function (label: string, value: number, cls?: string) {
      var tr = el("tr", null, cls || "");
      var withheld = value * rate,
        adds = value * marginal;
      cell(tr, label, "text");
      cell(tr, money.format(value), "num");
      cell(tr, money.format(withheld), "num");
      cell(tr, money.format(adds), "num");
      cell(tr, signedMoney(withheld - adds), "num" + (withheld - adds < -0.5 ? " over" : ""));
      body.appendChild(tr);
    };
    months.forEach(function (m) {
      var v = byMonth[m];
      total.value += v;
      total.withheld += v * rate;
      total.adds += v * marginal;
      row(monthWords(m), v);
    });
    if (months.length > 1) row("This year", total.value, "now");
    table.appendChild(body);
    wrap.appendChild(table);
    var gap = total.withheld - total.adds;
    words.textContent =
      Math.abs(gap) < 0.5
        ? "At " + ratePercent(rate) + "%, these vests withhold about what they add to the tax."
        : "At " +
          ratePercent(rate) +
          "%, these vests withhold about " +
          money.format(Math.abs(gap)) +
          (gap > 0 ? " more than they add: a bigger refund" : " less than they add: a smaller refund, or more owed") +
          ", at " +
          cents.format(s.price || 0) +
          " a share. The Taxes plan shows the whole year at this rate.";
    actions.textContent = "";
    var planned = plannedVestRate(plan);
    if (planned != null && Math.abs(rate - planned) > 1e-9) {
      actions.appendChild(keepRateButton(rate, panel.id, drawEquity));
      actions.appendChild(
        button(
          "Put back",
          function () {
            planKnobs.rate = planned;
            drawEquity();
          },
          "text",
        ),
      );
    }
    actions.appendChild(
      button(
        "Open the Taxes plan",
        function () {
          planScroll = true; // the plan card scrolls into view once the Taxes page draws it
          taxView = "year";
          setView("taxes");
        },
        "text",
      ),
    );
  };
  input.oninput = function () {
    var r = parseFloat(input.value);
    var ok = !isNaN(r) && r >= 0 && r <= 100;
    input.classList.toggle("bad", !ok);
    if (ok) planKnobs.rate = r / 100;
    draw();
  };
  draw();
  // the elections the rate comes from, in the same card: made, dated and taken back here
  if (withRate) panel.appendChild(vestElectionBox(null, drawEquity, "vest-elections-pay"));
  return panel;
}

function shares(n: number) {
  return (Math.round(n * 1000) / 1000).toLocaleString("en-US") + (Math.abs(n - 1) < 1e-9 ? " share" : " shares");
}

// What the grants hold now, at the latest price: the A2 head, as the Budget page has it.
function equityHead(s: EquitySymbol, grants: EquityGrant[]) {
  var head = el("section", null, "a2-head");
  var titles = el("div", null, "a2-titles");
  titles.appendChild(
    el(
      "span",
      s.symbol + (s.price != null ? " at " + cents.format(s.price) + (s.price_date ? ", " + longDay(s.price_date) : "") : ""),
      "a2-eyebrow",
    ),
  );
  titles.appendChild(el("h2", shares(s.held) + " held, " + shares(s.unvested) + " still to vest", "a2-headline"));
  head.appendChild(titles);
  var cards = el("div", null, "a2-cards");
  var card = function (label: string, big: string, small: string, cls?: string) {
    var c = el("div", null, "a2-card" + (cls ? " " + cls : ""));
    c.appendChild(el("span", label, "a2-label"));
    c.appendChild(el("span", big, "a2-big"));
    c.appendChild(el("span", small, "a2-small"));
    cards.appendChild(c);
  };
  card(
    "Held",
    s.value != null ? money.format(s.value) : shares(s.held),
    shares(s.held) + ", a basis of " + money.format(s.basis),
  );
  card(
    "Gain if sold today",
    s.gain != null ? signedMoney(s.gain) : "No price",
    s.price != null ? "At " + cents.format(s.price) + " a share, less their basis" : "Needs a price",
    s.gain != null && s.gain < -0.5 ? "warn" : "",
  );
  var left = grants.filter(function (g) {
    return g.unvested > 0;
  });
  card(
    "Still to vest",
    s.unvested_value != null ? money.format(s.unvested_value) : shares(s.unvested),
    shares(s.unvested) + " across " + countOf(left.length, "grant", "grants"),
  );
  var next = left
    .map(function (g) {
      return g.next_vest;
    })
    .filter(Boolean)
    .sort()[0];
  var nextShares = (equityData!.months || [])
    .filter(function (m) {
      return m.symbol === s.symbol && next && m.month === next.slice(0, 7) && m.basis === "latest";
    })
    .reduce(function (t, m) {
      return t + m.shares;
    }, 0);
  card(
    "Next vest",
    next ? longDay(next) : "None",
    next ? "In " + monthWords(next.slice(0, 7)) + ": " + shares(nextShares) : "Every grant has vested",
  );
  head.appendChild(cards);
  return head;
}

// What is still to vest as one figure and a range: at the last vest's price, and the equity_price_range share of
// it either side, with today's price marked inside the range. The gain on shares held is said the same way.
// The range is a setting changed in place, and a change in hand moves the card at once.
function equityRangePanel(s: EquitySymbol, grants: EquityGrant[], d: EquityPage) {
  var panel = el("section", null, "panel equity-range");
  panel.appendChild(el("h2", "At other prices"));
  var price = s.price as number;
  var vest = lastVest(d.months || [], s.symbol);
  var anchor = vest ? vest.price : price;
  var inHand = edited(editTarget({ kind: "parameter", key: "equity_price_range" }));
  var range = inHand ? equityRange(String((inHand.edit as Record<string, string>).value)) : d.range;
  var unvested = function (p: number) {
    return grants.reduce(function (t, g) {
      return t + g.unvested * sharePrice(g.award_type, p, g.grant_price);
    }, 0);
  };
  // a figure, then how far it moves: one amount when both ways are the same, else down and up apart
  var spread = function (b: { low: number; mid: number; high: number }) {
    var down = b.mid - b.low;
    var up = b.high - b.mid;
    return Math.abs(down - up) < 0.5 ? "\u00b1 " + money.format(up) : signedMoney(-down) + " / " + signedMoney(up);
  };
  var band = priceBand(anchor, range, unvested);
  panel.appendChild(el("p", "Still to vest, " + shares(s.unvested), "support range-what"));
  var figure = el("div", null, "range-figure");
  figure.appendChild(el("strong", money.format(band.mid)));
  figure.appendChild(el("span", spread(band)));
  panel.appendChild(figure);
  var around = "give or take " + ratePercent(range) + "%";
  panel.appendChild(
    el(
      "p",
      vest
        ? "at the last vest's " + cents.format(anchor) + " a share (" + monthName(vest.month) + "), " + around
        : "at today's " + cents.format(anchor) + " a share, " + around + ". No vest has a price on record yet.",
      "support range-at",
    ),
  );
  var at = band.highPrice > band.lowPrice ? (price - band.lowPrice) / (band.highPrice - band.lowPrice) : 0.5;
  var bar = el("div", null, "range-bar");
  bar.setAttribute("aria-hidden", "true"); // the words beside it say all it shows
  bar.appendChild(el("span", null, "range-anchor"));
  if (vest) {
    var dot = el("span", null, "range-now");
    dot.style.left = Math.round(Math.min(Math.max(at, 0), 1) * 1000) / 10 + "%";
    bar.appendChild(dot);
  }
  panel.appendChild(bar);
  var ends = el("div", null, "range-ends");
  [
    [band.low, band.lowPrice],
    [band.high, band.highPrice],
  ].forEach(function (e) {
    var end = el("div");
    end.appendChild(el("div", money.format(e[0])));
    end.appendChild(el("div", "at " + cents.format(e[1]), "support"));
    ends.appendChild(end);
  });
  panel.appendChild(ends);
  var move = anchor > 0 ? price / anchor - 1 : 0;
  var moved =
    Math.abs(move) < 0.0005
      ? "the same as the last vest"
      : (move > 0 ? "up " : "down ") + Math.round(Math.abs(move) * 1000) / 10 + "% on the last vest";
  if (vest)
    panel.appendChild(
      el(
        "p",
        "Today, " +
          cents.format(price) +
          ": " +
          money.format(unvested(price)) +
          ", " +
          moved +
          (at < 0 || at > 1 ? ", outside the range" : ""),
        "range-today",
      ),
    );
  var gain = function (p: number) {
    return s.held * p - s.basis;
  };
  var held = priceBand(anchor, range, gain);
  panel.appendChild(
    el(
      "p",
      s.held > 0
        ? "Gain on the " +
            shares(s.held) +
            " held, over their basis of " +
            money.format(s.basis) +
            ": " +
            signedMoney(held.mid) +
            " " +
            spread(held) +
            " at the same prices, from " +
            signedMoney(held.low) +
            " to " +
            signedMoney(held.high) +
            (vest ? "; today " + signedMoney(gain(price)) : "") +
            "."
        : "No shares held, so no gain to show.",
      "support range-held",
    ),
  );
  var steps = el("p", null, "support");
  steps.appendChild(document.createTextNode("Range, as a share of the last vest's price: "));
  steps.appendChild(
    settingControl("equity_price_range", d.rangeSet != null ? d.rangeSet : ratePercent(d.range) + "%", drawEquity),
  );
  panel.appendChild(steps);
  return panel;
}

// Each grant: what it granted, vested and has still to vest, its next vest, its grant price (set per grant in
// place), and what its price has done since.
function grantsPanel(s: EquitySymbol, grants: EquityGrant[]) {
  var panel = el("section", null, "panel equity-grants");
  var top = el("div", null, "item-panel-head");
  top.appendChild(el("h2", "Grants"));
  top.appendChild(grantFormsButton(drawEquity)); // adding or removing one is rare: its card comes when asked for
  panel.appendChild(top);
  var table = el("table", null, "txns equity-table");
  var head = el("tr");
  ["Grant", "Granted", "Vested", "To vest", "Next vest", "Grant price", "Since grant"].forEach(function (h, i) {
    head.appendChild(el("th", h, i === 0 || i === 4 || i === 5 ? "text" : "num"));
  });
  table.appendChild(head);
  grants.forEach(function (g) {
    var row = el("tr");
    row.dataset.grant = g.grant_id;
    var who = cell(row, "", "text");
    who.appendChild(el("div", g.grant_id));
    who.appendChild(el("div", g.award_type + ", " + longDay(g.award_date), "support"));
    who.appendChild(grantOwner(g));
    cell(row, (Math.round(g.granted * 1000) / 1000).toLocaleString("en-US"), "num");
    cell(row, (Math.round(g.vested * 1000) / 1000).toLocaleString("en-US"), "num");
    var left = cell(row, "", "num");
    left.appendChild(el("div", (Math.round(g.unvested * 1000) / 1000).toLocaleString("en-US")));
    if (s.price != null && g.unvested > 0)
      left.appendChild(el("div", money.format(g.unvested * sharePrice(g.award_type, s.price, g.grant_price)), "support"));
    cell(row, g.next_vest ? longDay(g.next_vest) : "Vested", "text");
    var priced = cell(row, "", "text");
    priced.appendChild(
      fieldControl(
        "grant_about",
        { grant_id: g.grant_id },
        "grant_price",
        "grant price",
        g.grant_price != null ? String(g.grant_price) : null,
        drawEquity,
      ),
    );
    if (g.price_from === "award page") priced.appendChild(el("div", "from the award page", "support"));
    var since = cell(row, "", "num");
    // nothing to compare: say which price is missing (the grant's is typed in the column beside this one)
    if (g.grant_price == null) since.appendChild(el("span", "No grant price entered", "support"));
    else if (s.price == null) since.appendChild(el("span", "No price for the shares yet", "support"));
    else if (OPTION_TYPES.indexOf(g.award_type) >= 0)
      since.appendChild(el("span", cents.format(Math.max(s.price - g.grant_price, 0)) + " a share over it", ""));
    else {
      var move = s.price - g.grant_price;
      since.appendChild(el("div", signedCents(move) + " a share"));
      since.appendChild(el("div", signedMoney(move * g.granted) + " on the grant", "support"));
    }
    table.appendChild(row);
  });
  panel.appendChild(table);
  panel.appendChild(
    el(
      "p",
      "A grant price is the one on the award page until you set one for the grant. Since grant: the price now less " +
        "the grant price, a share and on the grant's shares. Whose a grant is comes from its own record; a share " +
        "award with none is taken to be the one job's that your pay stubs show vests at.",
      "support",
    ),
  );
  return panel;
}

// Whose a grant is and at which job, with the way to say so: kept on the grant's own record. A share award with
// no record is the vesting job's, as the stubs show; whose an option is, no stub says, so it asks.
// The jobs the ledger knows, a person's newest first: from the jobs' own records, the pay stubs (the
// supplemental rates) and comp_events, one entry a job however each spells its employer.
function knownJobs(): { person: string; employer: string }[] {
  var out: { person: string; employer: string; latest: string }[] = [];
  var add = function (who: unknown, at: unknown, day?: unknown) {
    var person = String(who || "")
      .trim()
      .toLowerCase();
    var employer = String(at || "").trim();
    if (!person || !employer) return;
    var held = out.filter(function (j) {
      return j.person === person && sameEmployer(j.employer, employer);
    })[0];
    var latest = String(day || "").slice(0, 10);
    if (held) {
      if (latest > held.latest) held.latest = latest;
    } else out.push({ person: person, employer: employer, latest: latest });
  };
  var records = (editor && editor.records && editor.records.job_terms) || {};
  Object.keys(records).forEach(function (id) {
    add(records[id].person, records[id].employer);
  });
  ((equityData && equityData.rates) || []).forEach(function (r) {
    add(r.person, r.employer, r.from);
  });
  ((editor && editor.jobs) || []).forEach(function (r) {
    add(r.person, r.employer, r.effective);
  });
  return out.sort(function (a, b) {
    return a.person !== b.person ? (a.person < b.person ? -1 : 1) : a.latest > b.latest ? -1 : a.latest < b.latest ? 1 : 0;
  });
}

// Whose a grant is and the job it came with, picked as one thing from the jobs the ledger knows: a grant belongs
// to a person at an employer, and the two are never chosen apart. Both are fields of the grant's own record.
function grantJobControl(g: EquityGrant, key: Row): HTMLElement {
  var box = el("span", null, "setting-control");
  box.dataset.record = "grant_about|" + g.grant_id + "|job";
  var words = function (person: string, employer: string) {
    return person ? personName(person) + (employer ? " at " + employer : "") : "";
  };
  var draw = function () {
    box.textContent = "";
    var person = fieldNow("grant_about", key, "person"),
      employer = fieldNow("grant_about", key, "employer");
    var now = words(person, employer) || words(g.person, g.employer);
    box.appendChild(el("strong", now || "not set", "setting-value"));
    box.appendChild(el("span", "whose it is, and the job it came with", "setting-key"));
    var unrun = fieldUnrun("grant_about", key, "person") || fieldUnrun("grant_about", key, "employer");
    if (unrun)
      box.appendChild(
        el(
          "span",
          (person ? "set to " + words(person, employer) : "cleared") +
            (unrun === "staged" ? ", waiting to be saved" : ", applies at the next run"),
          "tag warn",
        ),
      );
    var change = button(
      "Change",
      function () {
        var at = "field-grant-" + g.grant_id.replace(/[^a-z0-9]+/gi, "-") + "-job";
        box.id = at;
        withEditor(function () {
          box.textContent = "";
          var jobs = knownJobs();
          var labels: Record<string, string> = { "": "not set" };
          var mine = "";
          jobs.forEach(function (j, i) {
            labels[String(i)] = words(j.person, j.employer);
            if (j.person === (person || g.person) && sameEmployer(j.employer, employer || g.employer || "")) mine = String(i);
          });
          var pick = choice(
            [""].concat(
              jobs.map(function (_, i) {
                return String(i);
              }),
            ),
            mine,
            labels,
          );
          pick.setAttribute("aria-label", "Whose it is, and the job it came with");
          box.appendChild(pick);
          var stageJob = function (who: string, where: string, text: string) {
            stageRecord("grant_about", key, { person: who, employer: where }, "grant " + g.grant_id + ": " + text);
            drawEquity();
          };
          box.appendChild(
            button(
              "Keep",
              function () {
                var j = pick.value === "" ? null : jobs[Number(pick.value)];
                stageJob(j ? j.person : "", j ? j.employer : "", j ? words(j.person, j.employer) : "no one's");
              },
              "text",
            ),
          );
          if (unrun === "staged")
            box.appendChild(
              button(
                "Undo",
                function () {
                  var was = recordWas("grant_about", g.grant_id);
                  stageJob(was ? was.person || "" : "", was ? was.employer || "" : "", "whose it is put back");
                },
                "text",
              ),
            );
          box.appendChild(button("Cancel", draw, "text"));
          box.appendChild(el("span", "A job that is not listed is added on Pay, Jobs.", "support"));
          pick.focus();
        }, at);
      },
      "text",
    );
    change.setAttribute("aria-label", "Change whose it is");
    box.appendChild(change);
  };
  draw();
  return box;
}

function grantOwner(g: EquityGrant): HTMLElement {
  var box = el("div", null, "grant-owner");
  var key: Row = { grant_id: g.grant_id };
  var person = fieldNow("grant_about", key, "person") || g.person;
  var employer = fieldNow("grant_about", key, "employer") || g.employer;
  var said = el("div", null, "support");
  if (person) {
    said.appendChild(document.createTextNode(pretty(person) + "'s" + (employer ? ", at " + employer : "")));
    if (g.owner_from === "stubs" && !fieldNow("grant_about", key, "person"))
      said.appendChild(document.createTextNode(", as the pay stubs show"));
  } else said.appendChild(el("span", "No one's yet: say whose it is", "tag warn"));
  box.appendChild(said);
  var more = document.createElement("details");
  more.appendChild(el("summary", "Whose it is"));
  more.appendChild(grantJobControl(g, key));
  more.appendChild(fieldControl("grant_about", key, "name", "the company, when it has no ticker", g.name || null, drawEquity));
  box.appendChild(more);
  return box;
}

function nextMonth(m: string) {
  var y = Number(m.slice(0, 4)),
    mo = Number(m.slice(5, 7)) + 1;
  if (mo > 12) {
    y++;
    mo = 1;
  }
  return y + "-" + (mo < 10 ? "0" : "") + mo;
}

function signedCents(n: number) {
  return (n > 0.005 ? "+" : n < -0.005 ? "−" : "") + cents.format(Math.abs(n));
}

var GRANT_COLORS = 8; // --series-1 to --series-8; more grants share one gray

// The value vesting each month over the grants' lives, a bar a month stacked by grant: months vested at their
// vests' value, months to come at the latest price (lighter), today marked between them.
function vestingChart(s: EquitySymbol, grants: EquityGrant[], months: EquityMonth[]) {
  var panel = el("section", null, "panel equity-chart tax-history");
  panel.appendChild(el("h2", "Vesting, month by month"));
  if (!months.length) {
    empty(panel, "No vests to show yet.", "The vesting schedule fills this in from the plan's awards page.");
    return panel;
  }
  var ids = grants.map(function (g) {
    return g.grant_id;
  });
  var colorOf = function (id: string) {
    var i = ids.indexOf(id);
    return i >= 0 && i < GRANT_COLORS ? "var(--series-" + (i + 1) + ")" : "var(--outline)";
  };
  var legend = el("div", null, "legend");
  ids.forEach(function (id, i) {
    if (i > GRANT_COLORS) return;
    var item = el("span", i === GRANT_COLORS ? "Other grants" : id);
    item.style.setProperty("--swatch", i === GRANT_COLORS ? "var(--outline)" : colorOf(id));
    legend.appendChild(item);
  });
  panel.appendChild(legend);
  // every month from the first vest to the last, so a gap reads as a month with nothing vesting
  var first = months[0].month,
    last = months[months.length - 1].month;
  var all: string[] = [];
  for (var m = first; m <= last; m = nextMonth(m)) all.push(m);
  var byMonth: Record<string, EquityMonth[]> = {};
  months.forEach(function (x) {
    (byMonth[x.month] = byMonth[x.month] || []).push(x);
  });
  var total = function (mm: string) {
    return (byMonth[mm] || []).reduce(function (t, x) {
      return t + x.value;
    }, 0);
  };
  var hi = Math.max.apply(null, all.map(total).concat([1]));
  var step = Math.pow(10, Math.floor(Math.log10(hi / 4)));
  [1, 2, 2.5, 5, 10].some(function (k) {
    if (hi / (step * k) <= 5) {
      step *= k;
      return true;
    }
    return false;
  });
  var top = Math.ceil((hi * 1.08) / step) * step;
  var NS = "http://www.w3.org/2000/svg";
  var svgEl = function (name: string, attrs: Record<string, string | number>, parent?: Element) {
    var e = document.createElementNS(NS, name);
    Object.keys(attrs).forEach(function (k) {
      e.setAttribute(k, String(attrs[k]));
    });
    if (parent) parent.appendChild(e);
    return e;
  };
  var width = Math.max(Math.min(byId("equity-body").clientWidth - 48, 1100), 340),
    height = 300;
  var mg = { top: 16, right: 8, bottom: 28, left: 56 };
  var y = function (v: number) {
    return mg.top + ((top - v) / top) * (height - mg.top - mg.bottom);
  };
  var svg = svgEl("svg", {
    viewBox: "0 0 " + width + " " + height,
    class: "history-chart vesting-chart",
    role: "img",
    "aria-label": "The value vesting each month, by grant; the months are in the table below",
  });
  panel.appendChild(svg);
  var short = function (v: number) {
    return v >= 1e6 ? "$" + (v / 1e6).toFixed(1) + "M" : v >= 1000 ? "$" + Math.round(v / 1000) + "k" : "$" + Math.round(v);
  };
  for (var t = 0; t <= top + 0.001; t += step) {
    svgEl("line", { x1: mg.left, x2: width - mg.right, y1: y(t), y2: y(t), class: t === 0 ? "zero" : "grid" }, svg);
    var tl = svgEl("text", { x: mg.left - 8, y: y(t) + 4, "text-anchor": "end", class: "axis" }, svg);
    tl.textContent = short(t);
  }
  var gap = (width - mg.left - mg.right) / all.length;
  var bw = Math.max(Math.min(gap - 2, 28), 2);
  var now = today().slice(0, 7);
  var tip = el("div", null, "tip");
  tip.hidden = true;
  panel.appendChild(tip);
  all.forEach(function (mm, i) {
    var x = mg.left + gap * i + (gap - bw) / 2;
    var col = svgEl("g", { class: "vest-month" + (mm < now ? " past" : mm === now ? " now" : "") }, svg);
    var up = 0;
    (byMonth[mm] || []).forEach(function (part) {
      var h = y(up) - y(up + part.value);
      svgEl(
        "rect",
        {
          x: x,
          width: bw,
          y: y(up + part.value),
          height: Math.max(h - (h > 3 ? 1 : 0), 0.5),
          fill: colorOf(part.grant_id),
          rx: 1.5,
        },
        col,
      );
      up += part.value;
    });
    // a year's label under its January (and under the first month), so the axis stays readable over many years
    if (mm.slice(5) === "01" || i === 0) {
      var yl = svgEl("text", { x: x + bw / 2, y: height - 8, "text-anchor": "middle", class: "axis" }, svg);
      yl.textContent = mm.slice(5) === "01" ? mm.slice(0, 4) : MONTH_SHORT[Number(mm.slice(5)) - 1] + " " + mm.slice(0, 4);
    }
    var hit = svgEl(
      "rect",
      { x: mg.left + gap * i, width: gap, y: mg.top, height: height - mg.top - mg.bottom, fill: "transparent" },
      col,
    );
    hit.addEventListener("mouseenter", function () {
      var parts = byMonth[mm] || [];
      tip.textContent = "";
      tip.appendChild(el("div", monthWords(mm) + ": " + money.format(total(mm)), "strong"));
      if (!parts.length) tip.appendChild(el("div", "Nothing vests"));
      parts.forEach(function (p) {
        tip.appendChild(
          el(
            "div",
            p.grant_id + ": " + shares(p.shares) + " at " + cents.format(p.price) + (p.basis === "vested" ? ", as vested" : ""),
          ),
        );
      });
      tip.hidden = false;
      var box = (svg as unknown as SVGGraphicsElement).getBoundingClientRect(),
        pbox = panel.getBoundingClientRect();
      var left = box.left - pbox.left + ((mg.left + gap * (i + 0.5)) / width) * box.width;
      tip.style.left = Math.min(Math.max(left - 110, 0), pbox.width - 230) + "px";
      tip.style.top = box.top - pbox.top + 8 + "px";
    });
    hit.addEventListener("mouseleave", function () {
      tip.hidden = true;
    });
  });
  // today, between the months vested and the months to come
  var at = all.indexOf(now);
  if (at >= 0) {
    var tx = mg.left + gap * at;
    svgEl("line", { x1: tx, x2: tx, y1: mg.top, y2: height - mg.bottom, class: "today" }, svg);
    var tt = svgEl("text", { x: tx + 4, y: mg.top + 10, class: "axis" }, svg);
    tt.textContent = "Today";
  }
  panel.appendChild(
    el(
      "p",
      "Months vested at each vest's value when the ledger has it; months to come at " +
        (s.price != null ? cents.format(s.price) + " a share, the latest price" : "the latest price") +
        ", an option's at what that is over its grant price.",
      "support",
    ),
  );
  // the same numbers as a table, for reading or copying
  var details = el("details", null, "equity-months");
  details.appendChild(el("summary", "The months as a table"));
  var table = el("table", null, "txns equity-table");
  var head = el("tr");
  ["Month", "Shares", "Value", ""].forEach(function (h, i) {
    head.appendChild(el("th", h, i === 0 || i === 3 ? "text" : "num"));
  });
  table.appendChild(head);
  all.forEach(function (mm) {
    var parts = byMonth[mm] || [];
    if (!parts.length) return;
    var row = el("tr", null, mm < now ? "past" : "");
    cell(row, monthShort(mm), "text");
    cell(
      row,
      (
        Math.round(
          parts.reduce(function (t, p) {
            return t + p.shares;
          }, 0) * 1000,
        ) / 1000
      ).toLocaleString("en-US"),
      "num",
    );
    cell(row, money.format(total(mm)), "num");
    cell(row, mm < now ? "vested" : "to come", "text support");
    table.appendChild(row);
  });
  details.appendChild(table);
  panel.appendChild(details);
  return panel;
}
