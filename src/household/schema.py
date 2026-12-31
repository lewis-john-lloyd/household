"""Declared tables for the ledger and Reports spreadsheets.

The ledger holds facts and is append-only; Reports holds derived tables that
compute rebuilds every run. A table is a header row plus records; enumerated
columns get dropdown validation in the Sheet.
"""

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class Table:
    name: str
    columns: tuple
    enums: dict = field(default_factory=dict)

    def __post_init__(self):
        unknown = set(self.enums) - set(self.columns)
        if unknown:
            raise ValueError(f"{self.name}: enum for unknown columns {sorted(unknown)}")


LEDGER = (
    Table(
        "accounts",
        (
            "account_id",
            "institution",
            "owner",
            "type",
            "tax_treatment",
            "opened",
            "closed",
            "last4",
            "expected_docs",
            "max_gap_days",
            # what the account is shown as, the payee a transfer to it is named by, and the ids the old
            # investments workbook read it under (comma separated): facts about the account, kept with it
            "shown_as",
            "transfer_payee",
            "legacy_ids",
        ),
        {
            "type": (
                "checking",
                "savings",
                "credit_card",
                "brokerage",
                "retirement",
                "workplace_plan",
                "ira",
                "hsa",
                "education",
                "savings_bonds",
                "loan",
                "other",
            ),
            "tax_treatment": ("taxable", "pre_tax", "roth", "hsa", "education", "none"),
        },
    ),
    Table(
        "transactions",
        (
            "txn_id",
            "date",
            "account_id",
            "amount",
            "payee_raw",
            "line_item",
            "one_off",
            "note",
            "source",
            "era",
            "doc_id",
            "recorded_at",
        ),
        {"source": ("legacy", "csv", "ofx", "pdf", "feed", "hand"), "one_off": ("TRUE", "FALSE")},
    ),
    Table(
        "txn_corrections",
        ("txn_id", "field", "value", "recorded_at", "reason", "source"),
        {"field": ("line_item", "one_off", "note", "split", "void", "owner", "event", "tax_eligible", "type")},
    ),
    Table("balances", ("as_of", "account_id", "balance", "doc_id")),
    # who a payment service says a payment went to or came from, for naming the bank or card
    # line it funded ("PAYPAL *XYZ" on a card is a payment to a named merchant for an item)
    Table("payment_details", ("detail_id", "date", "amount", "service", "kind", "counterparty", "memo", "doc_id")),
    # what an Amazon order history export says was bought (or refunded), trimmed to what matching needs
    Table(
        "order_items",
        (
            "item_id",
            "service",
            "order_id",
            "kind",
            "order_date",
            "date",
            "amount",
            "card",
            "department",
            "item",
            "website",
            "doc_id",
        ),
        {"kind": ("item", "refund")},
    ),
    # a person's Line Item for one item an order history or receipt listed (the latest per item wins), so a
    # line those items explain splits by it
    Table("item_line_items", ("item_id", "line_item", "recorded_at", "source")),
    # counts_as: what the Line Item counts as (facts.COUNTS, comma separated); offered: yes when it is a line
    # item the views offer first when they ask whose a line was; retired: the day it stopped being used
    Table(
        "line_items",
        ("line_item", "group", "priority", "counts_as", "offered", "retired"),
        {"priority": ("high", "medium", "low")},
    ),
    # the types that describe what a line was; one that asks is filed under the line item it is given
    Table("types", ("type", "asks", "removed", "recorded_at")),
    # what a bank's download or a store's order history calls a kind of spending, and the Line Item that means
    Table("line_item_words", ("source", "word", "line_item", "removed", "recorded_at")),
    # old Line Item names (the 2017 to 2024 books) and the Line Item each now counts as
    Table("line_item_aliases", ("alias", "line_item", "note")),
    # a pattern on the payee and the Line Item it means from `effective` on; ask TRUE only pre-fills the
    # guess and still asks about each line (paper checks)
    Table("payee_rules", ("pattern", "line_item", "precedence", "effective", "ask"), {"ask": ("TRUE", "FALSE")}),
    # one row per budget line per change (see budget.py); scheduled rows are one-off amounts in their month
    Table(
        "budget_rules",
        ("line", "effective", "line_item", "account", "priority", "rule", "amount", "per", "note"),
        {
            "rule": (
                "fixed",
                "billed",
                "billed_average",
                "seasonal",
                "trailing",
                "lookback",
                "sinking_fund",
                "recurring",
                "loan",
                "scheduled",
                "end",
            ),
            "priority": ("high", "medium", "low"),
            "per": ("monthly", "biweekly", "weekly", "semi_monthly", "quarterly", "semi_annually", "annually"),
        },
    ),
    Table("allocation_targets", ("effective", "node", "parent", "weight")),
    Table("parameters", ("year", "jurisdiction", "key", "value", "source")),
    Table(
        "return_facts",
        ("year", "kind", "key", "person", "value", "source_doc", "note", "doc_id"),
        {"kind": ("input", "filed", "estimate")},
    ),
    # the household's history of pay changes: each raise, promotion, new job or schedule change
    Table("comp_events", ("effective", "person", "employer", "salary", "band", "rating", "fte", "note")),
    # a job: a person at an employer, the day it ended when it has, and what its plan allows (records.py). When it
    # started is what its first pay stub and comp_events already say
    Table(
        "jobs",
        (
            "person",
            "employer",
            "ended",
            "match_rate",
            "match_up_to",
            "match_true_up",
            "max_deferral",
            "bonus_target",
            "next_bonus",
            "next_bonus_date",
            "next_bonus_deferral",
            "after_tax_to_roth",
            "note",
            "removed",
            "recorded_at",
        ),
    ),
    # an election of the federal rate a job withholds from supplemental pay, from a day on
    Table("supplemental_elections", ("person", "employer", "effective", "rate", "removed", "recorded_at")),
    Table(
        "paystubs",
        (
            "pay_date",
            "period_start",
            "period_end",
            "person",
            "employer",
            "stub_id",
            "stub_line",
            "kind",
            "amount",
            "ytd_amount",
            "doc_id",
        ),
        {"kind": ("income", "pre_tax", "tax", "post_tax", "employer", "memo")},
    ),
    Table("equity_vests", ("vest_date", "grant_id", "award_date", "net_shares", "fmv", "deposit_date", "doc_id")),
    # each grant's vesting schedule (parsers/schwab_awards.py for share awards, parsers/stock_options.py for
    # options, with their exercise price and expiry); a grant's rows from its latest document are its schedule
    Table(
        "vest_schedule",
        ("grant_id", "award_date", "symbol", "award_type", "grant_price", "expires", "vest_date", "shares", "doc_id"),
    ),
    # whose a grant is and what its documents do not say (the company, for one with no ticker; a price)
    Table("grants", ("grant_id", "person", "employer", "name", "grant_price", "note", "removed", "recorded_at")),
    Table(
        "equity_sales",
        ("sale_date", "grant_id", "vest_date", "shares", "sale_price", "proceeds", "basis", "gain", "term", "doc_id"),
        {"term": ("short_term", "long_term")},
    ),
    # a reading of what an account held on a date: shares and value per fund (shares blank for a value alone).
    # source is the part of a workplace plan the reading covers (pretax, match, aftertax, rollover, roth), blank
    # for the whole account
    Table("holdings", ("as_of", "account_id", "symbol", "source", "shares", "value", "doc_id")),
    # an investment account's activity (parsers/fidelity.py, parsers/ofx_invest.py): shares and their value, and
    # money in or out; source is a workplace plan's money source for the row, as its custodian names it
    Table(
        "investment_activity",
        (
            "activity_id",
            "account_id",
            "date",
            "kind",
            "action",
            "symbol",
            "description",
            "shares",
            "price",
            "value",
            "amount",
            "cash_balance",
            "source",
            "doc_id",
        ),
        {
            "kind": (
                "contribution",
                "buy",
                "sell",
                "exchange",
                "reinvest",
                "dividend",
                "interest",
                "conversion_in",
                "conversion_out",
                "transfer_in",
                "transfer_out",
                "withdrawal",
                "fee",
                "adjustment",
                "other",
            )
        },
    ),
    # a person's correction to one row of investment_activity, which stays as it was read (a plan's download
    # that calls a rollover a contribution, say); the last row for an activity and field is in force
    Table(
        "activity_corrections",
        ("activity_id", "field", "value", "recorded_at", "reason", "source"),
        {"field": ("kind",)},
    ),
    # each fund or stock the household holds: its name, asset class and expense ratio, and the symbol
    # GOOGLEFINANCE knows it by (quote; blank for a fund with no public price, such as a plan-only trust)
    # proxy: the public fund a plan's fund tracks, so its value between statements moves with it
    Table("securities", ("symbol", "name", "asset_class", "expense_ratio", "quote", "wash_group", "proxy")),
    # a stock split: from date on, one share is ratio shares (lots.py restates lots and sales in today's shares)
    Table("stock_splits", ("symbol", "date", "ratio", "note")),
    # a security's closing price on or before a date (priced_date is the trading day it came from); a row with
    # no close records that GOOGLEFINANCE had none, so the date is not asked again (prices.py)
    Table("prices", ("symbol", "date", "priced_date", "close", "source")),
    # a work surface like review: GOOGLEFINANCE formulas for the prices still wanted, rewritten by ingest
    Table("price_requests", ("symbol", "quote", "date", "result")),
    Table("loans", ("loan_id", "lender", "originated", "principal", "rate", "term_months", "escrow")),
    # what a loan's documents say beyond loans' columns (the closing disclosure's terms, who services it), one
    # fact per row; a later row for the same key (a servicer that changed) is in force from its as_of
    Table("loan_facts", ("loan_id", "key", "value", "as_of", "note")),
    # a loan's balance on a date, for loans with no amortization in loans (the legacy workbook's mortgages)
    Table("loan_balances", ("as_of", "loan_id", "balance", "doc_id")),
    # what a loan's payment splits into on the budget, in steps: the rows of a (loan, from_month) written last
    # stand, kind interest or principal from the schedule, or escrow with its monthly amount
    Table(
        "loan_parts",
        ("loan_id", "from_month", "line_item", "kind", "amount", "recorded_at"),
        {"kind": ("interest", "principal", "escrow", "removed")},
    ),
    # each home: when and for what it was bought (basis_costs: closing costs that add to basis), its loans
    # (loan_ids, separated by commas: loans rows or loan_balances ids) and its sale
    Table(
        "properties",
        (
            "property_id",
            "address",
            "parcel",
            "owner",
            "purchased",
            "purchase_price",
            "basis_costs",
            "loan_ids",
            "sold",
            "sale_price",
            "note",
        ),
    ),
    # what a home was estimated or assessed at: an online estimate, the county's assessment and its estimate of
    # fair market value, an appraisal, or the legacy workbook's tracked value
    Table(
        "property_values",
        ("as_of", "property_id", "source", "value", "note", "doc_id"),
        {
            "source": (
                "zillow",
                "redfin",
                "trulia",
                "county_assessed",
                "county_fair_market",
                "appraisal",
                "hand",
                "legacy",
            )
        },
    ),
    # a home's property tax bill for a tax year (the county's parcel page): its assessment, the mill rate, the
    # taxes, the credits, the specials (charges on the bill that are not tax) and what was due
    Table(
        "property_taxes",
        (
            "tax_year",
            "property_id",
            "assessed",
            "mill_rate",
            "total_taxes",
            "lottery_credit",
            "first_dollar_credit",
            "school_levy_credit",
            "specials",
            "net_taxes",
            "amount_due",
            "doc_id",
        ),
    ),
    # work done on a home: capital adds to basis, a repair doesn't, an energy_credit improvement adds its cost
    # less the credit claimed for it
    # the day a year's bill was paid: it counts on the return of the year it was paid
    Table("property_tax_payments", ("property_id", "tax_year", "paid", "removed", "recorded_at")),
    Table(
        "improvements",
        ("date", "property_id", "description", "kind", "cost", "credit", "receipt", "note", "doc_id", "project"),
        {"kind": ("capital", "repair", "energy_credit", "removed")},
    ),
    # a home project's papers (house.documents): a quote, a contract, an invoice, a receipt, a permit. A document
    # is its home and its link; the latest row for it stands, and one marked removed takes it out. A quote adds
    # nothing to basis: only work paid for does (improvements).
    Table(
        "project_documents",
        ("date", "property_id", "project", "kind", "vendor", "amount", "link", "note", "recorded_at"),
        {"kind": ("quote", "contract", "invoice", "receipt", "permit", "other", "removed")},
    ),
    # a home's tests (hometests.py): a dated reading of radon, well water or indoor air, its lab report a link.
    # A reading is its home, test, day and place; the latest row for it stands, one marked removed takes it out.
    # a kind of home test of the household's own, or its own level and interval for a built-in one
    Table("home_test_kinds", ("test", "name", "level", "every", "removed", "recorded_at")),
    Table(
        "home_tests",
        ("date", "property_id", "test", "location", "result", "unit", "by", "link", "note", "removed", "recorded_at"),
    ),
    # named happenings lines are tagged with (owners.py): a trip, a tournament, a party, each with the days it
    # spans: date is its first day and ends its last, blank for an event of one day. The span says when it
    # happens and nothing about its lines, which are tagged by hand whenever they were paid. The latest row for
    # an event_id stands; one marked removed takes it out. A line's tag is a txn_corrections row (field event).
    Table("events", ("event_id", "name", "date", "note", "removed", "recorded_at", "ends")),
    # the household's people (people.py): each an adult or a child, with a birth date and the line items that
    # are theirs alone, separated by commas. The latest row for a person_id stands; one marked removed takes
    # the person out.
    # email: where the weekly emails reach the person, when they are sent any
    Table(
        "people", ("person_id", "name", "role", "birth_date", "line_items", "note", "removed", "recorded_at", "email")
    ),
    # medical care paid out of pocket (medical.py): where each line stands (the latest row per transaction)
    # and its papers (a paper is its transaction and its link; the latest row stands, removed takes it out)
    Table(
        "medical_lines",
        ("txn_id", "status", "service_date", "person", "insurance", "reimbursed_on", "note", "recorded_at"),
        {"status": ("open", "fsa", "hsa", "other")},
    ),
    Table(
        "medical_documents",
        ("txn_id", "kind", "link", "date", "note", "recorded_at"),
        {"kind": ("bill", "eob", "receipt", "other", "removed")},
    ),
    # the Social Security statement (parsers/ssa_statement.py): whose it is and their birth date, the monthly
    # benefit it estimates at each claiming age (today's dollars), and the earnings record; each statement's
    # rows are kept under its date (as_of) and the latest is used
    Table("ss_statements", ("person", "birth_date", "as_of", "doc_id")),
    Table(
        "ss_estimates", ("person", "as_of", "kind", "age", "monthly", "doc_id"), {"kind": ("retirement", "disability")}
    ),
    Table("ss_earnings", ("person", "as_of", "year", "fica_earnings", "medicare_earnings", "doc_id")),
    Table(
        "loan_events",
        ("date", "loan_id", "kind", "amount", "doc_id"),
        {"kind": ("payment", "prepayment", "recast", "rate_change")},
    ),
    Table(
        "source_documents",
        (
            "doc_id",
            "kind",
            "sha256",
            "original_name",
            "drive_link",
            "account_id",
            "covers_from",
            "covers_to",
            "parser",
            "received_at",
            "precedence",
        ),
    ),
    Table(
        "proposal_decisions",
        ("proposal_key", "kind", "decided_at", "decision", "note"),
        {"decision": ("approve", "reject", "snooze")},
    ),
    # the review queue: a work surface, not a record. Each ingest run reads the answers typed here
    # into proposal_decisions and txn_corrections, then rewrites the tab with what is still open.
    Table(
        "review",
        (
            "key",
            "answer",
            "split",
            "guess",
            "lines",
            "total",
            "example",
            "first",
            "last",
            "accounts",
            "guessed_by",
            "confidence",
            "kind",
            "note",
        ),
        {"kind": ("payee", "line", "owner", "owner_line")},
    ),
)

REPORTS = (
    Table("run_log", ("run_id", "computed_at", "stage", "detail")),
    Table("run_notes", ("run_id", "stage", "at", "n", "message", "level")),
    # what each slow part of a run rested on when it last ran (fingerprints.py): a run whose part finds the
    # same fingerprint keeps what that run made and skips the work
    Table("fingerprints", ("name", "fingerprint", "run_id", "at", "detail")),
    # change sets the ledger holds, received in the last CHANGES_WRITTEN_DAYS: written by ingest, from
    # source_documents, so a later run never hides one (the views check discards against it)
    # the weekly email's to-do list, each with the dates it belongs in the email (nudges.py, nudge/code.js)
    # every alert, with its key, section and line item, who is emailed it (to, routing: sent, off, unassigned),
    # and a row saying so for a line item with nothing due
    Table(
        "nudges",
        (
            "key",
            "section",
            "name",
            "group",
            "under",  # a heading within the Group, when it has them: a download's institution
            "under_note",  # what is said once under that heading: the file every account of the institution takes
            "item",
            "detail",
            "show_from",
            "show_until",
            "link",
            "to",
            "routing",
            "run_id",
        ),
    ),
    # each plan year's FSA money: elected on the pay stubs, reimbursed by deposits, left to claim (nudges.py)
    Table(
        "fsa_balances", ("year", "account", "elected", "reimbursed", "left", "claim_deadline", "line_items", "run_id")
    ),
    # what each balance is made of: the deposits that paid a plan year back and what its Line Items spent
    Table(
        "fsa_lines",
        ("year", "account", "kind", "txn_id", "date", "payee", "line_item", "amount", "run_id"),
        {"kind": ("paid back", "spent")},
    ),
    # the receipt exporter's Gmail searches, from the receipt_sender and receipt_subject settings (settings.py)
    Table("receipt_searches", ("store", "senders", "subjects", "search", "run_id")),
    Table("changes_written", ("file_id", "file", "written_at")),
    Table("monthly_actuals", ("month", "line_item", "spend", "txn_count", "run_id", "computed_at")),
    Table("legacy_check", ("month", "line_item", "legacy", "computed", "diff", "run_id")),
    Table("tax_check", ("year", "line", "filed", "computed", "diff", "match", "run_id")),
    Table(
        "withholding_backtest",
        (
            "pay_date",
            "person",
            "employer",
            "stub_id",
            "kind",
            "base",
            "withheld",
            "expected",
            "residual",
            "explanation",
            "run_id",
        ),
    ),
    Table(
        "wi_withholding_backtest",
        (
            "pay_date",
            "person",
            "employer",
            "stub_id",
            "kind",
            "base",
            "withheld",
            "expected",
            "residual",
            "explanation",
            "run_id",
        ),
    ),
    Table(
        "pa_withholding_backtest",
        (
            "pay_date",
            "person",
            "employer",
            "stub_id",
            "kind",
            "base",
            "withheld",
            "expected",
            "residual",
            "explanation",
            "run_id",
        ),
    ),
    Table(
        "projection",
        (
            "year",
            "scenario",
            "agi",
            "deduction",
            "taxable",
            "total_tax",
            "withheld",
            "owe_or_refund",
            "safe_harbor",
            "safe_harbor_met",
            "extra_to_break_even",
            "wi_taxable",
            "wi_tax",
            "wi_withheld",
            "wi_owe_or_refund",
            "run_id",
        ),
    ),
    Table(
        "elections",
        ("year", "person", "employer", "plan", "ytd", "projected", "limit", "gap", "status", "detail", "run_id"),
    ),
    # both returns line by line per scenario, beside the filed value once the return is in (projection.py)
    Table("tax_lines", ("year", "scenario", "order", "form", "line", "key", "label", "value", "filed", "run_id")),
    # what each projected line is made of (projection.working): wages and withholding so far and to come per
    # person and employer, capital gains by term, and the estimates used
    Table("tax_inputs", ("year", "key", "person", "employer", "part", "amount", "detail", "run_id")),
    # each fund as the ledger has it (editor.securities), for the Investments page to change its asset class
    Table(
        "editor_securities",
        ("symbol", "name", "asset_class", "expense_ratio", "quote", "wash_group", "proxy", "run_id"),
    ),
    # every record of records.py that stands, and each loan's parts, a row a field: kind is the edit kind, id the
    # record's key (its parts joined by |), so the views read any record the same way and an edit can carry the
    # record it replaces
    Table("editor_records", ("kind", "id", "field", "value", "run_id")),
    # every value a record's field has had, for the fields that have had more than one (editor.record_history): n
    # from 1 in the ledger's order, the last in force; recorded is the day the row was written
    Table("editor_record_history", ("kind", "id", "field", "n", "value", "recorded", "run_id")),
    # the records a form on a page changes, as the ledger has them (editor.records): an edit carries the row it replaces
    Table(
        "editor_accounts",
        (
            "account_id",
            "ledger_id",
            "institution",
            "owner",
            "type",
            "tax_treatment",
            "opened",
            "closed",
            "last4",
            "expected_docs",
            "max_gap_days",
            "shown_as",
            "transfer_payee",
            "legacy_ids",
            "run_id",
        ),
    ),
    Table("editor_loans", ("loan_id", "lender", "originated", "principal", "rate", "term_months", "escrow", "run_id")),
    Table("editor_loan_events", ("date", "loan_id", "kind", "amount", "run_id")),
    Table("editor_allocation", ("node", "parent", "weight", "weights", "run_id")),
    # what withholding lands the year near the target refund (projection.withholding_plan)
    # the rate supplemental pay (a vest, a bonus) is withheld at over time, for each job that pays any: what its
    # stubs show (source "stub": the first day at each rate) and the elections recorded (source "election")
    Table("supplemental_rates", ("person", "employer", "from", "rate", "source", "run_id")),
    Table(
        "withholding_plan",
        (
            "year",
            "return",
            "person",
            "employer",
            "paychecks_left",
            "vest_rate",
            "projected",
            "target",
            "current_extra",
            "suggested_extra",
            "lands_at",
            "penalty_free",
            "vest_wages_left",
            "marginal_rate",
            "withheld",
            "total_tax",
            "safe_harbor",
            # the other knob, when the extra can't reach the goal: the rate on the vests still to come that does
            # (or gets nearest), where it lands, how many vests are left and the next, and the vest it has to
            # change before
            "suggested_rate",
            "rate_lands_at",
            "vests_left",
            "next_vest",
            "rate_by",
            # the one rate supplemental pay (a vest, a bonus) is withheld at on the day of the plan, and what says
            # so: "election <day>", "stub <day>" (the latest stub's, with no election recorded) or "none"
            "supplemental_rate",
            "supplemental_from",
            "note",
            "run_id",
        ),
    ),
    Table("tax_sources", ("year", "item", "value", "document", "page", "quote", "record", "run_id")),
    Table(
        "transfers",
        (
            "txn_a",
            "date_a",
            "account_a",
            "payee_a",
            "txn_b",
            "date_b",
            "account_b",
            "payee_b",
            "amount",
            "kind",
            "run_id",
        ),
        {"kind": ("transfer", "card_payment", "reversal")},
    ),
    Table("transfers_unmatched", ("txn_id", "date", "account_id", "amount", "payee_raw", "run_id")),
    # each account or history, with the name a person knows it by (an account's id and its last four, a
    # company's name): an account's institution heads its downloads in the weekly email and on Status, and
    # download says the kind of file to get and how to name it, institution_download saying it once for an
    # institution whose accounts all download the same way; a history that comes by email (kind email)
    # is never a download, waiting_since is the oldest line waiting for one of its receipts, and
    # unexplained_lines counts the recent lines a receipt should have named and none did
    Table(
        "coverage",
        (
            "source",
            "name",
            "kind",
            "institution",
            "download",
            "institution_download",
            "newest",
            "age_days",
            "due_after_days",
            "waiting_lines",
            "waiting_since",
            "unexplained_lines",
            "unexplained_latest",
            "status",
            "run_id",
        ),
    ),
    Table(
        "balance_check",
        (
            "account_id",
            "as_of",
            "balance",
            "ledger_through",
            "implied_opening",
            "first_transaction",
            "status",
            "run_id",
        ),
    ),
    Table(
        "paychecks", ("date", "person", "employer", "amount", "txn_id", "account_id", "payee_raw", "status", "run_id")
    ),
    Table(
        "recurring",
        (
            "key",
            "line_item",
            "cadence",
            "typical",
            "latest",
            "charges",
            "first",
            "last",
            "next_expected",
            "status",
            "run_id",
        ),
    ),
    Table("budget_targets", ("month", "line", "line_item", "account", "priority", "rule", "target", "basis", "run_id")),
    Table("budget_vs_actual", ("month", "line_item", "group", "priority", "target", "actual", "remaining", "run_id")),
    # spending per Line Item per day, every era, for the budget's comparisons of part of a period
    Table("daily_actuals", ("date", "line_item", "spend", "one_off", "run_id")),
    # the same spending by what was bought (owners.py), for the lines whose type is not their line item:
    # spend moved from Line Item to type on a day (the views take it off the one and add it to the other)
    Table("daily_types", ("date", "line_item", "type", "spend", "one_off", "run_id")),
    # each event with what it cost (owners.event_totals): by_type and by_line_item are JSON {name: amount}
    Table("events", ("event_id", "name", "date", "ends", "lines", "total", "by_type", "by_line_item", "run_id")),
    # the types the household keeps, with what is of each (linetypes.table)
    Table("types", ("type", "asks", "lines", "total", "line_items", "merchants", "run_id")),
    # each merchant seen since review began, how its lines are decided and what was said of it (merchants.table)
    Table(
        "merchants",
        (
            "key",
            "answer",
            "line_item",
            "filed",
            "owner",
            "lines",
            "total",
            "first",
            "last",
            "open",
            "by_hand",
            "by_answer",
            "decided",
            "merged",
            "example",
            "swept",
            "tax_use",
            "tax_eligible",
            "tax_waiting",
            "type",
            "run_id",
        ),
        {"answer": ("every", "ask", "")},
    ),
    # what moved the year's bottom line and what is still decided, each with what it does to it (taxlevers.table)
    Table(
        "tax_overview",
        (
            "year",
            "order",
            "section",
            "key",
            "label",
            "amount_label",
            "amount",
            "effect_label",
            "effect",
            "note",
            "run_id",
        ),
    ),
    # every dependent care line and whether it counts (care.lines)
    Table(
        "care_lines",
        (
            "txn_id",
            "date",
            "payee",
            "key",
            "amount",
            "line_item",
            "person",
            "age",
            "eligible",
            "counts",
            "why",
            "run_id",
        ),
    ),
    # the household's people as they stand (people.in_force), adults first
    Table("people", ("person_id", "name", "role", "birth_date", "line_items", "email", "run_id")),
    # each investment account's money in and out each year, by kind (investments.flows)
    Table("investment_flows", ("year", "account_id", "kind", "amount", "rows", "run_id")),
    Table("sinking_funds", ("month", "line", "line_item", "set_aside", "spent", "balance", "run_id")),
    # private school tuition for the return (education.private_school): each child's year, with what was paid
    # for them, what came out of a Wisconsin college savings plan of theirs, the limit and what is subtracted
    Table(
        "school_tuition", ("year", "person", "paid", "from_plan", "limit", "subtraction", "typed_subtraction", "run_id")
    ),
    # education savings for the return (education.by_year): each education account's year with its beneficiary's
    # Schedule CS figures, and each year's whole (account_id "") with the tuition paid
    Table(
        "education",
        (
            "year",
            "account_id",
            "owner",
            "contributed",
            "rolled_in",
            "withdrawn",
            "limit",
            "carryover_in",
            "within_365",
            "added_back",
            "subtraction",
            "carryover_out",
            "typed_carryover",
            "typed_subtraction",
            "tuition_paid",
            "run_id",
        ),
    ),
    # every investment account on each month-end and today: what it held and was worth (valuation.py)
    Table(
        "investment_values",
        (
            "date",
            "account_id",
            "owner",
            "wrapper",
            "bucket",
            "symbol",
            "source",
            "asset_class",
            "shares",
            "price",
            "value",
            "basis",
            "run_id",
        ),
    ),
    # the allocation tree against its targets, today and after the proposed rebalance (allocation.py)
    Table(
        "allocation",
        (
            "node",
            "parent",
            "depth",
            "order",
            "label",
            "leaf",
            "target_share",
            "target_value",
            "current_value",
            "current_share",
            "delta_value",
            "proposed_value",
            "proposed_share",
            "run_id",
        ),
    ),
    Table("rebalance", ("account_id", "bucket", "symbol", "asset_class", "current", "proposed", "trade", "run_id")),
    # each part of a lot sold, as Form 8949 reports it, wash sales worked out (lots.py)
    Table(
        "form_8949",
        (
            "year",
            "sale_date",
            "account_id",
            "symbol",
            "shares",
            "acquired",
            "holding_from",
            "term",
            "proceeds",
            "basis",
            "wash_carried",
            "code",
            "adjustment",
            "gain",
            "lot_id",
            "piece",
            "replaced_by",
            "reported_basis",
            "note",
            "run_id",
        ),
    ),
    # what each lot in a taxable account still holds today: its basis (wash sales added) and holding period
    Table(
        "open_lots",
        (
            "lot_id",
            "piece",
            "account_id",
            "symbol",
            "acquired",
            "holding_from",
            "shares",
            "cost_per_share",
            "basis",
            "wash_added",
            "kind",
            "grant_id",
            "price",
            "value",
            "gain",
            "term_if_sold",
            "run_id",
        ),
    ),
    # next year's paychecks under two ways of reaching the 401(k) limit (payplan.py): every payment, each month
    # against spending with the shares sold for what is short, each scenario's sums, and all the plan assumes
    Table(
        "payplan_paychecks",
        (
            "year",
            "scenario",
            "person",
            "employer",
            "date",
            "kind",
            "gross",
            "deferral",
            "match",
            "federal",
            "state",
            "fica",
            "other",
            "net",
            "deferred_so_far",
            "run_id",
        ),
    ),
    Table(
        "payplan_months",
        (
            "year",
            "scenario",
            "month",
            "net_pay",
            "spending",
            "vest_shares",
            "from_shares",
            "shares_sold",
            "realized",
            "washed",
            "shares_left",
            "value_left",
            "cash",
            "run_id",
        ),
    ),
    Table("payplan_summary", ("year", "scenario", "person", "key", "value", "detail", "run_id")),
    # setting: the setting that changes a row, or job:<field> for a field of the job's own record (person, employer)
    Table("payplan_assumptions", ("year", "key", "person", "employer", "value", "setting", "about", "run_id")),
    # net worth on each valuation date, by part (a tax bucket, home equity, other debt) and owner (networth.py)
    Table("net_worth", ("date", "part", "owner", "value", "run_id")),
    # the Equity page (equity.py): each grant, each month's vesting over the grants' lives, and per symbol the
    # price, the shares held and the shares still to vest
    Table(
        "equity_grants",
        (
            "grant_id",
            "symbol",
            "award_type",
            "award_date",
            "grant_price",
            "price_from",
            "person",
            "employer",
            "name",
            "owner_from",
            "granted",
            "vested",
            "unvested",
            "next_vest",
            "last_vest",
            "run_id",
        ),
    ),
    Table("equity_vesting", ("month", "grant_id", "symbol", "shares", "price", "value", "basis", "run_id")),
    Table(
        "equity_summary",
        ("symbol", "price", "price_date", "held", "basis", "value", "gain", "unvested", "unvested_value", "run_id"),
    ),
    # each home's numbers (house.py): basis, value, loans, equity and what a sale would net
    Table("property_summary", ("property_id", "order", "key", "label", "value", "as_of", "note", "run_id")),
    Table("home_values", ("property_id", "as_of", "source", "value", "note", "run_id")),
    # each home's tax by year: as billed, and estimated for a year assessed but not yet billed (house.py)
    Table(
        "home_taxes",
        (
            "property_id",
            "tax_year",
            "assessed",
            "mill_rate",
            "total_taxes",
            "credits",
            "specials",
            "amount_due",
            "basis",
            "run_id",
        ),
        {"basis": ("billed", "estimated")},
    ),
    Table(
        "home_improvements",
        (
            "property_id",
            "date",
            "description",
            "kind",
            "cost",
            "credit",
            "basis_added",
            "receipt",
            "note",
            "project",
            "run_id",
        ),
    ),
    # a home's projects (house.projects): what was quoted, agreed, invoiced and paid, what it adds to basis and
    # where it stands; and each project's timeline (house.project_events), its papers and payments by date
    Table(
        "home_projects",
        (
            "property_id",
            "project",
            "status",
            "first",
            "last",
            "quoted_low",
            "quoted_high",
            "agreed",
            "invoiced",
            "paid",
            "basis_added",
            "run_id",
        ),
    ),
    Table(
        "home_project_events",
        (
            "property_id",
            "project",
            "date",
            "event",
            "kind",
            "description",
            "amount",
            "credit",
            "basis_added",
            "link",
            "note",
            "run_id",
        ),
    ),
    # a home's tests (hometests.py): each reading in force with its verdict, the newest of a home, test and
    # place marked with the day it falls due again; and the kinds of test with their levels and sources
    Table(
        "home_tests",
        (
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
            "run_id",
        ),
    ),
    Table(
        "home_test_kinds",
        (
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
            "default_level",
            "default_every",
            "own_level",
            "run_id",
        ),
    ),
    # medical care paid out of pocket (medical.py): each payment and where it stands, the papers in force, and
    # each year's sums with a last row, year "all", whose withdrawable is what the HSA could pay back
    Table(
        "medical_lines",
        (
            "txn_id",
            "date",
            "service_date",
            "year",
            "account_id",
            "payee",
            "line_item",
            "paid",
            "status",
            "stands",
            "person",
            "insurance",
            "papers",
            "documented",
            "reimbursed_on",
            "note",
            "split",
            "run_id",
        ),
    ),
    Table("medical_documents", ("txn_id", "kind", "link", "date", "note", "run_id")),
    # the money that came back in the medical Line Items (refunds, FSA reimbursements), what was said of each
    # line and when, and what the views need to work a line's standing out again as it is changed
    Table("medical_money_back", ("txn_id", "date", "year", "payee", "amount", "kind", "run_id")),
    Table("medical_history", ("txn_id", "recorded_at", "what", "run_id")),
    Table("medical_facts", ("key", "value", "run_id")),
    Table(
        "medical_years",
        (
            "year",
            "paid",
            "refunds",
            "fsa_reimbursed",
            "fsa_marked",
            "fsa_unmatched",
            "hsa_marked",
            "hsa_withdrawn",
            "other",
            "out",
            "needs_papers",
            "documented",
            "withdrawable",
            "oop_paid",
            "oop_max",
            "run_id",
        ),
    ),
    # each loan's details for the Home page's Mortgage tab: its terms, its facts and its schedule's milestones
    Table("loan_details", ("loan_id", "order", "key", "label", "value", "kind", "as_of", "note", "run_id")),
    # the retirement plan (the retirement package): each retirement year under each return model; each strategy at the
    # plan's year; the plan year by year for each strategy; Social Security by person and the earnings it
    # counts; and every assumption with where it came from and the setting that changes it
    Table(
        "retirement_years",
        (
            "retire_year",
            "ages",
            "model",
            "scenario",
            "success",
            "median_end",
            "p10_end",
            "short_from",
            "at_retirement",
            "first_spending",
            "withdrawal_rate",
            "chosen",
            "run_id",
        ),
    ),
    Table(
        "retirement_strategies",
        (
            "strategy",
            "label",
            "order",
            "convert_to",
            "rule",
            "sepp",
            "claims",
            "model",
            "success",
            "median_after_tax",
            "p10_after_tax",
            "median_tax",
            "median_irmaa",
            "median_penalty",
            "median_converted",
            "median_spent",
            "lowest_spending",
            "chosen",
            "run_id",
        ),
    ),
    Table(
        "retirement_plan",
        (
            "strategy",
            "year",
            "ages",
            "phase",
            "contributions",
            "spending",
            "health",
            "social_security",
            "rmd",
            "from_taxable",
            "from_pre_tax",
            "from_roth",
            "from_hsa",
            "converted",
            "ordinary_income",
            "capital_gains",
            "federal_tax",
            "state_tax",
            "irmaa",
            "penalty",
            "short",
            "taxable",
            "pre_tax",
            "roth",
            "hsa",
            "total",
            "p10_total",
            "p50_total",
            "p90_total",
            "run_id",
        ),
    ),
    Table(
        "retirement_social_security",
        (
            "person",
            "claim_age",
            "claim_year",
            "statement_monthly",
            "computed_monthly",
            "plan_monthly",
            "plan_yearly",
            "aime",
            "pia",
            "note",
            "run_id",
        ),
    ),
    Table("retirement_earnings", ("person", "year", "fica_earnings", "indexed", "counted", "basis", "run_id")),
    Table("retirement_assumptions", ("section", "key", "label", "value", "source", "setting", "run_id")),
    # the spending the plan uses, line by line (retirement.budget_table): now, in the plan's first year and in
    # the retirement year, with the retirement_spending setting that changes each line
    Table(
        "retirement_budget",
        (
            "line",
            "group",
            "kind",
            "now",
            "first_year",
            "at_retirement",
            "retire_year",
            "setting",
            "is_set",
            "lumpy",
            "note",
            "run_id",
        ),
    ),
    Table(
        "mortgage",
        (
            "month",
            "loan_id",
            "payment",
            "interest",
            "principal",
            "escrow",
            "extra_principal",
            "balance",
            "paid_from_ledger",
            "run_id",
        ),
    ),
    # each month's loan payment in its parts (mortgage.payment_parts): principal and interest, and the escrow
    # by the loan's parts (loan_parts), the mortgage insurance ending by rule
    Table("mortgage_parts", ("month", "loan_id", "part", "kind", "label", "amount", "run_id")),
    # each month's gifts by recipient (giving.py): what was given, and whether the recipient is deductible
    Table("giving", ("month", "key", "name", "line_item", "given", "gifts", "deductible", "run_id")),
    # each gift line's recipient (giving.gift_lines), for the views to list a recipient's gifts
    Table("gift_lines", ("txn_id", "month", "key", "line_item", "from_key", "run_id")),
    # level detail is not a flow: the parts of a Line Item-level node (a pay deduction's own stub lines, what
    # the stock plan's sales brought in)
    Table(
        "flows",
        ("period", "level", "source", "target", "amount", "run_id"),
        {"level": ("line_item", "group", "detail", "type")},
    ),
    Table(
        "categorized",
        (
            "txn_id",
            "date",
            "account_id",
            "amount",
            "payee_raw",
            "payee_text",
            "key",
            "line_item",
            "splits",
            "type",
            "type_splits",
            "owner",
            "owner_by",
            "type_by",
            "event",
            "tax_use",
            "tax_eligible",
            "tax_eligible_by",
            "items",
            "decided_by",
            "confidence",
            "status",
            "note",
            "one_off",
            "recurring",
            "recurring_name",
            "recurring_counts",
            "source",
            "doc_id",
            "run_id",
        ),
    ),
    # what the views' editors show and send back (editor.py): the settings in force and the review queue
    Table(
        "editor_budget_lines",
        (
            "line",
            "effective",
            "line_item",
            "account",
            "priority",
            "rule",
            "amount",
            "per",
            "note",
            "in_force",
            "in_words",
            "this_month",
            "last_12_months",
            "scheduled",
            "spends_from",
            "run_id",
        ),
    ),
    # each scheduled amount in force, one per line and date: a new amount on that date replaces it
    Table(
        "editor_scheduled",
        ("line", "effective", "line_item", "account", "priority", "rule", "amount", "per", "note", "run_id"),
    ),
    Table("editor_payee_rules", ("pattern", "line_item", "precedence", "effective", "ask", "status", "run_id")),
    # each Line Item in force; loan names the loan whose payment splits into it (its loan_parts)
    # use: owned for a type that is filed under who it was for, retired for one no longer used (owners.py),
    # owner for a line item offered first when asking who something was for
    Table(
        "editor_line_items",
        (
            "line_item",
            "group",
            "priority",
            "counts_as",
            "offered",
            "retired",
            "loan",
            "use",
            "type",
            "same_as",
            "run_id",
        ),
    ),
    Table("editor_aliases", ("alias", "line_item", "note", "run_id")),
    Table("editor_parameters", ("key", "value", "source", "about", "group", "kind", "run_id")),
    Table("editor_parameter_history", ("key", "n", "value", "source", "run_id")),
    Table(
        "editor_review",
        (
            "key",
            "guess",
            "lines",
            "total",
            "example",
            "first",
            "last",
            "accounts",
            "guessed_by",
            "confidence",
            "kind",
            "note",
            "run_id",
        ),
    ),
    # the pay history (comp_events) for the Jobs editor, each row with how the stubs since it compare
    Table(
        "editor_jobs", ("effective", "person", "employer", "salary", "band", "rating", "fte", "note", "stubs", "run_id")
    ),
    # every line ascribed to each charge in the Recurring editor, and whether it counts (recurring.charge_history)
    Table("recurring_charges", ("key", "txn_id", "date", "spend", "payee", "counts", "why", "run_id")),
    Table("budget_checks", ("check", "kind", "about", "line_item", "label", "detail", "open", "run_id")),
    # how each floating target was worked out (budget.target_inputs): the months it averages, for the views
    Table(
        "target_inputs",
        (
            "month",
            "line",
            "line_item",
            "rule",
            "input",
            "spend",
            "left_out",
            "mean",
            "spread",
            "sigma",
            "value",
            "run_id",
        ),
    ),
    # recurring charges you track (recurring.subscriptions), and the Recurring editor's rows
    Table(
        "subscriptions",
        (
            "key",
            "line_item",
            "cadence",
            "charges",
            "first",
            "last",
            "latest",
            "previous",
            "yearly",
            "next_expected",
            "status",
            "change",
            "example",
            "note",
            "includes",
            "merged",
            "name",
            "run_id",
        ),
    ),
    # each filed year's income split three ways, for the Taxes page's history (taxhistory.py)
    Table(
        "tax_history",
        ("year", "jurisdiction", "split", "part", "order", "value", "total", "basis", "run_id"),
        {"basis": ("filed", "projected")},
    ),
    # every filed year's return as filed (return_facts), line by line, for the Taxes page's years (taxhistory.py)
    Table("filed_lines", ("year", "form", "order", "line", "key", "label", "value", "run_id")),
    Table("subscription_months", ("month", "key", "line_item", "group", "expected", "actual", "name", "run_id")),
    Table(
        "editor_subscriptions",
        (
            "key",
            "marked",
            "status",
            "cadence",
            "charges",
            "last",
            "latest",
            "yearly",
            "line_item",
            "example",
            "note",
            "includes",
            "merged",
            "name",
            "line",
            "run_id",
        ),
    ),
    # paychecks beside comp_events (paycheck.py): runs that agree, disagree or have no row in force
    Table(
        "pay_check",
        (
            "person",
            "employer",
            "kind",
            "from",
            "to",
            "paychecks",
            "stubs_annual",
            "comp_effective",
            "comp_employer",
            "comp_salary",
            "comp_fte",
            "comp_annual",
            "off",
            "status",
            "finding",
            "run_id",
        ),
    ),
    Table(
        "possible_duplicates",
        (
            "account_id",
            "amount",
            "txn_a",
            "date_a",
            "payee_a",
            "doc_a",
            "txn_b",
            "date_b",
            "payee_b",
            "doc_b",
            "run_id",
        ),
    ),
)


def table(tables, name):
    for t in tables:
        if t.name == name:
            return t
    raise KeyError(name)


# Tables where a later row with the same key replaces an earlier one: the ledger only ever grows, so a change is
# a new row. STANDS is read that way everywhere (ledgerio.read_ledger); REPLACED_BY_KEY are the tables whose own readers
# take the last row, listed so ingest holds a new row against the rows that stand (inbox.fresh_rows).
STANDS: dict[str, list[str]] = {"accounts": ["account_id"], "loans": ["loan_id"]}
REPLACED_BY_KEY: dict[str, list[str]] = {
    **STANDS,
    "line_items": ["line_item"],
    "line_item_aliases": ["alias"],
    "securities": ["symbol"],
}


# 0.82.0 gave the ledger the household's own words: what a transaction is filed to is a Line Item, where the
# ledger said Line Item. RENAMED_TABLES and RENAMED_COLUMNS say which tabs and headers changed their name
# ({old tab: new tab}, {tab's new name: {old header: new header}}); sheets.rename_to_schema changes them once,
# at the start of the first run, and a ledger already renamed is left as it is.
RENAMED_TABLES: dict[str, str] = {
    "categories": "line_items",
    "category_aliases": "line_item_aliases",
    "category_words": "line_item_words",
    "item_categories": "item_line_items",
}
RENAMED_COLUMNS: dict[str, dict[str, str]] = {
    name: {"category": "line_item"}
    for name in (
        "transactions",
        "item_line_items",
        "line_items",
        "line_item_words",
        "line_item_aliases",
        "payee_rules",
        "budget_rules",
        "loan_parts",
    )
}
RENAMED_COLUMNS["paystubs"] = {"line_item": "stub_line"}  # a pay stub's own line, which is no Line Item
# The rows themselves are never rewritten (the ledger is only ever appended to), so a row from before keeps
# the old word where the word is a value: every read gives the new one (sheets.read_table) and every write
# uses the new one. {table: {column: {old: new}}}.
OLD_WORDS: dict[str, dict[str, dict[str, str]]] = {
    "txn_corrections": {"field": {"category": "line_item"}},
    "proposal_decisions": {"kind": {"category": "line_item", "category_type": "line_item_type"}},
    "parameters": {"key": {"hsa_spending_categories": "hsa_spending_line_items"}},
}


# Columns that say a fact about a record and were added to its table after the writers of that table were
# written: (the key, the columns). A row written without them (a parser's, an older seed's) keeps what the
# row it replaces says there (inbox stages it so); only an edit that names a column changes it.
# what a writer puts in a carried column it has nothing to say about: the row takes what the row it replaces says
# there (inbox._Tables.carried). No cell of the ledger holds it: it never reaches a write.
CARRY = "\x1acarry"
CARRIED: dict[str, tuple[list[str], tuple[str, ...]]] = {
    "accounts": (["account_id"], ("shown_as", "transfer_payee", "legacy_ids")),
    "line_items": (["line_item"], ("counts_as", "offered", "retired")),
    "securities": (["symbol"], ("proxy",)),
    "people": (["person_id"], ("email",)),
    "events": (["event_id"], ("ends",)),
}


def standing(name: str, rows: Any, keys: dict[str, list[str]] = STANDS) -> Any:
    """The rows of a table that stand: where a key repeats, its last row, in the place the first one had."""
    key = keys.get(name)
    if not key or rows is None or rows.empty:
        return rows
    last = rows.drop_duplicates(key, keep="last")
    if len(last) == len(rows):
        return rows
    first = rows.drop_duplicates(key, keep="first")[key]
    return first.merge(last, on=key, how="left").reset_index(drop=True)[list(rows.columns)]
