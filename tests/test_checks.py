import pandas as pd

from household import checks, recurring

ACCOUNTS = pd.DataFrame(
    [
        {
            "account_id": "checking",
            "institution": " Acme Bank ",
            "type": "checking",
            "expected_docs": "monthly_statement",
            "closed": "",
            "max_gap_days": "45",
        },
        {
            "account_id": "card",
            "type": "credit_card",
            "expected_docs": "monthly_statement",
            "closed": "",
            "max_gap_days": "",
        },
        {
            "account_id": "new",
            "type": "savings",
            "expected_docs": "monthly_statement",
            "closed": "",
            "max_gap_days": "",
        },
        {
            "account_id": "old",
            "type": "checking",
            "expected_docs": "monthly_statement",
            "closed": "2025-01-01",
            "max_gap_days": "",
        },
        {"account_id": "theirs", "type": "checking", "expected_docs": "none", "closed": "", "max_gap_days": ""},
        {"account_id": "spare", "type": "credit_card", "expected_docs": "when_used", "closed": "", "max_gap_days": ""},
        {
            "account_id": "broker",
            "type": "brokerage",
            "expected_docs": "quarterly_statement",
            "closed": "",
            "max_gap_days": "100",
        },
    ]
)


def txn(i, date, account, amount, payee="SHOP", line_item="household", key=None, era="ledger"):
    return {
        "txn_id": f"t{i}",
        "date": date,
        "account_id": account,
        "amount": amount,
        "payee_raw": payee,
        "line_item": line_item,
        "key": key or payee,
        "era": era,
        "status": "decided",
        "decided_by": "model",
    }


def test_coverage_lists_what_is_due():
    txns = pd.DataFrame([txn(1, "2026-10-20", "checking", -5.0), txn(2, "2026-08-01", "card", -5.0)])
    balances = pd.DataFrame(columns=["as_of", "account_id", "balance"])
    docs = pd.DataFrame([{"account_id": "card", "covers_to": "2026-08-15"}])
    categorized = pd.DataFrame(
        [dict(txn(3, "2026-10-21", "card", -3.0), status="waiting", decided_by="waiting for venmo")]
    )
    out = checks.coverage(
        ACCOUNTS, txns, balances, docs, categorized, {"paypal": ("2025-01-01", "2026-10-01")}, "2026-10-26"
    ).set_index("source")
    assert list(out.index) == ["checking", "card", "new", "spare", "paypal", "amazon", "venmo", "apple", "google"]
    assert out.loc["spare", "status"] == "download when used"
    assert out.loc["checking", "status"] == "ok"
    assert (out.loc["card", "newest"], out.loc["card", "status"]) == ("2026-08-15", "due")  # August isn't all there
    assert out.loc["new", "status"] == "never downloaded"
    assert out.loc["paypal", "status"] == "ok"
    # venmo's receipts come by email: a line waiting for one is never a download due
    assert (out.loc["venmo", "waiting_lines"], out.loc["venmo", "status"]) == (1, "waiting on email")
    assert (out.loc["venmo", "kind"], out.loc["venmo", "waiting_since"]) == ("email", "2026-10-21")
    assert (out.loc["paypal", "kind"], out.loc["amazon", "kind"]) == ("email", "explanation")
    assert out.loc["amazon", "status"] == "not used"
    # nothing has come for these accounts, so nothing says what kind of file they take; a history says its own
    assert out.loc["checking", "download"] == "" and out.loc["amazon", "download"].startswith("File: the zip from")
    assert out.loc["venmo", "download"] == ""  # nothing to download
    # an account says whose it is; a history of orders or payments is no bank's
    assert list(out["institution"])[:3] == ["Acme Bank", "", ""] and out.loc["paypal", "institution"] == ""


def test_coverage_says_the_file_each_account_takes_from_the_reader_that_took_its_last():
    accounts = pd.DataFrame(
        [
            {"account_id": "checking", "institution": "Acme Bank", "type": "checking", "last4": "0042"},
            {"account_id": "savings", "institution": "acme bank", "type": "savings", "last4": 77.0},  # as a Sheet may
            {"account_id": "card", "institution": "Willow St Bank", "type": "credit_card", "last4": "0055"},
            {"account_id": "loose", "institution": "Willow St Bank", "type": "checking", "last4": ""},
            {"account_id": "spare", "institution": "", "type": "checking", "last4": ""},
        ]
    ).assign(expected_docs="monthly_statement", max_gap_days=45, closed="")

    def took(account, parser, at):
        return {"account_id": account, "covers_to": "2001-01-31", "parser": parser, "received_at": at}

    documents = pd.DataFrame(
        [
            took("checking", "ofx", "2001-02-01T00:00:00+00:00"),
            took("checking", "usaa_csv", "2001-03-01T00:00:00+00:00"),  # the later file decides
            took("card", "boa_csv", "2001-02-01T00:00:00+00:00"),
            took("loose", "usaa_csv", "2001-02-01T00:00:00+00:00"),
            took("", "pay_statement", "2001-04-01T00:00:00+00:00"),  # not a download of an account's
        ]
    )
    none = pd.DataFrame(columns=["status", "decided_by"])
    txns = pd.DataFrame(columns=["date", "account_id"])
    balances = pd.DataFrame(columns=["as_of", "account_id", "balance"])
    out = checks.coverage(accounts, txns, balances, documents, none, {}, "2001-03-15")
    by = out.set_index("source")
    how = by["download"]
    assert how["checking"] == "File: CSV, one account a file, named usaa_<last four>.csv"
    # nothing has come for savings yet: it takes what its institution's other account takes
    assert how["savings"] == how["checking"]
    assert how["card"].startswith("File: CSV, one statement a file, under the bank's own name")
    # an account whose last four the ledger doesn't have is named by its id instead
    assert how["loose"] == "File: CSV, with loose in its name (loose.csv)"
    assert how["spare"] == ""  # no file and no institution: nothing to go by
    # an institution whose accounts all download the same way says it once; one whose accounts differ doesn't
    once = by["institution_download"]
    assert once["checking"] == once["savings"] == how["checking"]
    assert once["card"] == once["loose"] == once["spare"] == once["amazon"] == ""
    # each is named as a person knows it: an account by its id and its last four, a company as it writes itself
    assert by["name"].loc[["checking", "savings", "loose", "paypal", "amazon"]].tolist() == [
        "checking (x0042)",
        "savings (x0077)",
        "loose",
        "PayPal",
        "Amazon",
    ]


def test_coverage_counts_the_lines_a_receipt_should_have_named_and_did_not():
    def line(n, day, raw, text=None):
        return {"txn_id": f"t{n}", "date": day, "account_id": "card", "amount": -5.0, "payee_raw": raw} | {
            "payee_text": text or raw,
            "status": "decided",
            "decided_by": "you",
        }

    categorized = pd.DataFrame(
        [
            line(1, "2026-10-02", "PAYPAL INST XFER"),  # names no one: only a receipt could
            line(2, "2026-10-05", "PAYPAL INST XFER", "QUILL & INK"),  # a receipt named it
            line(3, "2026-10-06", "PAYPAL *QUILL INK"),  # names who was paid itself
            line(4, "2026-10-20", "PAYPAL INST XFER"),  # after the newest receipt: it still waits
            line(5, "2026-06-01", "PAYPAL INST XFER"),  # too long ago to say anything about now
            line(6, "2026-10-03", "VENMO PAYMENT"),
        ]
    )
    accounts = ACCOUNTS.iloc[0:0]
    spans = {"paypal": ("2025-01-01", "2026-10-10"), "venmo": ("2025-01-01", "2026-10-10")}
    txns = pd.DataFrame(columns=["date", "account_id"])
    out = checks.coverage(accounts, txns, txns, pd.DataFrame(), categorized, spans, "2026-10-26").set_index("source")
    assert (out.at["paypal", "unexplained_lines"], out.at["paypal", "unexplained_latest"]) == (1, "2026-10-02")
    assert (out.at["venmo", "unexplained_lines"], out.at["venmo", "unexplained_latest"]) == (1, "2026-10-03")
    assert out.at["apple", "unexplained_lines"] == 0 and out.at["amazon", "unexplained_lines"] == ""


def test_balances_must_imply_one_opening():
    txns = pd.DataFrame(
        [
            txn(1, "2026-08-02", "checking", -50.0),
            txn(2, "2026-09-03", "checking", 200.0),
            txn(3, "2026-09-20", "checking", -25.0),
            txn(4, "2026-09-21", "card", -9.0),
        ]
    )
    balances = pd.DataFrame(
        [
            {"as_of": "2026-08-31", "account_id": "checking", "balance": "950.00"},
            {"as_of": "2026-09-30", "account_id": "checking", "balance": "1125.00"},
            {"as_of": "2026-10-31", "account_id": "checking", "balance": "1100.00"},
        ]
    )
    out = checks.balance_check(balances, txns)
    assert list(out["implied_opening"]) == [1000.0, 1000.0, 975.0]
    assert list(out["status"]) == ["baseline", "ok", "off by -25.00"]


def monthly(key, amounts, start="2026-01-05", line_item="subscriptions", days=30):
    first = pd.Timestamp(start)
    return [
        txn(f"{key}{n}", (first + pd.Timedelta(days=days * n)).date().isoformat(), "card", -a, key, line_item)
        for n, a in enumerate(amounts)
    ]


def test_recurring_finds_subscriptions_and_their_status():
    rows = (
        monthly("STREAMER", [15.49] * 9)
        + monthly("NEWSPAPER", [4.0] * 6 + [8.0], start="2026-03-01")  # price went up
        + monthly("OLD GYM", [40.0] * 4, start="2025-06-01")  # stopped
        + monthly("GROCER", [80.0, 12.0, 150.0, 40.0, 95.0])  # amounts all over the place
        + monthly("CHECK", [100.0] * 5)
        + [
            txn("x", "2026-03-01", "card", -3.0, "ODD SHOP"),
            txn("y", "2026-05-17", "card", -3.0, "ODD SHOP"),
            txn("z", "2026-05-19", "card", -3.0, "ODD SHOP"),
        ]
    )  # irregular
    out = recurring.discover(pd.DataFrame(rows), today="2026-09-20").set_index("key")
    assert set(out.index) == {"STREAMER", "NEWSPAPER", "OLD GYM"}
    assert out.loc["STREAMER", ["cadence", "typical", "status"]].tolist() == ["monthly", 15.49, "active"]
    assert out.loc["NEWSPAPER", ["latest", "status"]].tolist() == [8.0, "price changed"]
    assert out.loc["OLD GYM", "status"] == "stopped"
    assert list(out.index)[0] == "NEWSPAPER"  # changes first


def test_yearly_charges_count():
    rows = [txn(n, f"{2023 + n}-02-10", "card", -99.0, "ANNUAL CLUB") for n in range(3)]
    out = recurring.discover(pd.DataFrame(rows), today="2025-06-01")
    assert out[["key", "cadence", "status"]].values.tolist() == [["ANNUAL CLUB", "yearly", "active"]]


def _stub(date, stub_id, net, employer="Acme Inc", person="sam"):
    return [
        {
            "pay_date": date,
            "person": person,
            "employer": employer,
            "stub_id": stub_id,
            "stub_line": "Salary",
            "kind": "income",
            "amount": net + 100.0,
        },
        {
            "pay_date": date,
            "person": person,
            "employer": employer,
            "stub_id": stub_id,
            "stub_line": "FITW",
            "kind": "tax",
            "amount": 100.0,
        },
    ]


def _pay(i, date, amount, payee="ACME INC PAYROLL", account="checking", line_item="pay"):
    return {
        "txn_id": f"p{i}",
        "date": date,
        "account_id": account,
        "amount": amount,
        "payee_raw": payee,
        "line_item": line_item,
        "era": "ledger",
    }


def test_paychecks_pair_stubs_with_deposits_and_flag_the_rest():
    stubs = pd.DataFrame(
        _stub("2026-01-02", "1", 1000.0)
        + _stub("2026-01-16", "2", 1000.0)
        + _stub("2026-02-13", "4", 1000.0)
        + [
            {
                "pay_date": "2026-02-13",
                "person": "sam",
                "employer": "Acme Inc",
                "stub_id": "4",
                "stub_line": "Net Pay",
                "kind": "memo",
                "amount": 990.0,
            }
        ]
    )  # the stub's own net wins
    txns = pd.DataFrame(
        [
            _pay(0, "2025-12-20", -5.0, payee="COFFEE", line_item="food"),  # the account's history starts here
            _pay(1, "2026-01-02", 1000.0),
            _pay(2, "2026-01-16", 1000.0),
            _pay(3, "2026-01-30", 1000.0),  # no stub: forgotten
            _pay(5, "2026-02-12", 990.0),  # posted the day before payday
            _pay(6, "2026-02-20", 40.0, payee="STATE REFUND"),  # names no employer: not checked
        ]
    )
    out = checks.paychecks(stubs, txns)
    assert out[["date", "status"]].values.tolist() == [["2026-01-30", "missing stub: did you forget it?"]]
    assert out.iloc[0]["person"] == "sam" and out.iloc[0]["txn_id"] == "p3"


def test_paychecks_flag_pay_that_never_arrived_but_not_history_before_the_ledger():
    stubs = pd.DataFrame(
        _stub("2025-11-07", "0", 1000.0) + _stub("2026-01-02", "1", 1000.0) + _stub("2026-01-16", "2", 1000.0)
    )
    txns = pd.DataFrame([_pay(1, "2026-01-02", 1000.0), _pay(9, "2025-12-31", -5.0, payee="COFFEE", line_item="food")])
    out = checks.paychecks(stubs, txns)
    # November is before the account's history; January 16 should have arrived
    assert out[["date", "status"]].values.tolist() == [["2026-01-16", "no deposit"]]


def test_net_pays_use_the_stub_line_or_compute_it():
    stubs = pd.DataFrame(_stub("2026-01-02", "1", 1000.0))
    assert checks.net_pays(stubs)["net"].tolist() == [1000.0]


def test_a_download_falls_due_once_a_month_its_data_does_not_finish_is_over():
    assert str(checks.falls_due("2026-10-20")) == "2026-11-01"  # October 21 to 31 are missing
    assert str(checks.falls_due("2026-10-31")) == "2026-12-01"  # October is whole: due once November is over
    assert str(checks.falls_due("2026-10-31", 100)) == "2027-02-09"  # a quarterly statement's own gap
    assert str(checks.falls_due("2026-10-31", 45)) == "2026-12-01"  # a monthly statement's gap is the month rule
