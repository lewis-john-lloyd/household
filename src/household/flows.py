"""Money flows for the Sankey view: where each month's and each year's money came from and went.

Pay comes from the pay stubs (one pay node per person): pay splits into taxes
(federal, social security, Medicare, state), what was saved from it (a 401(k)
or other retirement plan, an HSA: "saving: ..."), the benefits paid for from it
(every other deduction: "benefit: ...") and net pay, and net pay goes into
"accounts". A deduction is a saving when its name says so (SAVED) or a
pay_line:<line> setting does, and a plan's lines of one tax treatment are one
node per person ("saving: 401(k) pre-tax (alex)"); the "detail" level lists
the stub's own lines under each node. A month counts the stubs paid in it. A year counts each line's year-to-date amount on
the year's last stub that carries it (per person and employer), so a year with
stubs missing still shows the whole year's pay, taxes and deductions up to its
last stub. A stub without year-to-date amounts, or a year the ledger starts
partway through, falls back to adding up the stubs.

Pay deposits (Line Item pay) that the stubs' net pay does not account for (a
missing stub) flow into accounts as "pay without a stub (person)". A deposit
is a person's when it names one of their stubs' employers (the first word of
the employer's name); a pay deposit naming no employer on the stubs is "pay
without a stub".

Shares that vest are pay too, but not cash: the stub counts the vest's value as
income, takes the taxes on it from the shares, and backs the shares kept out of
the check with an "offset" line (post-tax). So stock has its own small flow,
apart from the cash: "stock vested (person)" splits into STOCK_TAX (the taxes
withheld in shares) and SHARES_KEPT (the shares that went to the brokerage),
and the person's cash pay ("salary and bonus (person)") carries only its own
taxes. A vest is taken to come on a stub of its own, the one that carries the
offset line: that stub's income is the vest and its taxes are the vest's. A
year read from year-to-date amounts takes the vest's lines by their names on
those stubs, and the taxes withheld in shares as the vest less the shares kept.
What the plan's sales brought in (equity_sales, by sale date) is a "detail"
row, SOLD to PROCEEDS: the cash a sale sends to the bank arrives as any money
from savings does, on the day and in the Line Item the bank line has.
The household's own Line Items in the taxes Group (tax settled from the
accounts, outside a paycheck) are "detail" rows too, TAXES to the Line Item,
so a page sets them beside the taxes the stubs withheld whatever they are
called (_tax_parts).

Every other Line Item comes from the ledger's transactions (categorize.
actual_rows, so a split charge counts in each of its Line Items), netted over
the period, so money back in one month offsets spending in another:
  income Group (other than pay)  money in: Line Item -> accounts ("other income")
  savings Group                  money out: accounts -> Line Item (a 529, the
                                 brokerage); money in: "from savings: Line Item"
                                 -> accounts (shares sold, a withdrawal)
  everything else                money out: accounts -> Line Item; money in, when
                                 more came back than went out: "Line Item (money
                                 back)" -> accounts
Transfers between the household's own accounts are not flows. Selling shares
is drawing on savings, not income: the shares were income when they vested, at
their value then, which is their basis. Only what a sale made or lost against
that basis is new: each period's net realized gain on share sales (equity_sales,
by sale date) flows from "capital gains" into savings, and a net loss flows
from savings to "capital losses". Neither touches the accounts, so a sale whose
cash reaches the bank in a later month still balances, and the proceeds that
do arrive come "from savings" as before.

Each period is balanced: when more went out of accounts than came in, the
difference came from cash already in the accounts ("from cash balances"); when
less, it stayed there ("to cash balances").

Rows come at two levels: "line_item" (every tax line, deduction and Line Item)
and "group" (taxes, deductions and the Line Item Groups from the Line Items
table), for the same periods: every month with ledger transactions, every
calendar year made of those months, and each year's monthly average (the
year's flows divided by the months it has data for, so a partial year
compares with a full one). The old books (era legacy) are left out:
they have no pay stubs to balance against.
"""

import re

import pandas as pd

FROM_BALANCES = "from cash balances"
UNSPENT = "to cash balances"
SAVINGS, FROM_SAVINGS, MONEY_BACK = "savings", "from savings", "money back"
STOCK_PAY, STOCK_TAX, SHARES_KEPT = "stock vested", "stock: withheld for taxes", "stock: shares kept"
SOLD, PROCEEDS = "stock: sold", "proceeds"  # a detail row: what the plan's sales brought in
ACCOUNTS = "accounts"
NET_PAY = "net pay"
TAXES, BENEFITS, RETIREMENT, OTHER_INCOME = "taxes", "benefits", "retirement and HSA", "other income"
BENEFIT, SAVING = "benefit", "saving"  # what a deduction's node begins with
PAY_LINE = "pay_line:"  # pay_line:<a deduction's name, lower case, other characters as _> = benefit or saving
# a deduction whose name says it is money put away: a retirement plan, an HSA, a stock purchase plan
SAVED = re.compile(r"401|403|457|\bhsa\b|\broth\b|retire|pension|\btsp\b|\bira\b|\bespp\b", re.I)
PLANS = (("401", "401(k)"), ("403", "403(b)"), ("457", "457"), ("hsa", "HSA"))
DETAIL = "detail"
TYPE = "type"  # the Line Item level with each line under what was bought, not who it was for
UNTYPED = "untyped"  # the type level's node for every line nothing gives a type
NO_STUB = "pay without a stub"
GAINS, GAINS_KEPT = "capital gains", "capital gains (to savings)"
LOSSES_FROM, LOSSES = f"{FROM_SAVINGS}: capital losses", "capital losses"
COLUMNS = ["period", "level", "source", "target", "amount"]


def slug(name):
    return re.sub(r"[^a-z0-9]+", "_", str(name).lower()).strip("_")


def line_kinds(household):
    """{a deduction's slug: benefit or saving} from the household's pay_line:<line> settings."""
    out = {}
    for key, value in (household or {}).items():
        if str(key).startswith(PAY_LINE) and str(value).strip().lower() in (BENEFIT, SAVING):
            out[slug(str(key)[len(PAY_LINE) :])] = str(value).strip().lower()
    return out


def deduction_node(stub_line, kind, person, kinds=None):
    """(node, group) for a deduction on a pay stub: a saving, named for its plan and how it is taxed so a
    plan's lines are one node, or a benefit under the stub's own name."""
    name = " ".join(str(stub_line).split())
    said = (kinds or {}).get(slug(name))
    if not (said == SAVING if said else SAVED.search(name)):
        return f"{BENEFIT}: {name}", BENEFITS
    plan = next((label for word, label in PLANS if word in name.lower()), "")
    if plan == "HSA":
        return f"{SAVING}: HSA ({person})", RETIREMENT
    if not plan:
        return f"{SAVING}: {name} ({person})", RETIREMENT
    taxed = "Roth" if "roth" in name.lower() else "pre-tax" if kind == "pre_tax" else "after-tax"
    return f"{SAVING}: {plan} {taxed} ({person})", RETIREMENT


def tax_node(stub_line):
    name = str(stub_line).lower()
    if "social" in name or name.strip() in ("ss", "oasdi") or "oasdi" in name:
        return "social security"
    if "medicare" in name or name.strip() in ("med", "medi"):
        return "medicare"
    if "federal" in name or name.strip() in ("fitw", "fit", "fed"):
        return "federal tax"
    return "state tax"


AVERAGE = "monthly average"


def _periods(month):
    """The periods a month's flows count in: the month, its year, and its year's monthly average."""
    return [month, month[:4], f"{month[:4]} {AVERAGE}"]


def is_offset(kind, stub_line):
    return kind == "post_tax" and "offset" in str(stub_line).lower()


def pay_node(person, stock):
    """A person's cash pay: called salary and bonus for someone who is also paid in stock."""
    return f"salary and bonus ({person})" if stock else f"gross pay ({person})"


def _pay_flows(period, person, node, income, taxes, deductions, rows, kinds=None):
    """Flows for pay from one node in one period: income is what it paid, taxes {tax node: amount} and
    deductions [(kind, line item, amount)] what was taken from it. Returns what was left, the net pay."""
    out = 0.0
    for tax, amount in taxes.items():
        if amount > 0:
            rows.append((period, node, tax, amount, node, TAXES, None, None))
            out += amount
    for kind, stub_line, amount in deductions:
        if amount > 0:
            target, group = deduction_node(stub_line, kind, person, kinds)
            taxed = "pre-tax" if kind == "pre_tax" else "post-tax"
            rows.append((period, node, target, amount, node, group, target, f"{stub_line} ({person}, {taxed})"))
            out += amount
        elif amount < 0:  # a reimbursement paid with the check adds to it
            income -= amount
    net = round(income - out, 2)
    if net > 0:
        rows.append((period, node, NET_PAY, net, node, NET_PAY, None, None))
        rows.append((period, NET_PAY, ACCOUNTS, net, NET_PAY, ACCOUNTS, None, None))
    return max(net, 0.0)


def _stock_flows(period, person, vested, kept, rows):
    """A vest in one period: its value, less the shares kept, was withheld for taxes in shares."""
    node = f"{STOCK_PAY} ({person})"
    withheld = round(vested - kept, 2)
    for target, amount in ((STOCK_TAX, withheld), (SHARES_KEPT, round(min(kept, vested), 2))):
        if amount > 0:
            rows.append((period, node, target, amount, node, target, None, None))


def _lines(g):
    """(income, {tax node: amount}, [(kind, line item, amount)]) of some stub lines, the offset left out."""
    income = float(g.loc[g["kind"] == "income", "amount"].sum())
    tax = g[g["kind"] == "tax"]
    taxes = tax.groupby(tax["stub_line"].map(tax_node))["amount"].sum().to_dict()
    taken = g[g["kind"].isin(["pre_tax", "post_tax"]) & ~g["offset"]]
    taken = taken.groupby(["kind", "stub_line"], as_index=False)["amount"].sum()
    return income, taxes, list(taken.itertuples(index=False, name=None))


def _stubs(paystubs):
    stubs = paystubs.copy()
    stubs["amount"] = pd.to_numeric(stubs["amount"], errors="coerce").fillna(0.0)
    ytd = stubs["ytd_amount"] if "ytd_amount" in stubs else pd.Series("", index=stubs.index)
    stubs["ytd"] = pd.to_numeric(ytd.astype(str).str.replace(",", "").str.strip(), errors="coerce")
    stubs["pay_date"] = stubs["pay_date"].astype(str).str[:10]
    stubs["month"], stubs["year"] = stubs["pay_date"].str[:7], stubs["pay_date"].str[:4]
    if "employer" not in stubs:
        stubs["employer"] = ""
    stubs = stubs[stubs["kind"].isin(["income", "tax", "pre_tax", "post_tax"])].copy()
    # a stub is its id; a table without ids takes a person's lines of one day from one employer as one stub
    named = stubs["stub_id"].astype(str).str.strip() if "stub_id" in stubs else pd.Series("", index=stubs.index)
    stubs["stub"] = named.where(
        named != "", stubs["person"].astype(str) + stubs["pay_date"] + stubs["employer"].astype(str)
    )
    stubs["offset"] = [is_offset(k, n) for k, n in zip(stubs["kind"], stubs["stub_line"])]
    # a vest's own stub is the one whose offset line holds an amount (other stubs carry it for the year to date)
    stubs["vest"] = stubs["stub"].isin(set(stubs.loc[stubs["offset"] & (stubs["amount"] > 0), "stub"]))
    return stubs


def _paid_in_stock(stubs):
    return set(stubs.loc[stubs["vest"], "person"])


def _stub_flows(paystubs, months, kinds=None):
    """Month flows from the stubs paid in each month: (rows, {(month, person): net pay})."""
    rows, net = [], {}
    if paystubs is None or paystubs.empty:
        return rows, net
    stubs = _stubs(paystubs)
    stock = _paid_in_stock(stubs)
    stubs = stubs[stubs["month"].isin(months)]
    for (month, person), g in stubs.groupby(["month", "person"]):
        cash, vest = g[~g["vest"]], g[g["vest"]]
        paid = _pay_flows(month, person, pay_node(person, person in stock), *_lines(cash), rows, kinds)
        if len(vest):
            income, taxes, taken = _lines(vest)
            kept = float(vest.loc[vest["offset"], "amount"].sum())
            _stock_flows(month, person, round(kept + sum(taxes.values()), 2), kept, rows)
            # anything else on a vest's stub (it holds nothing else as a rule) is pay like any other
            rest = round(income - kept - sum(taxes.values()), 2)
            paid += _pay_flows(month, person, pay_node(person, True), max(rest, 0.0), {}, taken, rows, kinds)
        net[(month, person)] = paid
    return rows, net


def year_lines(stubs):
    """A person's lines for one year at one employer: each line's year-to-date amount on the last stub
    that carries it, or, when any line lacks a year-to-date amount, the sum of the year's stubs."""
    if stubs["ytd"].isna().any():
        return stubs.groupby(["kind", "stub_line"], as_index=False)["amount"].sum()
    s = stubs.assign(size=stubs["ytd"].abs()).sort_values(["pay_date", "size"])
    last = s.groupby(["kind", "stub_line"], as_index=False).last()
    return last[["kind", "stub_line"]].assign(amount=last["ytd"])


def _year_flows(paystubs, months, kinds=None):
    """Year flows: (rows, {(year, person): net pay}). A year whose ledger starts in January takes the year-to-date
    amounts; a year the ledger starts partway through adds up the stubs paid in its months."""
    rows, net = [], {}
    if paystubs is None or paystubs.empty:
        return rows, net
    stubs = _stubs(paystubs)
    stock = _paid_in_stock(stubs)
    whole = {m[:4] for m in months if m.endswith("-01")}
    stubs = stubs[stubs["month"].isin(months) | stubs["year"].isin(whole)]
    for (year, person), g in stubs.groupby(["year", "person"]):
        vest = g[g["vest"]]
        if year in whole:
            lines = pd.concat([year_lines(e) for _, e in g.groupby("employer")], ignore_index=True)
        else:
            lines = g.groupby(["kind", "stub_line"], as_index=False)["amount"].sum()
        lines = lines.assign(offset=[is_offset(k, n) for k, n in zip(lines["kind"], lines["stub_line"])])
        income, taxes, taken = _lines(lines)
        # the vest's lines by the names they have on its own stubs: its value, and the shares kept
        names = set(vest.loc[(vest["kind"] == "income") & (vest["amount"] != 0), "stub_line"])
        vested = float(lines.loc[(lines["kind"] == "income") & lines["stub_line"].isin(names), "amount"].sum())
        kept = min(float(lines.loc[lines["offset"], "amount"].sum()), vested)
        if vested > 0:
            _stock_flows(year, person, vested, kept, rows)
            # the taxes withheld in shares come off each tax as the vests' own stubs split them
            on_vests = _lines(vest)[1]
            share = (vested - kept) / sum(on_vests.values()) if sum(on_vests.values()) > 0 else 0.0
            taxes = {t: round(max(a - on_vests.get(t, 0.0) * share, 0.0), 2) for t, a in taxes.items()}
        cash = round(income - vested, 2)
        net[(year, person)] = _pay_flows(
            year, person, pay_node(person, person in stock), cash, taxes, taken, rows, kinds
        )
    return rows, net


def employer_word(employer):
    """The word that names an employer on its deposits: "Acme Widgets, LLC" -> "ACME"."""
    words = re.sub(r"[^A-Z ]", " ", str(employer).upper()).split()
    return next((w for w in words if len(w) >= 3), "")


def payers(paystubs):
    """{employer word: person} from the stubs, to tell whose pay a deposit is."""
    if paystubs is None or paystubs.empty or "employer" not in paystubs:
        return {}
    pairs = paystubs[["employer", "person"]].drop_duplicates()
    return {w: p for w, p in zip(pairs["employer"].map(employer_word), pairs["person"]) if w}


def _whose(pay, words):
    text = pay["payee_raw"].astype(str).str.upper() if "payee_raw" in pay else pd.Series("", index=pay.index)
    return text.map(lambda t: next((p for w, p in words.items() if re.search(rf"\b{w}\b", t)), ""))


def _no_stub(pay, period, net):
    """Pay deposits beyond the stubs' net pay, per period and person: a missing stub. A deposit from a
    payer with no stubs at all counts in full."""
    rows = []
    for (p, person), amount in pay.groupby([period, "person"])["amount"].sum().items():
        gap = round(amount - net.get((p, person), 0.0), 2) if person else round(amount, 2)
        node = f"{NO_STUB} ({person})" if person else NO_STUB
        if gap > 0:
            rows.append((p, node, ACCOUNTS, gap, node, ACCOUNTS))
    return rows


def _gain_flows(equity_sales, months):
    """Net realized gain or loss on share sales, and what the sales brought in as a detail row: (month rows,
    year rows), for the periods the ledger has."""
    if equity_sales is None or equity_sales.empty or "gain" not in equity_sales:
        return [], []
    proceeds = equity_sales["proceeds"] if "proceeds" in equity_sales else pd.Series(0.0, index=equity_sales.index)
    sales = equity_sales.assign(
        gain=pd.to_numeric(equity_sales["gain"], errors="coerce").fillna(0.0),
        proceeds=pd.to_numeric(proceeds, errors="coerce").fillna(0.0),
        month=equity_sales["sale_date"].astype(str).str[:7],
    )
    years = {m[:4] for m in months}
    out = []
    for kept, key in (
        (sales[sales["month"].isin(months)], sales["month"]),
        (sales[sales["month"].str[:4].isin(years)], sales["month"].str[:4]),
    ):
        rows = []
        for period, net in kept.groupby(key.loc[kept.index])["gain"].sum().items():
            net = round(float(net), 2)
            if net > 0:
                rows.append((period, GAINS, GAINS_KEPT, net, GAINS, SAVINGS))
            elif net < 0:
                rows.append((period, LOSSES_FROM, LOSSES, -net, FROM_SAVINGS, LOSSES))
        for period, sold in kept.groupby(key.loc[kept.index])["proceeds"].sum().items():
            if round(float(sold), 2) > 0:
                rows.append((period, None, None, round(float(sold), 2), None, None, SOLD, PROCEEDS))
        out.append(rows)
    return out[0], out[1]


def _line_item_flows(by_period, groups):
    """Flow rows (period, source, target, amount, Group source, Group target) for each Line Item's net."""
    rows = []
    for period, line_item, amount in by_period[["period", "line_item", "amount"]].itertuples(index=False):
        group = groups.get(line_item) or line_item
        if abs(amount) < 0.005:
            continue
        if group == "income":
            if amount > 0:
                rows.append((period, line_item, ACCOUNTS, amount, OTHER_INCOME, ACCOUNTS))
            else:
                rows.append((period, ACCOUNTS, line_item, -amount, ACCOUNTS, OTHER_INCOME))
        elif amount < 0:
            rows.append((period, ACCOUNTS, line_item, -amount, ACCOUNTS, group))
        elif group == SAVINGS:
            rows.append((period, f"{FROM_SAVINGS}: {line_item}", ACCOUNTS, amount, FROM_SAVINGS, ACCOUNTS))
        else:
            rows.append((period, f"{line_item} ({MONEY_BACK})", ACCOUNTS, amount, MONEY_BACK, ACCOUNTS))
    return rows


def _tax_parts(by_period, groups):
    """Detail rows naming the household's own Line Items in the taxes Group, with what each paid: tax settled
    from the accounts, outside a paycheck. A page shows them with the taxes the pay stubs withheld whatever the
    Line Item is called, since it is the Group that says what they are."""
    return [
        (period, None, None, -amount, None, None, TAXES, line_item)
        for period, line_item, amount in by_period[["period", "line_item", "amount"]].itertuples(index=False)
        if groups.get(line_item) == TAXES and amount <= -0.005
    ]


def build(paystubs, categorized, line_items, equity_sales=None, kinds=None):
    """The flows table: one row per period, level, source and target. kinds is line_kinds' answer: the deductions
    a setting says are a benefit or a saving."""
    from .categorize import actual_rows

    txns = categorized[(categorized["era"] != "legacy")]
    txns = actual_rows(txns).copy()
    txns["amount"] = pd.to_numeric(txns["amount"], errors="coerce").fillna(0.0)
    txns["month"] = txns["date"].astype(str).str[:7]
    months = sorted(set(txns["month"]) - {""})
    groups = (
        dict(zip(line_items["line_item"].astype(str).str.strip(), line_items["group"].astype(str).str.strip()))
        if line_items is not None and not line_items.empty
        else {}
    )

    if not months:
        return pd.DataFrame(columns=COLUMNS)
    months_in_year = pd.Series([m[:4] for m in months]).value_counts().to_dict()
    txns = txns[~txns["line_item"].astype(str).str.strip().isin(["", "transfer"])]
    pay = txns[txns["line_item"].astype(str).str.strip() == "pay"]
    pay = pay.assign(person=_whose(pay, payers(paystubs)), year=pay["month"].str[:4])
    month_rows, month_net = _stub_flows(paystubs, set(months), kinds)
    year_rows, year_net = _year_flows(paystubs, set(months), kinds)
    month_rows += _no_stub(pay, "month", month_net)
    year_rows += _no_stub(pay, "year", year_net)
    month_gains, year_gains = _gain_flows(equity_sales, set(months))
    month_rows += month_gains
    year_rows += year_gains
    signed = txns[txns["line_item"].astype(str).str.strip() != "pay"]
    kind = signed["type"].astype(str).str.strip() if "type" in signed else signed["line_item"]
    # the same spending by what was bought: a line filed under who it was for counts under its type (owners.py)
    by_type = signed.assign(line_item=kind.where(kind != "", signed["line_item"]))
    # once the household keeps types, what nothing gives a type is one node there (UNTYPED): the spending of each
    # Line Item its lines are filed under, as the Line Item level has it, so the two levels spend the same in any
    # period. What such a Line Item brought in stays its own, as money back or income.
    said = signed["type_by"].astype(str).str.strip() if "type_by" in signed else None
    typed = said is not None and (said != "").any()
    loose = set(signed.loc[said == "", "line_item"].astype(str).str.strip()) if typed else set()
    by_type = by_type.groupby(["month", "line_item"], as_index=False)["amount"].sum()
    signed = signed.groupby(["month", "line_item"], as_index=False)["amount"].sum()

    cols = ["month", "source", "target", "amount", "gsource", "gtarget"]
    parts = cols + ["dsource", "dtarget"]  # a pay row's detail: the stub's own line under its node

    def padded(rows):
        return pd.DataFrame([r if len(r) == len(parts) else (*r, None, None) for r in rows], columns=parts)

    pay_detail = {0: padded(month_rows), 1: padded(year_rows)}
    out = []
    for level, src, dst, spent in (
        ("line_item", "source", "target", signed),
        ("group", "gsource", "gtarget", signed),
        (TYPE, "source", "target", by_type),
        (DETAIL, "dsource", "dtarget", signed),
    ):
        for period_kind in (0, 1, 2):
            by_period = spent.assign(period=spent["month"].map(lambda m, k=period_kind: _periods(m)[min(k, 1)]))
            by_period = by_period.groupby(["period", "line_item"], as_index=False)["amount"].sum()
            if level == DETAIL:
                detail = pd.DataFrame(_tax_parts(by_period, groups), columns=parts)
            else:
                detail = pd.DataFrame(_line_item_flows(by_period, groups), columns=cols)
            if level == TYPE and loose:
                detail.loc[(detail["source"] == ACCOUNTS) & detail["target"].isin(loose), "target"] = UNTYPED
            d = pd.concat([detail, pay_detail[min(period_kind, 1)]], ignore_index=True)
            d = d[d[src].notna()]
            d = d.assign(
                period=d["month"].map(
                    lambda m, k=period_kind: _periods(m)[k] if len(m) == 7 else [m, m, f"{m} {AVERAGE}"][k]
                )
            )
            sums = d.groupby(["period", src, dst], as_index=False)["amount"].sum()
            sums.columns = ["period", "source", "target", "amount"]
            if period_kind == 2:  # the year's total spread over the months it has data for
                sums["amount"] = sums["amount"] / sums["period"].str[:4].map(months_in_year)
            for period, p in sums.groupby("period"):
                if level == DETAIL:  # parts of nodes, not flows: nothing to balance
                    out.append(p.assign(level=level))
                    continue
                into = p.loc[p["target"] == ACCOUNTS, "amount"].sum()
                out_of = p.loc[p["source"] == ACCOUNTS, "amount"].sum()
                gap = round(out_of - into, 2)
                extra = (
                    [(period, FROM_BALANCES, ACCOUNTS, gap)]
                    if gap > 0
                    else [(period, ACCOUNTS, UNSPENT, -gap)]
                    if gap < 0
                    else []
                )
                p = pd.concat(
                    [p, pd.DataFrame(extra, columns=["period", "source", "target", "amount"])], ignore_index=True
                )
                out.append(p.assign(level=level))
    if not out:
        return pd.DataFrame(columns=COLUMNS)
    result = pd.concat(out, ignore_index=True)
    result["amount"] = result["amount"].round(2)
    result = result[result["amount"] > 0]
    return result[COLUMNS].sort_values(["period", "level", "source", "target"]).reset_index(drop=True)
