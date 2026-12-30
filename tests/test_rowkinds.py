"""The edits that are one record of a ledger table (parsers/rowkinds.py), and how each record reads back."""

import json

import pandas as pd
import pytest

from household import allocation, house, mortgage, people, schema, settings
from household.parsers import ParseError, changes, schwab_awards
from household.parsers.rowkinds import vest_days, vest_shares

AT = "2001-02-03T04:05:06+00:00"


def change_set(*edits):
    return json.dumps(
        {"format": "household_changes", "version": 1, "created_at": AT, "base_run": "r1", "edits": list(edits)}
    )


def table(name, *records):
    columns = list(schema.table(schema.LEDGER, name).columns)
    return pd.DataFrame(list(records), columns=columns).astype(object).fillna("").astype(str)


def reader(**tables):
    return lambda name: tables.get(name, table(name))


def why(edit, **tables):
    with pytest.raises(ParseError) as refused:
        changes.parse(change_set(edit)).check(reader(**tables))
    return str(refused.value)


def test_each_kind_becomes_the_rows_of_its_table():
    result = changes.parse(
        change_set(
            {"kind": "account", "account_id": "card", "type": "credit_card", "owner": "alex", "closed": "2001-01-31"},
            {"kind": "loan", "loan_id": "acme_loan", "originated": "2000-01-15", "principal": "9000", "rate": "5"}
            | {"term_months": "60", "escrow": "40"},
            {"kind": "loan_event", "loan_id": "acme_loan", "date": "2001-01-10", "event": "prepayment", "amount": "50"},
            {"kind": "tax_bill", "property_id": "willow", "tax_year": "2000", "amount_due": "90", "credits": "5"},
            {"kind": "home_value", "property_id": "willow", "as_of": "2001-01-01", "value": "9000"},
            {"kind": "allocation", "weights": "stocks=80; SDT<stocks=100; bonds=20; BT<bonds=100"}
            | {"was": {"weights": "stocks=60; SDT<stocks=100; bonds=40; BT<bonds=100"}},  # the tree it replaces
        )
    )
    t = result.tables
    assert t["accounts"][["account_id", "type", "owner", "closed"]].values.tolist() == [
        ["card", "credit_card", "alex", "2001-01-31"]
    ]
    assert t["loans"].iloc[0].to_dict() == {
        "loan_id": "acme_loan",
        "lender": "",
        "originated": "2000-01-15",
        "principal": "9000",
        "rate": "5",
        "term_months": "60",
        "escrow": "40",
    }
    assert t["loan_events"][["date", "loan_id", "kind", "amount"]].values.tolist() == [
        ["2001-01-10", "acme_loan", "prepayment", "50"]
    ]
    bill = t["property_taxes"].iloc[0]
    assert (bill["tax_year"], bill["amount_due"], bill["lottery_credit"], bill["specials"]) == ("2000", "90", "5", "")
    assert t["property_values"][["as_of", "source", "value"]].values.tolist() == [["2001-01-01", "hand", "9000"]]
    # the whole tree, from the day it was saved
    assert t["allocation_targets"].values.tolist() == [
        ["2001-02-03", "stocks", "", "80"],
        ["2001-02-03", "SDT", "stocks", "100"],
        ["2001-02-03", "bonds", "", "20"],
        ["2001-02-03", "BT", "bonds", "100"],
    ]
    assert "account card: credit_card, closed 2001-01-31" in result.notes
    assert "allocation targets: stocks 80, bonds 20" in result.notes
    # held against the ledger: the home and the loan are there (the loan in this very change set)
    homes = table("properties", {"property_id": "willow"})
    targets = table(
        "allocation_targets",
        {"effective": "2000-01-01", "node": "stocks", "parent": "", "weight": "60"},
        {"effective": "2000-01-01", "node": "SDT", "parent": "stocks", "weight": "100"},
        {"effective": "2000-01-01", "node": "bonds", "parent": "", "weight": "40"},
        {"effective": "2000-01-01", "node": "BT", "parent": "bonds", "weight": "100"},
    )
    result.check(reader(properties=homes, allocation_targets=targets))


def test_values_are_checked_before_anything_is_written():
    bad = [
        ({"kind": "account", "account_id": "Card", "type": "piggy"}, ["account_id must be", "type must be one of"]),
        (
            {
                "kind": "loan",
                "loan_id": "l",
                "originated": "soon",
                "principal": "0",
                "rate": "50",
                "term_months": "1.5",
            },
            ["originated 'soon' is not a date", "principal must be", "rate must be", "term_months must be"],
        ),
        (
            {"kind": "loan_event", "loan_id": "l", "date": "2001-01-01", "event": "gift", "amount": "-5"},
            ["event must be one of", "amount must be above zero"],
        ),
        ({"kind": "tax_bill", "property_id": "willow", "tax_year": "01", "amount_due": ""}, ["tax_year", "amount_due"]),
        ({"kind": "home_value", "property_id": "willow", "as_of": "2001-01-01", "value": "x"}, ["value must be"]),
        ({"kind": "allocation", "weights": "stocks=80; bonds=30"}, ["add up to 110, not 100"]),
        ({"kind": "allocation", "weights": "stocks=100; SDT<funds=100"}, ["under a node that is not there: funds"]),
        ({"kind": "grant", "grant_id": "G1"}, ["missing award_date", "missing vests"]),
        (
            {"kind": "grant", "grant_id": "G1", "award_date": "2001-01-01", "symbol": "ACME", "award_type": "rsu"}
            | {"shares": "0", "first_vest": "2001-02-25", "vests": "500", "every_months": "2"},
            ["award_type must be", "shares must be", "vests must be", "every_months must be"],
        ),
    ]
    for edit, reasons in bad:
        with pytest.raises(ParseError) as refused:
            changes.parse(change_set(edit))
        for reason in reasons:
            assert reason in str(refused.value), (edit["kind"], reason)


def test_an_edit_is_held_against_the_ledger_as_it_stands():
    assert "no home willow" in why({"kind": "tax_bill", "property_id": "willow", "tax_year": "2000", "amount_due": "9"})
    assert "no loan acme_loan" in why(
        {"kind": "loan_event", "loan_id": "acme_loan", "date": "2001-01-10", "event": "recast", "amount": "50"}
    )
    # the views change weights: a node the targets in force do not have is refused
    seed = {"weights": allocation.as_text([(n, p, float(w)) for n, p, w in allocation.SEED])}
    assert "names other nodes than the targets in force" in why(
        {"kind": "allocation", "weights": "stocks=100", "was": seed}
    )
    # an account changed by someone else since the page read it
    held = table("accounts", {"account_id": "card", "type": "credit_card", "owner": "alex"})
    seen = {f: "" for f in changes.WAS_FIELDS["account"]} | {"type": "credit_card", "owner": "sam"}
    edit = {"kind": "account", "account_id": "card", "type": "credit_card", "closed": "2001-01-31", "was": seen}
    assert "changed in the ledger since you edited it (owner is 'alex')" in why(edit, accounts=held)
    assert "is new in the change set, but the ledger already has it" in why(edit | {"was": None}, accounts=held)
    changes.parse(change_set(edit | {"was": seen | {"owner": "alex"}})).check(reader(accounts=held))


def test_a_later_row_of_an_account_or_a_loan_replaces_the_earlier_one():
    rows = table(
        "accounts",
        {"account_id": "card", "type": "credit_card"},
        {"account_id": "checking", "type": "checking"},
        {"account_id": "card", "type": "credit_card", "closed": "2001-01-31"},
    )
    stands = schema.standing("accounts", rows)
    # the last row of an id, in the place its first row had
    assert stands[["account_id", "closed"]].values.tolist() == [["card", "2001-01-31"], ["checking", ""]]
    assert schema.standing("transactions", rows) is rows  # a table whose rows all stand is left alone
    # ingest holds a new row against the rows that stand, so a change back to an old value is a change
    back = table("accounts", {"account_id": "card", "type": "credit_card"})
    from household import inbox

    in_force = schema.standing("accounts", rows, schema.REPLACED_BY_KEY)
    assert len(inbox.fresh_rows(back, in_force, list(rows.columns))) == 1
    assert len(inbox.fresh_rows(back, rows, list(rows.columns))) == 0  # held against every row, it looked old


def test_a_loans_events_are_what_was_last_said_of_each():
    events = table(
        "loan_events",
        {"date": "2001-01-05", "loan_id": "acme_loan", "kind": "payment", "amount": "90"},
        {"date": "2001-01-05", "loan_id": "acme_loan", "kind": "payment", "amount": "10"},
        {"date": "2001-01-10", "loan_id": "acme_loan", "kind": "prepayment", "amount": "50"},
        {"date": "2001-02-10", "loan_id": "acme_loan", "kind": "prepayment", "amount": "70"},
        {"date": "2001-01-10", "loan_id": "acme_loan", "kind": "prepayment", "amount": "60"},  # corrected
        {"date": "2001-02-10", "loan_id": "acme_loan", "kind": "prepayment", "amount": ""},  # taken back
    )
    got = mortgage.events_in_force(events)
    assert got[["date", "kind", "amount"]].values.tolist() == [
        ["2001-01-05", "payment", "90"],
        ["2001-01-05", "payment", "10"],
        ["2001-01-10", "prepayment", "60"],
    ]
    assert mortgage.events_in_force(None).empty
    # the schedule counts the corrected extra principal once
    loan = {"loan_id": "acme_loan", "originated": "2000-11-15", "principal": "9000", "rate": "6", "term_months": "60"}
    sched, _ = mortgage.amortize(loan, events[events["kind"] != "payment"], "2001-03")
    assert sched.set_index("month").loc["2001-01", "extra_principal"] == 60.0
    assert sched.set_index("month").loc["2001-02", "extra_principal"] == 0.0


def test_a_bill_counts_in_the_year_it_was_paid_and_a_corrected_bill_stands():
    homes = table("properties", {"property_id": "willow", "purchased": "1999-01-01"})
    bills = table(
        "property_taxes",
        {"tax_year": "2000", "property_id": "willow", "amount_due": "90", "specials": "10"},
        {"tax_year": "2001", "property_id": "willow", "amount_due": "70"},
        {"tax_year": "2000", "property_id": "willow", "amount_due": "80", "specials": "10"},  # corrected
    )
    taxed = house.taxes(homes, table("property_values"), bills, "2002-06-01")
    assert taxed[["tax_year", "amount_due"]].values.tolist() == [["2000", 80.0], ["2001", 70.0]]
    assert house.tax_paid(taxed, 2000) == (70.0, "2000", "billed")  # with no day recorded, in its own year
    paid = house.paid_days({"property_tax_paid:2000": "2001-01-20", "property_tax_paid:2001": "", "target_refund": "1"})
    assert paid == {"2000": "2001-01-20"}
    assert house.tax_paid(taxed, 2000, paid) is None
    assert house.tax_paid(taxed, 2001, paid) == (140.0, "2000, 2001", "billed")


def test_the_allocation_tree_reads_as_one_line_and_back():
    nodes = [(n, p, float(w)) for n, p, w in allocation.SEED]
    text = allocation.as_text(nodes)
    assert text.startswith("stocks=82; us_stocks<stocks=75; ")
    assert allocation.from_text(text) == nodes
    assert len(text) < 500  # an edit's field holds it
    with pytest.raises(ValueError, match="named twice: stocks"):
        allocation.from_text("stocks=50; stocks=50")
    with pytest.raises(ValueError, match="is not node=weight"):
        allocation.from_text("stocks 100")


def test_a_grant_from_the_views_vests_on_its_days_and_a_removed_one_is_not_in_force():
    assert vest_days("2001-01-31", 4, 1) == ["2001-01-31", "2001-02-28", "2001-03-31", "2001-04-30"]
    assert vest_days("2001-11-25", 3, 3) == ["2001-11-25", "2002-02-25", "2002-05-25"]
    assert vest_shares(10, 3) == [3.333, 3.333, 3.334] and sum(vest_shares(48, 48)) == 48
    grant = {"kind": "grant", "grant_id": "G1", "award_date": "2001-01-01", "symbol": "ACME", "award_type": "RSU"}
    grant |= {"shares": "10", "first_vest": "2001-02-25", "vests": "4", "every_months": "3"}
    rows = changes.parse(change_set(grant)).tables["vest_schedule"].assign(doc_id="d1")
    assert rows[["vest_date", "shares"]].values.tolist() == [
        ["2001-02-25", "2.5"],
        ["2001-05-25", "2.5"],
        ["2001-08-25", "2.5"],
        ["2001-11-25", "2.5"],
    ]
    assert len(schwab_awards.in_force(rows)) == 4
    gone = changes.parse(change_set({"kind": "grant", "grant_id": "G1", "remove": "yes"})).tables["vest_schedule"]
    both = pd.concat([rows, gone.assign(doc_id="d2")], ignore_index=True)
    assert schwab_awards.in_force(both).empty  # its latest document says nothing vests


def test_settings_know_their_group_and_a_name_the_engine_does_not_read_is_said():
    assert set(settings.GROUP_OF) == set(settings.SETTINGS)  # every setting is in one group
    assert sum(len(names) for names in settings.GROUPS.values()) == len(settings.SETTINGS)
    assert set(settings.KIND) == set(settings.SETTINGS)  # and has a kind its value is held to
    assert not set(settings.MOVED) & set(settings.SETTINGS)  # a fact kept on a record is not also a setting
    params = pd.DataFrame(
        [
            {"year": "", "jurisdiction": "household", "key": k, "value": v, "source": source}
            for k, v, source in (
                ("tarhet_refund", "2000", ""),
                ("target_refund", "2000", ""),
                ("hsa_established", "January", ""),
                ("home_sale_cost_rate", "six", ""),
                ("retirement_plan_to_age", "old", ""),
                ("bank_word:food_dining", "food", ""),  # once a setting, now a fact on a record: said, not read past
                ("store_word:toys_games", "kids", settings.RECORD_SOURCE),  # as its record gives it: not a setting
                ("planned_supplemental_rate", "", ""),  # a retired setting left blank is not a problem
                ("birth_date:alex", "1970-06-01", ""),
            )
        ]
    )
    assert settings.check(params) == [
        ("tarhet_refund", "2000", "is not a setting the engine reads"),
        ("hsa_established", "January", "is not a date (YYYY-MM-DD)"),
        ("home_sale_cost_rate", "six", "is not a share (0.5, or 50%)"),
        ("retirement_plan_to_age", "old", "is not a number"),
        (
            "bank_word:food_dining",
            "food",
            "is kept on the Line Item's words, on Books, Line Items now, and could not be carried there: set it there",
        ),
        ("birth_date:alex", "1970-06-01", "is no longer read (birth dates are kept under Setup, Household): clear it"),
    ]
    household = settings.household(params)
    assert settings.words(household, settings.BANK_WORD) == {"food_dining": "food"}
    # a category renamed is followed by the words that named it
    aliases = pd.DataFrame([{"alias": "food", "line_item": "household", "note": ""}])
    assert settings.words(settings.household(settings.renamed(params, aliases)), settings.BANK_WORD) == {
        "food_dining": "household"
    }


def test_the_adults_and_birth_dates_come_from_the_households_people():
    folks = table(
        "people",
        {"person_id": "sam", "name": "Sam", "role": "adult", "birth_date": "1972-02-01", "recorded_at": "1"},
        {"person_id": "alex", "name": "Alex", "role": "adult", "birth_date": "", "recorded_at": "1"},
        {"person_id": "kit", "name": "Kit", "role": "child", "birth_date": "2001-02-03", "recorded_at": "1"},
    )
    assert people.adults(folks) == ("alex", "sam")
    assert people.birth_dates(folks) == {"sam": "1972-02-01", "kit": "2001-02-03"}
    assert people.adults(None) == () and people.birth_dates(None) == {}


def test_a_loans_split_can_change_from_a_month_and_each_payment_takes_the_parts_of_its_month():
    value = "interest=interest, misc=principal, household=30, hobby=10; from 2001-03: household=20, hobby=20"
    steps = mortgage.steps_of(value)
    assert [since for since, _ in steps] == ["", "2001-03"]
    assert steps[1][1] == [("interest", "interest"), ("misc", "principal"), ("household", 20.0), ("hobby", 20.0)]
    assert mortgage.split_parts(value) == steps[1][1]
    assert mortgage.parts_in(steps, "2001-02")[2:] == [("household", 30.0), ("hobby", 10.0)]
    # a step out of order, or one that names interest again, does not read
    assert mortgage.steps_of(value + "; from 2001-01: household=5") == []
    assert mortgage.steps_of("interest=interest, misc=principal; from 2001-03: household=interest") == []
    assert mortgage.steps_of("household=30") == []
    params = pd.DataFrame([{"year": "", "jurisdiction": "household", "key": "loan_split:acme_loan", "value": value}])
    assert mortgage.split_settings(params, "2001-01")["acme_loan"][2:] == [("household", 30.0), ("hobby", 10.0)]
    sched = pd.DataFrame(
        [
            {
                "month": m,
                "loan_id": "acme_loan",
                "interest": 40.0,
                "principal": 20.0,
                "extra_principal": 0.0,
                "escrow": 40.0,
            }
            for m in ("2001-02", "2001-03")
        ]
    )
    parts = mortgage.payment_parts(
        sched, mortgage.split_settings(params, "2001-03"), None, mortgage.split_steps(params)
    )
    escrow = parts[parts["kind"] == "escrow"].set_index(["month", "part"])["amount"].to_dict()
    assert escrow == {
        ("2001-02", "household"): 30.0,
        ("2001-02", "hobby"): 10.0,
        ("2001-03", "household"): 20.0,
        ("2001-03", "hobby"): 20.0,
    }
