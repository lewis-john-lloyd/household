/**
 * The tax page's data from Reports: both returns line by line per year as things stand (tax_lines), the
 * withholding that lands the year near the target refund (withholding_plan), retirement accounts so far
 * and by year end (elections), each scenario's bottom lines (projection), and compute's notes about
 * them. Pure functions, tested under Node like shape.ts.
 */

interface TaxLine {
  form: string;
  line: string;
  key: string;
  label: string;
  value: number;
  filed: number | null; // the filed return's value, once it is in return_facts
}

interface TaxPart {
  person: string;
  employer: string;
  part: string; // so far, paychecks, vests, short-term, long-term or estimate
  amount: number;
  detail: string; // where it comes from, in words
}

interface TaxYear {
  year: string;
  forms: Record<string, TaxLine[]>; // form -> lines in order, the year as it stands
  filed: boolean; // whether any line has a filed value
}

// The forms show each year as it stands: a past year is as it happened, and this year's scenarios differ
// only in their totals (projection). Rows for any other scenario, left by an older compute, are ignored.
const AS_IS = "as is";

interface ScenarioTotals {
  scenario: string;
  federal: number; // owed (positive) or refund (negative)
  wisconsin: number;
}

/** One part of one year's income split (taxhistory.py): where it came from, how it was taxed, where it went. */
interface HistoryPart {
  year: string;
  jurisdiction: string; // federal, pa, wi
  split: string; // came, taxed, went
  part: string;
  order: number;
  value: number;
  total: number; // the whole the split's parts add up to
  projected: boolean; // this year's, from the projection, until its return is filed
}

interface TaxPage {
  history: HistoryPart[];
  filed: Record<string, Record<string, TaxLine[]>>; // year -> form -> its lines as filed, for any filed year
  years: TaxYear[];
  totals: ScenarioTotals[]; // the current year's scenarios
  plan: Record<string, string>[];
  rates?: Record<string, string>[]; // the supplemental rate over time: from the stubs, and the elections recorded
  accounts: Record<string, string>[];
  notes: string[];
  law: Record<string, string>[]; // the latest year's tax law values, each with its document, page and quote
  parts: Record<string, TaxPart[]>; // "year|key": what a projected line is made of (tax_inputs)
  overview: TaxFigure[]; // what moved the year's bottom line and what is still decided (taxlevers.table)
  education: EducationYear[]; // each year's education savings, newest first (education.by_year)
  fsa: Record<string, FsaYear[]>; // each flexible spending account's plan years, newest first (nudges.fsa_detail)
}

/** A Transaction under a flexible spending account's plan year: a deposit that paid it back (the part of it
 * counted to that year), or one spent in the account's Line Items, where money back takes away. */
interface FsaLine {
  txn: string;
  date: string;
  payee: string;
  lineItem: string;
  amount: number;
}

/** A plan year of a flexible spending account: what was elected, what the administrator has paid back and what
 * is left to claim by the deadline ("" when none is set), with what its Line Items spent that year and the
 * Transactions behind both. lineItems: the Line Items marked as the account's. */
interface FsaYear {
  year: string;
  elected: number;
  reimbursed: number;
  left: number;
  deadline: string;
  spent: number;
  lineItems: string[];
  paidBack: FsaLine[];
  spentOn: FsaLine[];
}

/** Each account's plan years from the Reports tabs fsa_balances and fsa_lines, newest first, the lines newest
 * first too. Reports from before the lines were written give the balances alone. */
function fsaYears(balances: Record<string, string>[], lines: Record<string, string>[] = []): Record<string, FsaYear[]> {
  const out: Record<string, FsaYear[]> = {};
  const at: Record<string, FsaYear> = {};
  for (const r of balances) {
    if (!r.account || !r.year) continue;
    const y: FsaYear = {
      year: String(r.year),
      elected: Number(r.elected) || 0,
      reimbursed: Number(r.reimbursed) || 0,
      left: Number(r.left) || 0,
      deadline: r.claim_deadline || "",
      spent: 0,
      lineItems: (r.line_items || "")
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean),
      paidBack: [],
      spentOn: [],
    };
    (out[r.account] = out[r.account] || []).push(y);
    at[r.account + "|" + y.year] = y;
  }
  for (const r of lines) {
    const y = at[r.account + "|" + r.year];
    if (!y) continue;
    const amount = Number(r.amount) || 0;
    const line = { txn: r.txn_id || "", date: r.date || "", payee: r.payee || "", lineItem: r.line_item || "", amount };
    if (r.kind === "spent") {
      y.spentOn.push(line);
      y.spent = Math.round((y.spent + amount) * 100) / 100;
    } else y.paidBack.push(line);
  }
  const newest = (a: FsaLine, b: FsaLine): number => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  for (const years of Object.values(out)) {
    years.sort((a, b) => Number(b.year) - Number(a.year));
    for (const y of years) {
      y.paidBack.sort(newest);
      y.spentOn.sort(newest);
    }
  }
  return out;
}

/** A beneficiary's year on Wisconsin's Schedule CS (education.schedule_cs): what carried in, what was withdrawn
 * within 365 days of its deposit and what of that is added back, what the year subtracts and what carries on.
 * typedCarryover and typedSubtraction are the household's own figures where it typed them, else null. */
interface ScheduleCs {
  carryoverIn: number;
  within365: number;
  addedBack: number;
  subtraction: number;
  carryoverOut: number;
  typedCarryover: number | null;
  typedSubtraction: number | null;
}

/** One education account's year: what went in, what was rolled in from another plan and what came out. limit is
 * the most Wisconsin subtracts for its beneficiary that year, null for another state's plan or a year not on
 * file; cs is its beneficiary's Schedule CS year, on the first of a beneficiary's accounts and null elsewhere. */
interface EducationAccount {
  account: string;
  owner: string;
  contributed: number;
  rolledIn: number;
  withdrawn: number;
  limit: number | null;
  cs: ScheduleCs | null;
}

/** A child's year of private school tuition (education.private_school): what was paid for them, what came out of
 * a Wisconsin college savings plan of theirs that year (tuition paid with it does not count), the limit for
 * their grades and what Wisconsin subtracts. person is "" for tuition in a Line Item that is no child's own,
 * which subtracts nothing. typedSubtraction is the household's own figure where it typed one, else null. */
interface SchoolTuition {
  person: string;
  paid: number;
  fromPlan: number;
  limit: number;
  subtraction: number;
  typedSubtraction: number | null;
}

/** A year of education savings: every account together, what Wisconsin subtracts and adds back that year (null
 * with no Schedule CS year), the tuition paid, each account, and each child's private school tuition. */
interface EducationYear {
  year: string;
  contributed: number;
  rolledIn: number;
  withdrawn: number;
  subtraction: number | null;
  addedBack: number | null;
  tuitionPaid: number;
  accounts: EducationAccount[];
  school: SchoolTuition[];
}

/** The years of education savings from the Reports tab education, newest first, each with its children's
 * private school tuition from the tab school_tuition (a year only that tab has is a year too). A year's row
 * with no account is its whole; a tab from before the engine wrote one gives no years. */
function educationYears(rows: Record<string, string>[], school: Record<string, string>[] = []): EducationYear[] {
  const years: Record<string, EducationYear> = {};
  const none = { contributed: 0, rolledIn: 0, withdrawn: 0, subtraction: null, addedBack: null, tuitionPaid: 0 };
  const of = (year: string): EducationYear => years[year] || (years[year] = { year, ...none, accounts: [], school: [] });
  const amount = (text: string | undefined) => numberOr(text || "", null);
  for (const r of school) {
    if (!r.year || !(Number(r.paid) || Number(r.subtraction))) continue;
    of(r.year).school.push({
      person: r.person || "",
      paid: Number(r.paid) || 0,
      fromPlan: Number(r.from_plan) || 0,
      limit: Number(r.limit) || 0,
      subtraction: Number(r.subtraction) || 0,
      typedSubtraction: amount(r.typed_subtraction),
    });
  }
  for (const r of rows) {
    if (!r.year) continue;
    const y = of(r.year);
    const sums = {
      contributed: Number(r.contributed) || 0,
      rolledIn: Number(r.rolled_in) || 0,
      withdrawn: Number(r.withdrawn) || 0,
    };
    const subtraction = amount(r.subtraction);
    if (!r.account_id) {
      Object.assign(y, sums, { subtraction, addedBack: amount(r.added_back), tuitionPaid: Number(r.tuition_paid) || 0 });
      continue;
    }
    const cs: ScheduleCs | null =
      subtraction == null
        ? null
        : {
            carryoverIn: Number(r.carryover_in) || 0,
            within365: Number(r.within_365) || 0,
            addedBack: Number(r.added_back) || 0,
            subtraction,
            carryoverOut: Number(r.carryover_out) || 0,
            typedCarryover: amount(r.typed_carryover),
            typedSubtraction: amount(r.typed_subtraction),
          };
    y.accounts.push({ account: r.account_id, owner: r.owner || "", ...sums, limit: amount(r.limit), cs });
  }
  return Object.keys(years)
    .sort()
    .reverse()
    .map((k) => years[k]);
}

/** A row of the overview: pay that moved the year's bottom line, or a thing still decided (taxlevers.py). */
interface TaxFigure {
  year: string;
  section: string; // "moved": pay that is no regular paycheck; "decide": still the household's to decide; "also"
  key: string;
  label: string;
  amountLabel: string;
  amount: number | null; // where it stands
  effectLabel: string;
  effect: number | null; // what it did, or another 1,000 of it does, to what is owed: more owed is positive
  note: string;
}

function rowsOf(values: unknown[][]): Record<string, string>[] {
  if (!values.length) return [];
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
    .filter((r) => Object.values(r).some((x) => x !== ""));
}

function numberOr(text: string, otherwise: number | null): number | null {
  return text === "" || isNaN(Number(text)) ? otherwise : Number(text);
}

function taxPage(tabs: Record<string, unknown[][]>): TaxPage {
  const years = new Map<string, TaxYear>();
  const lines = rowsOf(tabs.tax_lines || []).sort((a, b) => Number(a.order) - Number(b.order));
  for (const r of lines) {
    if ((r.scenario || AS_IS) !== AS_IS) continue;
    let y = years.get(r.year);
    if (!y) {
      y = { year: r.year, forms: {}, filed: false };
      years.set(r.year, y);
    }
    const forms = y.forms;
    const filed = numberOr(r.filed, null);
    if (filed !== null) y.filed = true;
    (forms[r.form] || (forms[r.form] = [])).push({
      form: r.form,
      line: r.line,
      key: r.key,
      label: r.label,
      value: Number(r.value) || 0,
      filed,
    });
  }
  const totals = rowsOf(tabs.projection || []).map((r) => ({
    scenario: r.scenario,
    federal: Number(r.owe_or_refund) || 0,
    wisconsin: Number(r.wi_owe_or_refund) || 0,
  }));
  const latest = (rows: Record<string, string>[]): Record<string, string>[] => {
    const top = rows.reduce((a, r) => (r.year > a ? r.year : a), "");
    return rows.filter((r) => !r.year || r.year === top);
  };
  const runs = rowsOf(tabs.run_log || []).filter((r) => r.stage === "compute");
  const run = runs.length ? runs.sort((a, b) => a.computed_at.localeCompare(b.computed_at))[runs.length - 1].run_id : "";
  const notes = rowsOf(tabs.run_notes || [])
    .filter((r) => r.stage === "compute" && r.run_id === run && /^projection \d{4}: /.test(r.message))
    .sort((a, b) => Number(a.n) - Number(b.n))
    .map((r) => r.message.replace(/^projection \d{4}: /, ""));
  const history = rowsOf(tabs.tax_history || [])
    .filter((r) => r.year && r.part)
    .map((r) => ({
      year: r.year,
      jurisdiction: r.jurisdiction,
      split: r.split,
      part: r.part,
      order: Number(r.order) || 0,
      value: Number(r.value) || 0,
      total: Number(r.total) || 0,
      projected: r.basis === "projected",
    }))
    .sort((a, b) => a.year.localeCompare(b.year) || a.order - b.order);
  const filed: Record<string, Record<string, TaxLine[]>> = {};
  for (const r of rowsOf(tabs.filed_lines || []).sort((a, b) => Number(a.order) - Number(b.order))) {
    const forms = filed[r.year] || (filed[r.year] = {});
    (forms[r.form] || (forms[r.form] = [])).push({
      form: r.form,
      line: r.line,
      key: r.key,
      label: r.label,
      value: Number(r.value) || 0,
      filed: Number(r.value) || 0,
    });
  }
  return {
    history,
    filed,
    years: Array.from(years.values()).sort((a, b) => b.year.localeCompare(a.year)),
    totals,
    plan: latest(rowsOf(tabs.withholding_plan || [])),
    rates: rowsOf(tabs.supplemental_rates || []),
    accounts: latest(rowsOf(tabs.elections || [])),
    notes,
    law: latest(rowsOf(tabs.tax_sources || [])).filter((r) => r.item && r.document),
    // a row written before the overview had sections is left out: the engine's next run writes them
    overview: latest(rowsOf(tabs.tax_overview || []))
      .filter((r) => r.section)
      .sort((a, b) => Number(a.order) - Number(b.order))
      .map((r) => ({
        year: r.year,
        section: r.section,
        key: r.key,
        label: r.label,
        amountLabel: r.amount_label || "",
        amount: r.amount === "" || !isFinite(Number(r.amount)) ? null : Number(r.amount),
        effectLabel: r.effect_label || "",
        effect: r.effect === "" || !isFinite(Number(r.effect)) ? null : Number(r.effect),
        note: r.note,
      })),
    parts: taxParts(rowsOf(tabs.tax_inputs || [])),
    education: educationYears(rowsOf(tabs.education || []), rowsOf(tabs.school_tuition || [])),
    fsa: fsaYears(rowsOf(tabs.fsa_balances || []), rowsOf(tabs.fsa_lines || [])),
  };
}

/** What each projected line is made of (tax_inputs), by "year|key", in the order compute wrote them. */
function taxParts(rows: Record<string, string>[]): Record<string, TaxPart[]> {
  const out: Record<string, TaxPart[]> = {};
  for (const r of rows) {
    if (!r.year || !r.key) continue;
    (out[r.year + "|" + r.key] = out[r.year + "|" + r.key] || []).push({
      person: r.person || "",
      employer: r.employer || "",
      part: r.part || "",
      amount: Number(r.amount) || 0,
      detail: r.detail || "",
    });
  }
  return out;
}
