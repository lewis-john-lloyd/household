"""What the views' editors need, as Reports tables compute rebuilds every run.

The views read only Reports, so compute publishes the settings in force (the last row per budget line,
payee rule, Line Item, alias and household parameter), the review queue, and for each budget line what it
means now: the rule in words, this month's target and the last twelve months' spending. An edit made
in the views sends back the fields of the row it replaces (a change set's `was`, parsers/changes.py),
so these tables carry each row's fields exactly as the ledger holds them.
"""

import pandas as pd

from . import allocation, budget, compute, decisions, facts, mortgage, owners, records as records_, schema, settings

PER_WORDS = {
    "monthly": "a month",
    "biweekly": "every two weeks",
    "weekly": "a week",
    "semi_monthly": "twice a month",
    "quarterly": "a quarter",
    "semi_annually": "every six months",
    "annually": "a year",
    "": "a month",
}
HISTORY_WORDS = {
    "seasonal": "the same three months a year earlier",
    "lookback": "the last twelve months",
    "trailing": "the last four months",
}


def _columns(name):
    return [c for c in schema.table(schema.REPORTS, name).columns if c != "run_id"]


def _money(text):
    try:
        return f"{float(str(text).replace(',', '').replace('$', '')):,.2f}"
    except ValueError:
        return str(text)


def in_words(row):
    """A budget line's rule as a sentence: "600.00 a month", "what the last twelve months spent ..."."""
    rule, amount, per = str(row["rule"]), str(row.get("amount", "")).strip(), str(row.get("per", "")).strip()
    each = f"{_money(amount)} {PER_WORDS.get(per, per)}" if amount else ""
    if rule == "fixed":
        return each or "fixed, but no amount"
    if rule == "billed":
        return (
            f"a bill of {_money(amount)} {PER_WORDS.get(per, per)}, in the months it comes"
            if amount
            else "billed, but no amount"
        )
    if rule == "billed_average":
        n = int(float(amount)) if amount.replace(".", "", 1).isdigit() and float(amount) >= 1 else budget.BILLS_AVERAGED
        return f"a bill {PER_WORDS.get(per, per)} in the months it comes, the average of its last {n} bills"
    if rule == "sinking_fund":
        return f"set aside {each}, spent from a running balance" if each else "sinking fund, but no amount"
    if rule in HISTORY_WORDS:
        words = f"what {HISTORY_WORDS[rule]} spent, plus {budget.LOOKBACK_SIGMA:g} standard deviations"
        return words + (f"; {each} until there is history" if each else "")
    if rule == "recurring":
        return "its recurring charges" + (f", plus {each}" if each else "")
    if rule == "loan":
        return "its part of the loan payment, from the amortization schedule"
    if rule == "end":
        return f"ended {row['effective']}"
    return rule


def budget_lines(rules, targets, actuals, month):
    """One row per budget line: its row in force (or its end), in words, this month's target, the
    last twelve months' spending in its Line Item, and its scheduled amounts from this month on."""
    columns = _columns("editor_budget_lines")
    if rules is None or rules.empty:
        return pd.DataFrame(columns=columns)
    r = rules.copy()
    r["line"] = r["line"].astype(str).str.strip()
    r["rule"] = r["rule"].astype(str).str.strip()
    r["month"] = r["effective"].astype(str).str[:7]
    spend = budget._spend_lookup(actuals)
    window = [budget.shift_month(month, n) for n in budget.LOOKBACK_WINDOW]
    now = targets[targets["month"] == month].set_index("line")["target"] if len(targets) else pd.Series(dtype=float)
    out = []
    for line, rows in r.sort_values("month", kind="stable").groupby("line", sort=True):
        states = rows[rows["rule"] != "scheduled"]
        ahead = rows[(rows["rule"] == "scheduled") & (rows["month"] >= month)]
        row = (states if len(states) else rows).iloc[-1].to_dict()
        line_item = str(row.get("line_item", "")).strip()
        if row["rule"] == "end" and len(states) > 1:
            line_item = str(states.iloc[-2]["line_item"]).strip()  # what it paid for before it ended
        out.append(
            {c: row.get(c, "") for c in schema.table(schema.LEDGER, "budget_rules").columns}
            | {
                "in_force": "scheduled only" if not len(states) else ("ended" if row["rule"] == "end" else "yes"),
                "in_words": in_words(row) if len(states) else "scheduled amounts only",
                "this_month": round(float(now.get(line, 0.0)), 2),
                "last_12_months": round(sum(float(spend.get((line_item, m), 0.0)) for m in window), 2),
                "scheduled": "; ".join(f"{d} {_money(a)}" for d, a in zip(ahead["effective"], ahead["amount"])),
                "spends_from": line_item,
            }
        )
    return pd.DataFrame(out, columns=columns)


def scheduled(rules):
    """Each scheduled amount in force: the last row per line and date, as the budget reads them (budget.py),
    with its fields exactly as the ledger holds them, since a new amount on that date replaces it and sends
    this row back as its `was`."""
    columns = _columns("editor_scheduled")
    if rules is None or rules.empty:
        return pd.DataFrame(columns=columns)
    r = rules[rules["rule"].astype(str).str.strip() == "scheduled"].copy()
    r["line"] = r["line"].astype(str).str.strip()
    r["day"] = r["effective"].astype(str).str[:10]
    out = r.drop_duplicates(["line", "day"], keep="last").sort_values(["line", "day"], kind="stable")
    return out.reindex(columns=columns, fill_value="").reset_index(drop=True)


def in_force(df, keys, name):
    """The last row per key of a settings table, in the Reports table's columns."""
    columns = _columns(name)
    if df is None or df.empty:
        return pd.DataFrame(columns=columns)
    return compute.latest(df, keys).reindex(columns=columns, fill_value="")


def line_items(cats, params, decided=None, aliases=None):
    """Each Line Item in force, with the loan whose payment splits into it (mortgage.split_settings), so the
    views can show a loan's parts together without reading the setting themselves."""
    out = in_force(cats, ["line_item"], "editor_line_items")
    loan_of = {c: loan for loan, parts in mortgage.split_settings(params).items() for c, _ in parts}
    household = settings.household(params)
    cfg, first = owners.settings(household), owners.names(household.get(owners.OWNERS))
    use = lambda c: (
        "owned" if c in cfg["owned"] else "retired" if c in cfg["retired"] else "owner" if c in first else ""
    )  # noqa: E731
    if not len(out):
        return out
    names = [str(c).strip() for c in out["line_item"]]
    kinds = {k.lower(): v.lower() for k, v in decisions.approved_notes(decided, "line_item_type").items()}
    same = (
        dict(zip(aliases["alias"].astype(str).str.strip(), aliases["line_item"].astype(str).str.strip()))
        if aliases is not None and len(aliases)
        else {}
    )
    return out.assign(
        loan=[loan_of.get(c, "") for c in names],
        use=[use(c) for c in names],
        type=[kinds.get(c, "") for c in names],  # what its lines usually are (linetypes.py)
        same_as=[same.get(c, "") for c in names],  # the Line Item it counts under now, when renamed or merged
    )


def payee_rules(rules):
    """The row in force per pattern (the latest effective, then the later row), stopped rules included
    so they can be started again."""
    columns = _columns("editor_payee_rules")
    if rules is None or rules.empty:
        return pd.DataFrame(columns=columns)
    r = rules.sort_values("effective", kind="stable")
    out = compute.latest(r, ["pattern"]).reindex(columns=columns, fill_value="")
    stopped = (out["line_item"].astype(str).str.strip() == "") & (out["ask"].astype(str).str.upper() != "TRUE")
    out["status"] = stopped.map({True: "stopped", False: "in force"})
    return out.sort_values("pattern").reset_index(drop=True)


def parameters(params):
    """Household settings (jurisdiction household): the last row per key, and every known setting not set yet,
    each with what it is for (settings.SETTINGS)."""
    columns = _columns("editor_parameters")
    params = _settings_only(params)
    if params is None or params.empty:
        rows = pd.DataFrame(columns=["key", "value", "source"])
    else:
        household = params[params["jurisdiction"].astype(str) == "household"]
        rows = compute.latest(household, ["key"]).reindex(columns=["key", "value", "source"], fill_value="")
    return settings.known(rows).reindex(columns=columns, fill_value="")


def _settings_only(params):
    """The parameters that are settings: the facts records gave left out, and with them every row of a setting
    that has since become a fact on a record, which ingest cleared when it carried it there."""
    params = facts.kept(params)
    if params is None or params.empty:
        return params
    latest = params.assign(_n=range(len(params))).drop_duplicates(["jurisdiction", "key"], keep="last")
    base = latest["key"].astype(str).str.split(":").str[0]
    cleared = latest[base.isin(settings.MOVED) & (latest["value"].astype(str).str.strip() == "")]
    gone = set(zip(cleared["jurisdiction"].astype(str), cleared["key"].astype(str)))
    keep = [(j, k) not in gone for j, k in zip(params["jurisdiction"].astype(str), params["key"].astype(str))]
    return params[keep].reset_index(drop=True)


def record_fields(read):
    """Every record that stands, a row a field (editor_records): the records of records.py, and each step of
    a loan's parts as the text the views edit. read(table) gives a ledger table."""
    rows = []
    for record in records_.RECORDS.values():
        for r in records_.in_force(read(record.table), record).to_dict("records"):
            id_ = "|".join(r[k] for k in record.key)
            rows += [
                [record.kind, id_, f, r[f]] for f in (*record.key, *record.fields) if r[f] != "" or f in record.key
            ]
    for loan, parts in sorted(facts.loan_parts(read("loan_parts")).items()):
        steps: dict[str, list[dict[str, str]]] = {}
        for part in parts:
            steps.setdefault(part["from_month"], []).append(part)
        for month, found in sorted(steps.items()):
            text = facts.split_text([{**f, "from_month": ""} for f in found])
            if text:
                id_ = f"{loan}|{month}"
                rows += [
                    ["loan_split", id_, f, v] for f, v in (("loan_id", loan), ("from_month", month), ("parts", text))
                ]
    return pd.DataFrame(rows, columns=_columns("editor_records"))


def parameter_history(params):
    """Every value each household setting has had, in the order the ledger took them (n from 1, the last in force),
    with its source ("web 2026-11-13" for one saved from the views on that day), for the views to show a setting's
    history where it is changed. The ledger keeps every row, so nothing is lost by a change."""
    columns = _columns("editor_parameter_history")
    params = _settings_only(params)
    if params is None or params.empty:
        return pd.DataFrame(columns=columns)
    rows = params[params["jurisdiction"].astype(str) == "household"].copy()
    if rows.empty:
        return pd.DataFrame(columns=columns)
    rows["key"] = rows["key"].astype(str).str.strip()
    rows["n"] = rows.groupby("key").cumcount() + 1
    return rows.reindex(columns=columns, fill_value="").reset_index(drop=True)


def review_queue(review):
    """The review tab as it stands after ingest, for answering in the views."""
    columns = _columns("editor_review")
    if review is None or review.empty:
        return pd.DataFrame(columns=columns)
    return review.reindex(columns=columns, fill_value="")


def record_history(read):
    """Every value a record's field has had, where it has had more than one (editor_record_history), for the
    views to show beside the field as a setting's history is shown beside the setting."""
    rows = []
    for record in records_.RECORDS.values():
        for at, field, n, value, day in records_.history(read(record.table), record):
            rows.append([record.kind, "|".join(map(str, at if isinstance(at, tuple) else (at,))), field, n, value, day])
    return pd.DataFrame(rows, columns=_columns("editor_record_history"))


SECURITY_COLUMNS = ["symbol", "name", "asset_class", "expense_ratio", "quote", "wash_group", "proxy"]


def securities(rows):
    """Each fund's row in force (the last for its symbol), for the views to change its asset class."""
    if rows is None or rows.empty:
        return pd.DataFrame(columns=SECURITY_COLUMNS)
    r = rows.copy()
    r["symbol"] = r["symbol"].astype(str).str.strip()
    r = r[r["symbol"] != ""].drop_duplicates("symbol", keep="last")
    for c in SECURITY_COLUMNS:
        r[c] = r[c].astype(str).str.strip() if c in r else ""
    return r[SECURITY_COLUMNS].sort_values("symbol").reset_index(drop=True)


def records(rows, name):
    """A ledger table's rows as a Reports editor table has them: its columns, every cell text."""
    columns = _columns(name)
    if rows is None or rows.empty:
        return pd.DataFrame(columns=columns)
    out = rows.reindex(columns=columns, fill_value="").astype(object)
    return out.where(out.notna(), "").astype(str).reset_index(drop=True)


def allocation_targets(nodes):
    """The allocation targets in force, a row a node in the tree's order, and on every row the whole tree as
    the one line an edit carries (allocation.as_text), so a change is held against what the page read."""
    text = allocation.as_text(nodes)
    rows = [{"node": n, "parent": p, "weight": f"{w:g}", "weights": text} for n, p, w in nodes]
    return pd.DataFrame(rows, columns=_columns("editor_allocation"))


def publish(books, review, rules, targets, actuals, month):
    """Every editor table, by Reports table name."""
    return {
        "editor_budget_lines": budget_lines(rules, targets, actuals, month),
        "editor_scheduled": scheduled(rules),
        "editor_payee_rules": payee_rules(books["rules"]),
        "editor_line_items": line_items(
            books["line_items"], books["parameters"], books.get("decisions"), books.get("aliases")
        ),
        "editor_aliases": in_force(books["aliases"], ["alias"], "editor_aliases"),
        "editor_parameters": parameters(books["parameters"]),
        "editor_parameter_history": parameter_history(books["parameters"]),
        "editor_review": review_queue(review),
    }
