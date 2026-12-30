"""The facts kept on records, as the engine's readers ask for them, and the move that put them there.

A fact about a thing lives on that thing's record (records.py; the columns of accounts, Line Items, people and
securities that say something about one). Most of the engine reads what the household has said as one lookup
of names and values, the settings', and read these facts that way before they had records. as_settings gives
them under the same names from the records, so each reader asks one place: ledgerio adds these rows to the
parameters table as it is read, marked with SOURCE, and nothing ever writes them down.

move() is how a ledger that kept such a fact as a setting comes to keep it on the record: every run of
ingest, each one found in the settings is written to its record and cleared from the settings. A fact that
names nothing the ledger knows (an account that is not one, a person not in the household) is left where it
is and said, so nothing is dropped unseen.
"""

import re
from datetime import date

import pandas as pd

from . import compute, jobs, mortgage, people, projection, records, schema, settings, valuekinds, withholding

SOURCE = settings.RECORD_SOURCE  # the source of a parameters row that a record gave: read, never written
# what a Line Item can count as, and the setting each was a list in
COUNTS = {
    "dcfsa": "dcfsa_categories",
    "lpfsa": "lpfsa_categories",
    "medical": "medical_categories",
    "out_of_pocket": "out_of_pocket_categories",
    "care": "tax_care_categories",
    "mortgage_interest": "tax_mortgage_interest_categories",
    "property_tax": "tax_property_tax_categories",
    "interest": "tax_interest_categories",
    "tuition": "tax_tuition_line_items",
}
OFFERED, RETIRED, TYPES, ASKING = "owners", "retired_categories", "types", "owned_types"
CONVERTS = "after_tax_401k_converts_to_roth"
RENAMED, LEGACY, PAYEE = "account_renamed:", "legacy_account:", "transfer_payee:"
WORDS = {"bank": "bank_word:", "store": "store_word:"}
RECIPIENT, PROXY, SPLIT, PAID, PRICE = (
    "alert_recipient:",
    "price_proxy:",
    "loan_split:",
    "property_tax_paid:",
    "grant_price:",
)
TEST = {"name": "home_test_name:", "level": "home_test_level:", "every": "home_test_every:"}
ELECTION = "vest_rate:"
# a job's terms, each once a setting named <this>:<person>
JOB_TERMS = {
    "match_rate": "match_rate",
    "match_up_to": "match_up_to",
    "match_true_up": "match_true_up",
    "payplan_max_deferral": "max_deferral",
    "bonus_target": "bonus_target",
    "next_bonus": "next_bonus",
    "next_bonus_date": "next_bonus_date",
    "next_bonus_deferral": "next_bonus_deferral",
}
MOVED = settings.MOVED  # every setting that became a fact on a record, and where it is kept now


def names(text):
    """A comma separated cell as its names, lower case, each once, in the order written."""
    out = []
    for n in str(text or "").split(","):
        n = n.strip().lower()
        if n and n not in out:
            out.append(n)
    return out


def grant_key(grant_id):
    """A grant as a setting named it: lower case, anything but letters and digits as _."""
    return re.sub(r"[^a-z0-9]+", "_", str(grant_id).lower()).strip("_")


def split_text(parts):
    """A loan's parts (the loan_parts rows that stand for it) as the text mortgage.steps_of reads: the first
    step, then each later one after "; from YYYY-MM:"."""
    steps = {}
    for r in parts:
        if r["kind"] == "removed" or not r["line_item"]:
            steps.setdefault(r["from_month"], [])
            continue
        value = r["kind"] if r["kind"] in ("interest", "principal") else f"{float(r['amount']):g}"
        steps.setdefault(r["from_month"], []).append(f"{r['line_item']}={value}")
    said = []
    for month in sorted(steps):
        if steps[month]:
            said.append((f"from {month}: " if month else "") + ", ".join(steps[month]))
    return "; ".join(said)


def loan_parts(rows):
    """{loan_id: [the rows that stand]}: of each loan's step (a from_month), the rows written last."""
    if rows is None or rows.empty:
        return {}
    clean = rows.astype(str).apply(lambda c: c.str.strip())
    out = {}
    for (loan, _month), g in clean.groupby(["loan_id", "from_month"], sort=True):
        latest = g[g["recorded_at"] == g["recorded_at"].max()]
        out.setdefault(loan, []).extend(latest.to_dict("records"))
    return out


def _standing(read, name):
    """A ledger table as it stands, or an empty one when the ledger has no such tab yet."""
    columns = list(schema.table(schema.LEDGER, name).columns)
    try:
        rows = read(name)
    except Exception:  # a ledger opened before its tabs were made: nothing is kept there yet
        return pd.DataFrame(columns=columns)
    if rows is None or not set(columns) <= set(rows.columns):  # read before the table had these columns
        rows = pd.DataFrame(columns=columns) if rows is None else rows.reindex(columns=columns, fill_value="")
    return rows


def as_settings(read):
    """{setting name: value} for every fact kept on a record that the engine reads by a setting's name.
    read(table) gives a ledger table as written."""
    out: dict[str, str] = {}
    accounts = schema.standing("accounts", _standing(read, "accounts"))
    for a in accounts.astype(str).to_dict("records") if len(accounts) else ():
        account = a["account_id"].strip()
        if a.get("shown_as", "").strip():
            out[RENAMED + account] = a["shown_as"].strip()
        if a.get("transfer_payee", "").strip():
            out[PAYEE + account] = a["transfer_payee"].strip()
        for old in names(a.get("legacy_ids", "")):
            out[LEGACY + old] = account
    # each Line Item's last row, in the place its first one had: the order they are offered in is the table's
    line_items = schema.standing("line_items", _standing(read, "line_items"), {"line_items": ["line_item"]})
    counted: dict[str, list[str]] = {}
    offered, retired = [], []
    for c in line_items.astype(str).to_dict("records") if line_items is not None and len(line_items) else ():
        name = c["line_item"].strip().lower()
        for tag in names(c.get("counts_as", "")):
            if tag in COUNTS:
                counted.setdefault(COUNTS[tag], []).append(name)
        if c.get("offered", "").strip().lower() == "yes":
            offered.append(name)
        if c.get("retired", "").strip():
            retired.append(f"{name}@{c['retired'].strip()[:10]}")
    out.update({key: ", ".join(found) for key, found in counted.items()})
    if offered:
        out[OFFERED] = ", ".join(offered)
    if retired:
        out[RETIRED] = ", ".join(retired)
    kinds = records.in_force(_standing(read, "types"), records.RECORDS["type"])
    asking = [t for t, a in zip(kinds["type"], kinds["asks"]) if a.lower() == "yes"]
    plain = [t for t, a in zip(kinds["type"], kinds["asks"]) if a.lower() != "yes"]
    if asking:
        out[ASKING] = ", ".join(asking)
    if plain:
        out[TYPES] = ", ".join(plain)
    words = records.in_force(_standing(read, "line_item_words"), records.RECORDS["line_item_word"])
    for w in words.to_dict("records"):
        if w["line_item"] and w["source"] in WORDS:
            out[WORDS[w["source"]] + w["word"]] = w["line_item"]
    folks = _standing(read, "people")
    if len(folks):
        latest = folks.sort_values("recorded_at", kind="stable").groupby("person_id", as_index=False).last()
        for p in latest.astype(str).to_dict("records"):
            if p["removed"].strip().upper() != "TRUE" and p.get("email", "").strip():
                out[RECIPIENT + p["person_id"].strip().lower()] = p["email"].strip()
    funds = compute.latest(_standing(read, "securities"), ["symbol"])
    for s in funds.astype(str).to_dict("records") if funds is not None and len(funds) else ():
        if s.get("proxy", "").strip():
            out[PROXY + settings.symbol_key(s["symbol"])] = s["proxy"].strip()
    tests = records.in_force(_standing(read, "home_test_kinds"), records.RECORDS["home_test_kind"])
    for t in tests.to_dict("records"):
        for field, prefix in TEST.items():
            if t[field]:
                out[prefix + t["test"]] = t[field]
    for loan, parts in loan_parts(_standing(read, "loan_parts")).items():
        if text := split_text(parts):
            out[SPLIT + loan] = text
    paid = records.in_force(_standing(read, "property_tax_payments"), records.RECORDS["tax_paid"])
    for p in paid.to_dict("records"):
        if p["paid"]:
            out[PAID + p["tax_year"]] = p["paid"][:10]
    grants = records.in_force(_standing(read, "grants"), records.RECORDS["grant_about"])
    for g in grants.to_dict("records"):
        if g["grant_price"]:
            out[PRICE + grant_key(g["grant_id"])] = g["grant_price"]
    return out


def with_records(parameters, read):
    """The parameters table with the facts kept on records added as household rows (source SOURCE), last, so
    each stands over anything a setting of its name still says."""
    found = as_settings(read)
    if not found:
        return parameters
    rows = pd.DataFrame(
        [{"year": "", "jurisdiction": "household", "key": k, "value": v, "source": SOURCE} for k, v in found.items()],
        columns=list(schema.table(schema.LEDGER, "parameters").columns),
    )
    if parameters is None or parameters.empty:
        return rows
    return pd.concat([parameters.astype(object), rows], ignore_index=True)


def kept(parameters):
    """The parameters table as the ledger holds it: the rows a record gave left out."""
    if parameters is None or parameters.empty or "source" not in parameters.columns:
        return parameters
    return parameters[parameters["source"].astype(str) != SOURCE].reset_index(drop=True)


# --- the move ---------------------------------------------------------------------------------------------------


def _blank(table):
    return {c: "" for c in schema.table(schema.LEDGER, table).columns}


def move(read, at, today=None):
    """({table: [rows]}, [what was moved, in words], [what could not be, in words]) for every fact the ledger
    still keeps as a setting: the rows that put it on its record, and with them the parameters rows that clear
    the setting. read(table) gives a ledger table as written; at is the instant the rows are recorded at."""
    today = today or date.today().isoformat()
    params = _standing(read, "parameters")
    household = settings.household(params) if len(params) else {}
    found = {k: v for k, v in household.items() if v and k.split(":")[0] in MOVED}
    if not found:
        return {}, [], []
    rows: dict[str, list[dict[str, str]]] = {}
    done: list[str] = []
    said: list[str] = []
    left: list[str] = []

    def add(table, row):
        rows.setdefault(table, []).append({**_blank(table), **row})

    def record(kind, key, fields, from_keys):
        """Put the fields on the record, each from the setting from_keys names. A value that is not of its
        field's kind, or a key a record can't have, stays a setting and is said; True when anything moved."""
        rec = records.RECORDS[kind]
        if why := records.problems(rec, dict(key)):
            left.extend(f"{from_keys[f]} = {v}: {why[0]}" for f, v in fields.items())
            return False
        good = {}
        for f, v in fields.items():
            if why := valuekinds.problem(rec.fields[f], v):
                left.append(f"{from_keys[f]} = {v}: {why}")
            else:
                good[f] = v
                done.append(from_keys[f])
        if not good:
            return False
        now = records.current(rec, key, _with(rec.table)) or {f: "" for f in rec.fields}
        add(rec.table, {**key, **now, **good, "removed": "", "recorded_at": at})
        return True

    def usable(kind, key, value):
        """Whether a value is of a kind; said and left as a setting when it is not."""
        if why := valuekinds.problem(kind, value):
            left.append(f"{key} = {value}: {why}")
        return not why

    def _with(table):
        """The table as written with the rows this move has added so far."""
        base = _standing(read, table)
        extra = pd.DataFrame(rows.get(table, []), columns=list(base.columns))
        return pd.concat([base.astype(object), extra], ignore_index=True) if len(extra) else base

    # accounts: the name shown, the payee a transfer is named by, the ids the old workbook read it under
    accounts = schema.standing("accounts", _standing(read, "accounts")).astype(str)
    by_id = {a["account_id"].strip(): a for a in accounts.to_dict("records")} if len(accounts) else {}
    changed: dict[str, dict[str, str]] = {}
    for key, value in found.items():
        base, _, about = key.partition(":")
        account = value if base == "legacy_account" else about
        if base not in ("account_renamed", "legacy_account", "transfer_payee"):
            continue
        if account not in by_id:
            left.append(f"{key} = {value}: {account} is not an account")
            continue
        if base == "account_renamed" and value in by_id and value != account:
            left.append(f"{key} = {value}: {value} is another account")
            continue
        kind = "pattern" if base == "transfer_payee" else "id"
        if not usable(kind, key, about if base == "legacy_account" else value):
            continue
        row = changed.setdefault(account, dict(by_id[account]))
        if base == "account_renamed":
            row["shown_as"] = value
        elif base == "transfer_payee":
            row["transfer_payee"] = value
        else:
            row["legacy_ids"] = ", ".join(dict.fromkeys(names(row.get("legacy_ids", "")) + [about]))
        done.append(key)
    for row in changed.values():
        add("accounts", row)
    if changed:
        said.append(f"accounts: {len(changed)} with their names and payees kept on the account")

    # Line Items: what each counts as, whether it is offered first, the day it ended
    line_items = compute.latest(_standing(read, "line_items"), ["line_item"])
    cats = (
        {c["line_item"].strip().lower(): c for c in line_items.astype(str).to_dict("records")}
        if line_items is not None and len(line_items)
        else {}
    )
    touched: dict[str, dict[str, str]] = {}
    lists = {setting: tag for tag, setting in COUNTS.items()}
    cutover = household.get("owned_from", "")[:10]
    for key in list(lists) + [OFFERED, RETIRED]:
        if key not in found:
            continue
        missing = []
        for entry in (e.strip() for e in found[key].split(",") if e.strip()):
            name, _, day = entry.partition("@")
            name = name.strip().lower()
            if name not in cats:
                missing.append(name)
                continue
            ended = day.strip()[:10] or cutover or today
            if key == RETIRED and valuekinds.problem("day", ended):
                left.append(f"{key} named {name} ended on {day.strip()}, which is not a day: not carried over")
                continue
            row = touched.setdefault(name, dict(cats[name]))
            if key in lists:
                row["counts_as"] = ", ".join(names(row.get("counts_as", "")) + [lists[key]])
                row["counts_as"] = ", ".join(names(row["counts_as"]))
            elif key == OFFERED:
                row["offered"] = "yes"
            else:
                row["retired"] = ended
        if missing:
            left.append(f"{key} named {', '.join(missing)}, which is no Line Item: not carried over")
        done.append(key)
    for row in touched.values():
        add("line_items", row)
    if touched:
        said.append(f"Line Items: {len(touched)} with what they count as kept on the Line Item")

    # types, and the words of banks and stores
    kinds: dict[str, str] = {}
    for key, asks in ((TYPES, "no"), (ASKING, "yes")):
        for name in names(found.get(key, "")):
            if re.fullmatch(r"[a-z][a-z0-9_]*", name):
                kinds[name] = asks
            else:
                left.append(f"{key} named {name}, which is not a name a type can have: not carried over")
        if key in found:
            done.append(key)
    for name, asks in kinds.items():
        record("type", {"type": name}, {"asks": asks}, {"asks": ASKING if asks == "yes" else TYPES})
    if kinds:
        said.append(f"types: {len(kinds)} kept as records")
    worded = 0
    for key, value in found.items():
        base, _, word = key.partition(":")
        if base in ("bank_word", "store_word") and word:
            worded += record(
                "line_item_word",
                {"source": base[: -len("_word")], "word": word},
                {"line_item": value},
                {"line_item": key},
            )
    if worded:
        said.append(f"line_item_words: {worded} words kept with their Line Items")

    # people's addresses
    folks = people.in_force(_standing(read, "people"))
    raw = _standing(read, "people")
    for key, value in found.items():
        base, _, who = key.partition(":")
        if base != "alert_recipient":
            continue
        hit = folks[folks["person_id"].str.lower() == who.lower()] if len(folks) else folks
        if hit.empty:
            left.append(f"{key}: {who} is not in the household's people; add them, then their address")
            continue
        if not usable("email", key, value):
            continue
        last = raw[raw["person_id"].astype(str).str.strip() == hit.iloc[0]["person_id"]].iloc[-1].astype(str).to_dict()
        add("people", {**last, "email": value, "removed": "", "recorded_at": at})
        done.append(key)
        said.append(f"people: {who}'s address kept on the person")

    # a plan fund's stand-in
    funds = compute.latest(_standing(read, "securities"), ["symbol"])
    known = {settings.symbol_key(s["symbol"]): s for s in funds.astype(str).to_dict("records")} if len(funds) else {}
    held = _standing(read, "holdings")
    seen = {settings.symbol_key(s): str(s) for s in held["symbol"].astype(str).unique()} if len(held) else {}
    for key, value in found.items():
        base, _, fund = key.partition(":")
        if base != "price_proxy":
            continue
        if not usable("ticker", key, value):
            continue
        if fund in known:
            add("securities", {**known[fund], "proxy": value})
        elif fund in seen:
            add("securities", {"symbol": seen[fund], "proxy": value})
        else:
            left.append(f"{key}: no fund the ledger holds is named that")
            continue
        done.append(key)
        said.append(f"securities: {fund}'s stand-in kept on the fund")

    # home tests, a loan's parts, a tax bill's payment, a grant's price
    tests: dict[str, dict[str, tuple[str, str]]] = {}
    for key, value in found.items():
        base, _, test = key.partition(":")
        if base.startswith("home_test_") and test:
            tests.setdefault(test, {})[base[len("home_test_") :]] = (value, key)
    kept = sum(
        record("home_test_kind", {"test": test}, {f: v for f, (v, _) in of.items()}, {f: k for f, (_, k) in of.items()})
        for test, of in tests.items()
    )
    if kept:
        said.append(f"home_test_kinds: {kept} kept as records")
    for key, value in found.items():
        base, _, loan = key.partition(":")
        if base != "loan_split":
            continue
        steps = mortgage.steps_of(value)
        if not steps:
            left.append(f"{key}: its value does not read as a loan's parts")
            continue
        for n, (month, parts) in enumerate(steps):
            for line_item, part in parts:
                fixed = isinstance(part, str)
                if fixed and n:  # a later step changes the escrow parts alone
                    continue
                add(
                    "loan_parts",
                    {
                        "loan_id": loan,
                        "from_month": "" if n == 0 else month,
                        "line_item": line_item,
                        "kind": part if fixed else "escrow",
                        "amount": "" if fixed else f"{part:g}",
                        "recorded_at": at,
                    },
                )
        done.append(key)
        said.append(
            f"loan_parts: {loan}'s payment kept as its parts, {len(steps)} step{'' if len(steps) == 1 else 's'}"
        )
    bills = _standing(read, "property_taxes")
    homes = _standing(read, "properties")
    for key, value in found.items():
        base, _, year = key.partition(":")
        if base != "property_tax_paid":
            continue
        of_year = bills[bills["tax_year"].astype(str).str.strip() == year] if len(bills) else bills
        home = (
            str(of_year.iloc[-1]["property_id"]).strip()
            if len(of_year)
            else str(homes.iloc[0]["property_id"]).strip()
            if len(homes) == 1
            else ""
        )
        if not home:
            left.append(f"{key}: no home's tax bill is for {year}")
            continue
        if record("tax_paid", {"property_id": home, "tax_year": year}, {"paid": value[:10]}, {"paid": key}):
            said.append(f"property_tax_payments: the {year} bill's payment kept with the bill")
    schedule = _standing(read, "vest_schedule")
    grant_ids = (
        {grant_key(g): str(g).strip() for g in schedule["grant_id"].astype(str).unique()} if len(schedule) else {}
    )
    for key, value in found.items():
        base, _, grant = key.partition(":")
        if base != "grant_price":
            continue
        if grant not in grant_ids:
            left.append(f"{key}: no grant of that id")
            continue
        if record("grant_about", {"grant_id": grant_ids[grant]}, {"grant_price": value}, {"grant_price": key}):
            said.append(f"grants: {grant_ids[grant]}'s price kept on the grant")

    # a job's terms and its elections
    stubs = _standing(read, "paystubs")
    terms: dict[tuple[str, str], dict[str, tuple[str, str]]] = {}
    for key, value in found.items():
        base, _, who = key.partition(":")
        if base not in JOB_TERMS or not who:
            continue
        employer = jobs.latest_employer(stubs, who)
        if not employer:
            left.append(f"{key}: {who} has no pay stub to say which job this is")
            continue
        terms.setdefault((who, employer), {})[JOB_TERMS[base]] = (value, key)
    for (who, employer), of in terms.items():
        job = {"person": who, "employer": employer}
        if record("job_terms", job, {f: v for f, (v, _) in of.items()}, {f: k for f, (_, k) in of.items()}):
            said.append(f"jobs: {who} at {employer}: {', '.join(sorted(of))} kept on the job")
    # whether a plan converts after-tax money to Roth: said once of the household, kept on each person's latest
    # job whose stubs show after-tax contributions (a plan is one employer's)
    if CONVERTS in found:
        after_tax = stubs[
            (stubs["kind"].astype(str) == "post_tax") & stubs["stub_line"].astype(str).map(projection.AFTER_TAX)
        ]
        latest = after_tax.sort_values("pay_date", kind="stable").drop_duplicates("person", keep="last")
        if found[CONVERTS].strip().upper() != "TRUE":
            done.append(CONVERTS)  # it said no, which is what a job with nothing said reads as
        elif latest.empty:
            left.append(f"{CONVERTS}: no pay stub shows after-tax 401(k) contributions to say whose plan this is")
        for r in latest.to_dict("records") if found[CONVERTS].strip().upper() == "TRUE" else ():
            job = {"person": str(r["person"]).strip(), "employer": str(r["employer"]).strip()}
            if record("job_terms", job, {"after_tax_to_roth": "yes"}, {"after_tax_to_roth": CONVERTS}):
                said.append(f"jobs: {job['person']} at {job['employer']}: its plan converts after-tax money to Roth")
    elected = {k: v for k, v in found.items() if k.startswith(ELECTION)}
    if elected:
        vesting = _vesting_job(stubs)
        for key, value in elected.items():
            day = key[len(ELECTION) :][:10]
            if valuekinds.problem("day", day):
                left.append(f"{key}: {day} is not a day")
                continue
            if not vesting:
                left.append(f"{key}: no job's stubs show a vest or a bonus to say whose election this is")
                continue
            try:
                rate = float(value)
            except ValueError:
                left.append(f"{key} = {value}: not a rate")
                continue
            rate = rate / 100 if rate > 1 else rate
            job = {"person": vesting[0], "employer": vesting[1], "effective": day}
            if record("election", job, {"rate": f"{rate:g}"}, {"rate": key}):
                said.append(
                    f"supplemental_elections: the election of {day} kept with {vesting[0]}'s job at {vesting[1]}"
                )

    for key in dict.fromkeys(done):
        add(
            "parameters",
            {"jurisdiction": "household", "key": key, "value": "", "source": f"kept on its record {today}"},
        )
    return rows, said, left


def _vesting_job(stubs):
    """(person, employer) of the job whose stubs most lately show a vest or a bonus, or None."""
    if stubs is None or stubs.empty:
        return None
    backtest = withholding.backtest(stubs)
    supplemental = backtest[backtest["kind"] == "supplemental"] if len(backtest) else backtest
    best = None
    for (person, employer), g in supplemental.groupby(["person", "employer"]) if len(supplemental) else ():
        if not jobs.pays_vests(g):
            continue
        last = str(jobs.big_days(g).index.max())
        if best is None or last > best[0]:
            best = (last, str(person), str(employer))
    return None if best is None else (best[1], best[2])
