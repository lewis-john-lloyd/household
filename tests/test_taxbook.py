"""The year's tax figures as booked: what the books can say and what stands in for a typed estimate."""

import pandas as pd

from household import mortgage, projection, schema, tax, taxbook, taxdata, wisconsin
from test_care import HOUSE, line
from test_projection import stubs_through

PARAMS = pd.DataFrame(
    [
        {"jurisdiction": "household", "key": k, "value": v}
        for k, v in (
            ("tax_mortgage_interest_categories", "household"),
            ("tax_property_tax_categories", "misc"),
            ("tax_interest_categories", "transfer"),
            ("dcfsa_categories", "kids"),
            ("medical_categories", "media"),
        )
    ],
    columns=list(schema.table(schema.LEDGER, "parameters").columns),
).fillna("")
LINE_ITEMS = pd.DataFrame({"line_item": ["gifts", "kids"], "group": ["giving", "family"], "priority": ["", ""]})
ACCOUNTS = pd.DataFrame({"account_id": ["broker", "ira"], "tax_treatment": ["taxable", "roth"]})
ACTIVITY = pd.DataFrame(
    [
        {"account_id": "broker", "date": "2013-03-01", "kind": "dividend", "amount": 40},
        {"account_id": "broker", "date": "2013-06-01", "kind": "reinvest", "amount": -30},
        {"account_id": "broker", "date": "2013-06-01", "kind": "interest", "amount": 5},
        {"account_id": "broker", "date": "2012-06-01", "kind": "dividend", "amount": 99},  # another year
        {"account_id": "ira", "date": "2013-06-01", "kind": "dividend", "amount": 500},  # not taxable
    ]
)


def typed(i, date, payee, amount, what, **more):
    return (
        line(i, date, payee, amount, line_item=what) | {"type": what, "status": "decided", "decided_by": "you"} | more
    )


LINES = pd.DataFrame(
    [
        typed(1, "2013-01-05", "WILLOW ST", -900.0, "household"),
        typed(2, "2013-07-05", "WILLOW ST", -300.0, "misc"),
        typed(3, "2013-02-01", "ACME WIDGETS", 10.0, "transfer"),  # bank interest: money in
        typed(4, "2013-03-01", "QUILL & INK", -80.0, "media"),
        typed(5, "2013-06-01", "PAGE TURNER BOOKS", -600.0, "kids", tax_eligible="yes"),
        typed(6, "2013-06-08", "PAGE TURNER BOOKS", -200.0, "kids"),
        typed(7, "2012-06-08", "WILLOW ST", -700.0, "household"),  # another year
    ]
)
NONE = pd.DataFrame(columns=["proposal_key", "kind", "decided_at", "decision", "note"])


def test_booked_is_what_the_books_can_say_and_leaves_out_what_they_cannot():
    had = taxbook.booked(2013, LINES, PARAMS, NONE, LINE_ITEMS, ACTIVITY, ACCOUNTS, HOUSE)
    lines = had.pop("care_lines")
    assert had.pop("sources") == {
        "mortgage_interest": ("books", "the year's Transactions so far in household"),
        "real_estate_tax": ("books", "the year's Transactions so far in misc"),
        "taxable_interest": ("books", "bank interest in the books and interest in taxable investment accounts"),
        "ordinary_dividends": ("books", "dividends in taxable investment accounts"),
        "wi_exemptions": ("household", "1 adult and 1 child"),
    }
    assert had == {
        "mortgage_interest": 900.0,
        "real_estate_tax": 300.0,
        "taxable_interest": 15.0,
        "ordinary_dividends": 70.0,
        "wi_exemptions": 2.0,
        "medical": 80.0,
        "care_paid": 800.0,
        "care_expenses": 600.0,
        "care_unmarked": 200.0,
        "care_persons": 1,
    }  # no charity: no recipient is marked deductible
    assert lines["txn_id"].tolist() == ["t5", "t6"]
    assert set(taxbook.booked(2011, LINES, PARAMS, NONE, LINE_ITEMS, ACTIVITY, ACCOUNTS, HOUSE)) == {
        "sources",
        "wi_exemptions",
        "care_lines",
        "care_paid",
        "care_expenses",
        "care_unmarked",
        "care_persons",
    }  # nothing booked that year, and one child under 13


def test_a_booked_figure_stands_in_for_the_estimate_and_care_earns_both_credits():
    stubs = stubs_through(24)
    facts = pd.DataFrame(
        [
            {"year": "2026", "kind": "estimate", "key": "charity", "person": "", "value": "5000"},
            {"year": "2026", "kind": "estimate", "key": "mortgage_interest", "person": "", "value": "9000"},
        ],
        columns=["year", "kind", "key", "person", "value", "source_doc"],
    ).fillna("")
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    plain, _ = projection.inputs_for(2026, stubs, sales, facts)
    assert (plain["charity"], plain["mortgage_interest"], "care_credit" in plain) == (5000, 9000, False)
    had = {"mortgage_interest": 12000.0, "taxable_interest": 50.0, "care_expenses": 9000.0, "care_persons": 2}
    i, pos = projection.inputs_for(2026, stubs, sales, facts, booked=had)
    assert (i["charity"], i["mortgage_interest"], i["taxable_interest"]) == (5000, 12000.0, 50.0)  # no booked charity
    credit = i["care_credit"]
    benefits = sum(p["dependent_care"] for p in pos.values())
    assert credit["excluded"] == round(min(benefits, 9000.0))
    assert credit["wi"] == round((9000 - credit["excluded"]) * credit["rate"])
    assert i["nonrefundable_credits"] == credit["federal"] and i["wi_care_credit"] == credit["wi"]
    federal = tax.federal_return(i, 2026)
    state = wisconsin.wisconsin_return({**i, "federal_agi": federal["11a"]}, 2026)
    without = wisconsin.wisconsin_return({**i, "wi_care_credit": 0, "federal_agi": federal["11a"]}, 2026)
    assert state["wi_care_credit"] == credit["wi"]
    assert without["wi_net_tax"] - state["wi_net_tax"] == credit["wi"]


def test_college_savings_are_booked_from_the_education_accounts_and_reach_the_wisconsin_return():
    limit = taxdata.WI_COLLEGE_SAVINGS[2026]
    accounts = pd.DataFrame(
        {"account_id": ["edvest_alex"], "institution": ["edvest"], "owner": ["alex"], "type": ["education"]}
    ).assign(tax_treatment="")
    activity = pd.DataFrame(
        [
            {"account_id": "edvest_alex", "date": "2025-08-01", "kind": "contribution", "amount": 9000},
            {"account_id": "edvest_alex", "date": "2026-06-01", "kind": "withdrawal", "amount": -9000},
            {"account_id": "edvest_alex", "date": "2026-07-01", "kind": "contribution", "amount": 600},
        ]
    )
    facts = pd.DataFrame(
        [{"year": "2026", "kind": "estimate", "key": "wi_subtractions", "person": "", "value": "8000"}],
        columns=["year", "kind", "key", "person", "value", "source_doc"],
    ).fillna("")
    had = taxbook.booked(2026, LINES, PARAMS, NONE, LINE_ITEMS, activity, accounts, HOUSE, facts=facts)
    # 2025 put in more than its limit; all of it came out within 365 days, so what 2025 subtracted is added back
    # and the rest leaves the carryover: 2026 subtracts its own deposit alone
    assert (had["wi_college_savings"], had["wi_college_addback"]) == (600.0, float(taxdata.WI_COLLEGE_SAVINGS[2025]))
    assert 600 < limit
    part, detail = had["sources"]["wi_college_savings"]
    assert part == taxbook.BOOKS and detail.startswith(
        "Schedule CS, from the education accounts' activity. alex: 600 of"
    )
    # a typed estimate of other subtractions stays, and the working says the two are counted side by side
    assert "counted beside your estimate of other subtractions, 8,000" in detail
    assert "withdrawn within 365 days of its deposit" in had["sources"]["wi_college_addback"][1]
    stubs = stubs_through(24)
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    plain, _ = projection.inputs_for(2026, stubs, sales, facts)
    i, pos = projection.inputs_for(2026, stubs, sales, facts, booked=had)
    assert (i["wi_subtractions"], i["wi_college_savings"], i["wi_college_addback"]) == (
        8000,
        600.0,
        had["wi_college_addback"],
    )
    agi = tax.federal_return(i, 2026)["11a"]
    state = wisconsin.wisconsin_return({**i, "federal_agi": agi}, 2026)
    before = wisconsin.wisconsin_return({**plain, "federal_agi": agi}, 2026)
    assert state["wi_income"] == before["wi_income"] - 600 + had["wi_college_addback"]
    lines = {r["key"]: r for r in projection.wisconsin_lines(state, 2026)}
    assert lines["wi_college_savings"]["label"] == "College savings subtracted (Schedule CS)"
    assert lines["wi_college_addback"]["value"] == had["wi_college_addback"]
    assert "wi_college_savings" not in {r["key"] for r in projection.wisconsin_lines(before, 2026)}
    # each is a part of the projection's working, with where it came from
    parts = projection.working(2026, pos, sales, facts, had)
    mine = parts[parts["key"].isin(["wi_college_savings", "wi_college_addback"])]
    assert sorted(mine["part"]) == [taxbook.BOOKS, taxbook.BOOKS] and sorted(mine["amount"]) == [
        600.0,
        had["wi_college_addback"],
    ]
    # with no education account the books say nothing of either
    assert "wi_college_savings" not in taxbook.booked(2013, LINES, PARAMS, NONE, LINE_ITEMS, ACTIVITY, ACCOUNTS, HOUSE)


LOANS = pd.DataFrame(
    [
        {"loan_id": "home", "originated": "2012-06-15", "principal": "200000", "rate": "6", "term_months": "360"},
        {"loan_id": "auto", "originated": "2012-06-15", "principal": "20000", "rate": "6", "term_months": "60"},
    ]
).assign(lender="", escrow="")
HOMES = pd.DataFrame([{"property_id": "willow", "purchased": "2012-06-15", "loan_ids": "home", "sold": ""}])
VALUES = pd.DataFrame(columns=["as_of", "property_id", "source", "value", "note", "doc_id"])
BILL = {"property_id": "willow", "assessed": "", "mill_rate": "", "total_taxes": "", "lottery_credit": ""}
BILLS = pd.DataFrame(
    [
        BILL | {"tax_year": "2012", "specials": "20", "amount_due": "3020"},
        BILL | {"tax_year": "2013", "specials": "30", "amount_due": "4030"},
    ]
).assign(first_dollar_credit="", school_levy_credit="", net_taxes="", doc_id="")


def test_a_homes_own_records_say_the_years_interest_and_tax_ahead_of_the_books_and_an_estimate():
    homes = taxbook.home(2013, LOANS, None, HOMES, VALUES, BILLS, PARAMS, "2013-03-01")
    sched, _ = mortgage.schedule(LOANS[LOANS["loan_id"] == "home"], None, None, "2013-12")
    interest = round(float(sched[sched["month"].str[:4] == "2013"]["interest"].sum()), 2)
    # the whole year's interest on the home's loan, not the other loan's, known from the schedule in March
    assert homes["mortgage_interest"] == (
        interest,
        "loan schedule",
        "the loan's schedule: the interest in the year's 12 payments",
    )
    assert 11_000 < interest < 12_000
    # the bill for the year, less its special charges, in the year it is billed
    assert homes["real_estate_tax"][:2] == (4_000.0, "tax bill")
    assert "the 2013 tax bill, as billed, less its special charges; it counts in 2013" in homes["real_estate_tax"][2]
    # a bill counts in the year it was paid, once its day is recorded: the 2012 bill paid in January 2013
    later = pd.concat([PARAMS, PARAMS.iloc[:1].assign(key="property_tax_paid:2012", value="2013-01-20")])
    paid_in_january = taxbook.home(2013, LOANS, None, HOMES, VALUES, BILLS, later, "2013-03-01")["real_estate_tax"]
    assert paid_in_january[0] == 7_000.0 and "the 2012, 2013 tax bill" in paid_in_january[2]
    assert "the year it was paid" in paid_in_january[2]
    both = pd.concat([later, PARAMS.iloc[:1].assign(key="property_tax_paid:2013", value="2014-01-20")])
    only_2012 = taxbook.home(2013, LOANS, None, HOMES, VALUES, BILLS, both, "2013-03-01")["real_estate_tax"]
    assert only_2012[0] == 3_000.0 and "the 2012 tax bill" in only_2012[2]
    assert taxbook.home(2013, LOANS, None, HOMES.iloc[:0], VALUES, BILLS, PARAMS, "2013-03-01") == {}

    # they stand ahead of the books' lines, and the return's working names them and drops the estimate
    had = taxbook.booked(2013, LINES, PARAMS, NONE, LINE_ITEMS, ACTIVITY, ACCOUNTS, HOUSE, homes)
    assert (had["mortgage_interest"], had["real_estate_tax"]) == (interest, 4_000.0)
    assert (
        had["sources"]["mortgage_interest"][0] == "loan schedule" and had["sources"]["ordinary_dividends"][0] == "books"
    )
    facts = pd.DataFrame(
        [
            {"year": "2013", "kind": "estimate", "key": "mortgage_interest", "person": "", "value": "5"},
            {"year": "2013", "kind": "estimate", "key": "other_income", "person": "", "value": "7"},
        ]
    ).assign(source_doc="", note="")
    parts = projection.working(2013, {}, None, facts, had)
    said = {(r["key"], r["part"]): r["amount"] for r in parts.to_dict("records")}
    assert said[("mortgage_interest", "loan schedule")] == interest and said[("real_estate_tax", "tax bill")] == 4_000
    assert ("mortgage_interest", "estimate") not in said and said[("other_income", "estimate")] == 7
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    i, _ = projection.inputs_for(2026, stubs_through(2), sales, facts.assign(year="2026"), None, None, None, had)
    assert (i["mortgage_interest"], i["real_estate_tax"]) == (interest, 4_000.0)


def test_interest_counts_up_to_the_debt_limit_by_the_average_balance():
    big = LOANS.iloc[:1].assign(principal="1000000")
    sched, _ = mortgage.schedule(big, None, None, "2013-12")
    counts, paid, payments, balance, limit = mortgage.interest_paid(sched, big, ["home"], 2013)
    assert (payments, limit) == (12, 1_000_000) and counts == paid  # older debt: within the higher limit
    newer = big.assign(originated="2018-06-15")
    sched, _ = mortgage.schedule(newer, None, None, "2019-12")
    counts, paid, payments, balance, limit = mortgage.interest_paid(sched, newer, ["home"], 2019)
    assert limit == 750_000 and balance > limit and counts == round(paid * limit / balance, 2)
    assert mortgage.interest_paid(sched, newer, ["home"], 2017) is None  # no payment that year
    detail = taxbook.home(2019, newer, None, HOMES, VALUES, BILLS.iloc[:0], PARAMS, "2019-03-01")["mortgage_interest"]
    assert f"{counts:,.0f} of {paid:,.0f} counts" in detail[2] and "counts on the first 750,000" in detail[2]


def test_a_figure_neither_booked_nor_estimated_is_last_years_until_it_is_changed():
    stubs = stubs_through(24)
    sales = pd.DataFrame(columns=["sale_date", "gain", "term"])
    rows = [
        ("2025", "input", "wages", "alex", "1000"),  # the return is in: its other figures can be carried
        ("2025", "input", "other_income", "", "300"),
        ("2025", "input", "charity", "", "50"),
        ("2025", "input", "mortgage_interest", "", "70"),
        ("2025", "input", "wi_exemptions", "", "3"),  # the household's people say this, not last year
        ("2025", "input", "wi_subtractions", "", "40"),
        ("2025", "input", "nonrefundable_credits", "", "20"),  # credits and payments are not carried
        ("2025", "input", "estimated_payments", "", "90"),
        ("2026", "estimate", "charity", "", "60"),  # an estimate stands ahead of last year's
    ]
    facts = pd.DataFrame(rows, columns=["year", "kind", "key", "person", "value"]).assign(source_doc="")
    had = {
        "mortgage_interest": 80.0,
        "sources": {"mortgage_interest": ("books", "the books")},
    }  # so does the books' figure
    assert projection.carried(2026, facts, had) == {"other_income": 300.0, "wi_subtractions": 40.0}
    i, pos = projection.inputs_for(2026, stubs, sales, facts, booked=had)
    assert (i["other_income"], i["charity"], i["mortgage_interest"], i["wi_subtractions"]) == (300.0, 60.0, 80.0, 40.0)
    assert "estimated_payments" not in i and "wi_exemptions" not in i and not i.get("nonrefundable_credits")
    parts = projection.working(2026, pos, sales, facts, had)
    last = parts[parts["part"] == projection.LAST_YEAR].set_index("key")
    assert sorted(last.index) == ["other_income", "wi_subtractions"]
    assert last.loc["other_income", "detail"] == "the same as 2025's return, until you change it"
    # changing it on its line makes it an estimate, which then stands
    mine = pd.concat([facts, facts.iloc[[0]].assign(year="2026", kind="estimate", key="other_income", value="10")])
    assert projection.carried(2026, mine, had) == {"wi_subtractions": 40.0}
    # with no return for last year, nothing is carried
    assert projection.carried(2027, facts) == {}


def test_tuition_and_exemptions_are_booked_from_the_books_and_the_households_people():
    lines = pd.concat([LINES, pd.DataFrame([typed(8, "2026-07-01", "QUILL & INK", -9000.0, "hobby")])])
    params = pd.concat(
        [PARAMS, pd.DataFrame([{"jurisdiction": "household", "key": "tax_tuition_line_items", "value": "hobby"}])]
    ).fillna("")
    folks = HOUSE.assign(birth_date=["", "2015-02-03"])  # the child's own Line Item is hobby
    had = taxbook.booked(2026, lines, params, NONE, LINE_ITEMS, ACTIVITY, ACCOUNTS, folks)
    low = taxdata.WI_PRIVATE_TUITION[0]
    assert had["wi_private_tuition"] == low and had["wi_exemptions"] == 2.0  # 9,000 paid for one child
    assert had["sources"]["wi_private_tuition"][0] == "books"
    assert had["sources"]["wi_exemptions"] == ("household", "1 adult and 1 child")
    stubs, sales = stubs_through(24), pd.DataFrame(columns=["sale_date", "gain", "term"])
    none = pd.DataFrame(columns=["year", "kind", "key", "person", "value", "source_doc"])
    i, pos = projection.inputs_for(2026, stubs, sales, none, booked=had)
    assert (i["wi_private_tuition"], i["wi_exemptions"]) == (low, 2.0)
    parts = projection.working(2026, pos, sales, none, had).set_index("key")
    each = taxdata.params(2026)["wi_exemption"]
    assert parts.loc["wi_exemptions", "amount"] == 2 * each  # the line's own figure, not the count
