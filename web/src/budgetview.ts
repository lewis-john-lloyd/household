// The Budget page's periods and views. This file runs in two places: compiled as a server file like the
// others, and inlined into the page by scripts/copy.mjs, so the page shapes every lens and comparison
// itself without asking the server. It uses nothing from the other files.

const BUDGET_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

function toCents(n: number): number {
  return Math.round(n * 100) / 100;
}

// The Budget page: any month, quarter or calendar year beside any other of the same kind. The page loads
// one BudgetBook (each month's targets per Line Item, every day's spending per Line Item, and the recurring
// charges' months) and shapes every view from it, so switching lenses asks the server nothing.
// Periods are keys: "2026-10" a month, "2026-Q4" a quarter, "2026" a year.

interface BudgetBook {
  targets: { month: string; line_item: string; priority: string; target: number }[];
  lineTargets?: { month: string; line: string; line_item: string; target: number }[]; // each budget line's (budget_targets)
  income?: { month: string; pay: number; other: number }[]; // what came in each month: take-home pay, other income (flows)
  giving?: Gift[]; // each month's gifts by recipient (the giving report)
  // annual lines' balances at each month's end, with that month's amount set aside and spending (sinking_funds)
  funds?: { month: string; line: string; line_item: string; balance: number; set_aside?: number; spent?: number }[];
  days: [string, string, number][]; // [date, line_item, spend]
  // [date, Line Item, type, spend, one-off part]: spend filed under Line Item that is of type (daily_types)
  types?: [string, string, string, number, number][];
  typeNames?: string[]; // the types the household keeps (linetypes.py): absent or empty before types are kept
  groupOrder?: string[]; // the Groups the household gave a place (group_order): they come first, in that order
  oneOffs?: [string, string, number][]; // [date, Line Item, the part of that spend from lines marked one-off]
  groups: Record<string, string>; // Line Item -> Group
  loans?: Record<string, string>; // Line Item -> the loan whose payment splits into it (editor_line_items)
  recurring: { month: string; key: string; line_item: string; expected: number | null; actual: number }[];
}

interface Gift {
  month: string;
  key: string;
  name: string;
  line_item: string;
  given: number;
  gifts: number;
  deductible: string; // "yes", "no", or "" when not said
}

interface Recipient {
  key: string;
  name: string;
  given: number;
  gifts: number;
  deductible: string;
}

interface RecurringInLine {
  key: string;
  expected: number | null;
  actual: number;
  compared: number;
}

interface ViewLine {
  line_item: string;
  group: string;
  priority: string;
  target: number;
  actual: number;
  compared: number;
  recurring: RecurringInLine[];
  byLine: { line: string; target: number }[]; // each budget line's part of the target, when there are two or more
  recipients: Recipient[]; // a giving line item's gifts in the period's last year so far, by recipient
  balance: number | null; // an annual line item's fund: what is set aside and not spent, at the period's last month so far
}

interface ViewGroup {
  name: string;
  target: number;
  actual: number;
  compared: number;
  lines: ViewLine[];
}

interface BudgetView {
  lens: string;
  period: string;
  compare: string;
  from: string; // the days summed: the period's, cut at today when it is not over and sameWeeks is on
  through: string;
  compareFrom: string;
  compareThrough: string;
  partial: boolean; // the period is not over
  sameWeeks: boolean; // only its days so far, beside the same days of the other period
  target: number;
  actual: number;
  compared: number;
  recurring: number; // what the recurring charges in it spent
  pay: number; // take-home pay in the period's months (both paychecks, after tax and payroll deductions)
  otherIncome: number; // other money in: interest, rewards, refunds
  deductible: { year: string; given: number; unsaid: number } | null; // gifts to deductible recipients in the period's last year, through `through`, and the recipients not marked yet
  groups: ViewGroup[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function isoDay(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}
function dayMs(date: string): number {
  return Date.parse(date + "T00:00:00Z");
}

/** The period of a lens ("month", "quarter" or "year") a date falls in. */
function periodOf(date: string, lens: string): string {
  if (lens === "year") return date.slice(0, 4);
  if (lens === "quarter") return date.slice(0, 4) + "-Q" + (Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1);
  return date.slice(0, 7);
}

function lensOf(period: string): string {
  return period.length === 4 ? "year" : period.indexOf("Q") >= 0 ? "quarter" : "month";
}

/** A period's first and last day. */
function periodDays(period: string): [string, string] {
  const year = Number(period.slice(0, 4));
  let first = 0,
    months = 12;
  if (lensOf(period) === "quarter") {
    first = (Number(period.slice(6)) - 1) * 3;
    months = 3;
  } else if (lensOf(period) === "month") {
    first = Number(period.slice(5, 7)) - 1;
    months = 1;
  }
  return [isoDay(Date.UTC(year, first, 1)), isoDay(Date.UTC(year, first + months, 1) - DAY_MS)];
}

/** The period n periods after this one (n negative for before). */
function shiftPeriod(period: string, n: number): string {
  const lens = lensOf(period);
  if (lens === "year") return String(Number(period) + n);
  const [start] = periodDays(period);
  const d = new Date(dayMs(start));
  d.setUTCMonth(d.getUTCMonth() + n * (lens === "quarter" ? 3 : 1));
  return periodOf(isoDay(d.getTime()), lens);
}

/** In words: "October 2026", "Q4 2026", "2026". */
function periodName(period: string): string {
  const lens = lensOf(period);
  if (lens === "year") return period;
  if (lens === "quarter") return period.slice(5) + " " + period.slice(0, 4);
  const names = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return names[Number(period.slice(5, 7)) - 1] + " " + period.slice(0, 4);
}

/** Every period of a lens from the book's first spending or target to today's, newest first. */
function lensPeriods(book: BudgetBook, lens: string, today: string): string[] {
  let first = today;
  for (const d of book.days) if (d[0] < first) first = d[0];
  for (const t of book.targets) if (t.month + "-01" < first) first = t.month + "-01";
  const out: string[] = [];
  const last = periodOf(first, lens);
  for (let p = periodOf(today, lens); out.length < 1000; p = shiftPeriod(p, -1)) {
    out.push(p);
    if (p === last) break;
  }
  return out;
}

/** The comparisons offered first: the period before, and the same period a year earlier (for a year, only the one). */
function quickPicks(period: string): string[] {
  const lens = lensOf(period);
  return lens === "year"
    ? [shiftPeriod(period, -1)]
    : [shiftPeriod(period, -1), shiftPeriod(period, lens === "quarter" ? -4 : -12)];
}

/**
 * The budget for one period beside another, by Group and Line Item. The target is always the whole period's
 * (a bill due on the 1st makes a pro rata target wrong), so a period not over shows how much of it is used
 * so far. With sameWeeks, a period that is not over (today falls in it) counts its spending through today
 * and the other period's over as many days from its start; otherwise both are whole. Recurring charges sit
 * under their Line Item with what they spent in each.
 */
/** How much the budget sends to each account over some months: every budget's target in those months, added up
 * by the account its budget is paid from (accounts: {budget: account}). A budget that names no account is under
 * "". The most first; each amount to the cent. */
function sendToAccounts(
  lineTargets: { month: string; line: string; target: number }[],
  accounts: Record<string, string>,
  from: string,
  through: string,
): { account: string; amount: number; budgets: number }[] {
  var sums: Record<string, { amount: number; lines: Record<string, boolean> }> = {};
  lineTargets.forEach(function (t) {
    if (t.month < from || t.month > through || !t.target) return;
    var account = accounts[t.line] || "";
    var at = sums[account] || (sums[account] = { amount: 0, lines: {} });
    at.amount += t.target;
    at.lines[t.line] = true;
  });
  return Object.keys(sums)
    .map(function (account) {
      return {
        account: account,
        amount: Math.round(sums[account].amount * 100) / 100,
        budgets: Object.keys(sums[account].lines).length,
      };
    })
    .sort(function (a, b) {
      return b.amount - a.amount || (a.account < b.account ? -1 : 1);
    });
}

function budgetView(book: BudgetBook, period: string, compare: string, sameWeeks: boolean, today: string): BudgetView {
  const [from, end] = periodDays(period);
  const [compareFrom, compareEnd] = periodDays(compare);
  const partial = today >= from && today < end;
  const cut = partial && sameWeeks;
  const through = cut ? today : end;
  const days = Math.round((dayMs(through) - dayMs(from)) / DAY_MS);
  const compareThrough = cut ? [isoDay(dayMs(compareFrom) + days * DAY_MS), compareEnd].sort()[0] : compareEnd;
  const lines = new Map<string, ViewLine>();
  const line = (line_item: string): ViewLine => {
    let l = lines.get(line_item);
    if (!l) {
      l = {
        line_item,
        group: book.groups[line_item] || "",
        priority: "",
        target: 0,
        actual: 0,
        compared: 0,
        recurring: [],
        byLine: [],
        recipients: [],
        balance: null,
      };
      lines.set(line_item, l);
    }
    return l;
  };
  for (const t of book.targets) {
    const [mFrom, mEnd] = periodDays(t.month);
    if (mEnd < from || mFrom > end) continue;
    const l = line(t.line_item);
    l.target += t.target;
    if ((BUDGET_RANK[t.priority] ?? 3) < (BUDGET_RANK[l.priority] ?? 3)) l.priority = t.priority;
  }
  const parts = new Map<string, Map<string, number>>(); // Line Item -> line -> its targets in the period
  for (const t of book.lineTargets || []) {
    const [mFrom, mEnd] = periodDays(t.month);
    if (mEnd < from || mFrom > end) continue;
    if (!parts.has(t.line_item)) parts.set(t.line_item, new Map());
    const byLine = parts.get(t.line_item)!;
    byLine.set(t.line, (byLine.get(t.line) || 0) + t.target);
  }
  for (const [date, line_item, spend] of book.days) {
    if (date >= from && date <= through) line(line_item).actual += spend;
    else if (date >= compareFrom && date <= compareThrough) line(line_item).compared += spend;
  }
  const inMonths = (month: string, a: string, b: string): boolean => month + "-01" <= b && periodDays(month)[1] >= a;
  for (const r of book.recurring) {
    const now = inMonths(r.month, from, through),
      then = inMonths(r.month, compareFrom, compareThrough);
    if (!now && !then) continue;
    const l = line(r.line_item);
    let e = l.recurring.find((x) => x.key === r.key);
    if (!e) {
      e = { key: r.key, expected: null, actual: 0, compared: 0 };
      l.recurring.push(e);
    }
    if (now) {
      if (r.expected != null) e.expected = (e.expected ?? 0) + r.expected;
      e.actual += r.actual;
    }
    if (then) e.compared += r.actual;
  }
  // A giving line item's recipients are the year's so far (the period's last year, through `through`), whatever
  // the period: whether a gift is deductible is a question of the tax year, so a month with no gifts still lists
  // who was given to this year and lets each be marked.
  const giftYear = through.slice(0, 4);
  for (const gift of book.giving || []) {
    if (gift.month.slice(0, 4) !== giftYear || gift.month + "-01" > through) continue;
    const l = line(gift.line_item);
    let r = l.recipients.find((x) => x.key === gift.key);
    if (!r) {
      r = { key: gift.key, name: gift.name, given: 0, gifts: 0, deductible: gift.deductible };
      l.recipients.push(r);
    }
    r.given += gift.given;
    r.gifts += gift.gifts;
  }
  // each annual line's balance at the latest month it has on or before the period's last month so far
  const latestFund = new Map<string, { month: string; balance: number }>(); // line -> its latest month
  const lastMonth = through.slice(0, 7);
  const fundLineItem = new Map<string, string>();
  for (const f of book.funds || []) {
    if (f.month > lastMonth) continue;
    const had = latestFund.get(f.line);
    if (!had || f.month > had.month) latestFund.set(f.line, { month: f.month, balance: f.balance });
    fundLineItem.set(f.line, f.line_item);
  }
  for (const [fundLine, f] of latestFund) {
    const l = lines.get(fundLineItem.get(fundLine) || "");
    if (l) l.balance = toCents((l.balance ?? 0) + f.balance);
  }
  let deductible: BudgetView["deductible"] = null;
  if (book.giving && book.giving.length) {
    const year = through.slice(0, 4);
    const keys = new Set<string>(),
      unsaid = new Set<string>();
    let given = 0;
    for (const gift of book.giving) {
      if (gift.month.slice(0, 4) !== year || gift.month + "-01" > through) continue;
      keys.add(gift.key);
      if (gift.deductible === "yes") given += gift.given;
      if (!gift.deductible) unsaid.add(gift.key);
    }
    if (keys.size) deductible = { year, given: toCents(given), unsaid: unsaid.size };
  }
  const groups = new Map<string, ViewGroup>();
  for (const l of lines.values()) {
    const byLine = parts.get(l.line_item);
    if (byLine && byLine.size > 1)
      l.byLine = Array.from(byLine, ([line, target]) => ({ line, target: toCents(target) })).sort(
        (a, b) => b.target - a.target || a.line.localeCompare(b.line),
      );
    l.target = toCents(l.target);
    l.actual = toCents(l.actual);
    l.compared = toCents(l.compared);
    l.recurring = l.recurring
      .map((e) => ({
        ...e,
        expected: e.expected == null ? null : toCents(e.expected),
        actual: toCents(e.actual),
        compared: toCents(e.compared),
      }))
      .filter((e) => e.actual || e.expected || e.compared)
      .sort((a, b) => b.actual - a.actual || a.key.localeCompare(b.key));
    l.recipients = l.recipients
      .map((r) => ({ ...r, given: toCents(r.given) }))
      .sort((a, b) => b.given - a.given || a.name.localeCompare(b.name));
    if (!l.target && !l.actual && !l.compared && !l.recurring.length && !l.recipients.length) continue; // a giving line item shows all year
    const name = l.group || "Other";
    let g = groups.get(name);
    if (!g) {
      g = { name, target: 0, actual: 0, compared: 0, lines: [] };
      groups.set(name, g);
    }
    g.target += l.target;
    g.actual += l.actual;
    g.compared += l.compared;
    g.lines.push(l);
  }
  // a group the household gave a place comes first, in that order; the rest follow, the largest budget first
  const saved = book.groupOrder || [];
  const place = (name: string): number => (saved.indexOf(name) < 0 ? saved.length : saved.indexOf(name));
  const sorted = Array.from(groups.values())
    .map((g) => ({
      ...g,
      target: toCents(g.target),
      actual: toCents(g.actual),
      compared: toCents(g.compared),
      lines: g.lines.sort((a, b) => b.target - a.target || b.actual - a.actual || a.line_item.localeCompare(b.line_item)),
    }))
    .sort(
      (a, b) =>
        (a.name === "Other" ? 1 : 0) - (b.name === "Other" ? 1 : 0) ||
        place(a.name) - place(b.name) ||
        b.target - a.target ||
        b.actual - a.actual ||
        a.name.localeCompare(b.name),
    );
  const sum = (f: (g: ViewGroup) => number): number => toCents(sorted.reduce((t, g) => t + f(g), 0));
  let recurring = 0;
  for (const g of sorted) for (const l of g.lines) for (const e of l.recurring) recurring += e.actual;
  let pay = 0,
    otherIncome = 0;
  for (const i of book.income || []) {
    const [mFrom, mEnd] = periodDays(i.month);
    if (mEnd < from || mFrom > end) continue;
    pay += i.pay;
    otherIncome += i.other;
  }
  return {
    lens: lensOf(period),
    period,
    compare,
    from,
    through,
    compareFrom,
    compareThrough,
    partial,
    sameWeeks: cut,
    target: sum((g) => g.target),
    actual: sum((g) => g.actual),
    compared: sum((g) => g.compared),
    recurring: toCents(recurring),
    pay: toCents(pay),
    otherIncome: toCents(otherIncome),
    deductible,
    groups: sorted,
  };
}

/**
 * A floating target from its months' spending: the mean plus sigma standard deviations (n - 1), as
 * budget.history works it out. Checked against the same fixture as the engine (tests/fixtures/floating_targets.json),
 * so the page's "after the next run, about" can't drift from it.
 */
function floatingValue(values: number[], sigma: number): number {
  if (!values.length) return 0;
  const mean = values.reduce((t, x) => t + x, 0) / values.length;
  const spread = values.length > 1 ? Math.sqrt(values.reduce((t, x) => t + (x - mean) * (x - mean), 0) / (values.length - 1)) : 0;
  return mean + sigma * spread;
}

const PRICE_STEP = 0.03; // recurring.PRICE_STEP
const RAISE_MIN = 0.5; // recurring.RAISE_MIN

/**
 * Whether a charge's latest price differs from the one before enough to say "price changed", as
 * recurring.price_changed decides it. Checked against the same fixture as the engine
 * (tests/fixtures/charge_prices.json), so the page's preview can't drift from it.
 */
function priceChanged(latest: number, previous: number | null): boolean {
  return previous != null && Math.abs(latest - previous) > Math.max(PRICE_STEP * previous, RAISE_MIN);
}

// recurring.CADENCES, GAP_TOLERANCE and SHARE: the cadences a charge's gaps are held to, shortest first
const CHARGE_CADENCES: [string, number][] = [
  ["weekly", 7],
  ["biweekly", 14],
  ["monthly", 30.4],
  ["quarterly", 91.3],
  ["yearly", 365.25],
];
const GAP_TOLERANCE = 0.2;
const CADENCE_SHARE = 0.7;

/** The cadence a charge's dates fall in, or null with fewer than two or no steady one: the engine's rule
 * (recurring.cadence_of), both checked against tests/fixtures/charge_cadences.json. */
function chargeCadence(dates: string[]): string | null {
  if (dates.length < 2) return null;
  const days = dates.map((d) => d.slice(0, 10)).sort();
  const gaps: number[] = [];
  for (let i = 1; i < days.length; i++) gaps.push(Math.round((Date.parse(days[i]) - Date.parse(days[i - 1])) / 864e5));
  for (const [name, every] of CHARGE_CADENCES) {
    const on = gaps.filter((g) => Math.abs(g - every) <= GAP_TOLERANCE * every).length;
    if (on / gaps.length >= CADENCE_SHARE) return name;
  }
  return null;
}

// ---- equity (equity.ts), shared with the page ----

// The household's defined terms. Each is written with its capitals wherever it means the defined thing, on the
// pages and in the docs: a Transaction is one movement of money, a Line Item is what a Transaction is filed to
// and what has a budget, and a Group is a set of Line Items. The same words in lower case are ordinary nouns (a
// line on a pay stub, a line of a tax return). test/terms.test.ts holds the pages to it.
const TERMS = ["Transaction", "Line Item", "Group"];

// How a Line Item made without a name starts (stage_compute.NEEDS_NAME): it says "Needs a name" until it is given one.
const NEEDS_NAME = "needs_name";

/** A label as it reads in the middle of a sentence: lower case, but a defined term keeps its capitals. */
function midSentence(label: string): string {
  return TERMS.reduce(function (said, term) {
    return said.replace(new RegExp("\\b" + term.toLowerCase() + "(?=s?\\b)", "g"), term);
  }, label.toLowerCase());
}

const EQUITY_RANGE_DEFAULT = 0.2;
const OPTION_TYPES = ["OPTION", "ISO", "NSO", "NQ"]; // equity.OPTIONS

/** What one share of a grant is worth at a price: an option's spread over its grant price, else the price
 * (equity.per_share). */
function sharePrice(awardType: string, price: number, grantPrice: number | null): number {
  return OPTION_TYPES.indexOf(awardType.toUpperCase()) >= 0 ? Math.max(price - (grantPrice || 0), 0) : price;
}

/** A grant as a setting names it, grant_price:<this> (settings.symbol_key). */
function grantKey(grantId: string): string {
  return grantId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** The equity_price_range setting as a fraction of the price: 0.2 or 20%, above zero and at most 1; the default
 * when it is unset or does not read. */
function equityRange(text: string | null): number {
  const t = String(text || "").trim();
  const n = /%$/.test(t) ? Number(t.slice(0, -1)) / 100 : Number(t);
  return t !== "" && isFinite(n) && n > 0 && n <= 1 ? n : EQUITY_RANGE_DEFAULT;
}

/** A symbol's latest vest with a fair market value on record (equity_vesting's basis "vested"): its month and
 * price, or null when no vest has one yet. */
function lastVest(
  months: { month: string; symbol: string; price: number; basis: string }[],
  symbol: string,
): { month: string; price: number } | null {
  let last: { month: string; price: number } | null = null;
  months.forEach((m) => {
    if (m.symbol !== symbol || m.basis !== "vested" || !(m.price > 0)) return;
    if (!last || m.month > last.month) last = { month: m.month, price: m.price };
  });
  return last;
}

/** The prices a share of range either side of an anchor, and what something is worth at each end and at the
 * anchor. A share award moves the same both ways; an option does not, since it is worth nothing under its
 * grant price. */
function priceBand(anchor: number, range: number, worth: (price: number) => number) {
  const lowPrice = Math.max(anchor * (1 - range), 0);
  const highPrice = anchor * (1 + range);
  return { lowPrice, highPrice, low: worth(lowPrice), mid: worth(anchor), high: worth(highPrice) };
}

// The withholding plan's two knobs, previewed on the Taxes and Equity pages before a run: future vests
// withheld at rate, and extra withheld a paycheck (W-4 Step 4(c), or WT-4's additional amount). Both only
// move withholding, never the tax, so a plan row's projection shifts in a straight line. The same rule as
// projection.plan_preview and plan_extra (tests/fixtures/withholding_preview.json).
interface PlanBasis {
  return: string; // federal or wisconsin; the vest rate is federal, so it leaves Wisconsin alone
  projected: number; // refund positive, owed negative, with vests at vest_rate and the current extra
  vest_rate: number | null;
  vest_wages_left: number; // vest income still to come this year
  current_extra: number;
  paychecks_left: number;
  withheld: number | null; // federal: this year's withholding, lines 25a and 25c
  total_tax: number | null; // federal line 24
  safe_harbor: number | null; // from last year's return, when it is on file
}

const PENALTY_FREE_BALANCE = 1000; // tax.PENALTY_FREE_BALANCE
const CURRENT_YEAR_SHARE = 0.9; // tax.CURRENT_YEAR_SHARE

function planShift(row: PlanBasis, rate: number, extra: number): number {
  var vestRate = row.vest_rate == null ? rate : row.vest_rate;
  return (
    (row.return === "federal" ? (rate - vestRate) * row.vest_wages_left : 0) + (extra - row.current_extra) * row.paychecks_left
  );
}

function planPreview(row: PlanBasis, rate: number, extra: number): { lands: number; penaltyFree: boolean | null } {
  var shift = planShift(row, rate, extra);
  var lands = Math.round((row.projected + shift) * 100) / 100;
  if (row.return !== "federal") return { lands: lands, penaltyFree: null };
  var owe = -lands,
    total = row.total_tax || 0;
  var needed = row.safe_harbor == null ? CURRENT_YEAR_SHARE * total : Math.min(CURRENT_YEAR_SHARE * total, row.safe_harbor);
  return { lands: lands, penaltyFree: owe < PENALTY_FREE_BALANCE || (row.withheld || 0) + shift >= needed };
}

function planExtra(row: PlanBasis, rate: number, goal: number): number {
  var projected = row.projected + planShift(row, rate, row.current_extra);
  return Math.round(Math.max(row.current_extra + (goal - projected) / row.paychecks_left, 0) * 100) / 100;
}

const SUPPLEMENTAL_FLAT = 0.22; // taxdata supplemental_flat_rate: the lowest rate vests can be withheld at
const SUPPLEMENTAL_TOP = 0.37; // taxdata supplemental_mandatory_rate

/**
 * The rate future vests are withheld at that lands a federal row's return on goal with extra withheld a
 * paycheck: the other knob, for when the extra can't get there. Held between the flat rate and the top one;
 * null for Wisconsin, or with no vest left to change (projection.plan_rate).
 */
function planRate(
  row: PlanBasis,
  extra: number,
  goal: number,
  floor: number = SUPPLEMENTAL_FLAT,
  ceiling: number = SUPPLEMENTAL_TOP,
): number | null {
  if (row.return !== "federal" || row.vest_rate == null || !row.vest_wages_left) return null;
  var lands = planPreview(row, row.vest_rate, extra).lands;
  var rate = Math.min(Math.max(row.vest_rate + (goal - lands) / row.vest_wages_left, floor), ceiling);
  return Math.round(rate * 10000) / 10000;
}

// Spending month by month, by Group or by Line Item (the Over time part of Where the money went): what was spent,
// from daily_actuals, never what was budgeted. Keys come in order of their spending over all the months the book
// holds, whatever the range shown, so a key keeps its place (and its color) when the range or the filter changes.
// A month's total is what was spent less what came back, whichever way it is stacked: the same by Group as by
// Line Item. A key that got more back than it spent in a month has nothing in that month's stack above the line
// and its money back in `below`, drawn under it; `spent` is the stack above the line, which percents are of.
// One-offs can be left out.
interface SpendOverTime {
  months: string[]; // YYYY-MM, every month from the first to the last
  keys: string[]; // every Group (or Line Item) with spending or money back, most spent first over the whole book
  values: Record<string, number[]>; // key -> spending per month (0 when below zero)
  totals: number[]; // per month: every key's spending less every key's money back
  spent: number[]; // per month: every key's spending, the money back left out
  below: Record<string, number[]>; // key -> what came back beyond what was spent, per month
}

var UNTYPED = "untyped"; // a view by type: every line nothing gives a type (flows.UNTYPED in the engine)

function spendingOverTime(
  book: BudgetBook,
  by: "group" | "line_item" | "type",
  opts: { from?: string | undefined; to?: string | undefined; withoutOneOffs?: boolean; group?: string | undefined },
): SpendOverTime {
  var kept = by === "type" && book.typeNames && book.typeNames.length ? book.typeNames : null;
  var keyOf = function (line_item: string): string | null {
    var g = book.groups[line_item] || "Ungrouped";
    if (opts.group && g !== opts.group) return null;
    if (by === "type" && kept && kept.indexOf(line_item) < 0) return UNTYPED; // nothing says what it was
    return by === "group" ? g : line_item;
  };
  // by type, a line asks which budget line counts under what was bought: off the one, onto the other
  var moved = by === "type" ? book.types || [] : [];
  var net: Record<string, Record<string, number>> = {}; // key -> month -> cents
  var everCents: Record<string, number> = {};
  var add = function (date: string, line_item: string, cents: number) {
    var key = keyOf(line_item);
    if (key == null) return;
    var month = date.slice(0, 7);
    (net[key] = net[key] || {})[month] = (net[key][month] || 0) + cents;
    everCents[key] = (everCents[key] || 0) + cents;
  };
  book.days.forEach(function (d) {
    add(d[0], d[1], Math.round(d[2] * 100));
  });
  moved.forEach(function (d) {
    add(d[0], d[1], -Math.round(d[3] * 100));
    add(d[0], d[2], Math.round(d[3] * 100));
  });
  if (opts.withoutOneOffs) {
    (book.oneOffs || []).forEach(function (d) {
      add(d[0], d[1], -Math.round(d[2] * 100));
    });
    moved.forEach(function (d) {
      add(d[0], d[1], Math.round(d[4] * 100));
      add(d[0], d[2], -Math.round(d[4] * 100));
    });
  }
  var keys = Object.keys(net)
    .filter(function (k) {
      // a key that only ever got money back still counts: it takes from the month's total
      return Object.keys(net[k]).some(function (m) {
        return net[k][m] !== 0;
      });
    })
    .sort(function (a, b) {
      return everCents[b] - everCents[a] || (a < b ? -1 : 1);
    });
  var all: string[] = [];
  keys.forEach(function (k) {
    Object.keys(net[k]).forEach(function (m) {
      all.push(m);
    });
  });
  all.sort();
  var months: string[] = [];
  var first = opts.from && all.length && opts.from > all[0] ? opts.from : all[0];
  var last = opts.to && all.length && opts.to < all[all.length - 1] ? opts.to : all[all.length - 1];
  for (var m = first; all.length && m <= last; m = shiftPeriod(m, 1)) months.push(m);
  var zeros = function () {
    return months.map(() => 0);
  };
  var out: SpendOverTime = { months: months, keys: keys, values: {}, totals: zeros(), spent: zeros(), below: {} };
  keys.forEach(function (k) {
    out.values[k] = months.map(function (month, i) {
      var c = net[k][month] || 0;
      if (c < 0) (out.below[k] = out.below[k] || zeros())[i] = -c / 100;
      out.totals[i] += c;
      out.spent[i] += Math.max(c, 0);
      return Math.max(c, 0) / 100;
    });
  });
  var dollars = function (c: number) {
    return c / 100;
  };
  out.totals = out.totals.map(dollars);
  out.spent = out.spent.map(dollars);
  return out;
}

// Search (Where the money went): each text field is a regular expression found anywhere in the field, ignoring
// case ("coffee" holds coffee, "^AMAZON" begins with it), so a pattern means the same on every field; "any" is a
// pattern found in any of the line's words. Dates take a prefix ("2026", "2026-03"), amounts are dollars either
// way of zero with a direction, and the rest are yes, no or either.
var SEARCH_TEXT_FIELDS = [
  "payee",
  "raw",
  "line_item",
  "group",
  "account",
  "key",
  "recurring",
  "note",
  "items",
  "source",
  "decidedBy",
  "id",
  "type",
  "event",
  "ownerBy",
] as const;
type SearchTextField = (typeof SEARCH_TEXT_FIELDS)[number];

interface SearchQuery {
  text: Partial<Record<SearchTextField, string>>;
  any?: string; // a pattern found in the payee, the bank's text, the note, the items bought or the Line Item
  from?: string; // a date or its prefix, inclusive
  to?: string;
  min?: number | null; // dollars, either way of zero
  max?: number | null;
  direction?: "any" | "out" | "in";
  recurring?: "any" | "yes" | "no";
  oneOff?: "any" | "yes" | "no";
  split?: "any" | "yes" | "no";
  status?: "any" | "decided" | "open" | "waiting";
}

/** The query as one test of a line, and what is wrong with any pattern that doesn't compile. */
function compileSearch(
  query: SearchQuery,
  groups: Record<string, string>,
): { test: (line: SearchLine) => boolean; errors: Partial<Record<SearchTextField | "any", string>> } {
  var errors: Partial<Record<SearchTextField | "any", string>> = {};
  var tests: ((line: SearchLine) => boolean)[] = [];
  var fieldText = function (line: SearchLine, f: SearchTextField): string[] {
    switch (f) {
      case "line_item": // a split line answers to each of its parts' Line Items too
        return [line.line_item].concat(
          line.split
            ? line.split.split("; ").map(function (p) {
                return p.slice(0, p.lastIndexOf(" "));
              })
            : [],
        );
      case "group":
        return [groups[line.line_item] || ""];
      case "recurring":
        return [line.recurringName, line.recurring];
      case "type": // a split line answers to each of its parts' types too, and an untyped one to "untyped"
        return [line.type].concat(line.typeBy ? [] : [UNTYPED]).concat(
          line.typeSplit
            ? line.typeSplit.split("; ").map(function (p) {
                return p.slice(0, p.lastIndexOf(" "));
              })
            : [],
        );
      case "event":
        return [line.event, line.eventId];
      default:
        return [String(line[f] ?? "")];
    }
  };
  var compile = function (pattern: string, f: SearchTextField | "any"): RegExp | null {
    if (pattern.length > 200) {
      errors[f] = "at most 200 characters";
      return null;
    }
    try {
      return new RegExp(pattern, "i"); // found anywhere in the field; ^ and $ anchor it
    } catch (e) {
      errors[f] = String((e as Error).message || e).replace(/^Invalid regular expression: /, "");
      return null;
    }
  };
  var anyPattern = (query.any || "").trim();
  var anyRe = anyPattern ? compile(anyPattern, "any") : null;
  if (anyRe) {
    var anyIn: SearchTextField[] = ["payee", "raw", "note", "items", "line_item", "key", "recurring"];
    tests.push(function (line) {
      return anyIn.some(function (f) {
        return fieldText(line, f).some(function (t) {
          return anyRe!.test(t);
        });
      });
    });
  }
  SEARCH_TEXT_FIELDS.forEach(function (f) {
    var pattern = (query.text[f] || "").trim();
    if (!pattern) return;
    var re = compile(pattern, f);
    if (!re) return;
    tests.push(function (line) {
      return fieldText(line, f).some(function (t) {
        return re!.test(t);
      });
    });
  });
  if (query.from) {
    var from = query.from;
    tests.push(function (line) {
      return line.date.slice(0, from.length) >= from;
    });
  }
  if (query.to) {
    var to = query.to;
    tests.push(function (line) {
      return line.date.slice(0, to.length) <= to;
    });
  }
  if (query.min != null && query.min !== undefined && !isNaN(query.min)) {
    var lo = Math.round(query.min * 100);
    tests.push(function (line) {
      return Math.abs(Math.round(line.amount * 100)) >= lo;
    });
  }
  if (query.max != null && query.max !== undefined && !isNaN(query.max)) {
    var hi = Math.round(query.max * 100);
    tests.push(function (line) {
      return Math.abs(Math.round(line.amount * 100)) <= hi;
    });
  }
  if (query.direction === "out" || query.direction === "in") {
    var out = query.direction === "out";
    tests.push(function (line) {
      return out ? line.amount < 0 : line.amount > 0;
    });
  }
  var yesNo = function (want: string | undefined, has: (line: SearchLine) => boolean) {
    if (want === "yes" || want === "no")
      tests.push(function (line) {
        return has(line) === (want === "yes");
      });
  };
  yesNo(query.recurring, function (l) {
    return !!l.recurring;
  });
  yesNo(query.oneOff, function (l) {
    return l.oneOff;
  });
  yesNo(query.split, function (l) {
    return !!l.split;
  });
  if (query.status && query.status !== "any") {
    var status = query.status;
    tests.push(function (line) {
      // a line with no owner yet is open in review too: Review asks who it was for
      return status === "open" ? line.status === "open" || !!line.needsOwner : line.status === status;
    });
  }
  return {
    test: function (line) {
      for (var i = 0; i < tests.length; i++) if (!tests[i](line)) return false;
      return true;
    },
    errors,
  };
}

/** The lines sorted by a field, newest first among equals, so the order never changes between draws. */
// The dates a view covers (Search's, Over time's, Investments'): a length and the day it ends. Days count back
// from the end, that day included; a month, quarter or year is the calendar one the end falls in, up to the end;
// years are whole months, the end's month and those before it; all is every day up to the end. The end is today,
// the end of the last month, quarter or year, or a date.
interface SearchRange {
  unit: "days" | "month" | "quarter" | "year" | "years" | "all";
  days: number; // with unit days
  years?: number; // with unit years
  end: string; // "today", "month", "quarter", "year" (the end of the last one) or YYYY-MM-DD
}

var MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A day as YYYY-MM-DD n days from another. */
function addDays(iso: string, n: number): string {
  var d = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) + n * DAY_MS);
  return d.toISOString().slice(0, 10);
}

/** The first day of the month, quarter or year a day falls in. */
function periodStart(iso: string, unit: "month" | "quarter" | "year"): string {
  if (unit === "year") return iso.slice(0, 4) + "-01-01";
  var m = +iso.slice(5, 7);
  if (unit === "quarter") m = m - ((m - 1) % 3);
  return iso.slice(0, 5) + String(m).padStart(2, "0") + "-01";
}

/** The last day of the month, quarter or year a day falls in. */
function periodEnd(iso: string, unit: "month" | "quarter" | "year"): string {
  var start = periodStart(iso, unit);
  var months = unit === "year" ? 12 : unit === "quarter" ? 3 : 1;
  var m = +start.slice(5, 7) - 1 + months;
  var next = Date.UTC(+start.slice(0, 4) + Math.floor(m / 12), m % 12, 1);
  return new Date(next - DAY_MS).toISOString().slice(0, 10);
}

/** The day a range ends on, given today. */
function rangeEnd(r: SearchRange, today: string): string {
  if (r.end === "today") return today;
  if (r.end === "month" || r.end === "quarter" || r.end === "year") return addDays(periodStart(today, r.end), -1);
  return r.end;
}

/** The first and last day a range covers. */
function searchRange(r: SearchRange, today: string): { from: string; to: string } {
  var to = rangeEnd(r, today);
  var from =
    r.unit === "all"
      ? ""
      : r.unit === "days"
        ? addDays(to, -(Math.max(1, Math.round(r.days)) - 1))
        : r.unit === "years"
          ? shiftPeriod(to.slice(0, 7), -12 * rangeYears(r) + 1) + "-01"
          : periodStart(to, r.unit);
  return { from: from, to: to };
}

function rangeYears(r: SearchRange): number {
  return Math.max(1, Math.round(r.years || 1));
}

/** The range one length back (dir -1) or on (dir 1), its end a date; on stops at today. null when on would
 * pass today. */
function stepRange(r: SearchRange, dir: number, today: string): SearchRange | null {
  if (r.unit === "all") return null;
  var span = searchRange(r, today);
  var to: string;
  if (dir < 0) to = addDays(span.from, -1);
  else {
    if (span.to >= today) return null;
    to =
      r.unit === "days"
        ? addDays(span.to, Math.max(1, Math.round(r.days)))
        : r.unit === "years"
          ? periodEnd(shiftPeriod(span.to.slice(0, 7), 12 * rangeYears(r)) + "-01", "month")
          : periodEnd(addDays(span.to, 1), r.unit);
    if (to > today) to = today;
  }
  var next: SearchRange = { unit: r.unit, days: r.days, end: to === today ? "today" : to };
  if (r.years !== undefined) next.years = r.years;
  return next;
}

/** A day in words, "Nov 15, 2026", or "Nov 15" without its year: how every page says a day in a sentence. */
function dayWords(iso: string, withYear?: boolean): string {
  var d = MONTH_NAMES[+iso.slice(5, 7) - 1].slice(0, 3) + " " + +iso.slice(8, 10);
  return withYear === false ? d : d + ", " + iso.slice(0, 4);
}

/** "Aug 18 to Nov 15, 2026", or with both years when they differ. */
function rangeSpan(from: string, to: string): string {
  return from.slice(0, 4) === to.slice(0, 4)
    ? dayWords(from, false) + " to " + dayWords(to)
    : dayWords(from) + " to " + dayWords(to);
}

/** What the date chip says: the range in words ("90 days ending today", "October 2026", "Q4 2026 so far") and
 * the days it covers. */
function rangeLabel(r: SearchRange, today: string): { label: string; span: string } {
  var s = searchRange(r, today);
  var label: string;
  var ending = " ending " + (s.to === today ? "today" : dayWords(s.to));
  if (r.unit === "all") return { label: "All time", span: "Every day up to " + dayWords(s.to) };
  if (r.unit === "days") label = Math.round(r.days) + (Math.round(r.days) === 1 ? " day" : " days") + ending;
  else if (r.unit === "years") label = rangeYears(r) + (rangeYears(r) === 1 ? " year" : " years") + ending;
  else {
    var y = s.to.slice(0, 4);
    var name =
      r.unit === "year"
        ? y
        : r.unit === "quarter"
          ? "Q" + Math.ceil(+s.to.slice(5, 7) / 3) + " " + y
          : MONTH_NAMES[+s.to.slice(5, 7) - 1] + " " + y;
    label =
      s.to === periodEnd(s.to, r.unit)
        ? name
        : s.to === today
          ? name + " so far"
          : name + " to " + MONTH_NAMES[+s.to.slice(5, 7) - 1].slice(0, 3) + " " + +s.to.slice(8, 10);
  }
  return { label: label, span: rangeSpan(s.from, s.to) };
}

/** An amount filter typed in words: "50" (exactly), ">50" or "50+" (at least), "<20" (at most), "20..100" or
 * "20-100" (between); dollars either way of zero. null when it isn't one. */
function parseAmount(text: string): { min: number | null; max: number | null } | null {
  var t = text.replace(/[$,\s]/g, "");
  var n = function (v: string) {
    return v !== "" && !isNaN(Number(v)) ? Number(v) : null;
  };
  var m: RegExpMatchArray | null;
  if ((m = /^(>=?|<=?)(\d+(?:\.\d+)?)$/.exec(t)))
    return m[1][0] === ">" ? { min: n(m[2]), max: null } : { min: null, max: n(m[2]) };
  if ((m = /^(\d+(?:\.\d+)?)\+$/.exec(t))) return { min: n(m[1]), max: null };
  if ((m = /^(\d+(?:\.\d+)?)(?:\.\.|-)(\d+(?:\.\d+)?)$/.exec(t))) {
    var a = n(m[1])!,
      b = n(m[2])!;
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  if ((m = /^(\d+(?:\.\d+)?)$/.exec(t))) return { min: n(m[1]), max: n(m[1]) };
  return null;
}

// The fields the search bar knows: what each is called, what it holds, how it filters, and whether the lines
// found can be grouped by it.
interface SearchBarField {
  key: string; // a SearchTextField, "amount", a yes-or-no or choice field, or "month" and "year" (Group only)
  label: string;
  hint: string;
  kind: "text" | "amount" | "choice" | "group";
  group?: boolean;
  choices?: [string, string][]; // value, words
}

var SEARCH_BAR_FIELDS: SearchBarField[] = [
  { key: "payee", label: "Payee", hint: "what the Transaction is called", kind: "text", group: true },
  { key: "line_item", label: "Line Item", hint: "the budget Line Item; a split's parts count", kind: "text", group: true },
  { key: "type", label: "Type", hint: "what was bought, whatever Line Item paid", kind: "text", group: true },
  { key: "event", label: "Event", hint: "what it was part of", kind: "text", group: true },
  { key: "ownerBy", label: "Owner from", hint: "you, merchant, default, or ask when no one has said", kind: "text", group: true },
  { key: "group", label: "Group", hint: "the Line Item's Group", kind: "text", group: true },
  { key: "account", label: "Account", hint: "", kind: "text", group: true },
  { key: "amount", label: "Amount", hint: "50, >50, <20 or 20..100 dollars, in or out", kind: "amount" },
  { key: "recurring", label: "Recurring charge", hint: "its name or key", kind: "text", group: true },
  { key: "key", label: "Merchant key", hint: "what review asks by", kind: "text", group: true },
  { key: "raw", label: "Bank's text", hint: "as downloaded", kind: "text" },
  { key: "note", label: "Note", hint: "", kind: "text" },
  { key: "items", label: "Items bought", hint: "from an order history", kind: "text" },
  { key: "decidedBy", label: "Decided by", hint: "rule, you, a service, the model", kind: "text", group: true },
  { key: "source", label: "Read from", hint: "csv, ofx, pdf, hand", kind: "text" },
  { key: "id", label: "Transaction id", hint: "txn_id", kind: "text" },
  {
    key: "direction",
    label: "Money",
    hint: "out or in",
    kind: "choice",
    choices: [
      ["out", "Out"],
      ["in", "In"],
    ],
  },
  {
    key: "inRecurring",
    label: "In a recurring charge",
    hint: "yes or no",
    kind: "choice",
    choices: [
      ["yes", "Yes"],
      ["no", "No"],
    ],
  },
  {
    key: "oneOff",
    label: "One-off",
    hint: "yes or no",
    kind: "choice",
    choices: [
      ["yes", "Yes"],
      ["no", "No"],
    ],
  },
  {
    key: "split",
    label: "Split",
    hint: "yes or no",
    kind: "choice",
    choices: [
      ["yes", "Yes"],
      ["no", "No"],
    ],
  },
  {
    key: "status",
    label: "Status",
    hint: "decided, open in review or waiting",
    kind: "choice",
    choices: [
      ["decided", "Decided"],
      ["open", "Open in review"],
      ["waiting", "Waiting"],
    ],
  },
  { key: "month", label: "Month", hint: "for grouping only", kind: "group", group: true },
  { key: "year", label: "Year", hint: "for grouping only", kind: "group", group: true },
];

/** A search bar field by its key or its name, any case; null when none is. */
function searchBarField(name: string): SearchBarField | null {
  var n = name.trim().toLowerCase();
  return (
    SEARCH_BAR_FIELDS.filter(function (f) {
      return f.key.toLowerCase() === n || f.label.toLowerCase() === n;
    })[0] || null
  );
}

// What the search bar offers for what is typed: a pattern on any text, a field (to filter or group by), a value
// lines hold, a choice, an amount, or grouping.
interface SearchOption {
  kind: "any" | "field" | "value" | "pattern" | "choice" | "amount" | "group";
  field: string; // "" for any
  value: string; // the pattern, the value, or the choice
  label: string;
  detail: string;
  min?: number | null;
  max?: number | null;
}

/** The values a field holds in the lines, those holding text first by how many lines have them: [value, count,
 * net]. */
function searchValues(lines: SearchLine[], field: string, groups: Record<string, string>, text: string, most: number) {
  var counts: Record<string, [number, number]> = {};
  var t = text.trim().toLowerCase();
  lines.forEach(function (l) {
    var v =
      field === "group"
        ? groups[l.line_item] || ""
        : field === "recurring"
          ? l.recurringName || l.recurring
          : String((l as unknown as Record<string, unknown>)[field] ?? "");
    if (!v || (t && v.toLowerCase().indexOf(t) < 0)) return;
    var c = counts[v] || (counts[v] = [0, 0]);
    c[0]++;
    c[1] += l.amount;
  });
  return Object.keys(counts)
    .map(function (v) {
      return [v, counts[v][0], Math.round(counts[v][1] * 100) / 100] as [string, number, number];
    })
    .sort(function (a, b) {
      return b[1] - a[1] || (a[0] < b[0] ? -1 : 1);
    })
    .slice(0, most);
}

function searchEscape(v: string) {
  return v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function searchLines(n: number, net: number) {
  return (
    n.toLocaleString("en-US") +
    (n === 1 ? " Transaction, " : " Transactions, ") +
    (net < 0 ? "-$" : "$") +
    Math.abs(net).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

/** What a query bar suggests from: its fields, the values a field holds among the rows (those holding text, the
 * most common first, each with words on how many: [value, count, words]), the fields any text looks in, and the
 * fields whose values are offered with nothing chosen. */
interface Suggesting {
  fields: SearchBarField[];
  values: (field: string, text: string, most: number) => [string, number, string][];
  anyIn: string;
  valueFields: string[];
}

/** The options for what is typed in a query bar, with the field already chosen (draft) or none; "field: text"
 * typed chooses the field too. */
function suggest(text: string, draft: string, from: Suggesting): SearchOption[] {
  var out: SearchOption[] = [];
  var typed = text.trim();
  var fieldOf = function (name: string) {
    var n = name.trim().toLowerCase();
    return (
      from.fields.filter(function (f) {
        return f.key.toLowerCase() === n || f.label.toLowerCase() === n;
      })[0] || null
    );
  };
  if (!draft) {
    var m = /^([A-Za-z][A-Za-z'_ ]*?)\s*:\s*(.*)$/.exec(typed);
    if (m && fieldOf(m[1])) return suggest(m[2], fieldOf(m[1])!.key, from);
  }
  var f = draft ? fieldOf(draft) : null;
  if (f) {
    if (f.kind === "text") {
      if (typed)
        out.push({
          kind: "pattern",
          field: f.key,
          value: typed,
          label: f.label + " holds " + typed,
          detail: "A pattern: any " + midSentence(f.label) + " with it in it",
        });
      from.values(f.key, typed, 8).forEach(function (v) {
        out.push({
          kind: "value",
          field: f!.key,
          value: "^" + searchEscape(v[0]) + "$",
          label: v[0],
          detail: v[2],
        });
      });
    } else if (f.kind === "amount") {
      var a = parseAmount(typed);
      if (a)
        out.push({
          kind: "amount",
          field: f.key,
          value: typed,
          label:
            f.label +
            " " +
            (a.min != null && a.max != null
              ? a.min === a.max
                ? "of " + a.min
                : a.min + " to " + a.max
              : a.min != null
                ? "at least " + a.min
                : "at most " + a.max),
          detail: "Dollars, in or out",
          min: a.min,
          max: a.max,
        });
    } else if (f.kind === "choice")
      (f.choices || []).forEach(function (c) {
        if (!typed || c[1].toLowerCase().indexOf(typed.toLowerCase()) === 0)
          out.push({ kind: "choice", field: f!.key, value: c[0], label: f!.label + ": " + c[1], detail: "" });
      });
    if (f.group)
      out.push({
        kind: "group",
        field: f.key,
        value: "",
        label: "Group by " + midSentence(f.label),
        detail: "A row for each, with its count and sum",
      });
    return out;
  }
  if (typed)
    out.push({
      kind: "any",
      field: "",
      value: typed,
      label: "Any text holds " + typed,
      detail: from.anyIn,
    });
  var t = typed.toLowerCase();
  from.fields.forEach(function (bf) {
    if (!t || bf.label.toLowerCase().indexOf(t) >= 0 || bf.key.toLowerCase().indexOf(t) >= 0)
      out.push({ kind: "field", field: bf.key, value: "", label: bf.label, detail: bf.hint });
  });
  if (typed.length >= 2) {
    var found: [string, string, number, string][] = [];
    from.valueFields.forEach(function (field) {
      from.values(field, typed, 5).forEach(function (v) {
        found.push([field, v[0], v[1], v[2]]);
      });
    });
    found
      .sort(function (a, b) {
        return b[2] - a[2];
      })
      .slice(0, 5)
      .forEach(function (v) {
        out.push({
          kind: "value",
          field: v[0],
          value: "^" + searchEscape(v[1]) + "$",
          label: fieldOf(v[0])!.label + " is " + v[1],
          detail: v[3],
        });
      });
  }
  return out;
}

/** Search's suggestions: its fields over the lines in its dates. */
function searchSuggest(text: string, draft: string, lines: SearchLine[], groups: Record<string, string>): SearchOption[] {
  return suggest(text, draft, {
    fields: SEARCH_BAR_FIELDS,
    values: function (field, typed, most) {
      return searchValues(lines, field, groups, typed, most).map(function (v) {
        return [v[0], v[1], searchLines(v[1], v[2])] as [string, number, string];
      });
    },
    anyIn: "Payee, bank's text, note, items bought, Line Item",
    valueFields: ["payee", "line_item", "type", "event", "key", "account", "recurring"],
  });
}

interface SearchGroup {
  key: string; // what its lines share ("" for lines with none)
  lines: SearchLine[]; // in the order they came
  out: number; // money out, as a positive number
  inn: number; // money in
  net: number; // in less out
}

/** The lines found, grouped by one of their fields, each Group with its totals. Lines keep the order they came
 * in. Months and years come newest first (oldest first when ascending); any other grouping puts the biggest
 * net first, by size, so what cost the most leads. */
function groupSearch(lines: SearchLine[], by: string, groups: Record<string, string>, ascending?: boolean): SearchGroup[] {
  var keyOf = function (l: SearchLine): string {
    if (by === "month") return l.date.slice(0, 7);
    if (by === "year") return l.date.slice(0, 4);
    if (by === "group") return groups[l.line_item] || "";
    if (by === "recurring") return l.recurringName || l.recurring || "";
    var v = (l as unknown as Record<string, unknown>)[by];
    return String(v ?? "");
  };
  var byKey: Record<string, SearchGroup> = {};
  var order: SearchGroup[] = [];
  lines.forEach(function (l) {
    var k = keyOf(l);
    var g = byKey[k];
    if (!g) {
      g = byKey[k] = { key: k, lines: [], out: 0, inn: 0, net: 0 };
      order.push(g);
    }
    g.lines.push(l);
    if (l.amount < 0) g.out -= l.amount;
    else g.inn += l.amount;
    g.net += l.amount;
  });
  order.forEach(function (g) {
    g.out = Math.round(g.out * 100) / 100;
    g.inn = Math.round(g.inn * 100) / 100;
    g.net = Math.round(g.net * 100) / 100;
  });
  var dated = by === "month" || by === "year";
  return order.sort(function (a, b) {
    if (dated) return (a.key < b.key ? 1 : a.key > b.key ? -1 : 0) * (ascending ? -1 : 1);
    return Math.abs(b.net) - Math.abs(a.net) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  });
}

function sortSearch(lines: SearchLine[], by: string, descending: boolean, groups: Record<string, string>): SearchLine[] {
  var value = function (l: SearchLine): string | number {
    if (by === "amount") return l.amount;
    if (by === "group") return (groups[l.line_item] || "").toLowerCase();
    if (by === "recurring") return (l.recurringName || "").toLowerCase();
    if (by === "oneOff") return l.oneOff ? 1 : 0;
    var v = (l as unknown as Record<string, unknown>)[by];
    return typeof v === "number" ? v : String(v ?? "").toLowerCase();
  };
  var keyed = lines.map(function (l) {
    return { l: l, v: value(l) };
  });
  keyed.sort(function (a, b) {
    var c = a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
    if (descending) c = -c;
    if (c) return c;
    return a.l.date < b.l.date ? 1 : a.l.date > b.l.date ? -1 : a.l.id < b.l.id ? -1 : a.l.id > b.l.id ? 1 : 0;
  });
  return keyed.map(function (k) {
    return k.l;
  });
}
