// Pay, Next year (drawn by the Taxes view): next year's paychecks under two ways of reaching the 401(k) limit (getPayPlan: payplan.ts,
// from payplan.py). Front-loaded defers all the plan allows until the limit is reached, the household living
// meanwhile on vested shares sold; level reaches it by the last paycheck. The two are set side by side: each
// adult's limit and the day it is reached, the match, the smallest paycheck, the months shares are sold and
// what the sales realize. Everything the plan assumes is listed with what changes it, changed here: a setting,
// or a field of the job's own record (its match, its bonus, the most it lets be deferred). The plan itself
// follows at the next run (the payroll rules are the engine's alone).

var payPlan: PayPlanPage | null = null;
var PAY_PLAN_NAMES: Record<string, string> = { front: "Front-loaded", level: "Level" };
var PAY_PLAN_SAYS: Record<string, string> = {
  front: "Defer all the plan allows from the first paycheck, and live on shares until the limit is reached.",
  level: "Reach the same limit by the last paycheck, in equal parts.",
};
var PAY_PLAN_ASSUMES: Record<string, string> = {
  law_year: "Tax law used",
  limit: "Deferral limit",
  max_share: "Most of a paycheck deferred",
  match_rate: "Match for each dollar deferred",
  match_up_to: "Match stops at this share of pay",
  match_true_up: "The plan trues up the match",
  bonus: "Bonus",
  spending: "Spending a month",
  start_cash: "Cash on hand at the start",
  price: "A share",
  shares_held: "Shares held now",
  sales: "How shares are sold",
};

// A job's record, field by field, as the plan's rows name them.
var JOB_FIELDS: Record<string, string> = {
  ended: "ended",
  max_deferral: "most of a paycheck the plan lets be deferred",
  match_rate: "match for each dollar deferred",
  match_up_to: "share of pay the match stops at",
  match_true_up: "trues up the match (yes or no)",
  next_bonus: "next bonus, before tax",
  bonus_target: "target bonus, as a share of a year's base pay",
  next_bonus_date: "day the next bonus is paid",
  next_bonus_deferral: "share of the bonus deferred in the level plan",
  after_tax_to_roth: "plan converts after-tax 401(k) money to Roth on its own (yes or no)",
};

function monthName(month: string) {
  return longDate(month + "-01").replace(/ \d+,/, "");
}

// An assumption's value as it reads: a share as a percent, money as money, the rest as written.
function payPlanValue(a: PayPlanAssumption) {
  var v = a.value;
  if (v === "") return a.key === "match_up_to" ? "no limit" : a.key === "bonus" ? "none planned" : "";
  if (["max_share", "match_rate", "match_up_to"].indexOf(a.key) >= 0) return Math.round(Number(v) * 1000) / 10 + "%";
  if (["limit", "bonus", "spending", "start_cash"].indexOf(a.key) >= 0) return money.format(Number(v));
  if (a.key === "price") return Number(v) ? cents.format(Number(v)) : "none";
  if (a.key === "shares_held") return Number(v).toLocaleString();
  return v;
}

function drawPayPlan(body: HTMLElement) {
  if (!payPlan) {
    var wait = el("p", "Loading…", "support");
    wait.id = "payplan-loading";
    body.appendChild(wait);
    call(
      "getPayPlan",
      [],
      function (got) {
        payPlan = got;
        if (taxView === "nextyear") drawTaxes();
      },
      "payplan-loading",
    );
    return;
  }
  var d = payPlan;
  var front = d.scenarios.filter(function (s) {
    return s.key === "front";
  })[0];
  var level = d.scenarios.filter(function (s) {
    return s.key === "level";
  })[0];
  if (!d.year || !front || !level) {
    empty(
      body,
      "No plan for next year yet.",
      "The next compute makes one from each adult's latest paycheck, once the year's retirement limits are on file.",
    );
    return;
  }
  var head = el("div", null, "tax-head");
  head.appendChild(el("h2", "Paychecks in " + d.year + ": two ways to the 401(k) limit"));
  body.appendChild(head);
  var law = d.assumptions.filter(function (a) {
    return a.key === "law_year";
  })[0];
  if (law) body.appendChild(el("p", law.about, "support pp-law"));

  // the two, side by side
  var pair = el("div", null, "cards pp-pair");
  [front, level].forEach(function (s) {
    var card = el("article", null, "card pp-card");
    card.dataset.scenario = s.key;
    card.appendChild(el("h3", PAY_PLAN_NAMES[s.key]));
    card.appendChild(el("p", PAY_PLAN_SAYS[s.key], "support"));
    var list = el("dl", null, "pp-facts");
    var fact = function (label: string, value: string, detail?: string, cls?: string) {
      var box = el("div", null, cls || "");
      box.appendChild(el("dt", label));
      var dd = el("dd", value);
      if (detail) dd.appendChild(el("span", detail, "support"));
      box.appendChild(dd);
      list.appendChild(box);
    };
    s.people.forEach(function (p) {
      fact(
        pretty(p.person) + " reaches " + money.format(p.limit),
        p.reached ? longDate(p.reached) : "not this year",
        p.reached ? "" : money.format(p.deferred) + " deferred: the plan's cap on a paycheck is in the way",
      );
      fact(
        pretty(p.person) + "'s smallest paycheck",
        cents.format(p.lowest),
        p.lowestOn ? longDate(p.lowestOn) + "; the largest " + cents.format(p.highest) : "",
      );
      fact(
        pretty(p.person) + "'s match",
        money.format(p.match),
        p.trueUp
          ? "and " + money.format(p.trueUp) + " the year after, when the plan trues up"
          : p.lost
            ? money.format(p.lost) + " given up: the plan matches each paycheck and does not true up"
            : "",
        p.lost ? "pp-warn" : "",
      );
    });
    fact(
      "From shares sold",
      money.format(s.fromShares),
      s.monthsFromShares.length
        ? s.sharesSold.toLocaleString(undefined, { maximumFractionDigits: 1 }) +
            " shares, in " +
            s.monthsFromShares.map(monthName).join(", ")
        : "the paychecks cover every month",
    );
    if (s.sharesSold)
      fact(
        s.realized < 0 ? "Loss realized" : "Gain realized",
        money.format(Math.abs(s.realized)),
        s.washed ? money.format(s.washed) + " of the loss is disallowed as a wash sale and moves into shares kept" : "",
      );
    if (s.short)
      fact("Short", money.format(s.short), "from " + monthName(s.shortIn) + ": the shares and cash on hand run out", "pp-warn");
    fact(
      "Shares left at their lowest",
      money.format(s.sharesLow),
      s.sharesLowIn ? "at the end of " + monthName(s.sharesLowIn) : "",
    );
    card.appendChild(list);
    pair.appendChild(card);
  });
  body.appendChild(pair);

  // the difference, in dollars and months, never as a return
  var sooner = payPlanMonthsSooner(front, level);
  var put = front.people.reduce(function (a, p) {
    return a + p.deferred + p.match;
  }, 0);
  var gives = front.people.reduce(function (a, p) {
    return a + p.lost;
  }, 0);
  var later = front.people.reduce(function (a, p) {
    return a + p.trueUp;
  }, 0);
  var diff = el("section", null, "panel pp-diff");
  diff.appendChild(el("h3", "The difference"));
  var ul = el("ul");
  ul.appendChild(
    el(
      "li",
      "Front-loaded puts the same " +
        money.format(put) +
        " in about " +
        (Math.round(sooner * 10) / 10).toLocaleString() +
        " months sooner on average. What that is worth depends on the market over those months, which this does not guess.",
    ),
  );
  if (gives)
    ul.appendChild(
      el("li", "It gives up " + money.format(gives) + " of match, where a plan matches each paycheck and does not true up."),
    );
  if (later)
    ul.appendChild(el("li", money.format(later) + " of its match comes the year after, as a true-up, not with the paychecks."));
  var extra = front.fromShares - level.fromShares;
  if (extra > 0.5)
    ul.appendChild(
      el(
        "li",
        "It lives on " +
          money.format(extra) +
          " more from shares sold" +
          (front.realized < level.realized
            ? ", realizing " + money.format(level.realized - front.realized) + " more in losses"
            : "") +
          ". The year's pay, deferral and tax owed are the same either way: only their timing moves.",
      ),
    );
  // payroll withholds by the paycheck, so the same pay bunched differently has a different total withheld
  var held = front.withheld - level.withheld;
  if (Math.abs(held) >= 1)
    ul.appendChild(
      el(
        "li",
        "Payroll withholds " +
          money.format(Math.abs(held)) +
          (held < 0 ? " less" : " more") +
          " income tax over the year front-loaded, since it figures each paycheck alone. The tax owed is the same, so the difference is " +
          (held < 0 ? "owed" : "refunded") +
          " at filing unless the W-4 makes it up.",
      ),
    );
  diff.appendChild(ul);
  body.appendChild(diff);

  // month by month: what the paychecks leave against spending
  var mp = el("section", null, "panel w-wide pp-months");
  mp.appendChild(el("h3", "Month by month"));
  mp.appendChild(
    el("p", "Take-home pay against spending, and what comes from shares sold when the paychecks fall short.", "support"),
  );
  var mt = wTable(
    mp,
    ["Month", "Spending", "Front-loaded pay", "From shares", "Level pay", "From shares", "Shares left, front-loaded"],
    [1, 2, 3, 4, 5, 6],
  );
  front.months.forEach(function (m, i) {
    var l = level.months[i] || m;
    mt.row(
      [
        monthName(m.month),
        money.format(m.spending),
        money.format(m.netPay),
        m.fromShares ? money.format(m.fromShares) : "",
        money.format(l.netPay),
        l.fromShares ? money.format(l.fromShares) : "",
        money.format(m.valueLeft),
      ],
      m.cash < -0.005 ? "pp-short" : "",
      [m.month, m.spending, m.netPay, m.fromShares, l.netPay, l.fromShares, m.valueLeft],
    );
  });
  body.appendChild(mp);

  // every paycheck, by person
  front.people.forEach(function (p) {
    var box = document.createElement("details");
    box.className = "panel w-wide pp-checks";
    box.dataset.person = p.person;
    box.appendChild(el("summary", pretty(p.person) + "'s paychecks"));
    var filled = false;
    box.addEventListener("toggle", function () {
      if (!box.open || filled) return;
      filled = true;
      var t = wTable(
        box,
        ["Date", "Gross", "Front-loaded: deferred", "Take-home", "Level: deferred", "Take-home"],
        [1, 2, 3, 4, 5],
      );
      var mine = function (s: PayPlanScenario) {
        return s.checks.filter(function (c) {
          return c.person === p.person;
        });
      };
      var other = mine(level);
      mine(front).forEach(function (c, i) {
        var o = other[i] || c;
        t.row(
          [
            longDate(c.date) + (c.kind === "bonus" ? " (bonus)" : ""),
            cents.format(c.gross),
            c.deferral ? cents.format(c.deferral) : "",
            cents.format(c.net),
            o.deferral ? cents.format(o.deferral) : "",
            cents.format(o.net),
          ],
          "",
          [c.date, c.gross, c.deferral, c.net, o.deferral, o.net],
        );
      });
    });
    body.appendChild(box);
  });

  // what the plan assumes, each with the setting that changes it
  var as = el("section", null, "panel w-wide pp-assumes");
  as.appendChild(el("h3", "What this assumes"));
  as.appendChild(el("p", "What is changed here is kept for the next run, which works the plan out again.", "support"));
  var rows = el("div", null, "pp-assume-rows");
  d.assumptions.forEach(function (a) {
    if (a.key === "law_year") return;
    var row = el("div", null, "pp-assume");
    row.dataset.key = a.key + (a.person ? ":" + a.person : "");
    var name = el("div", null, "pp-assume-name");
    var whose = a.person ? pretty(a.person) + (a.employer ? " at " + a.employer : "") + ": " : "";
    name.appendChild(el("b", whose + (PAY_PLAN_ASSUMES[a.key] || a.key)));
    var value = payPlanValue(a);
    if (value) name.appendChild(el("span", " " + value));
    row.appendChild(name);
    row.appendChild(el("div", a.about, "support"));
    var job = jobKey(a.person, a.employer);
    var ofJob = a.setting.indexOf("job:") === 0 ? a.setting.slice(4) : "";
    if (ofJob) row.appendChild(fieldControl("job_terms", job, ofJob, JOB_FIELDS[ofJob] || ofJob));
    else if (a.setting) row.appendChild(settingControl(a.setting, null));
    if (a.key === "bonus")
      ["bonus_target", "next_bonus_date", "next_bonus_deferral"].forEach(function (f) {
        row.appendChild(fieldControl("job_terms", job, f, JOB_FIELDS[f]));
      });
    rows.appendChild(row);
  });
  as.appendChild(rows);
  body.appendChild(as);
}
