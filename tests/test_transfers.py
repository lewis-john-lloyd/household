"""Pairing transfers and card payments between the household's own accounts (synthetic)."""

import pandas as pd

from household import compute, transfers

ACCOUNTS = pd.DataFrame(
    [{"account_id": a, "type": t} for a, t in [("chk", "checking"), ("sav", "savings"), ("card", "credit_card")]]
)


def txns(rows):
    return pd.DataFrame(
        [
            {"txn_id": f"t{i}", "date": d, "account_id": a, "amount": v, "payee_raw": p, "line_item": c}
            for i, (d, a, v, p, c) in enumerate(rows)
        ]
    )


ROWS = [
    ("2001-01-02", "chk", -500.0, "BANK FUNDS TRANSFER DB", ""),
    ("2001-01-02", "sav", 500.0, "BANK FUNDS TRANSFER CR", ""),
    ("2001-02-02", "chk", -500.0, "BANK FUNDS TRANSFER DB", ""),
    ("2001-02-03", "sav", 500.0, "BANK FUNDS TRANSFER CR", ""),
    ("2001-01-10", "chk", -812.34, "EXAMPLE CARD EPAY", ""),
    ("2001-01-12", "card", 812.34, "Payment Thank You-Mobile", ""),
    ("2001-01-15", "card", -812.34, "GROCER", ""),  # same amount, but a purchase: never pairs
    ("2001-01-20", "card", 99.0, "MOBILE PYMT", ""),
    ("2001-01-23", "card", -99.0, "Returned Mobile ACH Payme", ""),
    ("2001-01-25", "chk", -40.0, "VENMO PAYMENT", ""),
    ("2001-01-26", "chk", -300.0, "BANK FUNDS TRANSFER DB", ""),  # partner outside the downloads
    ("2001-03-01", "chk", -700.0, "BANK FUNDS TRANSFER DB", ""),
    ("2001-03-20", "sav", 700.0, "BANK FUNDS TRANSFER CR", ""),  # too far apart to be the same move
]


def test_pairs_month_by_month_and_names_card_payments_and_reversals():
    p = transfers.pairs(txns(ROWS), ACCOUNTS).set_index("txn_a")
    assert p.loc["t0", "txn_b"] == "t1" and p.loc["t2", "txn_b"] == "t3"
    assert p.loc["t4", "txn_b"] == "t5" and p.loc["t4", "kind"] == "card_payment"
    assert p.loc["t8", "txn_b"] == "t7" and p.loc["t8", "kind"] == "reversal"
    assert "t6" not in set(p["txn_b"]) | set(p.index) and "t11" not in p.index


def test_unmatched_lists_own_account_moves_but_not_payments_to_people():
    t = txns(ROWS)
    left = transfers.unmatched(t, ACCOUNTS, transfers.pairs(t, ACCOUNTS))
    assert set(left["txn_id"]) == {"t10", "t11", "t12"}


def test_paired_lines_become_transfers_unless_already_categorized():
    t = txns(ROWS)
    t.loc[t["txn_id"] == "t1", "line_item"] = "gift"
    ids = transfers.paired_ids(transfers.pairs(t, ACCOUNTS))
    marked = compute.mark_transfers(t, ids).set_index("txn_id")["line_item"]
    assert marked["t0"] == "transfer" and marked["t1"] == "gift" and marked["t6"] == ""


def test_aliases_rename_old_line_items_and_leave_the_rest():
    t = txns(
        [
            ("2001-01-02", "chk", -5.0, "A", "meat"),
            ("2001-01-03", "chk", -6.0, "B", "food"),
            ("2001-01-04", "chk", -7.0, "C", ""),
        ]
    )
    aliases = pd.DataFrame([{"alias": "meat", "line_item": "food", "note": ""}])
    assert list(compute.apply_aliases(t, aliases)["line_item"]) == ["food", "food", ""]


def test_a_transfer_from_before_the_other_accounts_history_is_taken_as_with_that_account():
    rows = txns(
        [
            ("2001-01-05", "card", 250.0, "ONLINE PAYMENT THANK YOU", ""),  # before chk's history: assumed
            ("2001-01-08", "sav", -300.0, "BANK FUNDS TRANSFER DB", ""),  # money out, before chk's history
            ("2001-01-02", "sav", -40.0, "EXAMPLE CARD ONLINE PMT", ""),  # names the card, before its history
            ("2001-03-05", "chk", -500.0, "BANK FUNDS TRANSFER DB", ""),  # within chk's and sav's: reported
            ("2001-02-01", "chk", -1.0, "COFFEE", ""),  # chk's history starts here
            ("2001-03-01", "card", -9.0, "GROCER", ""),
        ]
    )  # the card's starts here
    paired = transfers.pairs(rows, ACCOUNTS)
    lonely = transfers.unmatched(rows, ACCOUNTS, paired)
    starts = transfers.history_starts(rows)
    assumed, left = transfers.assume_before_history(lonely, ACCOUNTS, starts, "chk", {"card": "EXAMPLE CARD"})
    got = assumed[["txn_a", "account_a", "txn_b", "account_b", "amount"]].values.tolist()
    assert got == [
        ["t2", "sav", "", "card", 40.0],  # the payee names the card, paid before its history
        ["", "chk", "t0", "card", 250.0],  # into the card, from chk
        ["t1", "sav", "", "chk", 300.0],
    ]  # out of savings, to chk
    assert set(assumed["kind"]) == {transfers.ASSUMED}
    assert left["txn_id"].tolist() == ["t3"]
    assert transfers.paired_ids(assumed) == {"t0", "t1", "t2"}
    marked = compute.mark_transfers(rows, transfers.paired_ids(assumed))
    assert (marked.loc[[0, 1, 2], "line_item"] == compute.TRANSFER).all()
    none, same = transfers.assume_before_history(lonely, ACCOUNTS, starts, "no_such_account")
    assert none.empty and same.equals(lonely)


def test_a_payment_whose_other_side_is_not_downloaded_yet_waits_for_that_account():
    accounts = pd.DataFrame(
        [
            {"account_id": a, "type": t, "institution": i, "closed": "", "expected_docs": "monthly_statement"}
            for a, t, i in [
                ("chk", "checking", "Willow St Bank"),
                ("quill", "credit_card", "Quill & Ink"),
                ("blue", "credit_card", "Blue Pump"),
            ]
        ]
    )
    lines = txns(
        [
            ("2001-03-10", "chk", -90.0, "QUILL & INK MOBILE PMT", ""),  # the Quill card's data ends March 1
            ("2001-02-10", "chk", -80.0, "QUILL & INK MOBILE PMT", ""),  # inside its data and still alone: asked
            ("2001-03-01", "quill", -5.0, "PAGE TURNER BOOKS", ""),
            ("2001-03-20", "blue", -5.0, "BLUE PUMP FUEL", ""),
            ("2001-03-12", "chk", -70.0, "ONLINE TRANSFER TO 1234", ""),  # names no one: any account behind
        ]
    )
    lonely = lines[lines["account_id"] == "chk"]
    assert transfers.waiting_for(lonely, lines, accounts) == {"t0": "quill", "t4": "quill"}
    # a transfer_payee pattern names the account outright
    assert transfers.waiting_for(lonely.iloc[[2]], lines, accounts, {"blue": "TRANSFER TO 1234"}) == {}
