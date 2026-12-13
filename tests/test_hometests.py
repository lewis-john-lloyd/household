import pandas as pd

from household import hometests, schema
from test_nudges import params

COLUMNS = list(schema.table(schema.LEDGER, "home_tests").columns)


def reading(date, test, result, location="", **more):
    row = dict.fromkeys(COLUMNS, "")
    return row | {"date": date, "property_id": "willow", "test": test, "result": result, "location": location} | more


def run(rows, today="2001-06-01", **settings):
    tests, kinds = hometests.readings(pd.DataFrame(rows, columns=COLUMNS), params(**settings), today)
    return tests, kinds.set_index("test")


def test_a_reading_is_judged_against_its_kinds_level_and_the_newest_says_when_it_is_due_again():
    tests, kinds = run(
        [
            reading("1999-01-10", "radon", "5.2", "basement"),
            reading("2000-01-10", "radon", "2.4", "basement", by="Acme Widgets", link="https://example.com/r"),
            reading("2000-01-10", "radon", "0.8", "upstairs"),
            reading("2000-05-01", "water_nitrate", "10"),
            reading("2000-05-01", "water_coliform", "Present"),
            reading("2000-05-01", "water_arsenic", "<2"),
        ]
    )
    got = {(r["test"], r["location"], r["date"]): r for r in tests.to_dict("records")}
    old, new = got[("radon", "basement", "1999-01-10")], got[("radon", "basement", "2000-01-10")]
    assert (old["verdict"], old["latest"], old["next_due"]) == ("act", "", "")  # 4 or more
    assert (new["verdict"], new["latest"], new["next_due"], new["due"]) == ("watch", "yes", "2002-01-10", "")
    assert (new["name"], new["unit"], new["level"], new["by"]) == ("Radon", "pCi/L", 4.0, "Acme Widgets")
    assert got[("radon", "upstairs", "2000-01-10")]["verdict"] == "ok"  # each place is its own series
    assert got[("water_nitrate", "", "2000-05-01")]["verdict"] == "ok"  # the limit is over 10, not at it
    bacteria = got[("water_coliform", "", "2000-05-01")]
    assert (bacteria["verdict"], bacteria["next_due"], bacteria["due"]) == ("act", "2001-05-01", "yes")
    arsenic = got[("water_arsenic", "", "2000-05-01")]
    assert (arsenic["verdict"], arsenic["next_due"]) == ("ok", "2005-05-01")  # below what the lab can detect
    assert kinds.at["radon", "every"] == 24 and kinds.at["radon", "source"].startswith("https://www.epa.gov/")
    assert (kinds.at["water_coliform", "found"], kinds.at["water_coliform", "own"]) == ("yes", "")


def test_a_kind_of_the_households_own_is_judged_once_it_has_a_level_and_a_setting_replaces_a_kinds_own():
    rows = [reading("2001-01-05", "bedroom_co2", "1200", unit="ppm"), reading("2001-01-05", "radon", "3")]
    tests, kinds = run(rows)
    mine = tests.set_index("test")
    assert (mine.at["bedroom_co2", "verdict"], mine.at["bedroom_co2", "name"]) == ("no level", "Bedroom co2")
    assert (mine.at["bedroom_co2", "unit"], mine.at["bedroom_co2", "next_due"]) == ("ppm", "")
    assert kinds.at["bedroom_co2", "own"] == "yes"
    tests, kinds = run(
        rows, home_test_level__bedroom_co2="1000", home_test_every__bedroom_co2="6", home_test_level__radon="2"
    )
    mine = tests.set_index("test")
    assert (mine.at["bedroom_co2", "verdict"], mine.at["bedroom_co2", "next_due"]) == ("act", "2001-07-05")
    assert mine.at["radon", "verdict"] == "act"  # at the household's 2, where the kind's own level is 4
    assert (kinds.at["radon", "own_level"], kinds.at["radon", "default_level"]) == ("yes", 4.0)
    assert kinds.at["radon", "says"].startswith("EPA")  # the kind's own words stay, for when the setting goes
    # a kind a setting names shows before it has a reading
    assert "attic_humidity" in run([], home_test_every__attic_humidity="12")[1].index


def test_the_latest_row_for_a_reading_stands_and_one_removed_takes_it_out():
    rows = [
        reading("2001-02-03", "radon", "9", "Basement"),
        reading("2001-02-03", "radon", "0.9", "basement"),  # the same reading, corrected
        reading("2001-03-01", "water_nitrate", "4"),
        reading("2001-03-01", "water_nitrate", "4", removed="yes"),
    ]
    tests, _ = run(rows)
    assert tests[["test", "result", "verdict"]].values.tolist() == [["radon", "0.9", "ok"]]
    assert hometests.said(tests.iloc[0].to_dict()) == "Radon, basement: 0.9 pCi/L on 2001-02-03"


def test_a_result_is_a_number_or_for_a_kind_that_is_found_or_not_present_or_absent():
    assert hometests.result_problem("<0.5") == "" and hometests.result_problem("12") == ""
    assert "must be a number" in hometests.result_problem("high")
    assert hometests.result_problem("absent", found=True) == ""
    assert hometests.result_problem("3", found=True) == "must be present or absent"
    # the last day of a month repeats on the last day
    assert run([reading("2000-02-29", "water_nitrate", "1")])[0].iloc[0]["next_due"] == "2001-02-28"


def test_a_test_of_the_households_own_keeps_its_name_and_arsenic_once_found_is_due_every_year():
    rows = [
        reading("2001-01-05", "kitchen_pm", "12", unit="ug/m3"),
        reading("2000-05-01", "water_arsenic", "3"),  # found: yearly from here
        reading("2000-05-01", "water_arsenic", "<1", "garden tap"),  # below what the lab detects: five years
    ]
    tests, kinds = run(rows, home_test_name__kitchen_pm="Kitchen PM 2.5", home_test_name__radon="Mine")
    got = {(r["test"], r["location"]): r for r in tests.to_dict("records")}
    assert got[("kitchen_pm", "")]["name"] == "Kitchen PM 2.5"
    assert kinds.at["radon", "name"] == "Radon"  # a kind's own name is not the household's to change
    assert got[("water_arsenic", "")]["next_due"] == "2001-05-01"
    assert got[("water_arsenic", "garden tap")]["next_due"] == "2005-05-01"
    assert (kinds.at["water_arsenic", "every"], kinds.at["water_arsenic", "every_found"]) == (60, 12)
    # each kind says when its figures were last read against its source, and what a setting emptied goes back to
    assert kinds.at["radon", "checked"] == hometests.CHECKED
    assert (kinds.at["radon", "default_level"], kinds.at["radon", "default_every"]) == (4.0, 24)
    assert (kinds.at["kitchen_pm", "default_level"], kinds.at["kitchen_pm", "checked"]) == ("", "")
