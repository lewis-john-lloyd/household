"""A job: a person at an employer. What the ledger knows of one, read in one place.

Pay stubs are the record of what a job paid and withheld, and most of what the engine needs it reads from
them: the pay, the match, the rate supplemental pay is withheld at. What no stub says is kept on the job's
own record (the ledger's jobs table): the day it ended, what its plan allows, its bonus. A fact kept there
is about that job and no other, so two jobs in a year are two records and neither is read for the other.
An election of the supplemental rate is a row of supplemental_elections for the job, from a day on.

This is also the one place that says what, on a stub, is big enough to be a vest or a bonus (VEST_SIZED): the
year's projection and next year's plan both ask here.
"""

import re

import pandas as pd

from . import records, valuekinds

TERMS = records.RECORDS["job_terms"]
ELECTION = records.RECORDS["election"]
# a day's supplemental pay over this is a vest or a bonus; under it, a spot award or a gross-up, which payroll
# does not always withhold at the elected rate
VEST_SIZED = 1_000
RECENT_DAYS = 90  # a job that paid a vest-sized day this lately is one that pays vests


def same_employer(a, b):
    """Whether two names are one employer: one's first word is a word of the other ("Acme" and "ACME
    WIDGETS, LLC")."""
    words = lambda name: re.sub(r"[^a-z0-9 ]", " ", str(name).lower()).split()  # noqa: E731
    wa, wb = words(a), words(b)
    return bool(wa and wb) and (wa[0] in wb or wb[0] in wa)


def terms(rows, person, employer):
    """{field: value} of the record that stands for a person's job at an employer, {} when there is none. The
    employer is matched as stubs and comp_events name it (same_employer)."""
    standing = records.in_force(rows, TERMS)
    for r in standing.to_dict("records"):
        if r["person"].lower() == str(person).lower() and same_employer(r["employer"], employer):
            return {f: r[f] for f in TERMS.fields}
    return {}


def named(rows, person, employer):
    """The employer as the job's record names it, when it has one: stubs, pay changes and a record typed by
    hand do not always spell an employer alike, and an edit has to reach the record that stands. With no
    record, the name given."""
    standing = records.in_force(rows, TERMS)
    for r in standing.to_dict("records"):
        if r["person"].lower() == str(person).lower() and same_employer(r["employer"], employer):
            return r["employer"]
    return str(employer)


def elections(rows, person=None, employer=None):
    """[(day, rate)] in date order: the elections that stand for a job, a rate as a fraction. With no person
    given, {(person, employer): [(day, rate)]} for every job that has any."""
    standing = records.in_force(rows, ELECTION)
    by_job: dict[tuple[str, str], list[tuple[str, float]]] = {}
    for r in standing.to_dict("records"):
        rate = valuekinds.share(r["rate"])
        if rate is None or not r["effective"]:
            continue
        by_job.setdefault((r["person"].lower(), r["employer"]), []).append((r["effective"][:10], rate))
    by_job = {k: sorted(v) for k, v in by_job.items()}
    if person is None:
        return by_job
    return elections_of(by_job, person, employer)


def elections_of(by_job, person, employer):
    """One job's elections from elections()'s lookup, [] when it has none."""
    for (who, where), found in (by_job or {}).items():
        if who == str(person).lower() and same_employer(where, employer):
            return found
    return []


def big_days(supplemental):
    """A job's supplemental pay by day (base and withheld added up, from a backtest's supplemental rows): the
    days with a vest or a bonus on them when there are any, else every day it was paid."""
    columns = ["base", "withheld"]
    if supplemental is None or supplemental.empty:
        return pd.DataFrame(columns=columns)
    paid = supplemental[pd.to_numeric(supplemental["base"], errors="coerce") > 0]
    if paid.empty:
        return pd.DataFrame(columns=columns)
    by_day = paid.groupby(paid["pay_date"].astype(str).str[:10])[columns].sum()
    big = by_day[by_day["base"] > VEST_SIZED]
    return (big if len(big) else by_day).sort_index()


def pays_vests(supplemental, as_of=None):
    """Whether a job pays vests or bonuses: a day of its supplemental pay was vest-sized, in the RECENT_DAYS
    before as_of (a day) when one is given, ever otherwise."""
    if supplemental is None or supplemental.empty:
        return False
    rows = supplemental
    if as_of is not None:
        rows = rows[pd.to_datetime(rows["pay_date"]) > pd.Timestamp(as_of) - pd.Timedelta(days=RECENT_DAYS)]
    if rows.empty:
        return False
    by_day = pd.to_numeric(rows["base"], errors="coerce").groupby(rows["pay_date"].astype(str).str[:10]).sum()
    return bool((by_day > VEST_SIZED).any())


def latest_employer(paystubs, person):
    """The employer on a person's latest stub, "" when they have none."""
    if paystubs is None or paystubs.empty:
        return ""
    mine = paystubs[paystubs["person"].astype(str).str.lower() == str(person).lower()]
    if mine.empty:
        return ""
    return str(mine.sort_values("pay_date", kind="stable").iloc[-1]["employer"])


def problems(rows, election_rows, paystubs, comp_events):
    """What in the jobs and their elections can't be used: a record for a job no stub or pay change names."""
    known = set()
    for df in (paystubs, comp_events):
        if df is not None and len(df):
            known |= set(zip(df["person"].astype(str).str.lower(), df["employer"].astype(str)))
    out = []
    for record, table in ((TERMS, rows), (ELECTION, election_rows)):
        for r in records.in_force(table, record).to_dict("records"):
            if not any(r["person"].lower() == p and same_employer(r["employer"], e) for p, e in known):
                out.append(f"{record.table}: {r['person']} at {r['employer']} is a job no pay stub or pay change names")
    return sorted(set(out))
