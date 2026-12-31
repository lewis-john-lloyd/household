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
COLUMNS = ["person_id", "name", "role", "birth_date", "line_items", "email"]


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
    if "email" not in latest.columns:  # a list read before the column was there
        latest = latest.assign(email="")
    out = latest.loc[~removed, COLUMNS].astype(str).apply(lambda c: c.str.strip())
    out["role"] = out["role"].str.lower()
    out["birth_date"] = out["birth_date"].str[:10]
    out["line_items"] = out["line_items"].map(lambda v: ", ".join(line_items(v)))
    order = out.assign(child=out["role"] != ADULT, undated=out["birth_date"] == "")
    order = order.sort_values(["child", "undated", "birth_date", "name"], kind="stable")
    return out.loc[order.index].reset_index(drop=True)


def renamed(folks, aliases):
    """The people who stand (in_force) with each one's own Line Items read under the names they have now
    (line_item_aliases), so a Line Item renamed or merged is still its person's: the Transactions filed to it
    carry the new name, and whose it is has to follow."""
    if folks is None or folks.empty or aliases is None or not len(aliases):
        return folks
    now = dict(zip(aliases["alias"].astype(str).str.strip().str.lower(), aliases["line_item"].astype(str).str.strip()))
    out = folks.copy()
    out["line_items"] = out["line_items"].map(
        lambda v: ", ".join(dict.fromkeys(now.get(n, n) for n in line_items(v)))  # in order, each once
    )
    return out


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


def needs_child(items, folks, marked=()):
    """The Line Items that should be one child's own and are no one's, in name order. items: [(Line Item,
    Group)], those in use. One is asked to name its child when a rule about it turns on the child (marked: the
    Line Items that count as care or tuition), or when it sits in a Group kept for the children: a Group where
    a Line Item is a child's own and none is an adult's."""
    owner = {item: str(who).strip().lower() for item, who in whose(folks).items()}
    young = {str(p).strip().lower() for p, role in zip(folks["person_id"], folks["role"]) if role == CHILD}
    groups: dict = {}
    for item, group in items:
        groups.setdefault(str(group).strip(), []).append(str(item).strip().lower())
    theirs = {
        group
        for group, names in groups.items()
        if group
        and any(owner.get(n) in young for n in names)
        and not any(n in owner and owner[n] not in young for n in names)
    }
    wanted = {str(m).strip().lower() for m in marked}
    return sorted(n for g, names in groups.items() for n in names if n not in owner and (n in wanted or g in theirs))


def problems(folks, known_items, today):
    """What among the people who stand (in_force) can't be used, as sentences for the log: a role that is
    neither, a child with no birth date, a birth date that is not a date or is still to come (today is a date),
    a line item that is no Line Item, and a line item two people claim."""
    known = {str(c).strip().lower() for c in known_items}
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
                out.append(f"{who}'s Line Item {item} is not a Line Item")
            else:
                claimed.setdefault(item, []).append(who)
    for item, names in claimed.items():
        if len(names) > 1:
            out.append(f"{' and '.join(names)} both have the Line Item {item}: it can be one person's")
    return out


SHARED = ("", "joint")  # an owner that is no one person: money or a home two people hold together


def unknown(folks, accounts=None, properties=None, paystubs=None, statements=None):
    """What the rest of the ledger says of people that the people who stand (in_force) do not bear out, as
    sentences for the log: an account or a home owned by, or a pay stub or a Social Security statement for,
    someone who is not among them; and a birth date on a Social Security statement that is not the person's.
    The household's people are the one list of who is in it: a name used anywhere else is one of theirs."""
    if not len(folks):  # no one is listed yet: there is no list to hold a name against
        return []
    ids = {str(p).strip().lower() for p in folks["person_id"]}
    born_on = birth_dates_of(folks)
    out = []
    for rows, column, what in (
        (accounts, "owner", "{n} account{s} owned by"),
        (properties, "owner", "{n} home{s} owned by"),
        (paystubs, "person", "pay stubs for"),
        (statements, "person", "a Social Security statement for"),
    ):
        if rows is None or not len(rows):
            continue
        named = rows[column].astype(str).str.strip().str.lower()
        for who, n in named[~named.isin(SHARED) & ~named.isin(ids)].value_counts().sort_index().items():
            said = what.format(n=n, s="" if n == 1 else "s")
            out.append(f"{said} {who}, who is not among the household's people: add them under Setup, Household")
    if statements is not None and len(statements):
        latest = statements.sort_values("as_of", kind="stable").drop_duplicates("person", keep="last")
        for who, day in zip(latest["person"].astype(str).str.strip().str.lower(), latest["birth_date"].astype(str)):
            day = day.strip()[:10]
            if born(day) and who in born_on and born_on[who] != day:
                out.append(
                    f"{who}'s birth date is {born_on[who]} under Setup, Household and {day} on their Social Security "
                    "statement: one of them is wrong"
                )
    return out


def birth_dates_of(folks):
    """{person id, lower case: birth date} from the people who stand (in_force), for those that have one."""
    return {i.lower(): d for i, d in zip(folks["person_id"], folks["birth_date"]) if born(d)} if len(folks) else {}
