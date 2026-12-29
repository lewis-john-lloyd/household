/**
 * The Taxes page's Next year part: next year's paychecks under two ways of reaching the 401(k) limit, front-loaded
 * and level (payplan_paychecks, payplan_months, payplan_summary and payplan_assumptions, from payplan.py).
 * Pure functions, tested under Node.
 */

interface PayPlanCheck {
  person: string;
  employer: string;
  date: string;
  kind: string; // paycheck or bonus
  gross: number;
  deferral: number;
  match: number;
  taxes: number; // federal, state, Social Security and Medicare
  other: number;
  net: number;
  soFar: number;
}

interface PayPlanMonth {
  month: string;
  netPay: number;
  spending: number;
  vestShares: number;
  fromShares: number;
  sharesSold: number;
  realized: number;
  washed: number;
  sharesLeft: number;
  valueLeft: number;
  cash: number;
}

/** One adult under a scenario. */
interface PayPlanPerson {
  person: string;
  limit: number;
  deferred: number;
  reached: string; // the day the limit is reached, or ""
  match: number; // as the paychecks come
  trueUp: number; // paid the year after, by a plan that trues up
  lost: number; // given up, by a plan that doesn't
  lowest: number; // the smallest paycheck's net, and its day
  lowestOn: string;
  highest: number;
  dollarMonths: number; // each dollar put in, by the months left in its year
}

interface PayPlanScenario {
  key: string; // front or level
  people: PayPlanPerson[];
  withheld: number; // federal and state income tax withheld from the year's pay
  monthsFromShares: string[];
  fromShares: number;
  sharesSold: number;
  realized: number;
  washed: number;
  short: number; // what the shares could not cover, and the first month it shows
  shortIn: string;
  sharesLow: number; // the least the shares held are worth at a month's end, and that month
  sharesLowIn: string;
  months: PayPlanMonth[];
  checks: PayPlanCheck[];
}

interface PayPlanAssumption {
  key: string;
  person: string;
  employer: string; // with person, the job a row is about; "" for the household's
  value: string;
  setting: string; // what changes it: a household setting, job:<a field of the job's own record>, or ""
  about: string;
}

interface PayPlanPage {
  year: string; // "" when there is no plan
  scenarios: PayPlanScenario[]; // front, then level
  assumptions: PayPlanAssumption[];
}

function payPlanRows(values: unknown[][]): Record<string, string>[] {
  if (!values || !values.length) return [];
  const header = values[0].map((h) => String(h).trim());
  return values
    .slice(1)
    .map((v) => {
      const row: Record<string, string> = {};
      header.forEach((h, i) => {
        if (h) row[h] = String(v[i] ?? "").trim();
      });
      return row;
    })
    .filter((r) => Object.keys(r).some((k) => r[k] !== ""));
}

function payPlanPage(tabs: Record<string, unknown[][]>): PayPlanPage {
  const n = (text: string | undefined) => (text === undefined || text === "" || isNaN(Number(text)) ? 0 : Number(text));
  const summary = payPlanRows(tabs.payplan_summary || []);
  const year = summary.length ? summary[0].year : "";
  const checks = payPlanRows(tabs.payplan_paychecks || []);
  const months = payPlanRows(tabs.payplan_months || []);
  const scenarios = ["front", "level"]
    .filter((key) => summary.some((r) => r.scenario === key))
    .map((key) => {
      const mine = summary.filter((r) => r.scenario === key);
      const of = (person: string, k: string) =>
        mine.filter((r) => r.person === person && r.key === k)[0] || { value: "", detail: "" };
      const people = Array.from(new Set(mine.map((r) => r.person).filter(Boolean))).sort();
      return {
        key,
        people: people.map((person) => ({
          person,
          limit: n(of(person, "limit").value),
          deferred: n(of(person, "deferred").value),
          reached: of(person, "limit_reached").value,
          match: n(of(person, "match").value),
          trueUp: n(of(person, "match_true_up").value),
          lost: n(of(person, "match_lost").value),
          lowest: n(of(person, "lowest_paycheck").value),
          lowestOn: of(person, "lowest_paycheck").detail,
          highest: n(of(person, "highest_paycheck").value),
          dollarMonths: n(of(person, "dollar_months").value),
        })),
        withheld: n(of("", "withheld").value),
        monthsFromShares: of("", "months_from_shares")
          .detail.split(",")
          .map((m) => m.trim())
          .filter(Boolean),
        fromShares: n(of("", "from_shares").value),
        sharesSold: n(of("", "shares_sold").value),
        realized: n(of("", "realized").value),
        washed: n(of("", "washed").value),
        short: n(of("", "short").value),
        shortIn: of("", "short").detail,
        sharesLow: n(of("", "shares_low").value),
        sharesLowIn: of("", "shares_low").detail,
        months: months
          .filter((r) => r.scenario === key)
          .map((r) => ({
            month: r.month,
            netPay: n(r.net_pay),
            spending: n(r.spending),
            vestShares: n(r.vest_shares),
            fromShares: n(r.from_shares),
            sharesSold: n(r.shares_sold),
            realized: n(r.realized),
            washed: n(r.washed),
            sharesLeft: n(r.shares_left),
            valueLeft: n(r.value_left),
            cash: n(r.cash),
          }))
          .sort((a, b) => a.month.localeCompare(b.month)),
        checks: checks
          .filter((r) => r.scenario === key)
          .map((r) => ({
            person: r.person,
            employer: r.employer,
            date: r.date,
            kind: r.kind,
            gross: n(r.gross),
            deferral: n(r.deferral),
            match: n(r.match),
            taxes: Math.round((n(r.federal) + n(r.state) + n(r.fica)) * 100) / 100,
            other: n(r.other),
            net: n(r.net),
            soFar: n(r.deferred_so_far),
          }))
          .sort((a, b) => a.date.localeCompare(b.date) || a.person.localeCompare(b.person)),
      };
    });
  return {
    year,
    scenarios,
    assumptions: payPlanRows(tabs.payplan_assumptions || []).map((r) => ({
      key: r.key,
      person: r.person,
      employer: r.employer || "",
      value: r.value,
      setting: r.setting,
      about: r.about,
    })),
  };
}

/** How many months sooner, on average, the front-loaded plan puts in each dollar both plans put in. */
function payPlanMonthsSooner(front: PayPlanScenario, level: PayPlanScenario): number {
  const sum = (s: PayPlanScenario, of: (p: PayPlanPerson) => number) => s.people.reduce((a, p) => a + of(p), 0);
  const put = sum(front, (p) => p.deferred + p.match);
  return put > 0 ? (sum(front, (p) => p.dollarMonths) - sum(level, (p) => p.dollarMonths)) / put : 0;
}
