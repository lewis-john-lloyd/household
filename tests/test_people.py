"""The household's people: who stands, how old, whose line item, and what in the list can't be used."""

from datetime import date

import pandas as pd

from household import people, schema

DAY = date(2020, 1, 1)


def table(*records):
    columns = list(schema.table(schema.LEDGER, "people").columns)
    return pd.DataFrame(list(records), columns=columns, dtype=object).fillna("")


def person(person_id, role, **more):
    return {"person_id": person_id, "name": person_id.title(), "role": role, "recorded_at": "1"} | more


PEOPLE = table(
    person("sam", "child", birth_date="2001-02-03"),
    person("alex", "adult"),
    person("partner", "adult", birth_date="1970-01-01"),
    person("sam", "Child", birth_date="2001-02-03", line_items="Kids, kids , hobby", recorded_at="2"),
    person("alex", "adult", removed="TRUE", recorded_at="3"),
    person("alex", "adult", recorded_at="4"),
)


def test_the_latest_row_for_a_person_stands_adults_first_and_a_removed_one_is_gone():
    got = people.in_force(PEOPLE)
    assert got.values.tolist() == [
        ["partner", "Partner", "adult", "1970-01-01", ""],
        ["alex", "Alex", "adult", "", ""],
        ["sam", "Sam", "child", "2001-02-03", "kids, hobby"],
    ]
    assert people.whose(got) == {"kids": "sam", "hobby": "sam"}
    gone = people.in_force(table(person("alex", "adult"), person("alex", "adult", removed="TRUE", recorded_at="2")))
    assert gone.values.tolist() == [] and gone.columns.tolist() == people.COLUMNS
    assert people.in_force(table()).columns.tolist() == people.COLUMNS


def test_age_is_whole_years_on_a_day_and_turns_on_the_birthday():
    assert people.age("2001-02-03", date(2014, 2, 2)) == 12
    assert people.age("2001-02-03", date(2014, 2, 3)) == 13
    assert people.age("2001-02-03", date(2001, 1, 1)) is None  # not born yet
    assert people.age("", DAY) is None
    assert people.age("soon", DAY) is None


def problems(*records):
    return people.problems(people.in_force(table(*records)), ["hobby", "kids"], DAY)


def test_what_cannot_be_used_is_said():
    assert problems(*PEOPLE.to_dict("records")) == []
    assert problems(person("partner", "guardian")) == ["Partner is guardian, not an adult or a child"]
    assert problems(person("sam", "child")) == ["Sam is a child with no birth date"]
    assert problems(person("sam", "child", birth_date="2030-01-01")) == ["Sam's birth date 2030-01-01 is still to come"]
    assert problems(person("sam", "child", birth_date="June")) == ["Sam's birth date June is not a date"]
    assert problems(
        person("alex", "adult", line_items="hobby, media"), person("partner", "adult", line_items="hobby")
    ) == [
        "Alex's line item media is not a category",
        "Alex and Partner both have the line item hobby: it can be one person's",
    ]
