"""The ingest stage: every file in the inbox into the ledger, then the review tab's answers and the prices
GOOGLEFINANCE answered. Ingest is the only stage that writes the ledger.
"""

import time
from datetime import date, datetime, timedelta, timezone
from typing import Any

import pandas as pd

from . import (
    __version__,
    backup,
    categorize,
    compute,
    facts,
    fingerprints,
    inbox,
    logs,
    owners,
    prices,
    schema,
    settings,
    sheets,
    valuation,
)
from .books import BOOK_TABLES, key, read_and_categorize
from .clock import Clock
from .kinds import Log, Session, StageResult
from .ledgerio import LedgerReading, LedgerView, bootstrap, new_run_id, read_ledger, renamed, versions
from .runlog import record_stage, recording, say


def fetch_prices(session: Session, folder_id: str, rounds: int = 8, log: Log = print) -> StageResult:
    """Ask GOOGLEFINANCE for the prices still wanted, round after round (each as ingest asks, prices.py), until
    none is wanted, a round adds nothing, or rounds run out: a backfill in one call. Safe to run every time."""
    ledger, _, _ = bootstrap(session, folder_id)
    out: dict[str, Any] = {"added": 0, "wanted": None, "rounds": 0}
    for _ in range(rounds):
        got = _price_requests(ledger, log)
        out["rounds"] += 1
        out["added"] += got["added"]
        out["wanted"] = got["wanted"]
        if not got["wanted"] or (out["rounds"] > 1 and not got["added"]):
            break
    say(log, f"prices: {out['added']} added in {out['rounds']} rounds, {out['wanted']} still wanted")
    return out


PRICE_POLL_SECONDS = 60  # how long ingest waits for Sheets to answer the price requests it just wrote
PRICE_POLL_EVERY = 10


def _price_requests(ledger, log=print, today=None, wait=PRICE_POLL_SECONDS, sleep=time.sleep):
    """Read the prices Sheets has answered into the ledger, then ask for the ones still wanted (prices.py).

    Ingest waits up to `wait` seconds for the new requests' answers; whatever isn't answered by then is read
    by the next ingest.
    """
    today = today or date.today()
    table, requests_table = schema.table(schema.LEDGER, "prices"), schema.table(schema.LEDGER, "price_requests")
    sheets.prefetch(ledger, ["securities", "holdings", "investment_activity", "parameters", "prices"])
    securities = read_ledger(ledger, "securities")
    usable, refused = prices.quotes(securities)
    for symbol in refused:
        say(log, f"prices: {symbol}'s quote can't be used (capitals and digits, as VEMAX or MUTF:VEMAX)", "WARN")
    holdings, activity = read_ledger(ledger, "holdings"), read_ledger(ledger, "investment_activity")
    stand_ins = sorted(set(valuation.proxies(read_ledger(ledger, "parameters")).values()))
    added = 0
    shown = 0  # the requests the tab holds now

    def collect():
        nonlocal added, shown
        held = read_ledger(ledger, "prices")
        asked = read_ledger(ledger, "price_requests")
        shown = len(asked)
        got, waiting = prices.harvest(asked)
        if len(held) and len(got):
            have = set(zip(held["symbol"].astype(str), held["date"].astype(str)))
            got = got[[k not in have for k in zip(got["symbol"], got["date"])]]
        added += sheets.append_tables(ledger, [(table, got)])["prices"]
        return held if got.empty else pd.concat([held, got], ignore_index=True), len(waiting)

    def show(ask):
        """Write the requests to the tab, unless there are none and the tab already holds none."""
        nonlocal shown
        if len(ask) or shown:
            sheets.rewrite_price_requests(ledger, requests_table, ask)
            shown = len(ask)

    held, _ = collect()
    ask, wanted = prices.requests(securities, holdings, activity, held, today, stand_ins=stand_ins)
    show(ask)
    if len(ask):
        say(
            log,
            f"prices: asked GOOGLEFINANCE for {len(ask)} prices in price_requests; waiting up to {wait}s "
            "for Sheets to answer",
        )
    waited = 0
    while len(ask) and waited < wait:
        sleep(PRICE_POLL_EVERY)
        waited += PRICE_POLL_EVERY
        held, waiting = collect()
        if not waiting:
            break
    ask, wanted = prices.requests(securities, holdings, activity, held, today, stand_ins=stand_ins)
    show(ask)
    if usable or stand_ins or added:
        say(
            log,
            f"prices: {added} read from GOOGLEFINANCE, {wanted} still wanted"
            + (f" ({len(ask)} asked in price_requests; run ingest again for the rest)" if wanted else ""),
        )
    return {"added": added, "wanted": wanted, "asked": len(ask)}


CHANGES_WRITTEN_DAYS = 45  # longer than the views remember a discard (30 days)


def changes_written(sources, now=None):
    """The change sets the ledger holds, received in the last CHANGES_WRITTEN_DAYS, by Drive file id (the
    id the views keep for a discard) and name.

    The ledger is the record of what was written: a run_log row says only what its own run did, and the
    next ingest replaces it, so the views check a discarded change set against this instead.
    """
    columns = list(schema.table(schema.REPORTS, "changes_written").columns)
    if sources is None or sources.empty:
        return pd.DataFrame(columns=columns)
    since = (now or datetime.now(timezone.utc)) - timedelta(days=CHANGES_WRITTEN_DAYS)
    s = sources[sources["kind"].astype(str) == "changes"]
    at = pd.to_datetime(s["received_at"], utc=True, errors="coerce")
    s = s[at >= since].assign(
        file_id=s["drive_link"].astype(str).str.rstrip("/").str.rsplit("/", n=1).str[-1],
        file=s["original_name"].astype(str),
        written_at=s["received_at"].astype(str),
    )
    return s.drop_duplicates("file_id", keep="first").sort_values("file")[columns].reset_index(drop=True)


def ingest_inbox(session: Session, folder_id: str, run_id: str | None = None, log: Log = print) -> StageResult:
    """Stage 1: back up the ledger, then ingest every file in the inbox (see inbox.py).

    Progress goes to log (print by default; None for silence).
    """
    run_id = run_id or new_run_id()
    started_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    log, said = recording(log)
    say(log, f"run {run_id}: opening the ledger")
    say(log, f"versions: {versions()}")
    ledger, reports, opened = bootstrap(session, folder_id)
    for line in renamed(opened):  # a ledger from before its tabs and columns took the names they have now
        say(log, f"ledger renamed: {line}")
    asked = sheets.calls(ledger) + sheets.calls(reports)
    drive = session.drive()
    with sheets.batched(reports):  # what ingest writes to Reports goes together at the end
        say(log, "backing up every ledger tab")
        clock = Clock()
        manifest = backup.snapshot_ledger(ledger, drive, folder_id, run_id)
        took = clock.lap("backup")
        say(log, f"backup: {len(manifest['tables'])} tabs to backups/ledger_{run_id}.zip ({took:.1f}s)")
        files = inbox.process(ledger, drive, folder_id, clock=clock, log=log)
        with clock.part("records"):
            _facts_to_records(ledger, started_at, log)
        counts: dict[str, int] = {}
        for f in files:
            counts[f["status"]] = counts.get(f["status"], 0) + 1
        say(log, "review: reading the answers in the review tab; its questions are rebuilt when anything changed")
        with clock.part("review"):
            answered = _review(ledger, log, reports=reports, run_id=run_id)
        with clock.part("prices"):
            priced = _price_requests(ledger, log)
        say(log, "ingest: where the time went: " + clock.said())
        written = changes_written(read_ledger(ledger, "source_documents"))
        sheets.replace_table(reports, schema.table(schema.REPORTS, "changes_written"), written)
        say(log, f"change sets written in the last {CHANGES_WRITTEN_DAYS} days: {len(written)}")
        for f in files:  # a parser's notes, kept with the run (the notebook prints them; a change set's are above)
            if f.get("parser") != "changes":
                said += [f"note: {f['file']} - {note}" for note in f.get("notes") or []]
        result = {
            "run_id": run_id,
            "version": __version__,  # the release that read the inbox, for the Status page
            "files": files,
            "counts": counts,
            "review": answered,
            "prices": priced,
            "seconds": clock.seconds,
            # where the inbox is, so the weekly email can list what waits in it with nothing to set up
            "inbox": backup.find_or_create_folder(drive, "inbox", folder_id),
        }
        record_stage(
            reports,
            "ingest",
            run_id,
            started_at,
            {k: v for k, v in result.items() if k != "files"}
            | {"files": [{k: f.get(k) for k in ("file", "status", "reason", "appended", "written")} for f in files]},
            said,
        )
    result["sheets_calls"] = sheets.calls(ledger) + sheets.calls(reports) - asked
    return result


def _facts_to_records(ledger, at, log=print):
    """A fact the ledger still keeps as a setting is written to the record of the thing it is about, and the
    setting cleared, in one write (facts.move). Nothing is found on a ledger that has been through this once,
    but a change set saved by a page from before can still bring one."""
    read = lambda table: sheets.read_table(ledger, schema.table(schema.LEDGER, table))  # noqa: E731
    rows, moved, left = facts.move(read, at)
    if rows:
        sheets.append_tables(
            ledger,
            [
                (t, pd.DataFrame(found, columns=list(t.columns)))
                for name, found in rows.items()
                for t in [schema.table(schema.LEDGER, name)]
            ],
        )
    for line in moved:
        say(log, f"records: {line}")
    for line in left:
        say(log, logs.warn(f"records: {line}"))
    return rows


# accounts renamed by the account_renamed:<old id> setting: the ledger keeps the id each row was written with
# (so a document read again matches what it wrote before), and compute reads every account column under the new
# name. Set by compute_all from the parameters before anything else is read.


def review(session: Session, folder_id: str, log: Log = print, now: datetime | None = None) -> StageResult:
    """Read the answers typed in the review tab into the ledger, then rewrite the tab with what is open.

    Runs at the end of every ingest (ingest_inbox); call it alone to turn answers
    around without touching the inbox. A payee answer is stored as a
    proposal_decisions row, a single line's answer as a txn_corrections row; an
    answer that is not a Line Item stays on its row with the reason.
    """
    ledger, reports, _ = bootstrap(session, folder_id)
    with sheets.batched(reports):
        return _review(ledger, log, now, reports=reports)


def _not_yet(new, held, keys, fields):
    """The rows of new that differ from the latest row the ledger holds for their key."""
    if new is None or new.empty or held is None or held.empty:
        return new

    def text(df):
        return df[keys + fields].astype(str).apply(lambda c: c.str.strip())

    last = text(compute.latest(held, keys))
    seen = set(map(tuple, last.values.tolist()))
    return new[[tuple(r) not in seen for r in text(new).values.tolist()]].reset_index(drop=True)


WHERE_TO_ANSWER = "answer them in the views (Books, Review) or in the ledger's review tab, then run again"


def _review(ledger, log=print, now=None, reports=None, run_id=""):
    """Read the review tab's answers into the ledger, then rebuild its questions.

    Rebuilding trains the model on every line, so it is skipped when nothing the questions rest on has
    changed since the last rebuild: the tables behind the books (books.key) and the tab itself, as read, make
    a fingerprint kept in Reports (given reports), and the same one means the tab already holds its questions.
    The books are read the way compute reads them (LedgerView), so compute, later in the same run, is given
    this categorization rather than working it out again (books.read_and_categorize)."""
    review_table = schema.table(schema.LEDGER, "review")
    clock = Clock()
    sheets.prefetch(ledger, list(BOOK_TABLES))
    typed = read_ledger(ledger, "review")
    line_items = compute.latest(read_ledger(ledger, "line_items"), ["line_item"])["line_item"].astype(str).str.strip()
    asks_who = typed["kind"].map(owners.is_question) if len(typed) else pd.Series(False, index=typed.index)
    decisions, corrections, left = categorize.harvest(typed[~asks_who], set(line_items), now=now)
    stamp = now or datetime.now(timezone.utc).isoformat(timespec="seconds")
    household = settings.household(read_ledger(ledger, "parameters"))
    whose = owners.harvest(typed[asks_who], owners.may_own(line_items, household), stamp)
    decisions, corrections = pd.concat([decisions, whose[0]]), pd.concat([corrections, whose[1]])
    left_who = whose[2]
    # an answer the ledger already holds as its latest is not written again: if the review tab's rewrite
    # below failed after these were written, the next run reads the same answers and must not repeat them
    decisions = _not_yet(
        decisions, read_ledger(ledger, "proposal_decisions"), ["proposal_key"], ["kind", "decision", "note"]
    )
    corrections = _not_yet(
        corrections, read_ledger(ledger, "txn_corrections"), ["txn_id", "field"], ["value", "reason", "source"]
    )
    sheets.append_tables(
        ledger,
        [
            (schema.table(schema.LEDGER, "proposal_decisions"), decisions),
            (schema.table(schema.LEDGER, "txn_corrections"), corrections),
        ],
    )
    if len(decisions) or len(corrections):
        say(log, f"review: read {len(decisions)} payee answers and {len(corrections)} Transaction answers")
    for row in pd.concat([left, left_who]).to_dict("records"):
        say(log, f"review: {row['key']}: {row['note']}")

    clock.lap("answers")
    view = LedgerView(ledger, LedgerReading.of(ledger)[0])  # as compute reads it
    rests_on = key(view) if reports is not None else None
    last = fingerprints.read(reports).get("review") if rests_on else None
    if last and last["fingerprint"] == fingerprints.of("review", rests_on, typed):
        questions, open_lines = int(last["detail"].get("questions", 0)), int(last["detail"].get("open_lines", 0))
        say(
            log,
            f"review: nothing its questions rest on has changed since run {last['run_id'] or 'the last one'}, so "
            f"they stand: {questions} questions open ({open_lines} Transactions)"
            + (f": {WHERE_TO_ANSWER}" if questions else ""),
        )
        return {
            "answered": len(decisions) + len(corrections),
            "unusable": len(left) + len(left_who),
            "questions": questions,
            "open_lines": open_lines,
            "kept": True,
        }
    clock.lap("reading the books")
    _, categorized = read_and_categorize(view)
    clock.lap("categorizing (the model trained)")
    rows = pd.concat(
        [categorize.queue(categorized, carry=left), owners.questions(categorized, carry=left_who)], ignore_index=True
    )
    clock.lap("the questions")
    answers = ["y"] + sorted(c for c in line_items if c and c != "transfer") + ["transfer"]
    sheets.rewrite_review(ledger, review_table, rows, answers=answers)
    clock.lap("writing the tab")
    open_lines = int(pd.to_numeric(rows["lines"]).sum()) if len(rows) else 0
    say(
        log,
        f"review: {len(rows)} questions open ({open_lines} Transactions)"
        + (f": {WHERE_TO_ANSWER}" if len(rows) else ""),
    )
    say(log, "review: rebuilt; where the time went: " + clock.said())
    if rests_on:  # the tab as it reads back is what the next run will find, if no one touches it
        fingerprints.write(
            reports,
            "review",
            fingerprints.of("review", rests_on, read_ledger(ledger, "review")),
            run_id,
            datetime.now(timezone.utc).isoformat(timespec="seconds"),
            {"questions": len(rows), "open_lines": open_lines},
        )
    return {
        "answered": len(decisions) + len(corrections),
        "unusable": len(left) + len(left_who),
        "questions": len(rows),
        "open_lines": open_lines,
    }
