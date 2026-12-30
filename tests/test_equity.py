"""The Equity page's tables, from made-up grants: what is granted, vested and still to vest, its value, and the
shares held."""

import pandas as pd

from household import equity, schema


def schedule(*rows):
    cols = list(schema.table(schema.LEDGER, "vest_schedule").columns)
    return pd.DataFrame([dict(zip(cols, r)) for r in rows], columns=cols)


TODAY = "2026-11-13"
# an RSU vesting 10 shares a quarter for two years, and an option over 20 shares at 40 a share in two tranches
SCHED = schedule(
    *[
        ("g1", "2025-02-25", "ACME", "RSU", "", "", f"{d}", "10", "d1")
        for d in (
            "2025-05-25",
            "2025-08-25",
            "2025-11-25",
            "2026-02-25",
            "2026-05-25",
            "2026-08-25",
            "2026-11-25",
            "2027-02-25",
        )
    ],
    ("o1", "2026-01-10", "ACME", "OPTION", "40", "2036-01-10", "2026-07-10", "10", "d2"),
    ("o1", "2026-01-10", "ACME", "OPTION", "40", "2036-01-10", "2027-07-10", "10", "d2"),
)
PRICES = pd.DataFrame([{"symbol": "ACME", "date": "2026-11-12", "priced_date": "", "close": "50", "source": "x"}])
VESTED = pd.DataFrame(
    [
        {
            "vest_date": "2026-08-25",
            "grant_id": "g1",
            "award_date": "",
            "net_shares": "6",
            "fmv": "45",
            "deposit_date": "",
        }
    ]
)
LOTS = pd.DataFrame(
    [{"symbol": "ACME", "shares": "30", "basis": "1200"}, {"symbol": "WILLOW", "shares": "5", "basis": "10"}]
)


def test_each_grant_says_what_it_granted_vested_and_has_still_to_vest():
    g = equity.grants(SCHED, None, TODAY).set_index("grant_id")
    assert g.loc["g1", ["granted", "vested", "unvested", "next_vest", "last_vest"]].tolist() == [
        80.0,
        60.0,
        20.0,
        "2026-11-25",
        "2027-02-25",
    ]
    assert g.loc["g1", "grant_price"] == "" and g.loc["g1", "price_from"] == ""  # the award page gave none
    assert g.loc["o1", ["award_type", "grant_price", "price_from", "unvested"]].tolist() == [
        "OPTION",
        40.0,
        "award page",
        10.0,
    ]


def test_a_grants_own_record_says_whose_it_is_and_a_price_that_stands_in_for_the_award_pages():
    from household import facts, records

    record = records.RECORDS["grant_about"]
    about = pd.DataFrame(
        [
            records.row(record, {"grant_id": "g1", "grant_price": "30"}, "1"),
            records.row(
                record, {"grant_id": "o1", "person": "sam", "employer": "Blue Pump Fuel", "name": "Blue Pump"}, "1"
            ),
        ],
        columns=list(record.columns),
    )
    read = lambda name: about if name == "grants" else pd.DataFrame(columns=["jurisdiction", "key", "value"])  # noqa: E731
    params = facts.with_records(None, read)  # the price, read with the settings as the engine reads it
    g = equity.grants(SCHED, params, TODAY, about, ("alex", "Acme Widgets")).set_index("grant_id")
    assert g.loc["g1", ["grant_price", "price_from"]].tolist() == [30.0, "record"]
    # an option is whose its record says; a share award with no owner on record is the one vesting job's
    assert g.loc["o1", ["person", "employer", "name", "owner_from"]].tolist() == [
        "sam",
        "Blue Pump Fuel",
        "Blue Pump",
        "record",
    ]
    assert g.loc["g1", ["person", "employer", "owner_from"]].tolist() == ["alex", "Acme Widgets", "stubs"]
    # with no record and no one job that vests, a grant is no one's yet, and an option always is until it is said
    bare = equity.grants(SCHED, None, TODAY).set_index("grant_id")
    assert bare["person"].tolist() == [""] * len(bare) and bare["owner_from"].tolist() == [""] * len(bare)
    lone = equity.grants(SCHED, None, TODAY, None, ("alex", "Acme Widgets")).set_index("grant_id")
    assert lone.loc["o1", "person"] == "" and lone.loc["g1", "person"] == "alex"
    assert equity.grant_key("C-1234 A") == "c_1234_a"  # how a grant's price is asked for by name


def test_vesting_month_by_month_for_the_grants_lives_at_the_vests_value_then_the_latest_price():
    g = equity.grants(SCHED, None, TODAY)
    v = equity.vesting(SCHED, g, VESTED, PRICES, TODAY)
    assert list(v.columns) == equity.VEST_COLUMNS
    assert v["month"].min() == "2025-05" and v["month"].max() == "2027-07"  # the grants' whole lives
    aug = v[(v["month"] == "2026-08")].iloc[0]
    assert (aug["price"], aug["value"], aug["basis"]) == (45.0, 450.0, "vested")  # its vest's fair market value
    nov = v[(v["month"] == "2026-11")].iloc[0]
    assert (nov["price"], nov["value"], nov["basis"]) == (50.0, 500.0, "latest")
    option = v[(v["grant_id"] == "o1") & (v["month"] == "2027-07")].iloc[0]
    assert option["value"] == 100.0  # an option's 10 shares are worth the 10 a share the price is over its 40


def test_the_summary_values_the_shares_held_and_still_to_vest_at_the_latest_price():
    g = equity.grants(SCHED, None, TODAY)
    s = equity.summary(SCHED, g, LOTS, VESTED, PRICES).iloc[0]
    assert s[["symbol", "price", "price_date", "held", "basis", "value", "gain"]].tolist() == [
        "ACME",
        50.0,
        "2026-11-12",
        30.0,
        1200.0,
        1500.0,
        300.0,
    ]  # another symbol's lots are not the grants'
    assert s["unvested"] == 30.0 and s["unvested_value"] == 20 * 50 + 10 * 10  # the option's second tranche
    # a newer vest's fair market value is the price when no close is newer
    newer = pd.DataFrame([dict(VESTED.iloc[0], vest_date="2026-11-13", fmv="52")])
    assert equity.latest_price(PRICES, newer.assign(symbol="ACME"), "ACME") == (52.0, "2026-11-13")
    assert equity.latest_price(None, None, "ACME") == (None, "")


def test_no_grants_no_rows():
    empty = schedule()
    assert equity.grants(empty, None, TODAY).empty
    assert equity.vesting(empty, equity.grants(empty, None, TODAY), None, PRICES, TODAY).empty
    assert equity.summary(empty, equity.grants(empty, None, TODAY), LOTS, None, PRICES).empty


def test_a_share_award_with_no_owner_said_is_the_job_s_whose_stubs_most_lately_name_stock():
    from household import stage_compute

    def line(day, person, employer, item, amount, kind="income"):
        return {
            "pay_date": day,
            "person": person,
            "employer": employer,
            "kind": kind,
            "stub_line": item,
            "amount": amount,
        }

    stubs = pd.DataFrame(
        [
            line("2025-03-01", "alex", "Blue Pump Fuel", "Stock Unit Vest", "5000"),  # a job left behind
            line("2026-10-01", "alex", "Acme Widgets", "Restricted Stock Units", "6000"),
            line("2026-11-01", "alex", "Acme Widgets", "Regular Pay", "4000"),
            line("2026-12-01", "sam", "Quill & Ink", "Annual Bonus", "9000"),  # vest-sized, and no stock
            line("2026-12-05", "alex", "Acme Widgets", "Stock Unit Offset", "-6000"),
        ]
    )
    assert stage_compute._share_vesting_job(stubs) == ("alex", "Acme Widgets")
    assert stage_compute._share_vesting_job(stubs[stubs["person"] == "sam"]) is None
    assert stage_compute._share_vesting_job(stubs.iloc[0:0]) is None
    priced = pd.DataFrame({"symbol": ["ACME", ""], "price": [50.0, ""]})
    assert stage_compute._unpriced(priced) == "; 1 with no ticker, so no price"
    assert stage_compute._unpriced(priced.assign(price="")) == "; no price yet for ACME; 1 with no ticker, so no price"
    assert stage_compute._unpriced(priced.iloc[:1]) == ""
