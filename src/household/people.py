"""The household's people: who is in it, each an adult or a child, with a birth date and their own line items.

The household has always named its people in passing: the budget lines that are someone's own money, the
names on pay stubs. This table says it outright, so a rule that turns on a person (a child's age on the day
of care, say) has somewhere to read it. A person is an id, a name, a role, a birth date (a child's is
required, since the rules about children turn on age) and the line items that are theirs alone, which tie a
line filed under one of them (owners.py) to the person it was for. A line item is one person's: money two
people share is no one's own.

The ledger's people tab is append only: the latest row for a person_id stands, and one marked removed takes
the person out. Nothing is worked out from the list yet; compute publishes it and says what in it can't be
used.
"""

from datetime import date

import pandas as pd

ADULT, CHILD = "adult", "child"
ROLES = (ADULT, CHILD)
COLUMNS = ["person_id", "name", "role", "birth_date", "line_items"]


def line_items(text):
    """A line_items cell as its names, lower case, in the order written, each once."""
    out = []
    for name in str(text or "").split(","):
        name = name.strip().lower()
        if name and name not in out:
            out.append(name)
    return out


def in_force(people):
    """The people who stand: the latest row per person_id, the removed ones left out, adults first and then
    the oldest first."""
    if people is None or people.empty:
        return pd.DataFrame(columns=COLUMNS)
    latest = people.sort_values("recorded_at", kind="stable").groupby("person_id", as_index=False).last()
    removed = latest["removed"].astype(str).str.strip().str.upper() == "TRUE"
    out = latest.loc[~removed, COLUMNS].astype(str).apply(lambda c: c.str.strip())
    out["role"] = out["role"].str.lower()
    out["birth_date"] = out["birth_date"].str[:10]
    out["line_items"] = out["line_items"].map(lambda v: ", ".join(line_items(v)))
    order = out.assign(child=out["role"] != ADULT, undated=out["birth_date"] == "")
    order = order.sort_values(["child", "undated", "birth_date", "name"], kind="stable")
    return out.loc[order.index].reset_index(drop=True)


def adults(people):
    """The ids of the adults who stand, lower case, in name order (as the people on pay stubs are read)."""
    rows = in_force(people)
    return tuple(sorted(rows.loc[rows["role"] == ADULT, "person_id"].str.lower()))


def birth_dates(people):
    """{person id, lower case: birth date} for each person who stands and has one."""
    rows = in_force(people)
    return {i.lower(): d for i, d in zip(rows["person_id"], rows["birth_date"]) if born(d)}


def born(text):
    """A birth date cell as a date, or None when it is blank or not one."""
    try:
        return date.fromisoformat(str(text or "").strip()[:10])
    except ValueError:
        return None


def age(birth_date, on):
    """Whole years lived on a day, or None without a birth date or before it."""
    day = born(birth_date)
    if day is None or on < day:
        return None
    return on.year - day.year - ((on.month, on.day) < (day.month, day.day))


def whose(folks):
    """{line item: person_id} from the people who stand (in_force), for the line items that are one person's own."""
    out = {}
    for p in folks.to_dict("records"):
        for item in line_items(p["line_items"]):
            out.setdefault(item, p["person_id"])
    return out


def problems(folks, categories, today):
    """What among the people who stand (in_force) can't be used, as sentences for the log: a role that is
    neither, a child with no birth date, a birth date that is not a date or is still to come (today is a date),
    a line item that is no category, and a line item two people claim."""
    known = {str(c).strip().lower() for c in categories}
    out, claimed = [], {}
    for p in folks.to_dict("records"):
        who = p["name"] or p["person_id"]
        if p["role"] not in ROLES:
            out.append(f"{who} is {p['role'] or 'no role'}, not an adult or a child")
        day = born(p["birth_date"])
        if p["birth_date"] and day is None:
            out.append(f"{who}'s birth date {p['birth_date']} is not a date")
        elif day and day > today:
            out.append(f"{who}'s birth date {p['birth_date']} is still to come")
        elif p["role"] == CHILD and day is None:
            out.append(f"{who} is a child with no birth date")
        for item in line_items(p["line_items"]):
            if item not in known:
                out.append(f"{who}'s line item {item} is not a category")
            else:
                claimed.setdefault(item, []).append(who)
    for item, names in claimed.items():
        if len(names) > 1:
            out.append(f"{' and '.join(names)} both have the line item {item}: it can be one person's")
    return out
