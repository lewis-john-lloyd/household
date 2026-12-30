import pandas as pd

from household import medical, schema
from test_nudges import params

LINES = list(schema.table(schema.LEDGER, "medical_lines").columns)
PAPERS = list(schema.table(schema.LEDGER, "medical_documents").columns)


def line(txn, date, amount, line_item="medical", payee="QUILL & INK", splits=""):
    return {
        "txn_id": txn,
        "date": date,
        "account_id": "checking",
        "amount": amount,
        "payee_raw": payee,
        "payee_text": payee,
        "line_item": line_item,
        "splits": splits,
    }


def stands(txn, status="open", **more):
    return dict.fromkeys(LINES, "") | {"txn_id": txn, "status": status} | more


def paper(txn, kind, link="", **more):
    return (
        dict.fromkeys(PAPERS, "")
        | {"txn_id": txn, "kind": kind, "link": link or f"https://example.com/{txn}/{kind}"}
        | more
    )


BOOKS = pd.DataFrame(
    [
        line("t1", "2001-02-01", -80),  # documented
        line("t2", "2001-02-10", -60),  # a bill, no explanation of benefits yet
        line("t3", "2001-03-01", -50, "dental"),  # no plan billed: a bill is enough
        line("t4", "2001-03-05", -40, "vision"),  # claimed from the FSA
        line("t5", "2001-03-09", 30, "vision", payee="ACME BENEFITS"),  # the FSA's deposit
        line("t6", "2001-04-01", -20),  # paid back from the HSA the year after
        line("t7", "2000-12-20", -70),  # before the HSA
        line("t8", "2001-05-01", 10),  # a refund
        line("t9", "2001-05-02", -100, "food", splits="food -90; medical -10"),  # a split's medical part
        line("t10", "2001-05-03", -25, "food"),
    ]
)
STANDS = [
    stands("t2", note="first thought"),
    stands("t3", insurance="none"),
    stands("t4", "fsa"),
    stands("t6", "hsa", reimbursed_on="2002-01-15"),
]
PAPER = [
    paper("t1", "bill"),
    paper("t1", "eob"),
    paper("t2", "bill"),
    paper("t3", "receipt"),
    paper("t9", "bill"),
    paper("t9", "eob"),
    paper("t9", "eob", link="https://example.com/t9/old"),
    paper("t9", "removed", link="https://example.com/t9/old"),
]
SET = dict(hsa_established="2001-01-01", fsa_payee_pattern="ACME BENEFITS", out_of_pocket_max="200")


def build(today="2001-06-01", **more):
    return medical.build(
        BOOKS, pd.DataFrame(STANDS, columns=LINES), pd.DataFrame(PAPER, columns=PAPERS), params(**(SET | more)), today
    )


def test_each_medical_payment_says_where_it_stands_and_the_total_is_what_the_hsa_could_pay_back():
    lines, papers, years = build()
    got = lines.set_index("txn_id")
    assert got["stands"].to_dict() == {
        "t7": "before the HSA was established",
        "t1": "documented",
        "t2": "needs papers",
        "t3": "documented",
        "t4": "claimed from the FSA",
        "t6": "paid back from the HSA",
        "t9": "documented",
    }
    assert (got.at["t9", "paid"], got.at["t9", "line_item"], got.at["t9", "papers"]) == (10.0, "medical", "bill, eob")
    assert "t10" not in got.index and "t5" not in got.index  # not medical; money back is not a payment
    assert len(papers) == 6  # the removed one and the row it removed are gone
    by = years.set_index("year")
    y = by.loc["2001"]
    assert (y["paid"], y["refunds"], y["fsa_reimbursed"], y["fsa_marked"], y["fsa_unmatched"]) == (260, 10, 30, 40, 0)
    assert (y["documented"], y["needs_papers"], y["hsa_marked"]) == (140, 60, 0)
    assert by.at["2002", "hsa_marked"] == 20  # counted in the year it was paid back
    assert by.at["2000", "out"] == 70
    # documented 140, less the refund nothing accounts for
    assert by.at["all", "withdrawable"] == 130
    # this year's medical payments toward the plan's maximum: dental and vision don't count, the refund comes off
    assert (by.at["2001", "oop_paid"], by.at["2001", "oop_max"]) == (160, 200)


def test_fsa_money_no_line_accounts_for_is_held_out_and_a_deducted_year_is_out():
    books = pd.concat([BOOKS, pd.DataFrame([line("t11", "2001-05-20", 55, "dental", payee="ACME BENEFITS")])])
    facts = pd.DataFrame([{"year": "2001", "kind": "input", "key": "medical_deduction", "person": "", "value": "0"}])
    args = (pd.DataFrame(STANDS, columns=LINES), pd.DataFrame(PAPER, columns=PAPERS), params(**SET), "2001-06-01")
    _, _, years = medical.build(books, *args, facts)
    by = years.set_index("year")
    assert (by.at["2001", "fsa_reimbursed"], by.at["2001", "fsa_unmatched"]) == (85, 45)
    assert by.at["all", "withdrawable"] == 140 - 10 - 45
    facts.loc[0, "value"] = "12"
    lines, _, years = medical.build(books, *args, facts)
    assert set(lines[lines["year"] == "2001"]["stands"]) >= {"its year's return deducted medical expenses"}
    assert years.set_index("year").at["all", "withdrawable"] == 0


def test_hsa_withdrawals_in_the_books_sit_beside_the_lines_marked_paid_back():
    accounts = pd.DataFrame([{"account_id": "a_hsa", "type": "hsa"}, {"account_id": "a_ira", "type": "ira"}])
    activity = pd.DataFrame(
        [
            {"account_id": "a_hsa", "date": "2002-01-15", "kind": "withdrawal", "amount": "-20"},
            {"account_id": "a_hsa", "date": "2002-03-01", "kind": "withdrawal", "amount": "-35"},
            {"account_id": "a_hsa", "date": "2002-03-02", "kind": "contribution", "amount": "50"},
            {"account_id": "a_ira", "date": "2002-03-03", "kind": "withdrawal", "amount": "-99"},
        ]
    )
    _, _, years = medical.build(
        BOOKS,
        pd.DataFrame(STANDS, columns=LINES),
        pd.DataFrame(PAPER, columns=PAPERS),
        params(**SET),
        "2002-06-01",
        None,
        activity,
        accounts,
    )
    y = years.set_index("year").loc["2002"]
    assert (y["hsa_withdrawn"], y["hsa_marked"]) == (55, 20)  # 35 withdrawn that no line accounts for


def test_lines_without_papers_are_worth_an_email_only_while_the_papers_can_still_be_had():
    lines, _, _ = build()
    assert medical.missing_papers(lines, "2001-06-01") == (1, 60.0, "2001-02-10")
    assert medical.missing_papers(lines, "2003-06-01") is None  # too old to chase
    # without the day the HSA was established nothing is ruled out as before it
    lines, _, _ = build(hsa_established="")
    assert lines.set_index("txn_id").at["t7", "stands"] == "needs papers"
    # other categories, when the household names its own
    lines, _, _ = build(medical_categories="vision")
    assert sorted(lines["txn_id"]) == ["t4"]


def test_a_split_with_two_medical_parts_is_one_line_and_money_back_is_listed_with_what_it_is():
    books = pd.concat(
        [BOOKS, pd.DataFrame([line("t12", "2001-05-09", -100, "food", splits="medical -60; dental -30; food -10")])]
    )
    args = (pd.DataFrame(STANDS, columns=LINES), pd.DataFrame(PAPER, columns=PAPERS), params(**SET), "2001-06-01")
    lines, _, years = medical.build(books, *args)
    mine = lines.set_index("txn_id").loc["t12"]
    assert (mine["paid"], mine["line_item"], mine["split"]) == (90.0, "medical, dental", "yes")  # one set of papers
    assert lines.set_index("txn_id").at["t1", "split"] == ""
    assert years.set_index("year").at["2001", "paid"] == 260 + 90
    back = medical.money_back(books, params(**SET)).set_index("txn_id")
    assert back.loc["t5", ["kind", "amount", "year"]].tolist() == ["fsa", 30.0, "2001"]  # the administrator's deposit
    assert back.loc["t8", "kind"] == "refund"
    assert medical.money_back(None, params(**SET)).empty


def test_what_was_said_of_a_line_is_kept_in_words_oldest_first():
    rows = [
        stands("t2", note="first thought", recorded_at="2001-02-11T09:00:00Z"),
        stands("t2", "hsa", reimbursed_on="2001-06-01", person="alex", recorded_at="2001-06-02T09:00:00Z"),
        stands("t3", insurance="none", service_date="2001-02-25", note="from the views 2001-03-02", recorded_at="a"),
    ]
    papers = [
        paper("t2", "bill", recorded_at="2001-02-12T09:00:00Z"),
        paper("t2", "removed", link="https://example.com/t2/bill", recorded_at="2001-03-01T09:00:00Z"),
    ]
    said = medical.history(pd.DataFrame(rows, columns=LINES), pd.DataFrame(papers, columns=PAPERS))
    assert said[said["txn_id"] == "t2"]["what"].tolist() == [
        "kept for the HSA; note: first thought",
        "bill attached",
        "bill removed",
        "paid back from the HSA on 2001-06-01; for alex",
    ]
    # a note the views wrote for themselves is not the person's
    assert said[said["txn_id"] == "t3"]["what"].tolist() == [
        "kept for the HSA; date of service 2001-02-25; no plan billed"
    ]
    assert medical.history(None, None).empty


def test_the_views_get_what_a_lines_standing_rests_on():
    facts = pd.DataFrame([{"year": "2000", "kind": "input", "key": "medical_deduction", "person": "", "value": "12"}])
    got = dict(medical.page_facts(params(**SET, medical_categories="medical, therapy"), facts, "2001-06-01").values)
    assert got == {
        "established": "2001-01-01",
        "deducted_years": "2000",
        "line_items": "medical, therapy",
        "out_of_pocket_categories": "medical",
        "year": "2001",
    }
    assert dict(medical.page_facts(params(hsa_established="soon"), None, "2001-06-01").values)["established"] == ""
