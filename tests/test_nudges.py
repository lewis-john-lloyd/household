from datetime import date

import pandas as pd

from household import nudges, settings


def params(**values):
    """The parameters as the engine reads them: the settings, and under their old names the facts kept on
    records (facts.with_records), marked as the records' so they are read and not taken for settings."""
    source = lambda key: settings.RECORD_SOURCE if key.split(":")[0] in settings.MOVED else "t"  # noqa: E731
    return pd.DataFrame(
        [
            {
                "year": "",
                "jurisdiction": "household",
                "key": k.replace("__", ":"),
                "value": v,
                "source": source(k.replace("__", ":")),
            }
            for k, v in values.items()
        ],
        columns=["year", "jurisdiction", "key", "value", "source"],
    )


def stub(pay_date, line, amount, ytd, person="alex"):
    return {
        "pay_date": pay_date,
        "person": person,
        "employer": "Acme Widgets",
        "stub_id": pay_date,
        "stub_line": line,
        "kind": "pre_tax",
        "amount": amount,
        "ytd_amount": ytd,
    }


STUBS = pd.DataFrame(
    [
        stub("2025-12-12", "Limited Purpose FSA", 50, 1250),
        stub("2025-12-26", "Limited Purpose FSA", 50, 1300),
        stub("2025-12-26", "Dependent Care FSA", 100, 5000),
        stub("2026-10-30", "Dependent Care FSA", 100, 2200),
    ]
)

SET = dict(
    fsa_payee_pattern="WILLOW ST",
    lpfsa_categories="family, gifts",
    dcfsa_categories="kids",
    lpfsa_claim_deadline="03-31",
    dcfsa_claim_deadline__2025="2026-04-15",
    fsa_claims_url="https://claims.example",
    views_url="https://views.example/exec",
)


def txn(day, amount, line_item, payee="WILLOW ST BENEFITS", note=""):
    return {"date": day, "amount": amount, "payee_raw": payee, "line_item": line_item, "note": note}


def test_settings_say_which_values_cant_be_used():
    p = params(
        payroll_url="http://payroll.example",
        target_refund="lots",
        lpfsa_claim_deadline="3/31",
        dcfsa_claim_deadline__2025="2026-02-30",
        fsa_payee_pattern="(",
        benefits_url="https://ok.example",
    )
    problems = {k: why for k, _, why in settings.check(p)}
    assert problems == {
        "payroll_url": "is not an https link",
        "target_refund": "is not a number",
        "lpfsa_claim_deadline": "is not a month and day (MM-DD)",
        "dcfsa_claim_deadline:2025": "is not a date (YYYY-MM-DD)",
        "fsa_payee_pattern": problems["fsa_payee_pattern"],
    }
    assert problems["fsa_payee_pattern"].startswith("is not a pattern")
    assert settings.link(p, "payroll_url") == "" and settings.link(p, "benefits_url") == "https://ok.example"


def test_a_claim_deadline_is_the_month_and_day_of_the_next_year_or_one_plan_years_date():
    p = params(**SET)
    assert settings.claim_deadline(p, "lpfsa_claim_deadline", 2025) == date(2026, 3, 31)
    assert settings.claim_deadline(p, "dcfsa_claim_deadline", 2025) == date(2026, 4, 15)
    assert settings.claim_deadline(p, "dcfsa_claim_deadline", 2026) is None


def test_fsa_balances_count_deposits_in_each_accounts_line_items_last_years_money_first():
    categorized = pd.DataFrame(
        [
            txn("2025-10-16", 90, "family"),  # 2025 limited-purpose
            txn("2025-11-02", 60, "media"),  # not an FSA category
            txn("2025-11-03", 40, "family", "ACME GROCER"),  # not the administrator: a refund, not a reimbursement
            txn("2026-01-09", 4000, "kids"),  # in the claim window: 2025's dependent care first
            txn("2026-02-18", 1210, "gifts"),  # 2025 limited-purpose, in the claim window: fills it
            txn("2026-03-02", 1500, "kids"),  # 1000 left of 2025's dependent care, then 500 for 2026
            txn("2026-03-20", 70, "kids", note="fsa 2026"),  # the note puts it in 2026
            txn("2026-05-01", -50, "kids"),  # money out is never a reimbursement
        ]
    )
    out = nudges.fsa_balances(STUBS, categorized, params(**SET), date(2026, 11, 6))
    got = {
        (r["year"], r["account"]): (r["elected"], r["reimbursed"], r["left"], r["claim_deadline"])
        for r in out.to_dict("records")
    }
    assert got[(2025, "lpfsa")] == (1300, 1300, 0, "2026-03-31")
    assert got[(2025, "dcfsa")] == (5000, 5000, 0, "2026-04-15")
    # 2026's dependent care: 2200 so far and 100 on each of the paychecks left this year
    elected_2026 = 2200 + 100 * 4
    assert got[(2026, "dcfsa")] == (elected_2026, 570, elected_2026 - 570, "")
    assert (2026, "lpfsa") not in got
    # this year's election, when compute has the elections report, is its projection
    elections = pd.DataFrame([{"year": 2026, "plan": "dependent-care FSA", "projected": 2500}])
    out = nudges.fsa_balances(STUBS, categorized, params(**SET), date(2026, 11, 6), elections)
    assert out[(out["year"] == 2026)]["elected"].tolist() == [2500]


def test_each_fsa_balance_lists_the_deposits_counted_to_it_and_what_its_line_items_spent():
    categorized = pd.DataFrame(
        [
            txn("2025-10-16", 90, "family"),
            txn("2025-11-03", 40, "family", "ACME GROCER"),  # a store's refund: not a reimbursement
            txn("2025-12-01", -75, "gifts", "QUILL & INK"),
            txn("2026-01-09", 4000, "kids"),
            txn("2026-03-02", 1500, "kids"),  # closes 2025 and opens 2026: a row under each
            txn("2026-03-20", 70, "kids", note="fsa 2026"),
            txn("2026-05-01", -50, "kids", "PAGE TURNER BOOKS"),
            txn("2026-06-01", -30, "media", "PAGE TURNER BOOKS"),  # not an FSA Line Item
        ]
    )
    balances, lines = nudges.fsa_detail(STUBS, categorized, params(**SET), date(2026, 11, 6))
    assert list(lines.columns) == nudges.FSA_LINE_COLUMNS

    def got(year, account, kind):
        return [
            (r["date"], r["amount"])
            for r in lines.to_dict("records")
            if (r["year"], r["account"], r["kind"]) == (year, account, kind)
        ]

    assert got(2025, "dcfsa", "paid back") == [("2026-01-09", 4000), ("2026-03-02", 1000)]
    assert got(2026, "dcfsa", "paid back") == [("2026-03-02", 500), ("2026-03-20", 70)]
    assert got(2026, "dcfsa", "spent") == [("2026-05-01", 50)]
    assert got(2025, "lpfsa", "paid back") == [("2025-10-16", 90)]
    # what the Line Items spent that year, a refund taking away from it
    assert got(2025, "lpfsa", "spent") == [("2025-11-03", -40), ("2025-12-01", 75)]
    # the deposits under a year add up to what the balance says was reimbursed
    for r in balances.to_dict("records"):
        assert sum(a for _, a in got(r["year"], r["account"], "paid back")) == r["reimbursed"]
    # and each balance names the Line Items marked as the account's
    marked = {r["account"]: r["line_items"] for r in balances.to_dict("records")}
    assert marked == {"lpfsa": "family, gifts", "dcfsa": "kids"}


def test_without_the_fsa_settings_nothing_counts_as_reimbursed():
    out = nudges.fsa_balances(STUBS, pd.DataFrame([txn("2026-01-09", 4000, "kids")]), params(), date(2026, 11, 6))
    assert out[out["year"] == 2025]["reimbursed"].tolist() == [0, 0]


def fsa(year, account, elected, reimbursed):
    return {
        "year": year,
        "account": account,
        "elected": elected,
        "reimbursed": reimbursed,
        "left": elected - reimbursed,
        "claim_deadline": "",
    }


def shown(rows, day):
    d = day.isoformat()
    return rows[(rows["show_from"] <= d) & ((rows["show_until"] == "") | (rows["show_until"] >= d))]


def test_last_years_fsa_money_is_in_every_email_from_january_until_its_deadline():
    balances = pd.DataFrame(
        [fsa(2025, "lpfsa", 1300, 1000), fsa(2025, "dcfsa", 5000, 5000), fsa(2026, "dcfsa", 2600, 0)]
    )
    for day, items in (
        (date(2025, 12, 31), []),
        (date(2026, 1, 1), ["Limited-purpose FSA 2025"]),
        (date(2026, 3, 31), ["Limited-purpose FSA 2025"]),
    ):
        rows = nudges.build(day, params(**SET), fsa=balances)
        assert shown(rows, day)["item"].tolist() == items
    after = nudges.build(date(2026, 4, 1), params(**SET), fsa=balances)
    assert after.empty  # past the deadline there is nothing left to do about it
    row = nudges.build(date(2026, 1, 3), params(**SET), fsa=balances).iloc[0]
    assert row["detail"] == "300 of 1,300 not reimbursed yet; claims due March 31"
    assert (row["group"], row["link"]) == ("Claim FSA reimbursements", "https://claims.example")


def test_an_unset_deadline_is_taken_as_march_31_and_the_email_says_to_set_it():
    balances = pd.DataFrame([fsa(2025, "dcfsa", 5000, 4000)])
    p = params(fsa_payee_pattern="WILLOW ST", lpfsa_categories="family", dcfsa_categories="kids")
    row = nudges.build(date(2026, 1, 3), p, fsa=balances).iloc[0]
    assert row["show_until"] == "2026-03-31" and "set dcfsa_claim_deadline" in row["detail"]


def test_fsa_tracking_without_its_settings_asks_for_them_rather_than_nagging_about_every_balance():
    rows = nudges.build(date(2026, 1, 3), params(), fsa=pd.DataFrame([fsa(2025, "dcfsa", 5000, 0)]))
    assert rows[rows["group"] == "Fix a setting"]["item"].tolist() == [
        "fsa_payee_pattern, lpfsa_categories, dcfsa_categories"
    ]


def plan_row(ret, projected, suggested, now=0.0):
    return {
        "return": ret,
        "person": "alex",
        "employer": "Acme Widgets",
        "paychecks_left": 4,
        "vest_rate": 0.35,
        "projected": projected,
        "target": 2000.0,
        "current_extra": now,
        "suggested_extra": suggested,
        "lands_at": 2000.0,
        "penalty_free": None,
        "note": "",
    }


def test_withholding_far_from_the_target_is_due_in_the_30_days_before_the_last_paycheck():
    plan = pd.DataFrame([plan_row("federal", -1000.0, 750.0), plan_row("wisconsin", 1800.0, 0.0)])
    stubs = pd.DataFrame([stub("2026-10-30", "Dependent Care FSA", 100, 2200)])  # last paycheck: December 25
    rows = nudges.build(date(2026, 11, 6), params(payroll_url="https://payroll.example"), plan=plan, stubs=stubs)
    assert rows["item"].tolist() == ["Federal (W-4 Step 4(c)) withholding"]  # Wisconsin is within 500 of the target
    row = rows.iloc[0]
    assert (row["show_from"], row["show_until"], row["link"]) == ("2026-11-25", "2026-12-25", "https://payroll.example")
    assert row["detail"] == (
        "projected owing 1,000 against a target refund of 2,000: set the extra withholding to "
        "750.00 a paycheck (now 0.00) for the last 4 paychecks"
    )
    tight = nudges.build(date(2026, 11, 6), params(withholding_tolerance="5000"), plan=plan, stubs=stubs)
    assert tight.empty


def test_withholding_says_what_still_moves_it_and_skips_a_return_nothing_can_move():
    # too large a refund: dropping the extra to nothing still leaves too much, so the supplemental rate is next;
    # Wisconsin is withheld at nothing extra already and has no supplemental lever, so there is nothing to do
    fed = plan_row("federal", 9000.0, 0.0, now=80.0) | {"lands_at": 8680.0}
    wi = plan_row("wisconsin", 6000.0, 0.0, now=0.0) | {"lands_at": 6000.0}
    stubs = pd.DataFrame([stub("2026-10-30", "Dependent Care FSA", 100, 2200)])
    rows = nudges.build(date(2026, 11, 6), params(), plan=pd.DataFrame([fed, wi]), stubs=stubs)
    assert rows["detail"].tolist() == [
        "projected a refund of 9,000 against a target refund of 2,000: set the extra withholding to 0.00 a paycheck "
        "(now 80.00) for the last 4 paychecks, which gets to a refund of 8,680; then lower the supplemental rate for "
        "vests and bonuses (now 35%) to close the rest"
    ]
    already = plan_row("federal", 9000.0, 0.0, now=0.0) | {"lands_at": 9000.0}
    rows = nudges.build(date(2026, 11, 6), params(), plan=pd.DataFrame([already]), stubs=stubs)
    assert rows["detail"].tolist() == [
        "projected a refund of 9,000 against a target refund of 2,000: lower the "
        "supplemental rate for vests and bonuses (now 35%) to close the rest"
    ]
    # once the year's last vest has been paid the rate moves nothing: with the extra at nothing too, no item
    spent = already | {"vests_left": 0, "next_vest": ""}
    assert nudges.build(date(2026, 11, 6), params(), plan=pd.DataFrame([spent]), stubs=stubs).empty
    spent = fed | {"vests_left": 0, "next_vest": ""}
    rows = nudges.build(date(2026, 11, 6), params(), plan=pd.DataFrame([spent]), stubs=stubs)
    assert rows["detail"].tolist() == [
        "projected a refund of 9,000 against a target refund of 2,000: set the extra withholding to 0.00 a paycheck "
        "(now 80.00) for the last 4 paychecks, which gets to a refund of 8,680"
    ]


def test_a_401k_off_its_limit_is_due_before_the_last_paycheck():
    elections = pd.DataFrame(
        [
            {
                "year": 2026,
                "person": "alex",
                "employer": "Acme Widgets",
                "plan": "401(k) elective deferral",
                "ytd": 20000,
                "projected": 22000,
                "limit": 24500,
                "gap": 2500,
                "status": "room left",
            },
            {
                "year": 2026,
                "person": "alex",
                "employer": "Acme Widgets",
                "plan": "Limited-purpose FSA",
                "ytd": 1000,
                "projected": 1300,
                "limit": 3400,
                "gap": 2100,
                "status": "room left",
            },
        ]
    )  # elections are out of scope
    stubs = pd.DataFrame([stub("2026-10-30", "Dependent Care FSA", 100, 2200)])
    rows = nudges.build(
        date(2026, 11, 6), params(benefits_url="https://benefits.example"), elections=elections, stubs=stubs
    )
    assert rows["item"].tolist() == ["alex 401(k) elective deferral"]
    assert "2,500 short of the 24,500 limit" in rows.iloc[0]["detail"]
    assert rows.iloc[0]["show_until"] == "2026-12-25"


def test_downloads_and_review_are_due_once_stale_for_30_days():
    coverage = pd.DataFrame(
        [
            {"source": "BLUE PUMP FUEL card", "newest": "2026-09-30", "waiting_lines": 0, "status": "due"},
            {"source": "PAGE TURNER BOOKS orders", "newest": "", "waiting_lines": 12, "status": "never downloaded"},
            {"source": "QUILL & INK orders", "newest": "", "waiting_lines": 0, "status": "never downloaded"},
            {"source": "checking", "newest": "2026-11-01", "waiting_lines": 0, "status": "current"},
        ]
    )
    review = pd.DataFrame(
        [
            {"key": "ACME GROCER", "lines": 3, "first": "2026-10-20"},
            {"key": "WILLOW ST", "lines": 2, "first": "2026-09-01"},
        ]
    )
    rows = nudges.build(
        date(2026, 11, 6), params(views_url="https://views.example/exec"), coverage=coverage, review=review
    ).set_index("item")
    assert list(rows.index) == ["BLUE PUMP FUEL card", "PAGE TURNER BOOKS orders", "2 questions"]
    assert (
        rows.at["BLUE PUMP FUEL card", "show_from"] == "2026-11-01"
    )  # September is all there: due once October is over
    assert rows.at["PAGE TURNER BOOKS orders", "show_from"] == "2026-11-06"
    assert rows.at["PAGE TURNER BOOKS orders", "detail"] == "never downloaded; 12 Transactions wait for it"
    one = nudges.build(
        date(2026, 11, 6),
        params(),
        coverage=pd.DataFrame(
            [{"source": "BLUE PUMP FUEL card", "newest": "2026-09-30", "waiting_lines": 1, "status": "due"}]
        ),
    )
    assert one.iloc[0]["detail"] == "has everything through September 30, 2026; 1 Transaction waits for it"
    assert rows.at["2 questions", "show_from"] == "2026-10-01"
    assert rows.at["2 questions", "detail"] == "covering 5 Transactions, the oldest from September 1, 2026"
    assert rows.at["2 questions", "link"] == "https://views.example/exec?view=edit&tab=review"


def test_downloads_come_under_their_institution_the_histories_after_the_accounts():
    def due(source, kind, institution):
        return {"source": source, "kind": kind, "institution": institution, "newest": "2026-09-30"} | {
            "waiting_lines": 0,
            "status": "due",
        }

    coverage = pd.DataFrame(
        [
            due("savings", "account", "Willow St Bank"),
            due("amazon", "explanation", ""),
            due("checking", "account", "acme bank"),
            due("spare", "account", ""),
            due("card", "account", "Willow St Bank"),
            {"source": "house", "kind": "account", "institution": "acme bank", "newest": "2026-11-05"}
            | {"waiting_lines": 0, "status": "ok"},
            {"source": "paypal", "kind": "email", "institution": "", "newest": "2026-09-30", "waiting_lines": 0}
            | {"status": "ok"},
        ]
    )
    rows = nudges.build(date(2026, 11, 6), params(), coverage=coverage)
    assert rows[["under", "item"]].values.tolist() == [
        ["acme bank", "checking"],  # one institution's accounts together, the institutions in order
        ["Willow St Bank", "card"],
        ["Willow St Bank", "savings"],
        ["Institution not set", "spare"],  # said, so it can be set
        ["Order histories", "amazon"],
    ]
    # every line item says where it belongs, due or not, for the views' Alerts
    every = nudges.build(date(2026, 11, 6), params(), coverage=coverage, everything=True).set_index("key")
    assert every.at["download_house", "under"] == "acme bank"
    # a history that comes by email is no download: its line item is about lines left waiting, and is quiet
    assert "download_paypal" not in every.index
    assert (every.at["emailed_paypal", "group"], every.at["emailed_paypal", "show_from"]) == (
        "Categorize Transactions no emailed receipt came for",
        "",
    )
    # a line says the kind of file to get and how to name it, when coverage says
    said = coverage.assign(download=["File: CSV, with savings in its name (savings.csv)"] + [""] * 6)
    said = nudges.build(date(2026, 11, 6), params(), coverage=said).set_index("item")["detail"]
    assert said["savings"] == (
        "has everything through September 30, 2026. File: CSV, with savings in its name (savings.csv)"
    )
    assert said["card"] == "has everything through September 30, 2026"
    # an institution whose accounts all take the same file says it once, under its name, and each thing is
    # called what coverage calls it
    any_name = "File: OFX or QFX (Quicken or Web Connect), under any name"
    named = coverage.assign(
        name=["savings (x0077)", "Amazon", "checking (x0042)", "spare", "card (x0055)", "house (x0066)", "PayPal"],
        download=[any_name, "File: the zip", "File: CSV", "", any_name, "File: CSV", ""],
        institution_download=[any_name, "", "File: CSV", "", any_name, "File: CSV", ""],
    )
    rows = nudges.build(date(2026, 11, 6), params(), coverage=named)
    assert rows[["under", "under_note", "item", "detail"]].values.tolist() == [
        ["acme bank", "File: CSV", "checking (x0042)", "has everything through September 30, 2026"],
        ["Willow St Bank", any_name, "card (x0055)", "has everything through September 30, 2026"],
        ["Willow St Bank", any_name, "savings (x0077)", "has everything through September 30, 2026"],
        ["Institution not set", "", "spare", "has everything through September 30, 2026"],
        ["Order histories", "", "Amazon", "has everything through September 30, 2026. File: the zip"],
    ]
    every = nudges.build(date(2026, 11, 6), params(), coverage=named, everything=True).set_index("key")
    assert every.at["emailed_paypal", "item"] == "PayPal" and every.at["download_house", "name"] == "house (x0066)"
    # a table from before institutions were in it keeps its order and has no headings
    old = nudges.build(date(2026, 11, 6), params(), coverage=coverage.drop(columns=["kind", "institution"]))
    assert old[["under", "item"]].values.tolist() == [
        ["", x] for x in ["savings", "amazon", "checking", "spare", "card"]
    ]


def test_a_line_that_waits_a_month_for_an_emailed_receipt_is_said_and_never_as_a_download():
    def emailed(source, waiting, since):
        return {"source": source, "kind": "email", "institution": "", "download": "", "newest": "2026-08-31"} | {
            "waiting_lines": waiting,
            "waiting_since": since,
            "status": "waiting on email" if waiting else "ok",
        }

    coverage = pd.DataFrame(
        [emailed("paypal", 2, "2026-10-01"), emailed("venmo", 0, ""), emailed("apple", 1, "2026-11-01")]
    )
    rows = nudges.build(date(2026, 11, 6), params(), coverage=coverage).set_index("key")
    # old receipts alone ask for nothing; a line a month old does, and one newer does not yet
    assert list(rows.index) == ["emailed_paypal"]
    said = rows.loc["emailed_paypal"]
    assert said["group"] == "Categorize Transactions no emailed receipt came for" and said["show_from"] == "2026-10-31"
    assert said["detail"] == (
        "2 Transactions have waited since October 1, 2026 for an emailed receipt, which the receipt exporter brings "
        "by itself; give them a Line Item in Search if none is coming"
    )
    every = nudges.build(date(2026, 11, 6), params(), coverage=coverage, everything=True).set_index("key")
    assert every.at["emailed_apple", "show_from"] == "2026-12-01"  # in the table with its date, for the script
    assert every.at["emailed_venmo", "detail"] == "no Transaction has waited long for its emails"
    # its link opens Search on those lines, not on every line
    linked = nudges.build(
        date(2026, 11, 6), params(views_url="https://views.example/exec"), coverage=coverage
    ).set_index("key")
    assert linked.at["emailed_paypal", "link"] == (
        "https://views.example/exec?view=edit&tab=search&find=status:waiting,decidedBy:waiting%20for%20paypal"
    )


def test_receipts_that_should_have_come_and_did_not_are_said_once_there_are_a_few():
    def emailed(source, missed, latest):
        return {"source": source, "kind": "email", "institution": "", "download": "", "newest": "2026-11-01"} | {
            "waiting_lines": 0,
            "waiting_since": "",
            "unexplained_lines": missed,
            "unexplained_latest": latest,
            "status": "ok",
        }

    coverage = pd.DataFrame(
        [emailed("paypal", 4, "2026-10-28"), emailed("venmo", 2, "2026-10-30"), emailed("apple", 0, "")]
    )
    rows = nudges.build(date(2026, 11, 6), params(), coverage=coverage).set_index("key")
    assert list(rows.index) == ["receipts"]  # two could be chance; a history with none says nothing
    said = rows.loc["receipts"]
    assert (said["item"], said["name"]) == ("paypal", "Emailed receipts that stopped coming")
    assert (said["group"], said["show_from"], said["show_until"]) == (
        "Check emailed receipts",
        "2026-10-28",
        "2026-11-27",
    )
    assert said["detail"].startswith(
        "4 Transactions in the last 90 days had no emailed receipt, the newest on October 28, 2026."
    )
    every = nudges.build(date(2026, 11, 6), params(), coverage=coverage, everything=True).set_index("key")
    assert list(every.loc[["receipts"], "item"]) == ["paypal"]  # one line item for every history
    assert "exporter" in every.index and every.at["exporter", "section"] == "System"  # the script's live check


def test_a_setting_that_cant_be_used_is_in_the_next_email():
    rows = nudges.build(date(2026, 11, 6), params(payroll_url="payroll.example"))
    assert rows[["group", "item", "show_from"]].values.tolist() == [["Fix a setting", "payroll_url", "2026-11-06"]]
    # and its link opens that setting, not the list of them all
    linked = nudges.build(
        date(2026, 11, 6), params(payroll_url="payroll.example", views_url="https://views.example/exec")
    )
    assert linked["link"].tolist() == ["https://views.example/exec?view=edit&tab=settings&open=payroll_url"]


def test_a_link_into_the_views_quotes_what_it_names():
    at = params(views_url="https://views.example/exec?who=alex")
    assert nudges._view(at, "edit", "settings", opened="alert_to:a b&c") == (
        "https://views.example/exec?who=alex&view=edit&tab=settings&open=alert_to:a%20b%26c"
    )
    assert nudges._view(at, "edit", "merchants", find=(("waiting", "yes"), ("line_item", "caf\u00e9, bar"))) == (
        "https://views.example/exec?who=alex&view=edit&tab=merchants&find=waiting:yes,line_item:caf%C3%A9%2C%20bar"
    )
    assert nudges._view(params(), "edit", "settings", opened="x") == ""  # no views to link to


def test_a_budget_lifted_by_one_big_line_is_in_the_email_and_price_changes_stay_in_their_own_group():
    checks = pd.DataFrame(
        [
            {"check": "target_high|hobby|t9", "kind": "target_high", "about": "hobby", "line_item": "hobby"}
            | {"label": "Budget $55.00, usually $20.00", "detail": "", "open": "txn:t9"},  # leak-guard: allow (made up)
            {"check": "price_changed|X|2026-11-01|9.00", "kind": "price_changed", "about": "X", "line_item": "media"}
            | {"label": "X $5.00 -> $9.00", "detail": "", "open": "charge:X"},  # leak-guard: allow (made up)
        ]
    )
    todo = nudges.build(date(2026, 11, 12), params(views_url="https://example.test/exec"), checks=checks)
    budget = todo[todo["group"] == nudges.GROUPS["budget"]]
    assert list(budget["item"]) == ["hobby"]
    assert list(budget["detail"]) == ["Budget $55.00, usually $20.00"]  # leak-guard: allow (made up)
    assert list(budget["link"]) == ["https://example.test/exec?view=budget"]


def test_withholding_names_the_vest_rate_and_opens_before_the_last_vest_that_can_still_reach_the_target():
    # the extra is at nothing already; the plan worked out the rate on the vests still to come, and the last
    # vest it can still be reached from. Last paycheck: December 25, so the old window opened November 25.
    stubs = pd.DataFrame([stub("2026-10-30", "Dependent Care FSA", 100, 2200)])
    rate = {"suggested_rate": 0.3125, "rate_lands_at": 2000.0, "vests_left": 3, "next_vest": "2026-10-14"}
    fed = plan_row("federal", 9000.0, 0.0, now=0.0) | {"lands_at": 9000.0} | rate | {"rate_by": "2026-11-14"}
    rows = nudges.build(date(2026, 10, 1), params(), plan=pd.DataFrame([fed]), stubs=stubs)
    assert rows["detail"].tolist() == [
        "projected a refund of 9,000 against a target refund of 2,000: set the supplemental rate for vests and "
        "bonuses to 31.25% (now 35%) before the October 14 vest: with the 3 vests left that lands on it"
    ]
    # shown from 30 days before the last vest that can still reach it, and never once the vest it names has
    # come: this plan's sentence is about October's vest, so it is the next run's that the email carries
    assert (rows.iloc[0]["show_from"], rows.iloc[0]["show_until"]) == ("2026-10-15", "2026-10-13")
    later = fed | {"vests_left": 2, "next_vest": "2026-11-14"}
    rows = nudges.build(date(2026, 10, 20), params(), plan=pd.DataFrame([later]), stubs=stubs)
    assert "before the November 14 vest" in rows.iloc[0]["detail"]
    assert (rows.iloc[0]["show_from"], rows.iloc[0]["show_until"]) == ("2026-10-15", "2026-11-13")

    # the rate can't go low enough: the email says how near it gets, from before the next vest
    floor = {"suggested_rate": 0.22, "rate_lands_at": 4400.0, "vests_left": 1, "next_vest": "2026-12-14"}
    late = plan_row("federal", 9000.0, 0.0, now=80.0) | {"lands_at": 8680.0} | floor | {"rate_by": "2026-12-14"}
    rows = nudges.build(date(2026, 11, 20), params(), plan=pd.DataFrame([late]), stubs=stubs)
    assert rows["detail"].tolist() == [
        "projected a refund of 9,000 against a target refund of 2,000: set the extra withholding to 0.00 a paycheck "
        "(now 80.00) for the last 4 paychecks, which gets to a refund of 8,680; then set the supplemental rate for "
        "vests and bonuses to 22% (now 35%) before the December 14 vest: with the 1 vest left that gets to a "
        "refund of 4,400, as near as the rate goes"
    ]
    assert (rows.iloc[0]["show_from"], rows.iloc[0]["show_until"]) == ("2026-11-14", "2026-12-13")


def test_pay_deposits_with_no_stub_are_a_download_to_get_once_their_month_is_over():
    def unpaired(day, person="alex", status="missing stub: did you forget it?"):
        row = {"date": day, "person": person, "employer": "Acme Widgets", "amount": 50.0, "txn_id": day}
        return row | {"account_id": "checking", "payee_raw": "ACME WIDGETS PAYROLL", "status": status}

    stubs = pd.DataFrame([stub("2026-09-25", "Regular Pay", 50, 50), stub("2026-09-25", "Regular Pay", 50, 50, "sam")])
    rows = pd.DataFrame(
        [
            unpaired("2026-10-09"),
            unpaired("2026-10-23"),
            unpaired("2026-11-06"),
            unpaired("2026-10-10", status="no deposit"),  # a stub whose pay never arrived is not a download
        ]
    )
    todo = nudges.build(date(2026, 11, 7), params(), stubs=stubs, unpaired=rows)
    assert todo[["key", "section", "group", "under", "item"]].values.tolist() == [
        ["paystubs_alex_acme_widgets", "Books upkeep", "Download into the inbox", "Acme Widgets", "Alex's pay stubs"]
    ]
    assert todo.iloc[0]["detail"] == (
        "3 pay deposits have no pay stub, from October 9 to November 6, 2026. "
        "File: the pay stub PDFs, one a paycheck, under any name"
    )
    # said from the day after the oldest one's month ends, and until the stubs are in
    assert (todo.iloc[0]["show_from"], todo.iloc[0]["show_until"]) == ("2026-11-01", "")
    one = nudges.build(date(2026, 11, 7), params(), stubs=stubs, unpaired=rows.iloc[2:3])
    assert one.iloc[0]["detail"].startswith("1 pay deposit has no pay stub, on November 6, 2026.")
    assert one.iloc[0]["show_from"] == "2026-12-01"
    # each person's stubs are a line item of their own, said to be fine when nothing is missing
    every = nudges.build(date(2026, 11, 7), params(), stubs=stubs, unpaired=rows, everything=True).set_index("key")
    assert every.at["paystubs_sam_acme_widgets", "detail"] == "every pay deposit has its stub"
    assert every.at["paystubs_sam_acme_widgets", "show_from"] == ""
    assert every.at["paystubs_alex_acme_widgets", "detail"].startswith("3 pay deposits")
    assert nudges.build(date(2026, 11, 7), params(), stubs=stubs).empty


def test_every_alert_is_a_line_item_with_a_key_even_when_nothing_is_due():
    coverage = pd.DataFrame(
        [
            {"source": "BLUE PUMP FUEL card", "newest": "2026-09-30", "waiting_lines": 0, "status": "due"},
            {"source": "checking", "newest": "2026-11-01", "waiting_lines": 0, "status": "current"}
            | {"due_after_days": ""},
        ]
    )
    rows = nudges.build(date(2026, 11, 6), params(), coverage=coverage, everything=True)
    by_key = rows.drop_duplicates("key").set_index("key")
    assert set(by_key.index) == {
        "settings",
        "download_blue_pump_fuel_card",
        "download_checking",
        "review",
        "recurring",
        "budget_checks",
        "medical_papers",
        "home_tests",
        "inbox",
        "compute",
        "email",
        "exporter",
    }
    # a current download is dated for when it falls due, so the views can say when it would be emailed
    assert by_key.at["download_checking", "show_from"] == "2026-12-01"
    assert by_key.at["download_blue_pump_fuel_card", "section"] == "Books upkeep"
    # nothing to do: no dates, and what is right said instead
    assert (by_key.at["review", "show_from"], by_key.at["review", "detail"]) == ("", "no questions")
    assert by_key.at["email", "section"] == "System"
    # without everything, only the to-do rows, as the weekly email always had them
    assert list(nudges.build(date(2026, 11, 6), params(), coverage=coverage)["key"]) == ["download_blue_pump_fuel_card"]


def test_each_alert_goes_to_the_people_alert_to_names_or_to_no_one():
    p = params(
        alert_recipient__alex="alex@example.com",
        alert_recipient__sam="sam@example.com",
        alert_recipient__partner="not an address",
        alert_to__review="alex, sam",
        alert_to__recurring="none",
        alert_to__budget_checks="partner",
    )
    rows = nudges.route(nudges.build(date(2026, 11, 6), p, everything=True), p).drop_duplicates("key")
    by_key = rows.set_index("key")
    assert (by_key.at["review", "to"], by_key.at["review", "routing"]) == ("alex@example.com, sam@example.com", "sent")
    assert by_key.at["recurring", "routing"] == "off"
    # a name with no usable address leaves the alert with no one, which Status lists
    assert (by_key.at["budget_checks", "to"], by_key.at["budget_checks", "routing"]) == ("", "unassigned")
    left = [key for key, _, _ in nudges.unassigned(rows)]
    assert "budget_checks" in left and "recurring" not in left and "review" not in left
    problems = {k: why for k, _, why in settings.check(p)}
    assert problems == {"alert_to:budget_checks": "names partner, who has no address to email"}


def test_a_home_test_over_its_level_or_due_again_and_medical_lines_without_papers_are_alerts():
    from household import hometests, medical, schema

    columns = list(schema.table(schema.LEDGER, "home_tests").columns)
    rows = [
        dict.fromkeys(columns, "") | {"date": d, "property_id": "willow", "test": t, "result": r, "location": w}
        for d, t, r, w in (
            ("2026-03-01", "radon", "5.5", "basement"),
            ("2025-09-10", "water_nitrate", "2", ""),
            ("2026-01-05", "water_arsenic", "<1", ""),
        )
    ]
    tests, _ = hometests.readings(pd.DataFrame(rows, columns=columns), params(), "2026-11-06")
    lines = pd.DataFrame(
        [
            {"txn_id": "t1", "date": "2026-08-01", "paid": 40.0, "stands": "needs papers"},
            {"txn_id": "t2", "date": "2026-09-15", "paid": 20.0, "stands": "needs papers"},
            {"txn_id": "t3", "date": "2026-09-16", "paid": 90.0, "stands": "documented"},
            {"txn_id": "t4", "date": "2021-01-01", "paid": 70.0, "stands": "needs papers"},
        ],
        columns=medical.LINE_COLUMNS,
    )
    got = nudges.build(date(2026, 11, 6), params(), tests=tests, medical_lines=lines, everything=True)
    home = got[got["key"] == "home_tests"]
    assert set(home["section"]) == {"Home"} and set(home["group"]) == {"Home tests"}
    assert home[["item", "detail", "show_from"]].values.tolist() == [
        ["Radon, basement: 5.5 pCi/L on 2026-03-01", "over the level to act at; test again once it is dealt with"]
        + ["2026-03-01"],
        ["Well water: arsenic: <1 ug/L on 2026-01-05", "due again from 2031-01-05", "2031-01-05"],
        ["Well water: nitrate: 2 mg/L on 2025-09-10", "due again from 2026-09-10", "2026-09-10"],
    ]
    papers = got[got["key"] == "medical_papers"].iloc[0]
    assert (papers["section"], papers["item"]) == (
        "Taxes and benefits",
        "2 Transactions with no bill or explanation of benefits",
    )
    assert papers["show_from"] == "2026-09-30"  # 60 days after the oldest; the 2021 line is past chasing
    assert "60 paid out of pocket since 2026-08-01" in papers["detail"]
    # nothing on file: each alert says what is right, with no dates
    quiet = nudges.build(date(2026, 11, 6), params(), everything=True).set_index("key")
    assert quiet.at["home_tests", "detail"] == "no test is over its level or due again"
    assert quiet.at["medical_papers", "show_from"] == ""
