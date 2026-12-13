/**
 * The Taxes page's Medical part: care paid out of pocket and kept for a later HSA withdrawal (medical_lines,
 * medical_documents and medical_years, from medical.py). Pure functions, tested under Node.
 */

interface MedicalPaper {
  kind: string; // bill, eob, receipt or other
  link: string;
  date: string;
}

interface MedicalLine {
  txn: string;
  date: string;
  serviceDate: string;
  year: string;
  account: string;
  payee: string;
  category: string;
  paid: number;
  status: string; // open, fsa, hsa or other
  stands: string; // where it stands, in words
  person: string;
  insurance: string; // "none" when no plan was billed
  documented: boolean;
  reimbursedOn: string;
  note: string;
  papers: MedicalPaper[];
}

interface MedicalYear {
  year: string; // a year, or "all"
  paid: number;
  refunds: number;
  fsaReimbursed: number;
  fsaMarked: number;
  fsaUnmatched: number;
  hsaMarked: number;
  hsaWithdrawn: number;
  other: number;
  out: number;
  needsPapers: number;
  documented: number;
  withdrawable: number;
  oopPaid: number;
  oopMax: number;
}

interface MedicalPage {
  lines: MedicalLine[];
  years: MedicalYear[]; // newest first
  total: MedicalYear | null; // the "all" row: its withdrawable is what the HSA could pay back
  established: string; // the hsa_established setting, or ""
  people: string[]; // whose care lines have been marked as, for the form's suggestions
}

function medicalRows(values: unknown[][]): Record<string, string>[] {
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

function medicalPage(tabs: Record<string, unknown[][]>): MedicalPage {
  const n = (text: string | undefined) => (text === undefined || text === "" || isNaN(Number(text)) ? 0 : Number(text));
  const papers = new Map<string, MedicalPaper[]>();
  for (const r of medicalRows(tabs.medical_documents || [])) {
    if (!papers.has(r.txn_id)) papers.set(r.txn_id, []);
    papers.get(r.txn_id)!.push({ kind: r.kind, link: r.link, date: r.date });
  }
  const lines = medicalRows(tabs.medical_lines || [])
    .map((r) => ({
      txn: r.txn_id,
      date: r.date,
      serviceDate: r.service_date,
      year: r.year,
      account: r.account_id,
      payee: r.payee,
      category: r.category,
      paid: n(r.paid),
      status: r.status || "open",
      stands: r.stands,
      person: r.person,
      insurance: r.insurance,
      documented: r.documented === "yes",
      reimbursedOn: r.reimbursed_on,
      note: r.note,
      papers: papers.get(r.txn_id) || [],
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.txn.localeCompare(b.txn));
  const sums = medicalRows(tabs.medical_years || []).map((r) => ({
    year: r.year,
    paid: n(r.paid),
    refunds: n(r.refunds),
    fsaReimbursed: n(r.fsa_reimbursed),
    fsaMarked: n(r.fsa_marked),
    fsaUnmatched: n(r.fsa_unmatched),
    hsaMarked: n(r.hsa_marked),
    hsaWithdrawn: n(r.hsa_withdrawn),
    other: n(r.other),
    out: n(r.out),
    needsPapers: n(r.needs_papers),
    documented: n(r.documented),
    withdrawable: n(r.withdrawable),
    oopPaid: n(r.oop_paid),
    oopMax: n(r.oop_max),
  }));
  const set = medicalRows(tabs.editor_parameters || []).filter((r) => r.key === "hsa_established")[0];
  const people = Array.from(new Set(lines.map((l) => l.person).filter(Boolean))).sort();
  return {
    lines,
    years: sums.filter((y) => y.year !== "all").sort((a, b) => b.year.localeCompare(a.year)),
    total: sums.filter((y) => y.year === "all")[0] || null,
    established: set ? set.value : "",
    people,
  };
}
