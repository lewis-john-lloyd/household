"""A fact about a thing is kept on that thing's record: read from there under the name the engine has always
asked by, and carried there from a ledger that kept it as a setting."""

import pandas as pd
import pytest

from household import editor, facts, jobs, records, schema, settings, sheets
from household.parsers import changes
from household.parsers.common import ParseError

AT = "2026-12-01T00:00:00+00:00"


def table(name, *rows):
    return pd.DataFrame(list(rows), columns=list(schema.table(schema.LEDGER, name).columns)).fillna("").astype(str)


def reader(**tables):
    return lambda name: tables[name] if name in tables else table(name)


def setting(key, value, source="web"):
    return {"year": "", "jurisdiction": "household", "key": key, "value": value, "source": source}


def record(kind, at=AT, **fields):
    rec = records.RECORDS[kind]
    return records.row(rec, fields, at)


ACCOUNTS = table(
    "accounts",
    {"account_id": "checking", "type": "checking"},
    {"account_id": "a_plan_old", "type": "workplace_plan", "shown_as": "a_plan", "legacy_ids": "old_plan, older_plan"},
    {"account_id": "card", "type": "credit_card", "transfer_payee": "ACME CARD PMT"},
)
LINE_ITEMS = table(
    "line_items",
    {"line_item": "food", "group": "living", "priority": "high"},
    {"line_item": "kids", "group": "family", "counts_as": "dcfsa, care", "offered": "yes"},
    {"line_item": "hobby", "group": "family", "offered": "yes"},
    {"line_item": "misc", "group": "living", "retired": "2026-01-01"},
    {"line_item": "kids", "group": "family", "counts_as": "care", "offered": "yes"},  # the later row stands
)


def test_a_record_stands_as_its_latest_row_and_a_removed_one_is_gone():
    rec = records.RECORDS["job_terms"]
    rows = table(
        "jobs",
        record("job_terms", person="alex", employer="Acme Widgets", match_rate="0.5"),
        record("job_terms", "2026-12-02T00:00:00+00:00", person="alex", employer="Acme Widgets", match_rate="50%"),
        record("job_terms", person="sam", employer="Acme Widgets", bonus_target="0.2"),
        record("job_terms", "2026-12-03T00:00:00+00:00", person="sam", employer="Acme Widgets", remove="yes"),
    )
    standing = records.in_force(rows, rec)
    assert standing[["person", "match_rate"]].values.tolist() == [["alex", "50%"]]
    assert records.lookup(rows, rec)[("alex", "Acme Widgets")]["match_rate"] == "50%"
    # a job is found by its employer however the stubs spell it, and its terms are its own
    assert jobs.terms(rows, "alex", "ACME WIDGETS, LLC")["match_rate"] == "50%"
    assert jobs.terms(rows, "alex", "Blue Pump Fuel") == {} and jobs.terms(rows, "sam", "Acme Widgets") == {}
    assert jobs.named(rows, "alex", "Acme") == "Acme Widgets" and jobs.named(rows, "sam", "Acme") == "Acme"
    # every record's table is its key, its fields, and the two columns that make it a record
    for r in records.RECORDS.values():
        assert schema.table(schema.LEDGER, r.table).columns == r.columns


def test_a_records_values_are_held_to_their_kinds():
    rec = records.RECORDS["job_terms"]
    good = {"person": "alex", "employer": "Acme Widgets", "match_rate": "50%", "ended": "2026-06-30"}
    assert records.problems(rec, good) == []
    bad = {"person": "Alex B", "employer": "", "match_rate": "half", "ended": "June", "remove": "TRUE"}
    assert records.problems(rec, bad) == [
        "person 'Alex B' is not a name (lower case letters, digits and _)",
        "employer is empty",
        "ended 'June' is not a date (YYYY-MM-DD)",
        "match_rate 'half' is not a share (0.5, or 50%)",
        "remove must be yes",
    ]
    word = records.RECORDS["line_item_word"]
    assert records.problems(word, {"source": "shop", "word": "toys", "line_item": "kids"}) == [
        "source must be one of bank, store"
    ]


def test_facts_on_records_are_read_under_the_names_the_engine_asks_by():
    read = reader(
        accounts=ACCOUNTS,
        line_items=LINE_ITEMS,
        types=table("types", record("type", type="hobby", asks="yes"), record("type", type="petrol", asks="no")),
        line_item_words=table(
            "line_item_words",
            record("line_item_word", source="bank", word="groceries", line_item="food"),
            record("line_item_word", source="store", word="toys_games", line_item="kids"),
        ),
        people=table(
            "people",
            {"person_id": "alex", "name": "Alex", "role": "adult", "recorded_at": "1", "email": "alex@example.com"},
            {"person_id": "sam", "name": "Sam", "role": "adult", "recorded_at": "1"},
        ),
        securities=table("securities", {"symbol": "Acme 500 Index", "proxy": "VFIAX"}),
        home_test_kinds=table(
            "home_test_kinds",
            record("home_test_kind", test="bedroom_co2", name="Bedroom CO2", level="1000", every="12"),
        ),
        loan_parts=table(
            "loan_parts",
            {"loan_id": "home_loan", "line_item": "misc", "kind": "interest", "recorded_at": "1"},
            {"loan_id": "home_loan", "line_item": "household", "kind": "principal", "recorded_at": "1"},
            {"loan_id": "home_loan", "line_item": "gifts", "kind": "escrow", "amount": "50", "recorded_at": "1"},
            {
                "loan_id": "home_loan",
                "from_month": "2027-01",
                "line_item": "gifts",
                "kind": "escrow",
                "amount": "60",
                "recorded_at": "1",
            },
            {
                "loan_id": "home_loan",
                "from_month": "2027-01",
                "line_item": "gifts",
                "kind": "escrow",
                "amount": "70",
                "recorded_at": "2",
            },
        ),
        property_tax_payments=table(
            "property_tax_payments", record("tax_paid", property_id="home", tax_year="2026", paid="2027-01-15")
        ),
        grants=table("grants", record("grant_about", grant_id="G-1", person="alex", grant_price="20")),
    )
    assert facts.as_settings(read) == {
        "account_renamed:a_plan_old": "a_plan",
        "legacy_account:old_plan": "a_plan_old",
        "legacy_account:older_plan": "a_plan_old",
        "transfer_payee:card": "ACME CARD PMT",
        "tax_care_categories": "kids",
        "owners": "kids, hobby",
        "retired_categories": "misc@2026-01-01",
        "owned_types": "hobby",
        "types": "petrol",
        "bank_word:groceries": "food",
        "store_word:toys_games": "kids",
        "alert_recipient:alex": "alex@example.com",
        "price_proxy:acme_500_index": "VFIAX",
        "home_test_name:bedroom_co2": "Bedroom CO2",
        "home_test_level:bedroom_co2": "1000",
        "home_test_every:bedroom_co2": "12",
        "loan_split:home_loan": "misc=interest, household=principal, gifts=50; from 2027-01: gifts=70",
        "property_tax_paid:2026": "2027-01-15",
        "grant_price:g_1": "20",
    }
    # read with the settings they stand over what a setting of the name still says, and are never taken for one
    kept = pd.DataFrame([setting("target_refund", "2000"), setting("owners", "food")])
    both = facts.with_records(kept, read)
    assert settings.household(both)["owners"] == "kids, hobby" and settings.household(both)["target_refund"] == "2000"
    assert facts.kept(both).astype(str).equals(kept.astype(str))
    assert settings.check(both)[0][0] == "owners"  # the stale setting is said
    assert facts.with_records(kept, reader()).equals(kept)  # a ledger with no record yet reads as it always did
    assert set(editor.parameters(both)["key"]) == set(settings.SETTINGS) | {"owners"}


def test_a_ledger_that_kept_a_fact_as_a_setting_has_it_carried_to_the_record_and_the_setting_cleared():
    params = pd.DataFrame(
        [
            setting("target_refund", "2000"),
            setting("account_renamed:a_plan_old", "a_plan"),
            setting("legacy_account:old_plan", "a_plan_old"),
            setting("transfer_payee:card", "ACME CARD PMT"),
            setting("account_renamed:nowhere", "somewhere"),
            setting("dcfsa_categories", "kids"),
            setting("tax_care_categories", "kids, hobbies"),
            setting("owners", "kids, hobby"),
            setting("retired_categories", "misc, food@2026-06-01"),
            setting("owned_from", "2026-01-01"),
            setting("types", "petrol"),
            setting("owned_types", "hobby"),
            setting("bank_word:groceries", "food"),
            setting("alert_recipient:alex", "alex@example.com"),
            setting("alert_recipient:partner", "partner@example.com"),
            setting("price_proxy:acme_500_index", "VFIAX"),
            setting("home_test_name:bedroom_co2", "Bedroom CO2"),
            setting("home_test_level:bedroom_co2", "1000"),
            setting("loan_split:home_loan", "misc=interest, household=principal, gifts=50; from 2027-01: gifts=70"),
            setting("property_tax_paid:2026", "2027-01-15"),
            setting("grant_price:g_1", "20"),
            setting("match_rate:alex", "0.5"),
            setting("bonus_target:alex", "0.2"),
            setting("payplan_max_deferral:sam", "0.75"),
            setting("bank_word:gone", ""),  # cleared already: nothing to carry
        ]
    )
    ledger = dict(
        parameters=params,
        accounts=ACCOUNTS.assign(shown_as="", transfer_payee="", legacy_ids=""),
        line_items=table(
            "line_items",
            {"line_item": "food", "group": "living", "priority": "high"},
            {"line_item": "kids", "group": "family"},
            {"line_item": "hobby", "group": "family"},
            {"line_item": "misc", "group": "living"},
        ),
        people=table("people", {"person_id": "alex", "name": "Alex", "role": "adult", "recorded_at": "1"}),
        holdings=table("holdings", {"as_of": "2026-01-01", "account_id": "a_plan_old", "symbol": "Acme 500 Index"}),
        property_taxes=table("property_taxes", {"tax_year": "2026", "property_id": "home"}),
        vest_schedule=table("vest_schedule", {"grant_id": "G-1", "vest_date": "2027-01-01", "shares": "10"}),
        paystubs=table(
            "paystubs",
            {"pay_date": "2026-11-01", "person": "alex", "employer": "Blue Pump Fuel", "stub_id": "s1"},
            {"pay_date": "2026-12-01", "person": "alex", "employer": "Acme Widgets", "stub_id": "s2"},
        ),
    )
    rows, moved, left = facts.move(reader(**ledger), AT, today="2026-12-28")
    assert left == [
        "account_renamed:nowhere = somewhere: nowhere is not an account",
        "tax_care_categories named hobbies, which is no Line Item: not carried over",
        "alert_recipient:partner: partner is not in the household's people; add them, then their address",
        "payplan_max_deferral:sam: sam has no pay stub to say which job this is",
    ]
    assert len(moved) == 11
    # written, the ledger reads as it did before, from the records now
    after = {
        name: pd.concat([ledger.get(name, table(name)), table(name, *found)], ignore_index=True)
        for name, found in rows.items()
    }
    read = reader(**{**ledger, **after})
    now = facts.as_settings(read)
    assert {k: now[k] for k in ("account_renamed:a_plan_old", "legacy_account:old_plan", "transfer_payee:card")} == {
        "account_renamed:a_plan_old": "a_plan",
        "legacy_account:old_plan": "a_plan_old",
        "transfer_payee:card": "ACME CARD PMT",
    }
    assert (now["dcfsa_categories"], now["tax_care_categories"], now["owners"]) == ("kids", "kids", "kids, hobby")
    assert now["retired_categories"] == "food@2026-06-01, misc@2026-01-01"  # one with no day takes the cutover's
    assert (now["types"], now["owned_types"], now["bank_word:groceries"]) == ("petrol", "hobby", "food")
    assert now["alert_recipient:alex"] == "alex@example.com" and now["price_proxy:acme_500_index"] == "VFIAX"
    assert now["loan_split:home_loan"] == "misc=interest, household=principal, gifts=50; from 2027-01: gifts=70"
    assert (now["property_tax_paid:2026"], now["grant_price:g_1"]) == ("2027-01-15", "20")
    # a job's terms go to the job the person's latest stub names
    terms = jobs.terms(after["jobs"], "alex", "Acme Widgets")
    assert (terms["match_rate"], terms["bonus_target"]) == ("0.5", "0.2")
    # each setting carried is cleared, and what could not be carried stays to be said
    kept = settings.household(after["parameters"])
    assert kept["target_refund"] == "2000" and kept["owned_from"] == "2026-01-01"
    assert [k for k, v in kept.items() if v and k.split(":")[0] in settings.MOVED] == [
        "account_renamed:nowhere",
        "alert_recipient:partner",
        "payplan_max_deferral:sam",
    ]
    assert after["parameters"].iloc[-1]["source"] == "kept on its record 2026-12-28"
    # nothing is left to do the second time, but for what it could not do the first
    again, said, still = facts.move(read, AT, today="2026-12-28")
    assert said == [] and len(still) == 3 and again == {}


def test_an_election_kept_as_a_setting_goes_to_the_job_that_pays_the_vests():
    from test_projection import stubs_through, vest_stub

    stubs = pd.concat([stubs_through(10), pd.DataFrame(vest_stub("2026-05-15", "v1", rate=0.22))], ignore_index=True)
    params = pd.DataFrame([setting("vest_rate:2026-06-01", "31.25"), setting("vest_rate:soon", "0.3")])
    rows, moved, left = facts.move(reader(parameters=params, paystubs=stubs), AT, today="2026-12-28")
    assert jobs.elections(table("supplemental_elections", *rows["supplemental_elections"])) == {
        ("alex", "Acme"): [("2026-06-01", 0.3125)]
    }
    assert moved == ["supplemental_elections: the election of 2026-06-01 kept with alex's job at Acme"]
    assert left == ["vest_rate:soon: soon is not a day"]
    # with no stub to say whose it is, it stays where it is and is said
    rows, moved, left = facts.move(reader(parameters=params), AT)
    assert moved == [] and "vest_rate:2026-06-01: no job's stubs show a vest or a bonus" in left[0]


def doc(*edits):
    import json

    return json.dumps(
        {
            "format": "household_changes",
            "version": 1,
            "created_at": "2026-12-01T00:00:00Z",
            "base_run": "r",
            "edits": list(edits),
        }
    )


def test_the_views_edit_a_record_whole_and_one_changed_since_is_refused():
    job = {"kind": "job_terms", "person": "alex", "employer": "Acme Widgets"}
    blank = {f: "" for f in records.RECORDS["job_terms"].fields}
    new = changes.parse(doc(job | {"match_rate": "50%", "bonus_target": "0.2", "was": None}))
    new.check(reader())
    assert new.tables["jobs"][["person", "employer", "match_rate", "bonus_target", "removed"]].values.tolist() == [
        ["alex", "Acme Widgets", "50%", "0.2", ""]
    ]
    assert new.notes[1] == "job alex Acme Widgets: match_rate 50%, bonus_target 0.2"
    stands = reader(jobs=table("jobs", record("job_terms", person="alex", employer="Acme Widgets", match_rate="50%")))
    # held against the record as the page read it
    seen = blank | {"match_rate": "50%"}
    changes.parse(doc(job | {"match_rate": "1", "was": seen})).check(stands)
    with pytest.raises(ParseError, match="changed in the ledger since you edited it"):
        changes.parse(doc(job | {"match_rate": "1", "was": blank | {"match_rate": "0.25"}})).check(stands)
    with pytest.raises(ParseError, match="is new in the change set, but the ledger already has it"):
        changes.parse(doc(job | {"match_rate": "1", "was": None})).check(stands)
    with pytest.raises(ParseError, match="match_rate 'lots' is not a share"):
        changes.parse(doc(job | {"match_rate": "lots", "was": None}))
    gone = changes.parse(doc(job | {"remove": "yes", "was": seen}))
    assert gone.tables["jobs"]["removed"].tolist() == ["TRUE"] and gone.notes[1] == "job alex Acme Widgets: removed"
    # an election is its job's, from its day
    election = {"kind": "election", "person": "alex", "employer": "Acme Widgets", "effective": "2026-06-01"}
    made = changes.parse(doc(election | {"rate": "31.25%", "was": None}))
    assert jobs.elections(made.tables["supplemental_elections"]) == {("alex", "Acme Widgets"): [("2026-06-01", 0.3125)]}


def test_a_loans_parts_are_kept_as_rows_a_step_replaced_whole():
    loans = table("loans", {"loan_id": "home_loan"})
    opening = {
        "kind": "loan_split",
        "loan_id": "home_loan",
        "from_month": "",
        "parts": "misc=interest, household=principal, gifts=50",
    }
    first = changes.parse(doc(opening))
    first.check(reader(loans=loans))
    assert first.tables["loan_parts"][["line_item", "kind", "amount"]].values.tolist() == [
        ["misc", "interest", ""],
        ["household", "principal", ""],
        ["gifts", "escrow", "50"],
    ]
    later = {"kind": "loan_split", "loan_id": "home_loan", "from_month": "2027-01", "parts": "gifts=70"}
    step = changes.parse(doc(later)).tables["loan_parts"]
    back = (
        changes.parse(doc(later | {"parts": ""})).tables["loan_parts"].assign(recorded_at="2026-12-02T00:00:00+00:00")
    )
    assert back[["kind", "line_item"]].values.tolist() == [["removed", ""]]
    both = pd.concat([first.tables["loan_parts"], step], ignore_index=True)
    text = lambda rows: facts.split_text(facts.loan_parts(rows)["home_loan"])  # noqa: E731
    assert text(both) == "misc=interest, household=principal, gifts=50; from 2027-01: gifts=70"
    assert text(pd.concat([both, back], ignore_index=True)) == "misc=interest, household=principal, gifts=50"
    for wrong, why in (
        (opening | {"parts": "gifts=50"}, "the opening split names interest and principal once each"),
        (later | {"parts": "misc=interest, gifts=70"}, "a later step gives the escrow parts alone"),
        (opening | {"parts": ""}, "the opening split can be changed, not taken back"),
        (later | {"from_month": "January"}, "from_month 'January' is not a month"),
        (later | {"parts": "gifts"}, "parts must be line_item=interest"),
    ):
        with pytest.raises(ParseError, match=why):
            changes.parse(doc(wrong))
    with pytest.raises(ParseError, match="no loan home_loan"):
        changes.parse(doc(later)).check(reader())


def test_a_line_item_and_an_account_carry_their_own_facts_through_an_edit():
    was = {"group": "family", "priority": "", "counts_as": "care", "offered": "yes", "retired": ""}
    edit = {"kind": "line_item", "line_item": "kids", "group": "family", "counts_as": "dcfsa, care", "was": was}
    result = changes.parse(doc(edit))
    assert result.tables["line_items"].values.tolist() == [["kids", "family", "", "dcfsa, care", "yes", ""]]
    assert result.notes[1].endswith("counts as dcfsa, care")
    for field, value, why in (
        ("counts_as", "lunch", "counts_as 'lunch' is not one of dcfsa"),
        ("offered", "maybe", "offered must be yes, no or empty"),
        ("retired", "last year", "retired 'last year' is not a date"),
    ):
        with pytest.raises(ParseError, match=why):
            changes.parse(doc(edit | {field: value}))
    seen = {f: "" for f in changes.WAS_FIELDS["account"]} | {"type": "workplace_plan", "legacy_ids": "old_plan"}
    account = {
        "kind": "account",
        "account_id": "a_plan_old",
        "type": "workplace_plan",
        "shown_as": "a_plan",
        "was": seen,
    }
    named = changes.parse(doc(account))
    named.check(
        reader(
            accounts=table("accounts", {"account_id": "a_plan_old", "type": "workplace_plan", "legacy_ids": "old_plan"})
        )
    )
    row = named.tables["accounts"].iloc[0]
    assert (row["shown_as"], row["legacy_ids"]) == ("a_plan", "old_plan")  # what the edit does not name rides along
    with pytest.raises(ParseError, match="shown_as checking is already an account"):
        changes.parse(doc(account | {"shown_as": "checking"})).check(reader(accounts=ACCOUNTS))


def test_the_views_are_given_every_record_a_row_a_field_and_only_true_settings_as_settings():
    read = reader(
        jobs=table("jobs", record("job_terms", person="alex", employer="Acme Widgets", match_rate="50%")),
        loan_parts=table(
            "loan_parts",
            {"loan_id": "home_loan", "line_item": "misc", "kind": "interest", "recorded_at": "1"},
            {"loan_id": "home_loan", "line_item": "household", "kind": "principal", "recorded_at": "1"},
            {
                "loan_id": "home_loan",
                "from_month": "2027-01",
                "line_item": "gifts",
                "kind": "escrow",
                "amount": "70",
                "recorded_at": "1",
            },
        ),
    )
    assert editor.record_fields(read).values.tolist() == [
        ["job_terms", "alex|Acme Widgets", "person", "alex"],
        ["job_terms", "alex|Acme Widgets", "employer", "Acme Widgets"],
        ["job_terms", "alex|Acme Widgets", "match_rate", "50%"],
        ["loan_split", "home_loan|", "loan_id", "home_loan"],
        ["loan_split", "home_loan|", "from_month", ""],
        ["loan_split", "home_loan|", "parts", "misc=interest, household=principal"],
        ["loan_split", "home_loan|2027-01", "loan_id", "home_loan"],
        ["loan_split", "home_loan|2027-01", "from_month", "2027-01"],
        ["loan_split", "home_loan|2027-01", "parts", "gifts=70"],
    ]
    # a setting that became a fact and was cleared is no longer listed, nor is its history; a true one is
    params = pd.DataFrame(
        [setting("bank_word:groceries", "food"), setting("bank_word:groceries", ""), setting("target_refund", "2000")]
    )
    listed = editor.parameters(params)
    assert "bank_word:groceries" not in set(listed["key"])
    assert listed.set_index("key").at["target_refund", "kind"] == "number"
    assert editor.parameter_history(params)["key"].tolist() == ["target_refund"]


def test_a_setting_whose_value_is_not_of_its_fields_kind_stays_a_setting_and_is_said():
    params = pd.DataFrame(
        [
            setting("match_rate:alex", "half"),
            setting("bonus_target:alex", "0.2"),
            setting("alert_recipient:alex", "alex at example"),
            setting("price_proxy:acme_500_index", "not a ticker"),
            setting("account_renamed:card", "checking"),  # another account's id
            setting("retired_categories", "food@soon"),
            setting("types", "petrol, Not A Name"),
            setting("bank_word:a|b", "food"),
            setting("grant_price:g_1", "cheap"),
        ]
    )
    ledger = dict(
        parameters=params,
        accounts=ACCOUNTS.assign(shown_as="", transfer_payee="", legacy_ids=""),
        line_items=table("line_items", {"line_item": "food", "group": "living"}),
        people=table("people", {"person_id": "alex", "name": "Alex", "role": "adult", "recorded_at": "1"}),
        holdings=table("holdings", {"as_of": "2026-01-01", "account_id": "checking", "symbol": "Acme 500 Index"}),
        vest_schedule=table("vest_schedule", {"grant_id": "G-1", "vest_date": "2027-01-01", "shares": "10"}),
        paystubs=table(
            "paystubs", {"pay_date": "2026-12-01", "person": "alex", "employer": "Acme Widgets", "stub_id": "s"}
        ),
    )
    rows, moved, left = facts.move(reader(**ledger), AT, today="2026-12-28")
    assert left == [
        "account_renamed:card = checking: checking is another account",
        "retired_categories named food ended on soon, which is not a day: not carried over",
        "types named not a name, which is not a name a type can have: not carried over",
        "bank_word:a|b = food: word can't have a | in it",
        "alert_recipient:alex = alex at example: is not one email address",
        "price_proxy:acme_500_index = not a ticker: is not a ticker (VFIAX, NYSEARCA:BND)",
        "grant_price:g_1 = cheap: is not an amount",
        "match_rate:alex = half: is not a share (0.5, or 50%)",
    ]
    # what did read is carried, and only its settings are cleared: the rest stay set to be put right
    assert [(r["person"], r["bonus_target"], r["match_rate"]) for r in rows["jobs"]] == [("alex", "0.2", "")]
    assert [r["type"] for r in rows["types"]] == ["petrol"]
    assert sorted(r["key"] for r in rows["parameters"]) == ["bonus_target:alex", "retired_categories", "types"]
    assert set(rows) == {"jobs", "types", "parameters"}


def test_a_records_field_that_has_held_more_than_one_value_has_a_history_and_one_that_has_not_has_none():
    job = {"person": "alex", "employer": "Acme Widgets"}
    jobs_ = table(
        "jobs",
        record("job_terms", "2026-01-05T00:00:00+00:00", **job, match_rate="0.5", bonus_target="0.1"),
        record("job_terms", "2026-03-09T00:00:00+00:00", **job, match_rate="0.5", bonus_target="0.2"),
        record("job_terms", "2026-06-01T00:00:00+00:00", **job, match_rate="0.5", bonus_target="0.2", remove="yes"),
        record("job_terms", "2026-01-05T00:00:00+00:00", person="sam", employer="Quill & Ink", match_rate="1"),
    )
    got = editor.record_history(reader(jobs=jobs_))
    assert got.values.tolist() == [
        # the match was said once and then taken out with the record; the bonus changed on the way
        ["job_terms", "alex|Acme Widgets", "match_rate", 1, "0.5", "2026-01-05"],
        ["job_terms", "alex|Acme Widgets", "match_rate", 2, "", "2026-06-01"],
        ["job_terms", "alex|Acme Widgets", "bonus_target", 1, "0.1", "2026-01-05"],
        ["job_terms", "alex|Acme Widgets", "bonus_target", 2, "0.2", "2026-03-09"],
        ["job_terms", "alex|Acme Widgets", "bonus_target", 3, "", "2026-06-01"],
    ]
    assert editor.record_history(reader()).empty


def test_a_plan_that_converts_after_tax_money_is_said_on_the_job_that_makes_such_contributions():
    stub = {"person": "alex", "kind": "post_tax", "stub_line": "401k After-Tax", "amount": "50"}
    stubs = table(
        "paystubs",
        {**stub, "pay_date": "2026-03-01", "employer": "Blue Pump Fuel", "stub_id": "s1"},
        {**stub, "pay_date": "2026-11-01", "employer": "Acme Widgets", "stub_id": "s2"},
        {"pay_date": "2026-12-01", "person": "sam", "employer": "Quill & Ink", "stub_id": "s3", "kind": "income"},
    )
    said = pd.DataFrame([setting("after_tax_401k_converts_to_roth", "TRUE")])
    rows, moved, left = facts.move(reader(parameters=said, paystubs=stubs), AT, today="2026-12-28")
    assert moved == ["jobs: alex at Acme Widgets: its plan converts after-tax money to Roth"] and not left
    assert [(r["person"], r["employer"], r["after_tax_to_roth"]) for r in rows["jobs"]] == [
        ("alex", "Acme Widgets", "yes")
    ]
    assert [r["key"] for r in rows["parameters"]] == ["after_tax_401k_converts_to_roth"]
    # with no such stub there is no job to say it of: it stays, and is said; a FALSE is what nothing said reads as
    rows, moved, left = facts.move(reader(parameters=said), AT, today="2026-12-28")
    assert not rows and left == [
        "after_tax_401k_converts_to_roth: no pay stub shows after-tax 401(k) contributions to say whose plan this is"
    ]
    no = pd.DataFrame([setting("after_tax_401k_converts_to_roth", "FALSE")])
    rows, moved, left = facts.move(reader(parameters=no, paystubs=stubs), AT, today="2026-12-28")
    assert set(rows) == {"parameters"} and not left


class FakeSheet:
    """A spreadsheet of one tab, for the header check."""

    title = "ledger"

    def __init__(self, header, rows, beside=(), wide=None):
        self.header, self.rows, self.wrote, self.beside = list(header), rows, None, list(beside)
        self.wide, self.asked = len(header) if wide is None else wide, None

    def worksheets(self):
        return [type("W", (), {"title": "people", "id": 1, "col_count": self.wide})()]

    def values_batch_get(self, ranges, params=None):
        if ranges[0].endswith("!1:2"):
            return {"valueRanges": [{"values": [self.header] + self.rows}]}
        self.asked = ranges[0]
        return {"valueRanges": [{"values": self.beside}]}

    def batch_update(self, body):
        pass

    def values_batch_update(self, body):
        self.wrote = body["data"][0]["values"][0]


def test_a_ledger_table_that_gained_columns_at_its_end_takes_them_with_its_rows_left_alone():
    people = schema.table(schema.LEDGER, "people")
    old = people.columns[:-1]
    sheet = FakeSheet(old, [["alex", "Alex", "adult"]])
    assert sheets.ensure_tables(sheet, [people]) == [] and tuple(sheet.wrote) == people.columns
    assert sheet.asked is None  # the tab's grid ends at its header: nothing can be beside it, and nothing is asked
    # any other difference is still refused: the ledger's data is never moved under new names
    moved = FakeSheet(("name", "person_id", *old[2:]), [["Alex", "alex", "adult"]])
    with pytest.raises(sheets.SchemaMismatch):
        sheets.ensure_tables(moved, [people])
    # a cell someone left beside the table would be read as the new column: said, and nothing written
    stray = FakeSheet(old, [["alex", "Alex", "adult"]], beside=[[], ["a note"]], wide=26)
    with pytest.raises(sheets.SchemaMismatch, match="row 3 has a value to the right of"):
        sheets.ensure_tables(stray, [people])
    assert stray.wrote is None and stray.asked == f"'people'!{sheets._column(len(old) + 1)}2:Z"
    clear = FakeSheet(old, [["alex", "Alex", "adult"]], beside=[[], [""]], wide=26)
    assert sheets.ensure_tables(clear, [people]) == [] and tuple(clear.wrote) == people.columns
    assert [sheets._column(n) for n in (1, 26, 27, 52, 53)] == ["A", "Z", "AA", "AZ", "BA"]
    # and until the header is written a read gives the new column blank
    book = type("B", (), {"rows": lambda self, name: [list(old), ["alex", "Alex", "adult"]]})()
    assert sheets.read_table(book, people)["email"].tolist() == [""]
