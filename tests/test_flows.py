import pandas as pd

from household import flows

LINE_ITEMS = pd.DataFrame(
    [
        {"line_item": "food", "group": "food", "priority": "high"},
        {"line_item": "hobby", "group": "food", "priority": "medium"},
        {"line_item": "household", "group": "household", "priority": "medium"},
        {"line_item": "kids", "group": "savings", "priority": "medium"},
        {"line_item": "interest", "group": "income", "priority": ""},
        {"line_item": "pay", "group": "income", "priority": ""},
        {"line_item": "transfer", "group": "transfer", "priority": ""},
    ]
)


def stub(date, person, items):
    return [
        {
            "pay_date": date,
            "person": person,
            "employer": "Acme",
            "stub_id": f"{person}{date}",
            "stub_line": name,
            "kind": kind,
            "amount": amount,
        }
        for name, kind, amount in items
    ]


PAY = stub(
    "2026-03-13",
    "alex",
    [
        ("Regular Pay", "income", 4000.0),
        ("Group Term Life", "income", 10.0),
        ("Federal Income Tax", "tax", 500.0),
        ("Social Security Employee Tax", "tax", 200.0),
        ("Employee Medicare", "tax", 50.0),
        ("XX State Income Tax", "tax", 150.0),
        ("401K Pretax", "pre_tax", 400.0),
        ("401K Pretax", "employer", 200.0),
        ("Group Term Life", "post_tax", 10.0),
        ("Internet Reim", "post_tax", -12.5),
        ("Net Pay", "memo", 2702.5),
    ],
)


def txn(i, date, amount, line_item, splits="", era="ledger", payee=""):
    return {
        "txn_id": f"t{i}",
        "date": date,
        "amount": amount,
        "line_item": line_item,
        "splits": splits,
        "era": era,
        "payee_raw": payee,
    }


def frame(rows):
    return pd.DataFrame(rows)


def edges(df, period, level="line_item"):
    sel = df[(df["period"] == period) & (df["level"] == level)]
    return {(s, t): a for s, t, a in zip(sel["source"], sel["target"], sel["amount"])}


def test_pay_splits_into_taxes_deductions_and_net_pay():
    txns = frame([txn(1, "2026-03-14", 2702.5, "pay", payee="ACME PAYROLL"), txn(2, "2026-03-20", -1000.0, "food")])
    e = edges(flows.build(pd.DataFrame(PAY), txns, LINE_ITEMS), "2026-03")
    gross = "gross pay (alex)"
    assert e[(gross, "federal tax")] == 500.0
    assert e[(gross, "social security")] == 200.0
    assert e[(gross, "medicare")] == 50.0
    assert e[(gross, "state tax")] == 150.0
    assert e[(gross, "saving: 401(k) pre-tax (alex)")] == 400.0  # put away, named for its plan and its taxes
    assert e[(gross, "benefit: Group Term Life")] == 10.0  # every other deduction is a benefit paid for
    assert e[(gross, "net pay")] == 2712.5  # the reimbursement rides on the check
    assert e[("net pay", "accounts")] == 2712.5
    assert ("pay", "accounts") not in e  # the deposit is the net pay, counted once
    assert e[("accounts", "food")] == 1000.0
    assert e[("accounts", "to cash balances")] == 1712.5
    out = flows.build(pd.DataFrame(PAY), txns, LINE_ITEMS)
    g = edges(out, "2026-03", "group")
    assert (g[(gross, "taxes")], g[(gross, "retirement and HSA")], g[(gross, "benefits")]) == (900.0, 400.0, 10.0)
    # each deduction's node lists the stub's own lines, which are not flows
    assert edges(out, "2026-03", "detail") == {
        ("saving: 401(k) pre-tax (alex)", "401K Pretax (alex, pre-tax)"): 400.0,
        ("benefit: Group Term Life", "Group Term Life (alex, post-tax)"): 10.0,
    }


def test_a_deduction_is_a_saving_by_its_name_or_by_a_setting():
    node = flows.deduction_node
    assert node("Bonus 401K Pre", "pre_tax", "alex") == ("saving: 401(k) pre-tax (alex)", "retirement and HSA")
    assert node("401K After-Tax", "post_tax", "alex")[0] == "saving: 401(k) after-tax (alex)"
    assert node("Roth 401k", "post_tax", "sam")[0] == "saving: 401(k) Roth (sam)"
    assert node("403b", "pre_tax", "sam")[0] == "saving: 403(b) pre-tax (sam)"
    assert (
        node("HSA Employee", "pre_tax", "alex")[0]
        == node("HSA ER Update", "pre_tax", "alex")[0]
        == "saving: HSA (alex)"
    )
    assert node("Pension Plan", "pre_tax", "sam")[0] == "saving: Pension Plan (sam)"
    # a spending account is spent within the year, and care and cover are paid for: benefits
    for line in ("FSA Dependent", "Ltd Purpose FSA", "Medical", "Vol Life EE", "LongTerm Dis"):
        assert node(line, "pre_tax", "alex") == (f"benefit: {line}", "benefits")
    # a name that says nothing, or says it wrong, is set right by a pay_line setting
    kinds = flows.line_kinds({"pay_line:savings_plan_b": "saving", "pay_line:Thrift 401 Loan": "benefit", "other": "x"})
    assert kinds == {"savings_plan_b": "saving", "thrift_401_loan": "benefit"}
    assert node("Savings Plan B", "post_tax", "sam", kinds)[0] == "saving: Savings Plan B (sam)"
    assert node("Thrift 401 Loan", "post_tax", "sam", kinds) == ("benefit: Thrift 401 Loan", "benefits")
    assert flows.line_kinds({"pay_line:x": "maybe"}) == {}


def test_other_income_savings_splits_and_balancing():
    txns = frame(
        [
            txn(1, "2026-04-02", 12.0, "interest"),
            txn(2, "2026-04-03", -300.0, "kids"),
            txn(3, "2026-04-04", -50.0, "household", splits="household -30.00; food -20.00"),
            txn(4, "2026-04-05", -500.0, "transfer"),
            txn(5, "2026-04-06", 8.0, "food"),  # a refund nets against its category
            txn(6, "2019-04-06", -99.0, "food", era="legacy"),
        ]
    )
    out = flows.build(pd.DataFrame(), txns, LINE_ITEMS)
    e = edges(out, "2026-04")
    assert e[("interest", "accounts")] == 12.0
    assert e[("accounts", "kids")] == 300.0
    assert e[("accounts", "household")] == 30.0
    assert e[("accounts", "food")] == 12.0
    assert ("accounts", "transfer") not in e
    assert e[("from cash balances", "accounts")] == 330.0
    assert set(out["period"]) == {"2026-04", "2026", "2026 monthly average"}

    g = edges(out, "2026-04", "group")
    assert g[("other income", "accounts")] == 12.0
    assert g[("accounts", "savings")] == 300.0
    assert g[("accounts", "household")] == 30.0 and g[("accounts", "food")] == 12.0


def test_years_add_up_their_months():
    txns = frame([txn(1, "2026-01-05", -10.0, "food"), txn(2, "2026-02-05", -15.0, "food")])
    out = flows.build(pd.DataFrame(), txns, LINE_ITEMS)
    assert edges(out, "2026")[("accounts", "food")] == 25.0
    assert edges(out, "2026")[("from cash balances", "accounts")] == 25.0
    assert edges(out, "2026 monthly average")[("accounts", "food")] == 12.5  # two months of data


def test_tax_nodes():
    assert [flows.tax_node(n) for n in ("FITW", "SS", "MED", "OASDI", "WI State Tax", "Federal Income Tax")] == [
        "federal tax",
        "social security",
        "medicare",
        "social security",
        "state tax",
        "federal tax",
    ]


def ytd_stub(date, person, employer, stub_id, items):
    return [
        {
            "pay_date": date,
            "person": person,
            "employer": employer,
            "stub_id": stub_id,
            "stub_line": name,
            "kind": kind,
            "amount": amount,
            "ytd_amount": ytd,
        }
        for name, kind, amount, ytd in items
    ]


def test_year_takes_year_to_date_from_the_last_stub_so_missing_stubs_still_count():
    # only January's and October's stubs are on file; October's year-to-date covers the months between
    stubs = pd.DataFrame(
        ytd_stub(
            "2026-01-09",
            "sam",
            "Acme Inc",
            "1",
            [
                ("Salary", "income", 1000.0, "1000"),
                ("FITW", "tax", 100.0, "100"),
                ("Stipend", "post_tax", -10.0, "-10"),
            ],
        )
        + ytd_stub(
            "2026-10-09",
            "sam",
            "Acme Inc",
            "2",
            [
                ("Salary", "income", 1000.0, "10,000"),
                ("Bonus", "income", 0.0, "500"),
                ("FITW", "tax", 100.0, "1050"),
                ("Stipend", "post_tax", -10.0, "-100"),
            ],
        )
    )
    txns = frame(
        [txn(i, f"2026-{m:02d}-10", 910.0, "pay", payee="ACME INC PAYROLL") for i, m in enumerate(range(1, 11))]
        + [txn(98, "2026-05-15", 40.0, "pay", payee="STATE REFUND"), txn(99, "2026-10-20", -9000.0, "food")]
    )
    out = flows.build(stubs, txns, LINE_ITEMS)
    year = edges(out, "2026")
    assert year[("gross pay (sam)", "federal tax")] == 1050.0
    assert year[("gross pay (sam)", "net pay")] == 9550.0  # 10,500 gross, less 1,050 tax, plus the 100 stipend
    assert ("pay without a stub (sam)", "accounts") not in year  # 9,100 deposited, all within the stubs' net pay
    assert year[("pay without a stub", "accounts")] == 40.0  # no stub names that payer
    assert edges(out, "2026 monthly average")[("gross pay (sam)", "federal tax")] == 105.0

    may = edges(out, "2026-05")
    assert may[("pay without a stub (sam)", "accounts")] == 910.0  # no stub this month: the deposit still counts
    assert ("gross pay (sam)", "net pay") not in may
    assert ("pay without a stub (sam)", "accounts") not in edges(out, "2026-01")


def test_employer_word():
    assert flows.employer_word("Acme Widgets, LLC") == "ACME"
    assert flows.payers(pd.DataFrame([{"employer": "Acme Inc", "person": "sam"}])) == {"ACME": "sam"}


def test_year_to_date_restarts_with_a_new_employer_and_partial_years_add_up_stubs():
    stubs = pd.DataFrame(
        ytd_stub("2025-03-07", "sam", "Old Co", "1", [("Salary", "income", 2000.0, "6000")])
        + ytd_stub("2025-11-07", "sam", "New Co", "2", [("Salary", "income", 3000.0, "3000")])
    )
    txns = frame(
        [txn(1, "2025-01-05", -1.0, "food"), txn(2, "2025-03-07", 2000.0, "pay"), txn(3, "2025-11-07", 3000.0, "pay")]
    )
    assert edges(flows.build(stubs, txns, LINE_ITEMS), "2025")[("gross pay (sam)", "net pay")] == 9000.0

    late = frame([txn(2, "2025-03-07", 2000.0, "pay"), txn(3, "2025-11-07", 3000.0, "pay")])
    # the ledger starts in March: January and February's pay in the year-to-date is not in the ledger
    assert edges(flows.build(stubs, late, LINE_ITEMS), "2025")[("gross pay (sam)", "net pay")] == 5000.0


def test_savings_flow_both_ways_and_money_back_nets_over_the_period():
    cats = pd.concat(
        [
            LINE_ITEMS,
            pd.DataFrame([{"line_item": "misc", "group": "savings"}, {"line_item": "mortgage", "group": "home"}]),
        ]
    )
    txns = frame(
        [
            txn(1, "2026-01-05", 5000.0, "misc"),  # shares sold: drawn from savings
            txn(2, "2026-01-06", -300.0, "kids"),
            txn(3, "2026-02-01", -1000.0, "mortgage"),
            txn(4, "2026-03-01", 4000.0, "mortgage"),  # a sale's proceeds
            txn(5, "2026-02-03", -50.0, "food"),
            txn(6, "2026-03-03", 20.0, "food"),
        ]
    )
    out = flows.build(pd.DataFrame(), txns, cats)
    year = edges(out, "2026")
    assert year[("from savings: misc", "accounts")] == 5000.0
    assert year[("accounts", "kids")] == 300.0
    assert year[("mortgage (money back)", "accounts")] == 3000.0  # netted over the year
    assert year[("accounts", "food")] == 30.0
    assert edges(out, "2026-02")[("accounts", "mortgage")] == 1000.0
    assert edges(out, "2026-03")[("mortgage (money back)", "accounts")] == 4000.0
    group = edges(out, "2026", "group")
    assert group[("from savings", "accounts")] == 5000.0 and group[("money back", "accounts")] == 3000.0


VEST = [("Stock Units", "income", 1000.0), ("Federal Income Tax", "tax", 300.0), ("Employee Medicare", "tax", 20.0)]


def test_stock_that_vests_is_its_own_flow_apart_from_the_cash():
    # a vest comes on a stub of its own: its value, the taxes taken from the shares, the shares kept
    stubs = pd.DataFrame(
        stub("2026-03-13", "alex", [("Regular Pay", "income", 400.0), ("Federal Income Tax", "tax", 50.0)])
        + [dict(r, stub_id="vest1") for r in stub("2026-03-13", "alex", VEST + [("Stock Offset", "post_tax", 680.0)])]
        + stub("2026-03-13", "sam", [("Salary", "income", 300.0)])
    )
    txns = frame([txn(1, "2026-03-14", 350.0, "pay", payee="ACME PAYROLL")])
    out = flows.build(stubs, txns, LINE_ITEMS)
    e = edges(out, "2026-03")
    assert e[("stock vested (alex)", "stock: withheld for taxes")] == 320.0
    assert e[("stock vested (alex)", "stock: shares kept")] == 680.0
    # the cash pay carries only its own taxes, and is called what it is for someone also paid in stock
    assert e[("salary and bonus (alex)", "federal tax")] == 50.0
    assert e[("salary and bonus (alex)", "net pay")] == 350.0
    assert ("salary and bonus (alex)", "medicare") not in e
    assert e[("gross pay (sam)", "net pay")] == 300.0
    assert not [k for k in e if "vested shares" in k[1] or k[0] == "gross pay (alex)"]
    g = edges(out, "2026-03", "group")
    assert g[("stock vested (alex)", "stock: shares kept")] == 680.0 and g[("salary and bonus (alex)", "taxes")] == 50.0
    # a stub that mixes the two still balances: what its taxes and the shares kept leave is pay
    mixed = stub(
        "2026-03-13", "alex", [("Regular Pay", "income", 400.0)] + VEST + [("Stock Offset", "post_tax", 680.0)]
    )
    m = edges(flows.build(pd.DataFrame(mixed), txns, LINE_ITEMS), "2026-03")
    assert (
        m[("stock vested (alex)", "stock: shares kept")] == 680.0 and m[("salary and bonus (alex)", "net pay")] == 400.0
    )


def test_a_year_read_from_year_to_date_takes_the_vests_taxes_off_each_tax():
    # two vests in the year, one stub of them missing: the year-to-date lines still hold both
    stubs = pd.DataFrame(
        ytd_stub("2026-02-13", "alex", "Acme Inc", "v1", [
            ("Stock Units", "income", 1000.0, "1000"),
            ("Federal Income Tax", "tax", 300.0, "350"),
            ("Employee Medicare", "tax", 20.0, "26"),
            ("Stock Offset", "post_tax", 680.0, "680"),
        ])
        + ytd_stub("2026-10-09", "alex", "Acme Inc", "p9", [
            ("Regular Pay", "income", 400.0, "4000"),
            ("Stock Units", "income", 0.0, "2000"),
            ("Federal Income Tax", "tax", 50.0, "1100"),
            ("Employee Medicare", "tax", 6.0, "100"),
            ("Stock Offset", "post_tax", 0.0, "1360"),
        ])
    )  # fmt: skip
    txns = frame([txn(1, "2026-01-05", -10.0, "food"), txn(2, "2026-10-10", 344.0, "pay", payee="ACME INC")])
    year = edges(flows.build(stubs, txns, LINE_ITEMS), "2026")
    assert year[("stock vested (alex)", "stock: shares kept")] == 1360.0
    assert year[("stock vested (alex)", "stock: withheld for taxes")] == 640.0  # the vests less the shares kept
    # split between the taxes as the vest stub on file splits its own: 600 federal and 40 Medicare
    assert year[("salary and bonus (alex)", "federal tax")] == 500.0
    assert year[("salary and bonus (alex)", "medicare")] == 60.0
    assert year[("salary and bonus (alex)", "net pay")] == 3440.0  # 4,000 of cash pay less its 560 of taxes


def test_a_share_sale_adds_only_its_gain_or_loss_and_the_proceeds_come_from_savings():
    cats = pd.concat([LINE_ITEMS, pd.DataFrame([{"line_item": "misc", "group": "savings"}])])
    # proceeds reach the bank a month after the sales: the gain stays in the month of the sale
    txns = frame([txn(1, "2026-06-02", -40.0, "food"), txn(2, "2026-07-01", 900.0, "misc")])
    sales = pd.DataFrame(
        [
            {"sale_date": "2026-06-29", "grant_id": "g1", "proceeds": "500", "basis": "520", "gain": "-20"},
            {"sale_date": "2026-06-29", "grant_id": "g2", "proceeds": "400", "basis": "395", "gain": "5"},
            {
                "sale_date": "2026-05-20",
                "grant_id": "g1",
                "proceeds": "60",
                "basis": "50",
                "gain": "10",
            },  # no ledger month
            {
                "sale_date": "2025-12-30",
                "grant_id": "g1",
                "proceeds": "60",
                "basis": "50",
                "gain": "10",
            },  # no ledger year
        ]
    )
    out = flows.build(pd.DataFrame(), txns, cats, sales)
    june, july, year = edges(out, "2026-06"), edges(out, "2026-07"), edges(out, "2026")
    assert june[("from savings: capital losses", "capital losses")] == 15.0  # -20 + 5, net
    assert ("capital gains", "capital gains (to savings)") not in june
    assert july[("from savings: misc", "accounts")] == 900.0  # the cash, drawn from savings
    assert year[("from savings: capital losses", "capital losses")] == 5.0  # -20 + 5 + 10 (May), net for the year
    # neither touches the accounts, so each period still balances to the cent
    for period in ("2026-06", "2026-07", "2026"):
        e = edges(out, period)
        assert round(sum(a for (s, t), a in e.items() if t == "accounts"), 2) == round(
            sum(a for (s, t), a in e.items() if s == "accounts"), 2
        )
    group = edges(out, "2026-06", "group")
    assert group[("from savings", "capital losses")] == 15.0
    # what the plan's sales brought in is a detail of the stock, by the day of the sale: not a flow
    assert edges(out, "2026-06", "detail") == {("stock: sold", "proceeds"): 900.0}
    assert edges(out, "2026", "detail") == {("stock: sold", "proceeds"): 960.0}
    assert "2026-07" not in set(out.loc[out["level"] == "detail", "period"])
    gains = flows.build(pd.DataFrame(), txns, cats, sales.assign(gain=["20", "5", "0", "0"]))
    assert edges(gains, "2026-06")[("capital gains", "capital gains (to savings)")] == 25.0
    assert edges(gains, "2026-06", "group")[("capital gains", "savings")] == 25.0


def test_by_type_a_line_nothing_gives_a_type_is_untyped_once_any_line_has_one():
    lines = [
        txn(1, "2026-03-14", 2000.0, "pay", payee="ACME PAYROLL"),
        txn(2, "2026-03-20", -60.0, "household"),
        txn(3, "2026-03-21", -40.0, "food"),
    ]
    kept = frame(lines).assign(type=["pay", "media", "food"], type_by=["", "merchant", ""])
    spent = lambda df: {t: a for (_, t), a in edges(df, "2026-03", "type").items() if t in ("media", "untyped", "food")}  # noqa: E731
    assert spent(flows.build(pd.DataFrame(), kept, LINE_ITEMS)) == {"media": 60.0, "untyped": 40.0}
    # a category that brought money in that month stays itself: it is income, not something bought
    paid_in = pd.concat([kept, frame([txn(4, "2026-03-22", 25.0, "interest")]).assign(type="interest", type_by="")])
    into = edges(flows.build(pd.DataFrame(), paid_in, LINE_ITEMS), "2026-03", "type")
    assert spent(flows.build(pd.DataFrame(), paid_in, LINE_ITEMS)) == {"media": 60.0, "untyped": 40.0}
    assert any("interest" in s for s, _ in into)
    # before the household keeps types, each line stands under its own name
    before = kept.assign(type=["pay", "household", "food"], type_by="")
    by_type = edges(flows.build(pd.DataFrame(), before, LINE_ITEMS), "2026-03", "type")
    assert "untyped" not in {t for _, t in by_type} and {t for _, t in by_type} >= {"household", "food"}


def test_a_line_item_of_the_taxes_group_is_named_for_the_page_whatever_it_is_called():
    items = pd.concat([LINE_ITEMS, pd.DataFrame([{"line_item": "gifts", "group": "taxes", "priority": "high"}])])
    txns = frame(
        [
            txn(1, "2026-03-20", -90.0, "gifts"),  # tax paid from the accounts
            txn(2, "2026-04-02", 40.0, "gifts"),  # a refund is money back, not tax paid
            txn(3, "2026-03-21", -50.0, "food"),
        ]
    )
    out = flows.build(pd.DataFrame(PAY), txns, items)
    assert edges(out, "2026-03")[("accounts", "gifts")] == 90.0
    assert edges(out, "2026-03", "group")[("accounts", "taxes")] == 90.0
    assert edges(out, "2026-03", "detail")[("taxes", "gifts")] == 90.0
    assert ("taxes", "gifts") not in edges(out, "2026-04", "detail")
    assert edges(out, "2026", "detail")[("taxes", "gifts")] == 50.0  # the year's net
