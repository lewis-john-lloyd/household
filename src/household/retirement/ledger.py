"""Building the plan's inputs from the ledger and Reports, and the spending budget it uses."""

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date
from functools import partial
from typing import Any, Optional

import pandas as pd
from pandas import DataFrame, Series


from .. import markets, owners, settings, valuation
from .. import retirelaw as law
from .model import DEFAULTS, LAW_YEAR, TRUSTEES_CUT_YEAR, Household, Person
from .simulation import central

# --- building the inputs from the ledger ------------------------------------------------------------------

BUCKET_MAP = {
    "401k_pretax": "pre_plan",
    "ira_pretax": "pre_ira",
    "401k_roth": "roth",
    "ira_roth": "roth",
    "hsa": "hsa",
    "taxable": "taxable",
    "ibonds": "taxable",
    "other": "taxable",
}
STOCK_CLASSES = ("SDT", "SDS", "SIT", "SIE", "REIT")

Steps = list[tuple[int | None, float]]  # a spending setting's (from year or None, amount) steps


def _num(s: Series) -> Series:
    return pd.to_numeric(s if isinstance(s, pd.Series) else pd.Series(s, dtype=object), errors="coerce").fillna(0.0)


def _owners(owner: str, adults: list[str]) -> dict[str, float]:
    o = str(owner).strip().lower()
    if o in adults:
        return {o: 1.0}
    if o in ("joint", "") and adults:
        return {a: 1 / len(adults) for a in adults}
    return {}


def spending_steps(text: str) -> Steps | None:
    """[(from year or None, amount)] from a retirement_spending value: "12000", "0 from 2032",
    "18000; 9000 from 2040; 0 from 2050". None when it can't be read."""
    out: Steps = []
    for part in str(text).split(";"):
        m = re.fullmatch(r"\s*(-?[\d,]+(?:\.\d+)?)(?:\s+from\s+(\d{4}))?\s*", part)
        if not m:
            return None
        out.append((int(m.group(2)) if m.group(2) else None, float(m.group(1).replace(",", ""))))
    return out


LUMPY_MIN, LUMPY_SHARE = 5_000, 0.6


def baseline(
    actuals: DataFrame | None, line_items: DataFrame, today: str, leave_out: Sequence[str] = ("taxes",)
) -> tuple[dict[str, float], dict[str, str], list[str], dict[str, float]]:
    """(spending by Line Item over the last 12 full months, {line_item: group}, the months used, {line_item: the
    share of its spending in its two biggest months} for the lumpy ones)."""
    month = today[:7]
    groups = dict(zip(line_items["line_item"].astype(str), line_items["group"].astype(str))) if len(line_items) else {}
    if actuals is None or actuals.empty:
        return {}, groups, [], {}
    a = actuals.assign(spend=_num(actuals["spend"]), month=actuals["month"].astype(str))
    months = sorted(m for m in a["month"].unique() if m < month)[-12:]
    a = a[a["month"].isin(months)]
    skip = {"", "transfer"} | set(leave_out)
    keep = [
        c
        for c in a["line_item"].astype(str).unique()
        if c not in skip and groups.get(c, "") not in ({"income", "savings", "transfer"} | set(leave_out))
    ]
    kept = a[a["line_item"].isin(keep)]
    by = kept.groupby("line_item")["spend"].sum()
    scale = 12 / len(months) if months else 1
    # a Line Item whose year came mostly in a month or two (a renovation, a year's tuition) may not recur
    lumpy: dict[str, float] = {}
    for c, g in kept.groupby("line_item"):
        total = g["spend"].sum()
        top = g["spend"].nlargest(2).sum()
        if total > LUMPY_MIN and top > LUMPY_SHARE * total:
            lumpy[str(c)] = top / total
    return {c: float(v) * scale for c, v in by.items()}, groups, months, lumpy


def budget_year(
    targets: DataFrame | None, groups: dict[str, str], year: str, leave_out: Sequence[str] = ("taxes",)
) -> dict[str, float]:
    """{line_item: what the budget plans to spend on it in a year}: its targets averaged over the months of the
    year the budget covers, times twelve. Money that is not spending is left out as baseline leaves it out."""
    if targets is None or targets.empty:
        return {}
    t = targets[targets["month"].astype(str).str[:4] == str(year)]
    if t.empty:
        return {}
    skip = {"", "transfer"} | set(leave_out)
    out_of = {"income", "savings", "transfer"} | set(leave_out)
    t = t[~t["line_item"].astype(str).map(lambda c: c in skip or groups.get(c, "") in out_of)]
    months = t["month"].astype(str).nunique()
    by = _num(t["target"]).groupby(t["line_item"].astype(str)).sum()
    return {str(c): float(v) / months * 12 for c, v in by.items() if months}


def spending_path(
    base: dict[str, float],
    groups: dict[str, str],
    years: range,
    changes: dict[str, Steps],
    loans: dict[str, tuple[int, float]],
) -> tuple[dict[int, float], list[dict[str, Any]]]:
    """({year: spending}, the adjustment rows): each Line Item's last-12-months amount, a Line Item or Group
    named in changes replaced by its steps from their years, a new name added, each loan's payments taken
    off after its payoff year."""
    rows: list[dict[str, Any]] = []
    path: dict[int, float] = {}
    by_group: dict[str, list[str]] = {}
    for c in base:
        by_group.setdefault(groups.get(c, c), []).append(c)
    for y in years:
        total = 0.0
        handled: set[str] = set()
        for name, steps in changes.items():
            members = [name] if name in base else by_group.get(name, [])
            current = sum(base[c] for c in members) if members else 0.0
            amount = current
            for start, value in steps:
                if start is None or y >= start:
                    amount = value
            total += amount
            handled |= set(members)
        total += sum(v for c, v in base.items() if c not in handled)
        for loan_id, (payoff_year, yearly) in loans.items():
            if y > payoff_year and loan_id not in changes:
                total -= yearly
        path[y] = max(total, 0.0)
    for name, steps in changes.items():
        members = [name] if name in base else by_group.get(name, [])
        now = sum(base[c] for c in members)
        rows.append(
            {
                "key": name,
                "now": now,
                "steps": "; ".join(f"{v:,.0f}" + (f" from {s}" if s else "") for s, v in steps),
                "basis": "a Line Item" if name in base else ("a Group" if members else "added"),
            }
        )
    for loan_id, (payoff_year, yearly) in loans.items():
        if loan_id not in changes:
            rows.append(
                {
                    "key": loan_id,
                    "now": yearly,
                    "steps": f"0 from {payoff_year + 1}",
                    "basis": "the loan's payments end when it is paid off",
                }
            )
    return path, rows


BUDGET_COLUMNS = [
    "line",
    "group",
    "kind",
    "now",
    "first_year",
    "at_retirement",
    "retire_year",
    "setting",
    "is_set",
    "lumpy",
    "note",
]


def _step(steps: Steps, year: int, current: float) -> float:
    amount = current
    for start, value in steps:
        if start is None or year >= start:
            amount = value
    return amount


def _group_at(changes: dict[str, Steps], base: dict[str, float], members: list[str], year: int) -> float:
    """A Group's spending in a year: each Line Item as its setting has it, or as it is now."""
    return sum(_step(changes[c], year, base[c]) if c in changes else base[c] for c in members)


def _loan_at(payoff_year: int, yearly: float, year: int) -> float:
    """A loan's payments taken off spending once it is paid off."""
    return -yearly if year > payoff_year else 0.0


def budget_table(h: Household, retire_year: int) -> pd.DataFrame:
    """The Retirement page's Budget: each Group, each Line Item in it, each added line and each loan's end, with
    what it is now (the budget's targets for the year where it has any, else the last 12 months, a year; the
    note says which), in the plan's first year and in the retirement year, and its
    retirement_spending setting (is_set when the ledger has one, blank or not, so an edit knows what it replaces).
    A Line Item whose Group has a setting is counted in the Group's line (its
    first_year and at_retirement are blank). The lines' amounts add up to h.spending in those years."""
    b = h.budget or {}
    base, groups, changes = b.get("base", {}), b.get("groups", {}), b.get("changes", {})
    loans, lumpy, raw = b.get("loans", {}), b.get("lumpy", {}), b.get("settings", {})
    budgeted = set(b.get("budgeted", []))
    first = h.start

    def starts(members: list[str]) -> str:
        """Where the lines' spending now comes from, in the page's words."""
        of = [c for c in members if c in budgeted]
        if not of:
            return "from the last 12 months"
        return "from the budget" if len(of) == len(members) else "partly from the budget"

    rows: list[dict[str, Any]] = []

    def row(line: str, group: str, kind: str, now: float, at: Callable[[int], float] | None, note: str = "") -> None:
        rows.append(
            {
                "line": line,
                "group": group,
                "kind": kind,
                "now": round(now, 2),
                "first_year": "" if at is None else round(at(first), 2),
                "at_retirement": "" if at is None else round(at(retire_year), 2),
                "retire_year": retire_year,
                "setting": raw.get(line, ""),
                "is_set": "yes" if line in raw else "",
                "lumpy": round(lumpy[line], 3) if line in lumpy else "",
                "note": note,
            }
        )

    by_group: dict[str, list[str]] = {}
    for c in base:
        by_group.setdefault(groups.get(c, c), []).append(c)
    for g in sorted(by_group):
        members = sorted(by_group[g])
        now = sum(base[c] for c in members)
        if g in changes and g not in base:
            row(g, g, "group", now, partial(_step, changes[g], current=now), starts(members))
        else:
            row(g, g, "group", now, partial(_group_at, changes, base, members), starts(members))
        for c in members:
            if members == [g]:
                continue  # a Group of one Line Item of its name is one line
            covered = g in changes and c not in changes and g not in base
            row(
                c,
                g,
                "line_item",
                base[c],
                None if covered else partial(_step, changes.get(c, []), current=base[c]),
                "counted in its Group's setting" if covered else starts([c]),
            )
    for name in sorted(changes):
        if name not in base and name not in by_group:
            row(name, "", "added", 0.0, partial(_step, changes[name], current=0.0))
    for loan_id, (payoff_year, yearly) in sorted(loans.items()):
        if loan_id not in changes:
            row(
                loan_id,
                "",
                "loan",
                0.0,
                partial(_loan_at, payoff_year, yearly),
                f"its payments, {yearly:,.0f} a year, end after {payoff_year}",
            )
    return pd.DataFrame(rows, columns=BUDGET_COLUMNS)


class _Settings:
    """The household's settings, read the way the plan reads them."""

    def __init__(self, params: pd.DataFrame) -> None:
        self.params = params

    def value(self, key: str, default: str = "") -> str:
        return settings.value(self.params, key, default)

    def number(self, key: str, default: float) -> float:
        return settings.number(self.params, key, default)

    def keys(self) -> set[str]:
        p = self.params
        return set(p.loc[p["jurisdiction"].astype(str) == "household", "key"].astype(str)) if len(p) else set()

    def names(self, key: str, default: str) -> list[str]:
        """A setting that lists names, separated by commas."""
        return [x.strip() for x in self.value(key, default).split(",") if x.strip()]


class _Assumptions:
    """The Assumptions tab's rows: every number the plan starts from, where it came from, and its setting."""

    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    def note(self, section: str, key: str, label: str, val: float | int | str, source: str, setting: str = "") -> None:
        self.rows.append(
            {"section": section, "key": key, "label": label, "value": val, "source": source, "setting": setting}
        )

    def set_setting(self, section: str, key: str, setting: str) -> None:
        [row for row in self.rows if row["key"] == key and row["section"] == section][0]["setting"] = setting

    def frame(self) -> pd.DataFrame:
        return pd.DataFrame(self.rows)


def _people(
    cfg: _Settings,
    people_names: Sequence[str],
    statements: DataFrame | None,
    estimates: DataFrame | None,
    earnings: DataFrame | None,
    notes: list[str],
    assume: _Assumptions,
    births: dict[str, str] | None = None,
) -> list[Person] | None:
    """Each adult with their birth date, claiming age and Social Security record, or None when one has no birth
    date (a note says how to give it)."""
    st = statements.copy() if statements is not None else pd.DataFrame(columns=["person", "birth_date", "as_of"])
    people = []
    for name in people_names:
        mine = st[st["person"].astype(str) == name].sort_values("as_of")
        listed = (births or {}).get(str(name).lower(), "")
        born = listed or (mine["birth_date"].iloc[-1] if len(mine) else "")
        try:
            born_d = date.fromisoformat(str(born).strip())
        except ValueError:
            notes.append(
                f"retirement: no birth date for {name}: give it under Setup, Household, or add their "
                "Social Security statement"
            )
            return None
        as_of = str(mine["as_of"].iloc[-1]) if len(mine) else ""
        e = (
            earnings[(earnings["person"].astype(str) == name) & (earnings["as_of"].astype(str) == as_of)]
            if earnings is not None and len(mine) and len(earnings)
            else pd.DataFrame()
        )
        est = (
            estimates[
                (estimates["person"].astype(str) == name)
                & (estimates["as_of"].astype(str) == as_of)
                & (estimates["kind"].astype(str) == "retirement")
            ]
            if estimates is not None and len(mine) and len(estimates)
            else pd.DataFrame()
        )
        claim = int(cfg.number(f"social_security_claim_age:{name}", DEFAULTS["claim_age"]))
        claim = min(max(claim, 62), 70)
        person = Person(
            name=name,
            born=born_d,
            claim_age=claim,
            earnings={int(y): float(v) for y, v in zip(e.get("year", []), _num(e.get("fica_earnings", [])))},
            statement={int(a): float(v) for a, v in zip(est.get("age", []), _num(est.get("monthly", [])))},
            statement_year=int(as_of[:4]) if as_of else 0,
            fra_monthly=cfg.number(f"social_security_monthly:{name}", 0.0),
            medicare_wages=float(_num(e.get("medicare_earnings", pd.Series(dtype=float))).iloc[-1]) if len(e) else 0.0,
        )
        people.append(person)
        assume.note(
            "people",
            f"born:{name}",
            f"{name} born",
            born_d.isoformat(),
            "the household's people" if listed else "the Social Security statement",
        )
        assume.note(
            "people",
            f"claim:{name}",
            f"{name} claims Social Security at",
            claim,
            "default (full retirement age)" if not cfg.value(f"social_security_claim_age:{name}") else "the setting",
            f"social_security_claim_age:{name}",
        )
        if not person.earnings and not person.fra_monthly:
            notes.append(
                f"retirement: no Social Security statement for {name}; their benefit counts as none until "
                f"one is added (or social_security_monthly:{name} is set)"
            )
    return people


@dataclass
class _Held:
    """Today's balances."""

    bal: dict[str, dict[str, float]]  # {pre_plan, pre_ira or roth: {person: amount}}
    taxable: float
    basis: float  # the taxable accounts' cost basis
    hsa: float


def _balances(values: DataFrame, lots: DataFrame | None, adults: list[str], today: str) -> _Held:
    """Today's balances: pre-tax (workplace plans and IRAs) and Roth by person, and the household's taxable
    accounts (with their basis) and HSA."""
    v = values[values["date"].astype(str) == today] if len(values) else values
    bal = {k: {a: 0.0 for a in adults} for k in ("pre_plan", "pre_ira", "roth")}
    taxable = hsa = 0.0
    taxable_accounts: set[str] = set()
    for r in v.to_dict("records"):
        kind = BUCKET_MAP.get(str(r["bucket"]))
        amount = float(pd.to_numeric(r["value"], errors="coerce") or 0.0)
        if not kind:
            continue
        shares = _owners(r["owner"], adults)
        if not shares:
            continue
        if kind == "taxable":
            taxable += amount
            taxable_accounts.add(r["account_id"])
        elif kind == "hsa":
            hsa += amount
        else:
            for a, s in shares.items():
                bal[kind][a] += amount * s
    lot_rows = lots[lots["account_id"].isin(taxable_accounts)] if lots is not None and len(lots) else pd.DataFrame()
    lot_value, lot_basis = (
        (float(_num(lot_rows["value"]).sum()), float(_num(lot_rows["basis"]).sum())) if len(lot_rows) else (0.0, 0.0)
    )
    basis = lot_basis + max(taxable - lot_value, 0.0)
    return _Held(bal=bal, taxable=taxable, basis=basis, hsa=hsa)


@dataclass
class _Saved:
    """What the last 12 months saved, a year."""

    since: str  # the 12 months start after this date
    contributions: dict[str, dict[str, float]]  # {person: {pre_plan or roth: amount}}
    roth_basis: dict[str, float]  # each person's Roth money that comes out free before 59 1/2
    pending: dict[str, dict[int, float]]  # {person: {year: Roth money that comes free that year}}
    hsa_in: float
    into_ira_529: float


def _saving(activity: DataFrame | None, accounts: DataFrame, adults: list[str], today: str) -> _Saved:
    """What the last 12 months' investment activity says the household saves a year (pre-tax and Roth by person,
    the HSA, what went to IRAs and 529s), and each person's Roth money that comes out free before 59 1/2."""
    accts = accounts.set_index("account_id") if len(accounts) else pd.DataFrame()
    since = (pd.Timestamp(today) - pd.DateOffset(years=1)).date().isoformat()
    contributions = {a: {"pre_plan": 0.0, "roth": 0.0} for a in adults}
    roth_basis = {a: 0.0 for a in adults}
    pending: dict[str, dict[int, float]] = {a: {} for a in adults}
    hsa_in = into_ira_529 = 0.0
    if activity is not None and len(activity):
        act = activity.assign(amount=_num(activity["amount"]), date=activity["date"].astype(str))
        for r in act.to_dict("records"):
            if r["account_id"] not in accts.index:
                continue
            acct = accts.loc[r["account_id"]]
            kind = BUCKET_MAP.get(
                valuation.bucket(
                    valuation.wrapper({**acct.to_dict(), "account_id": r["account_id"]}),
                    acct["tax_treatment"],
                    r.get("source", ""),
                )
            )
            shares = _owners(acct["owner"], adults)
            recent = r["date"] > since
            if str(acct["type"]) in ("ira", "education") and recent and r["kind"] in ("contribution", "withdrawal"):
                into_ira_529 += r["amount"]
            if kind == "roth" and r["kind"] in ("contribution", "conversion_in"):
                for a, s in shares.items():
                    roth_basis[a] += r["amount"] * s
            if not recent or not shares:
                continue
            if r["kind"] in ("contribution", "conversion_in", "conversion_out") and kind in (
                "pre_plan",
                "pre_ira",
                "roth",
            ):
                for a, s in shares.items():
                    key = "roth" if kind == "roth" else ("pre_plan" if kind == "pre_plan" else "pre_ira")
                    if key == "pre_ira":
                        continue  # money through an IRA on its way to a Roth: the Roth row counts it
                    contributions[a][key] += r["amount"] * s
            if r["kind"] == "contribution" and kind == "hsa":
                hsa_in += r["amount"]
    return _Saved(
        since=since,
        contributions=contributions,
        roth_basis=roth_basis,
        pending=pending,
        hsa_in=hsa_in,
        into_ira_529=into_ira_529,
    )


@dataclass
class _Spent:
    """Spending now and as the settings change it, and what came in."""

    base: dict[str, float]  # spending now, a year, by Line Item: the budget's target, or what was spent
    spent: dict[str, float]  # the last 12 full months, a year, by Line Item
    budgeted: list[str]  # the Line Items counted at the budget's targets
    groups: dict[str, str]  # {line_item: group}
    months: list[str]  # the months base covers
    lumpy: dict[str, float]  # {line_item: the share of it in its two biggest months}, for the lumpy ones
    leave_out: list[str]  # Line Items and groups not counted as spending
    came_in: float  # income into the bank, a year
    left_out: float  # spending on what is left out, a year
    vested: float  # shares that vested, a year
    changes: dict[str, Steps]  # the retirement_spending settings
    loans: dict[str, tuple[int, float]]  # {loan: (payoff year, payments a year)}
    path: dict[int, float]  # {year: spending}
    adjust: list[dict[str, Any]]  # the adjustment rows


def _spending(
    cfg: _Settings,
    actuals: DataFrame | None,
    line_items: DataFrame,
    vests: Optional[DataFrame],
    schedule: Optional[DataFrame],
    today: str,
    since: str,
    years: range,
    notes: list[str],
    targets: Optional[DataFrame] = None,
) -> _Spent:
    """Spending now, as the settings change it year by year, less each loan's payments once it is paid off; and
    what came in and vested, for the taxable savings. Spending now is the budget's: a Line Item the budget has a
    target for counts at its year's targets, since the budget is where the household says what it means to
    spend. A Line Item with spending and no target counts at what the last 12 full months spent, and is said."""
    leave_out = cfg.names("retirement_leave_out", "taxes")
    spent, groups, months, lumpy = baseline(actuals, line_items, today, leave_out)
    # a Line Item that has ended is not going on: what it spent in the last 12 months is no guide to the years
    # ahead (split or renamed, its spending is the new Line Items', which have their own budgets)
    was = owners.ended({owners.RETIRED: cfg.value(owners.RETIRED), owners.OWNED_FROM: cfg.value(owners.OWNED_FROM)})
    over = {name for name, day in was.items() if not day or day <= today[:10]}
    spent = {c: v for c, v in spent.items() if c not in over}
    lumpy = {c: v for c, v in lumpy.items() if c not in over}
    budgeted = budget_year(targets, groups, today[:4], leave_out)
    base = {**spent, **budgeted}
    came_in = left_out = 0.0
    if actuals is not None and len(actuals) and months:
        a = actuals.assign(spend=_num(actuals["spend"]))
        a = a[a["month"].astype(str).isin(months)]
        scale = 12 / len(months)
        came_in = -float(a[a["line_item"].map(lambda c: groups.get(str(c)) == "income")]["spend"].sum()) * scale
        left_out = (
            float(
                a[a["line_item"].map(lambda c: str(c) in leave_out or groups.get(str(c)) in leave_out)]["spend"].sum()
            )
            * scale
        )
    vested = 0.0
    if vests is not None and len(vests):
        vv = vests[vests["vest_date"].astype(str) > since]
        vested = float((_num(vv["net_shares"]) * _num(vv["fmv"])).sum())
    changes: dict[str, Steps] = {}
    live_groups = set(groups.values())
    for key in cfg.keys():
        base_key, _, name = key.partition(":")
        if base_key == "retirement_spending" and name and str(cfg.value(key)).strip():
            steps = spending_steps(cfg.value(key))
            if name in over and name not in live_groups:
                # a setting about a Line Item that has ended is over with it: it is not a line to add, and it
                # is said only where it would have counted for something
                if steps and any(value for _, value in steps):
                    notes.append(
                        f"retirement: the setting for {name} is not counted, since {name} has ended; "
                        "set the Line Items that took its place"
                    )
                continue
            if steps is None:
                notes.append(
                    f"retirement: {key} can't be read ({cfg.value(key)!r}); write it like 12000 or "
                    "0 from 2032 or 18000; 9000 from 2040"
                )
            elif steps:
                changes[name] = steps
    loans: dict[str, tuple[int, float]] = {}
    if schedule is not None and len(schedule):
        s = schedule.assign(
            interest=_num(schedule["interest"]),
            principal=_num(schedule["principal"]),
            extra=_num(schedule.get("extra_principal", 0)),
            month=schedule["month"].astype(str),
        )
        for loan_id, g in s.groupby("loan_id"):
            last12 = g[(g["month"] < today[:7])].tail(12)
            if len(last12) and g["month"].max() >= today[:7]:
                loans[str(loan_id)] = (
                    int(g["month"].max()[:4]),
                    float((last12["interest"] + last12["principal"] - last12["extra"]).sum()),
                )
    path, adjust = spending_path(base, groups, years, changes, loans)
    return _Spent(
        base=base,
        spent=spent,
        budgeted=sorted(budgeted),
        groups=groups,
        months=months,
        lumpy=lumpy,
        leave_out=leave_out,
        came_in=came_in,
        left_out=left_out,
        vested=vested,
        changes=changes,
        loans=loans,
        path=path,
        adjust=adjust,
    )


def _cagrs(cfg: _Settings, notes: list[str]) -> tuple[float, ...]:
    """The fixed yearly returns to show, from retirement_cagrs (the default when it can't be read)."""
    cagr_text = cfg.value("retirement_cagrs")
    try:
        return tuple(float(x) for x in cagr_text.split(",")) if cagr_text else DEFAULTS["cagrs"]
    except ValueError:
        notes.append(
            f"retirement: retirement_cagrs isn't numbers separated by commas ({cagr_text!r}); using the default"
        )
        return DEFAULTS["cagrs"]


def build(
    params: pd.DataFrame,
    people_names: Sequence[str],
    statements: pd.DataFrame | None,
    estimates: pd.DataFrame | None,
    earnings: pd.DataFrame | None,
    accounts: pd.DataFrame,
    values: pd.DataFrame,
    activity: pd.DataFrame | None,
    lots: pd.DataFrame | None,
    actuals: pd.DataFrame | None,
    line_items: pd.DataFrame,
    schedule: pd.DataFrame | None,
    vests: pd.DataFrame | None,
    allocation_share: float | None,
    today: str,
    births: dict[str, str] | None = None,
    targets: pd.DataFrame | None = None,
) -> tuple[Household | None, list[str], pd.DataFrame]:
    """(Household, notes, assumption rows) from the ledger and Reports frames; Household None when an adult's
    birth date is missing. targets: the budget's targets (budget_targets), which say what the household means
    to spend on each Line Item it budgets.

    The household is assembled from its parts: the people (_people), today's balances (_balances), what the
    last 12 months saved (_saving), spending now and as the settings change it (_spending) and the returns to
    show (_cagrs); the Assumptions tab then says where each number came from (_note_*)."""
    cfg, assume = _Settings(params), _Assumptions()
    notes: list[str] = []
    if not people_names:
        return None, ["retirement: no adults (the household's people, or the people on pay stubs)"], assume.frame()
    people = _people(cfg, people_names, statements, estimates, earnings, notes, assume, births)
    if people is None:
        return None, notes, assume.frame()
    adults = [p.name for p in people]
    held = _balances(values, lots, adults, today)
    saved = _saving(activity, accounts, adults, today)
    start = int(today[:4]) + 1
    end = max(p.born.year for p in people) + int(cfg.number("retirement_plan_to_age", DEFAULTS["plan_to_age"]))
    sp = _spending(cfg, actuals, line_items, vests, schedule, today, saved.since, range(start, end + 1), notes, targets)
    # what working leaves for taxable accounts: pay and other income into the bank and the shares that vest,
    # less spending as the settings have it from next year, the taxes paid and what goes to IRAs and 529s
    derived = sp.came_in + sp.vested - sp.path.get(start, 0.0) - sp.left_out - saved.into_ira_529
    taxable_savings = (
        cfg.number("retirement_taxable_savings", derived) if cfg.value("retirement_taxable_savings") else derived
    )
    taxable_savings = max(taxable_savings, 0.0)
    contributions = saved.contributions
    for a in adults:
        for kind, key in (("pre_plan", "retirement_pre_tax_contributions"), ("roth", "retirement_roth_contributions")):
            if cfg.value(f"{key}:{a}"):
                contributions[a][kind] = cfg.number(f"{key}:{a}", contributions[a][kind])
    hsa_names = cfg.names("hsa_spending_line_items", "medical")
    hsa_spending = sum(v for c, v in sp.base.items() if c in hsa_names or sp.groups.get(c) in hsa_names)
    cagrs = _cagrs(cfg, notes)
    stock = cfg.number("retirement_stock_share", allocation_share if allocation_share is not None else 0.7)
    h = Household(
        start=start,
        people=people,
        pre_plan=held.bal["pre_plan"],
        pre_ira=held.bal["pre_ira"],
        roth=held.bal["roth"],
        roth_basis=saved.roth_basis,
        taxable=held.taxable,
        basis=held.basis,
        hsa=held.hsa,
        contributions=contributions,
        hsa_contribution=saved.hsa_in,
        taxable_savings=taxable_savings,
        spending=sp.path,
        hsa_spending=hsa_spending,
        health_pre65=cfg.number("retirement_health_pre65", DEFAULTS["health_pre65"]),
        health_supplement=cfg.number("retirement_health_supplement", DEFAULTS["health_supplement"]),
        stock_share=min(max(stock, 0.0), 1.0),
        taxable_yield=cfg.number("retirement_taxable_yield", DEFAULTS["taxable_yield"]),
        inflation=cfg.number("retirement_inflation", DEFAULTS["inflation"]),
        cagrs=cagrs,
        plan_to_age=int(cfg.number("retirement_plan_to_age", DEFAULTS["plan_to_age"])),
        success_target=cfg.number("retirement_success_target", DEFAULTS["success_target"]),
        monte_carlo_runs=int(cfg.number("retirement_monte_carlo_runs", DEFAULTS["monte_carlo_runs"])),
        ss_cut=cfg.number("social_security_cut", 0.0),
        ss_cut_from=int(cfg.number("social_security_cut_from", TRUSTEES_CUT_YEAR)),
        pending=saved.pending,
        budget={
            "base": sp.base,
            "groups": sp.groups,
            "changes": sp.changes,
            "loans": sp.loans,
            "lumpy": sp.lumpy,
            "budgeted": sp.budgeted,
            "months": sp.months,
            "settings": {
                k.partition(":")[2]: str(cfg.value(k)) for k in cfg.keys() if k.startswith("retirement_spending:")
            },
        },
    )
    _note_balances(assume, adults, held, saved)
    _note_saving(assume, cfg, adults, contributions, saved, taxable_savings, derived, sp, start)
    _note_spending(assume, sp)
    _note_model(assume, cfg, h, people, cagrs, hsa_spending)
    return h, notes, assume.frame()


def _note_balances(assume: _Assumptions, adults: list[str], held: _Held, saved: _Saved) -> None:
    for a in adults:
        for kind, label in (("pre_plan", "pre-tax in workplace plans"), ("pre_ira", "pre-tax IRAs"), ("roth", "Roth")):
            assume.note("today", f"{kind}:{a}", f"{a}: {label}", round(held.bal[kind][a], 2), "investment values today")
        assume.note(
            "today",
            f"roth_basis:{a}",
            f"{a}: Roth contributions and conversions (free before 59 1/2)",
            round(saved.roth_basis[a], 2),
            "investment activity (conversions taken as backdoor ones, already taxed)",
        )
    assume.note("today", "taxable", "Taxable accounts", round(held.taxable, 2), "investment values today")
    assume.note("today", "basis", "Their cost basis", round(held.basis, 2), "open lots, and cash at its value")
    assume.note("today", "hsa", "HSA", round(held.hsa, 2), "investment values today")


def _note_saving(
    assume: _Assumptions,
    cfg: _Settings,
    adults: list[str],
    contributions: dict[str, dict[str, float]],
    saved: _Saved,
    taxable_savings: float,
    derived: float,
    sp: _Spent,
    start: int,
) -> None:
    for a in adults:
        for kind, label in (("pre_plan", "pre-tax"), ("roth", "Roth")):
            assume.note(
                "saving",
                f"{kind}:{a}",
                f"{a}: {label} contributions a year",
                round(contributions[a][kind], 2),
                "investment activity, last 12 months",
            )
    assume.note(
        "saving", "hsa", "HSA contributions a year", round(saved.hsa_in, 2), "investment activity, last 12 months"
    )
    for a in adults:
        for kind, key in (("pre_plan", "retirement_pre_tax_contributions"), ("roth", "retirement_roth_contributions")):
            assume.set_setting("saving", f"{kind}:{a}", f"{key}:{a}")
    assume.note(
        "saving",
        "taxable",
        "Taxable savings a year",
        round(taxable_savings, 2),
        "the setting"
        if cfg.value("retirement_taxable_savings")
        else f"last 12 months: income {sp.came_in:,.0f} and shares vested {sp.vested:,.0f}, less spending as set "
        f"for {start} {sp.path.get(start, 0.0):,.0f}, {', '.join(sp.leave_out) or 'nothing left out'} "
        f"{sp.left_out:,.0f}, IRAs and 529s {saved.into_ira_529:,.0f}" + (" (below zero: none)" if derived < 0 else ""),
        "retirement_taxable_savings",
    )


def _note_spending(assume: _Assumptions, sp: _Spent) -> None:
    base, groups, months, lumpy = sp.base, sp.groups, sp.months, sp.lumpy
    over = f"{months[0]} to {months[-1]}" if months else ""
    for c in sorted(base, key=lambda c: (groups.get(c, ""), c)):
        if c in sp.budgeted:
            was = f"; {over} spent {sp.spent[c]:,.0f}" if over and c in sp.spent else ""
            basis = f"the budget's targets for the year{was}"
        else:
            basis = (f"actual, {over}; the budget has no target for it" if over else "") + (
                f"; {lumpy[c]:.0%} of it in two months, so it may not recur" if c in lumpy else ""
            )
        assume.note("spending", c, f"{groups.get(c, '')}: {c}", round(base[c], 2), basis, f"retirement_spending:{c}")
    assume.note("spending", "total", "Spending now, a year", round(sum(base.values()), 2), "the Line Items above")
    for r in sp.adjust:
        assume.note(
            "changes",
            r["key"],
            f"{r['key']} ({r['basis']})",
            r["steps"],
            f"now {r['now']:,.0f} a year",
            f"retirement_spending:{r['key']}",
        )


def _note_model(
    assume: _Assumptions,
    cfg: _Settings,
    h: Household,
    people: list[Person],
    cagrs: tuple[float, ...],
    hsa_spending: float,
) -> None:
    assume.note(
        "health",
        "pre65",
        "Health cover before 65, a year for the household",
        h.health_pre65,
        "setting or default",
        "retirement_health_pre65",
    )
    assume.note(
        "health",
        "supplement",
        "Medigap and Part D, a year a person from 65",
        h.health_supplement,
        "setting or default",
        "retirement_health_supplement",
    )
    assume.note(
        "health",
        "hsa_spending",
        "Spending the HSA pays (medical)",
        round(hsa_spending, 2),
        "Line Items or Groups named in hsa_spending_line_items (default medical)",
        "hsa_spending_line_items",
    )
    assume.note(
        "returns",
        "stock_share",
        "Stocks in the portfolio",
        round(h.stock_share, 4),
        "setting" if cfg.value("retirement_stock_share") else "the allocation targets",
        "retirement_stock_share",
    )
    assume.note(
        "returns",
        "cagrs",
        "Fixed yearly returns (nominal)",
        ", ".join(f"{c:.1%}" for c in cagrs),
        "setting or default",
        "retirement_cagrs",
    )
    assume.note(
        "returns",
        "inflation",
        "Inflation for the fixed returns",
        h.inflation,
        "setting or default",
        "retirement_inflation",
    )
    mean_r, mean_i = central(h)
    assume.note(
        "returns",
        "history",
        "History's real return for this mix, and inflation, a year (geometric)",
        f"{mean_r:.2%}, {mean_i:.2%}",
        f"markets.py, {markets.FIRST} to {markets.LAST}",
    )
    assume.note(
        "returns",
        "yield",
        "Taxable accounts' dividends",
        h.taxable_yield,
        "setting or default",
        "retirement_taxable_yield",
    )
    assume.note(
        "returns", "runs", "Monte Carlo runs", h.monte_carlo_runs, "setting or default", "retirement_monte_carlo_runs"
    )
    assume.note(
        "plan",
        "to_age",
        "The plan runs until the younger is",
        h.plan_to_age,
        "setting or default",
        "retirement_plan_to_age",
    )
    assume.note(
        "plan",
        "target",
        "Success needed to retire",
        h.success_target,
        "setting or default",
        "retirement_success_target",
    )
    assume.note(
        "plan",
        "ss_cut",
        "Social Security cut assumed",
        f"{h.ss_cut:.0%} from {h.ss_cut_from}",
        "setting or none",
        "social_security_cut",
    )
    for p in people:
        assume.note(
            "law", f"rmd:{p.name}", f"{p.name}: RMDs from age", law.rmd_age(p.born.year), "IRC 401(a)(9), SECURE 2.0"
        )
        assume.note(
            "law",
            f"fra:{p.name}",
            f"{p.name}: full retirement age (months)",
            law.fra_months(p.born.year),
            "Social Security Act 216(l)",
        )
    assume.note("law", "tax_year", "Tax law used (held in today's dollars)", LAW_YEAR, "taxdata.py")


def allocation_stock_share(allocation: pd.DataFrame | None) -> float | None:
    """The stocks' share of the targets (the allocation report's stocks node), or None."""
    if allocation is None or allocation.empty:
        return None
    a = allocation.assign(target_share=_num(allocation["target_share"]))
    row = a[a["node"].astype(str) == "stocks"]
    return float(row["target_share"].iloc[0]) if len(row) and row["target_share"].iloc[0] > 0 else None
