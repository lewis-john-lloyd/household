"""Build the push guard's private denylist from exports of the ledger.

    python tools/denylist.py --words words.txt --line-items line_items.json paystubs.json transactions.json ... \
        > ~/.config/household/denylist.txt

Tables are CSV files, or JSON files of the shape {"values": [[...], ...]} (what the Sheets
API returns for a range). Every cell of the tables that reads as an amount with cents (not a round dollar
figure, which a made-up test value could equal, and at least MIN_AMOUNT) goes
in as an amount, and every whole-dollar figure from MIN_WHOLE up to MAX_WHOLE that is not a multiple of
ROUND_WHOLE (a salary, a price paid, a loan; a made-up value is rounder) goes in as a whole figure. Pass
every table that holds the household's money: paystubs, transactions, budget_rules, comp_events, loans,
loan_facts, properties, property_taxes, property_values, improvements, project_documents, return_facts,
holdings, investment_activity, accounts, grants and jobs. The words file (names, streets, cities, employers, account
digits: one per line) goes in as it is. From the ledger's line_items table, each
Line Item in a Group of PERSONAL_GROUPS goes in too: those are named
for people ("alex", a relative's support), so an example that borrows one is
stopped (SHARED: the ones that name no one). Examples and tests use made-up
Line Items instead (CLAUDE.md). The output lives outside the repo and must never
be committed. A table exported before 0.82.0, when the tab was called categories and
its first column category, is read the same (--categories is still taken).
"""

import argparse
import csv
import json
import re
import sys

MIN_AMOUNT = 100.0  # smaller amounts collide with made-up test values too often to be worth it
MONEY = re.compile(
    r"^\(?-?\$?\s*-?[\d,]*\d\.\d\d\)?$"
)  # a Sheets cell may read " $ 1,234.00 "; leak-guard: allow (made up)
WHOLE = re.compile(r"^-?\$?\s*-?\d{1,3}(?:,\d{3})+(?:\.00)?$|^-?\$?\s*-?\d+(?:\.00)?$")
MIN_WHOLE = 10_000
MAX_WHOLE = 99_999_999  # longer digit strings are ids, not money
ROUND_WHOLE = 10_000
PERSONAL_GROUPS = ("personal", "family_support")  # categories named for a person
SHARED = ("joint",)  # a personal-group category that names no one


def rows(path):
    with open(path, newline="", encoding="utf-8-sig") as f:
        if path.endswith(".json"):
            return json.load(f).get("values", [])
        return list(csv.reader(f))


def amounts(paths):
    out = set()
    for path in paths:
        for row in rows(path):
            for cell in row:
                text = str(cell).strip()
                if not MONEY.match(text):
                    continue
                value = abs(float(re.sub(r"[^\d.]", "", text)))
                if value >= MIN_AMOUNT and not text.endswith(".00"):
                    out.add(f"{value:.2f}")
    return out


def wholes(paths):
    """Whole-dollar figures: five digits or more, under MAX_WHOLE, not a multiple of ROUND_WHOLE."""
    out = set()
    for path in paths:
        for row in rows(path):
            for cell in row:
                text = str(cell).strip()
                if not WHOLE.match(text):
                    continue
                value = int(float(re.sub(r"[^\d.]", "", text)))
                if MIN_WHOLE <= value <= MAX_WHOLE and value % ROUND_WHOLE:
                    out.add(str(value))
    return out


def personal_line_items(path):
    """The Line Items of a line_items table whose Group is one of PERSONAL_GROUPS. The column is line_item, or
    category in a table exported before 0.82.0."""
    table = rows(path)
    if not table:
        return set()
    header = [str(h).strip() for h in table[0]]
    at = header.index("line_item") if "line_item" in header else header.index("category")
    group_at = header.index("group")
    return {
        str(r[at]).strip()
        for r in table[1:]
        if len(r) > group_at
        and str(r[group_at]).strip() in PERSONAL_GROUPS
        and str(r[at]).strip()
        and str(r[at]).strip() not in SHARED
    }


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--words", help="file of words and phrases, one per line")
    parser.add_argument(
        "--line-items", "--categories", dest="line_items", help="the ledger's line_items table (CSV or Sheets JSON)"
    )
    parser.add_argument("csvs", nargs="*")
    args = parser.parse_args(argv)
    lines = ["# household denylist for tools/push_guard.py; never commit this file"]
    if args.words:
        with open(args.words, encoding="utf-8") as f:
            lines += sorted({w.strip() for w in f if w.strip() and not w.startswith("#")})
    if args.line_items:
        lines += sorted(personal_line_items(args.line_items))
    lines += sorted(amounts(args.csvs), key=float)
    lines += sorted(wholes(args.csvs), key=int)
    sys.stdout.write("\n".join(lines) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
