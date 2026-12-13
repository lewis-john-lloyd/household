"""A home's tests: radon, well water, indoor air. Dated readings against a level to act at, each kind repeated
on its own schedule.

A reading is a row of the ledger's home_tests: its home, what was tested, where, the day, the result, and
who did it, with the lab's report as a link. A reading is its home, test, day and place; the latest row for
it stands, and one marked removed takes it out. The result is a number (a lab's "<0.5", below what it can
detect, counts as that number) or, for a kind that is found or not, "present" or "absent".

The kinds below carry the level a public authority says to act at and how often it says to test again, each
with its source, as tax law does. Any other name is a kind of the household's own (indoor air from a
monitor, say): it is recorded, and judged once the household sets its level (home_test_level:<test>, act
above it) and how often to repeat it (home_test_every:<test>, months). Those two settings also replace a
kind's own figures.

Compute publishes every reading with its verdict (home_tests), the newest per home, test and place marked
with the day it falls due again, and the kinds with their figures (home_test_kinds), so the views hold none.
The weekly email gets a reading over its level until a newer one replaces it, and a test past its day.
"""

import re
from dataclasses import dataclass, replace
from datetime import date, timedelta

import pandas as pd

from . import settings

EPA_RADON = "https://www.epa.gov/radon/what-epas-action-level-radon-and-what-does-it-mean"
CDC_RADON = "https://www.cdc.gov/radon/prevention"
DNR_WELLS = "https://dnr.wisconsin.gov/topic/Wells/privateWellTest.html"
DNR_TESTS = "https://dnr.wisconsin.gov/sites/default/files/topic/DrinkingWater/Publications/DG023.pdf"
EPA_WATER = "https://www.epa.gov/ground-water-and-drinking-water/national-primary-drinking-water-regulations"


@dataclass(frozen=True)
class Kind:
    name: str
    unit: str = ""
    found: bool = False  # judged by whether it was found at all ("present"), not by a number
    level: float | None = None  # act at it (inclusive) or above it
    inclusive: bool = False
    watch: float | None = None  # worth thinking about from here up
    every: int | None = None  # months between tests
    says: str = ""  # what the level is and who says so
    source: str = ""
    every_found: int | None = None  # months between tests once a reading has found any of it
    own_level: bool = False  # the level is the household's (a home_test_level setting), not the kind's own
    checked: str = ""  # the day the figures were last read against the source


CHECKED = "2026-12-13"  # every kind below, against the pages its source names


KINDS = {
    "radon": Kind(
        "Radon",
        "pCi/L",
        level=4.0,
        inclusive=True,
        watch=2.0,
        every=24,
        says="EPA: fix a home at 4 pCi/L or more, and consider it from 2; test again every two years, and "
        "after remodeling (CDC)",
        source=f"{EPA_RADON} {CDC_RADON}",
        checked=CHECKED,
    ),
    "water_coliform": Kind(
        "Well water: coliform bacteria",
        found=True,
        every=12,
        says="Wisconsin DNR: test a private well for bacteria once a year; none should be found",
        source=DNR_WELLS,
        checked=CHECKED,
    ),
    "water_ecoli": Kind(
        "Well water: E. coli",
        found=True,
        every=12,
        says="Tested with coliform bacteria; none should be found",
        source=DNR_WELLS,
        checked=CHECKED,
    ),
    "water_nitrate": Kind(
        "Well water: nitrate",
        "mg/L",
        level=10.0,
        every=12,
        says="Wisconsin DNR: test once a year; the drinking water limit is 10 mg/L as nitrogen (EPA)",
        source=f"{DNR_WELLS} {EPA_WATER}",
        checked=CHECKED,
    ),
    "water_arsenic": Kind(
        "Well water: arsenic",
        "ug/L",
        level=10.0,
        every=60,
        says="Wisconsin DNR: test every five years, and every year once a sample has found any; the limit is "
        "10 ug/L (parts per billion)",
        source=f"{DNR_WELLS} {DNR_TESTS}",
        every_found=12,
        checked=CHECKED,
    ),
}

TEST = re.compile(r"[a-z][a-z0-9_]{0,40}")
NUMBER = re.compile(r"([<>]?)\s*(\d+(?:\.\d+)?)")
FOUND = {"present": True, "detected": True, "positive": True, "absent": False, "not detected": False}
FOUND |= {"negative": False}
LEVEL_PREFIX, EVERY_PREFIX, NAME_PREFIX = "home_test_level:", "home_test_every:", "home_test_name:"
COLUMNS = [
    "property_id",
    "test",
    "name",
    "location",
    "date",
    "result",
    "unit",
    "verdict",
    "level",
    "by",
    "link",
    "note",
    "latest",
    "next_due",
    "due",
]
KIND_COLUMNS = [
    "test",
    "name",
    "unit",
    "found",
    "level",
    "inclusive",
    "watch",
    "every",
    "says",
    "source",
    "own",
    "every_found",
    "checked",
    "default_level",  # the kind's own level and interval, which a setting emptied goes back to
    "default_every",
    "own_level",
]


def result_problem(result, found=False):
    """Why a result can't be read, or "": a number (a lab's <0.5 too), or for a kind that is found or not,
    present or absent."""
    text = str(result).strip().lower()
    if found:
        return "" if text in FOUND else "must be present or absent"
    if NUMBER.fullmatch(text):
        return ""
    return "must be a number, or one below what the lab can detect such as <0.5"


def name_of(test):
    """A kind's name: its own, or a household's kind from its key."""
    return KINDS[test].name if test in KINDS else test.replace("_", " ").capitalize()


def kinds(params, seen=()):
    """{test: Kind}: the kinds above and every kind of the household's own (one a setting or a reading
    names), each with the household's level and schedule where it set them."""
    household = settings.household(params) if params is not None and len(params) else {}
    prefixes = (LEVEL_PREFIX, EVERY_PREFIX, NAME_PREFIX)
    named = {k.partition(":")[2].strip().lower() for k in household if k.startswith(prefixes)}
    out = {}
    for test in list(KINDS) + sorted((named | {str(s).strip().lower() for s in seen}) - set(KINDS)):
        if not TEST.fullmatch(test):
            continue
        kind = KINDS.get(test, Kind(str(household.get(NAME_PREFIX + test, "")).strip() or name_of(test)))
        level, every, own_level = kind.level, kind.every, False
        try:
            if str(household.get(LEVEL_PREFIX + test, "")).strip():
                level, own_level = float(household[LEVEL_PREFIX + test]), True
        except ValueError:
            pass  # settings.check says so
        given = str(household.get(EVERY_PREFIX + test, "")).strip()
        if given.isdigit() and int(given) > 0:
            every = int(given)
        out[test] = replace(kind, level=level, every=every, own_level=own_level)
    return out


def verdict(kind, result):
    """act, watch, ok, or "no level" for a reading of a kind; "unread" when the result can't be read."""
    text = str(result).strip().lower()
    if kind.found:
        return "unread" if text not in FOUND else "act" if FOUND[text] else "ok"
    m = NUMBER.fullmatch(text)
    if not m:
        return "unread"
    value, below = float(m.group(2)), m.group(1) == "<"
    if kind.level is None:
        return "no level"
    over = value >= kind.level if kind.inclusive else value > kind.level
    if over and not (below and value <= kind.level):  # "<10" against a level of 10 is under it
        return "act"
    if kind.watch is not None and value >= kind.watch and not below:
        return "watch"
    return "ok"


def found_any(kind, result):
    """Whether a reading found any of what it tests for: a number over nothing that the lab did not give as
    below what it can detect. A kind with every_found is tested that often from then on."""
    m = NUMBER.fullmatch(str(result).strip().lower())
    return bool(m) and not kind.found and m.group(1) != "<" and float(m.group(2)) > 0


def _months_on(day, months):
    y, m = divmod(day.month - 1 + months, 12)
    year, month = day.year + y, m + 1
    last = (date(year + month // 12, month % 12 + 1, 1) - timedelta(days=1)).day
    return date(year, month, min(day.day, last))


def in_force(rows):
    """The readings that stand: the latest row for each home, test, day and place, less those removed."""
    if rows is None or rows.empty:
        return []
    latest = {}
    for r in rows.to_dict("records"):
        key = tuple(str(r.get(c, "") or "").strip().lower() for c in ("property_id", "test", "date", "location"))
        latest[key] = r
    return [r for r in latest.values() if str(r.get("removed", "") or "").strip().lower() != "yes"]


def readings(rows, params, today):
    """(COLUMNS, KIND_COLUMNS): every reading in force with its verdict, the newest of each home, test and
    place marked latest with the day it falls due again (due "yes" once that day has come), and the kinds."""
    kept = in_force(rows)
    known = kinds(params, [r["test"] for r in kept])
    out = []
    for r in kept:
        test = str(r["test"]).strip().lower()
        kind = known.get(test, Kind(name_of(test)))
        out.append(
            {
                "property_id": str(r["property_id"]).strip(),
                "test": test,
                "name": kind.name,
                "location": " ".join(str(r.get("location", "") or "").split()),
                "date": str(r["date"]).strip(),
                "result": str(r["result"]).strip(),
                "unit": kind.unit or str(r.get("unit", "") or "").strip(),
                "verdict": verdict(kind, r["result"]),
                "level": "" if kind.level is None else kind.level,
                "by": str(r.get("by", "") or "").strip(),
                "link": str(r.get("link", "") or "").strip(),
                "note": str(r.get("note", "") or "").strip(),
                "latest": "",
                "next_due": "",
                "due": "",
            }
        )
    out.sort(key=lambda r: (r["property_id"], r["test"], r["location"].lower(), r["date"]))
    for i, r in enumerate(out):
        nxt = out[i + 1] if i + 1 < len(out) else None
        same = nxt and all(str(nxt[c]).lower() == str(r[c]).lower() for c in ("property_id", "test", "location"))
        if same:
            continue
        r["latest"] = "yes"
        kind = known.get(r["test"])
        every = kind.every if kind else None
        if kind and kind.every_found and found_any(kind, r["result"]):
            every = min(every or kind.every_found, kind.every_found)
        try:
            day = date.fromisoformat(r["date"])
        except ValueError:
            continue
        if every:
            r["next_due"] = _months_on(day, every).isoformat()
            r["due"] = "yes" if r["next_due"] <= str(today)[:10] else ""
    table = [
        {
            "test": t,
            "name": k.name,
            "unit": k.unit,
            "found": "yes" if k.found else "",
            "level": "" if k.level is None else k.level,
            "inclusive": "yes" if k.inclusive else "",
            "watch": "" if k.watch is None else k.watch,
            "every": k.every or "",
            "says": k.says,
            "source": k.source,
            "own": "" if t in KINDS else "yes",
            "every_found": k.every_found or "",
            "checked": k.checked,
            "default_level": "" if t not in KINDS or KINDS[t].level is None else KINDS[t].level,
            "default_every": (KINDS[t].every or "") if t in KINDS else "",
            "own_level": "yes" if k.own_level else "",
        }
        for t, k in known.items()
    ]
    return pd.DataFrame(out, columns=COLUMNS), pd.DataFrame(table, columns=KIND_COLUMNS)


def said(r):
    """A reading in words, for the weekly email and the log: "Radon, basement: 5.2 pCi/L on 2001-02-03"."""
    where = f", {r['location']}" if r["location"] else ""
    return f"{r['name']}{where}: {r['result']}{(' ' + r['unit']) if r['unit'] else ''} on {r['date']}"
