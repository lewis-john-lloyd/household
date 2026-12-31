"""The inbox: recognize each file, write its rows, register it, and file it in record_store.

A run has three phases.

  1. Read: for every file in household_finances/inbox, and in the folders directly inside it (the
     receipt exporter writes into a folder of its own, moved there once), download and hash it.
     A file larger than MAX_FILE_BYTES is left in the inbox unread, and a zip is read only within
     ZIP_LIMITS (member count, each member's size, the total unpacked).
     A file already registered is a duplicate, unless it was filed unread
     (kind ending "_unparsed"), which is read again. Otherwise identify and parse it
     (a parser's self-checks must pass), and stage the rows whose key is not
     already in the ledger or staged earlier in this run, so an overlapping
     export adds nothing twice. A file whose rows are all present already is
     treated as a duplicate. Unrecognized or failing files stay in the inbox.
  2. Write: one append per ledger table for everything staged, then one append
     registering the documents in source_documents. Batching keeps a run to a
     handful of Sheets writes however many files there are.
  3. File: move each ingested file to record_store under a name that says what
     it is, and duplicates to record_store/duplicates. An export that a parser
     trims (Amazon's: a zip of addresses, tracking numbers and order history)
     is filed as the trimmed copy, and the original goes to Drive's trash,
     where it can be recovered for 30 days; sent again, it goes straight there.

The order makes an interrupted run safe to repeat: rows are recognized by key,
and a registered file still sitting in the inbox (its move failed) is filed on
the next run rather than treated as a duplicate.
"""

import hashlib
import io
import logging
import time
import zipfile
from datetime import datetime, timezone

import pandas as pd

from . import backup, drivecalls, facts, ingest, logs, pdftext, records, schema, sheets, xlsx
from .clock import Clock
from .parsers import ParseError, identify
from .parsers import amazon, changes, google_takeout

PDF = "application/pdf"


MAX_FILE_BYTES = 200 * 1024 * 1024  # a file bigger than this is left in the inbox, not downloaded
ZIP_LIMITS = {"members": 2000, "member_bytes": 200 * 1024 * 1024, "total_bytes": 1024 * 1024 * 1024}


# the receipt exporter's searches file (exporter/code.js makes it, compute fills its description): not an export
SEARCHES_PROPERTY = ("household", "receipt_searches")
SEARCHES_MAX = 4000  # characters of description; far more than a household's stores need


def list_files(drive, folder_id, folders=False):
    """The files (or, with folders, the folders) directly in a folder, less the exporter's searches file."""
    op = "=" if folders else "!="
    query = f"'{folder_id}' in parents and trashed = false and mimeType {op} '{backup.FOLDER_MIME}'"
    response = drivecalls.run(
        drive.files().list(q=query, fields="files(id,name,mimeType,size,properties)", pageSize=1000), "listing a folder"
    )
    key, _ = SEARCHES_PROPERTY  # any file a script marks as its own (searches, parcels) is not an export
    return [
        {k: v for k, v in f.items() if k != "properties"}
        for f in response.get("files", [])
        if not (f.get("properties") or {}).get(key)
    ]


def write_receipt_searches(drive, searches):
    """Write the exporter's searches (settings.receipt_searches rows) into its searches file's description,
    the only thing of yours it can read besides Gmail. The number of files written: 0 when the exporter
    hasn't run since it began keeping one. Too long a list is refused rather than cut short."""
    import json

    payload = json.dumps(
        {
            "version": 1,
            "searches": [
                {
                    "store": r["store"],
                    "senders": [a.strip() for a in r["senders"].split(",") if a.strip()],
                    "subjects": [w.strip() for w in r["subjects"].split("|") if w.strip()],
                }
                for r in searches.to_dict("records")
            ],
        },
        separators=(",", ":"),
    )
    if len(payload) > SEARCHES_MAX:
        raise ValueError(f"the receipt searches come to {len(payload)} characters, over {SEARCHES_MAX}")
    key, value = SEARCHES_PROPERTY
    found = drivecalls.run(
        drive.files().list(
            q=f"properties has {{ key='{key}' and value='{value}' }} and trashed = false",
            fields="files(id)",
            pageSize=10,
        ),
        "finding a file a script keeps",
    ).get("files", [])
    for f in found:
        drivecalls.run(
            drive.files().update(fileId=f["id"], body={"description": payload}, fields="id"),
            "filling a file a script keeps",
        )
    return len(found)


STATUS_PROPERTY = ("household", "exporter_status")  # the exporter's status file (exporter/code.js makes it)
EXPORTER_LATE = 3  # days without a finished run before the exporter is worth a word: it runs every day


def read_exporter_status(drive):
    """What the receipt exporter last said of itself on its status file: {"ran_at", "receipts", "receipts_7d",
    "unreadable"}, or None when it has never said (no file, or a description that isn't its own)."""
    import json

    key, value = STATUS_PROPERTY
    found = drivecalls.run(
        drive.files().list(
            q=f"properties has {{ key='{key}' and value='{value}' }} and trashed = false",
            fields="files(id,description)",
            pageSize=10,
        ),
        "finding a file a script keeps",
    ).get("files", [])
    said = []
    for f in found:
        try:
            status = json.loads(f.get("description") or "")
        except ValueError:
            continue
        if isinstance(status, dict) and str(status.get("ran_at", ""))[:10].count("-") == 2:
            said.append(status)
    if not said:
        return None
    latest = max(said, key=lambda s: str(s["ran_at"]))

    def count(name):
        try:
            return max(int(latest.get(name) or 0), 0)
        except (TypeError, ValueError):
            return 0

    return {"ran_at": str(latest["ran_at"])[:19]} | {k: count(k) for k in ("receipts", "receipts_7d", "unreadable")}


PARCELS_PROPERTY = ("household", "parcels")  # the county check's parcels file (assessor/code.js makes it)


def write_parcels(drive, homes):
    """Write the county check's parcels ([{property_id, parcel, since}], house.parcels) into its parcels file's
    description, the only thing of yours it reads. The number of files written: 0 before it has first run."""
    import json

    payload = json.dumps({"version": 1, "parcels": homes}, separators=(",", ":"))
    if len(payload) > SEARCHES_MAX:
        raise ValueError(f"the parcels come to {len(payload)} characters, over {SEARCHES_MAX}")
    key, value = PARCELS_PROPERTY
    found = drivecalls.run(
        drive.files().list(
            q=f"properties has {{ key='{key}' and value='{value}' }} and trashed = false",
            fields="files(id)",
            pageSize=10,
        ),
        "finding a file a script keeps",
    ).get("files", [])
    for f in found:
        drivecalls.run(
            drive.files().update(fileId=f["id"], body={"description": payload}, fields="id"),
            "filling a file a script keeps",
        )
    return len(found)


def list_inbox(drive, inbox):
    """The inbox's files and those in the folders directly inside it, each with the folder it is in.

    Each folder's files come in name order, so change sets (named by the time they were saved) are read
    oldest first and a later one's edits supersede an earlier one's.
    """

    def by_name(found):  # Drive allows two files one name: the file id settles the order between them
        return sorted(found, key=lambda f: (f["name"], f.get("id", "")))

    files = [dict(f, parent=inbox) for f in by_name(list_files(drive, inbox))]
    for folder in by_name(list_files(drive, inbox, folders=True)):
        files += [dict(f, parent=folder["id"]) for f in by_name(list_files(drive, folder["id"]))]
    return files


def download(drive, file_id):
    from googleapiclient.http import MediaIoBaseDownload

    buffer = io.BytesIO()
    downloader = MediaIoBaseDownload(buffer, drive.files().get_media(fileId=file_id))
    done = False
    while not done:
        _, done = drivecalls.patiently(downloader.next_chunk, "downloading a file")
    return buffer.getvalue()


def _move_request(drive, file_id, from_id, to_id, name):
    return drive.files().update(
        fileId=file_id, addParents=to_id, removeParents=from_id, body={"name": name}, fields="id"
    )


def move(drive, file_id, from_id, to_id, name):
    drivecalls.run(_move_request(drive, file_id, from_id, to_id, name), f"filing {name}")


BATCH_LIMIT = 100  # Drive accepts up to 100 calls in one batch request


def move_all(drive, moves):
    """Move files in batched requests; anything a batch fails on is retried one by one.

    moves is a list of (file_id, from_id, to_id, name). Returns {file_id: error}
    for moves that still failed.
    """
    failed = {}
    for start in range(0, len(moves), BATCH_LIMIT):
        chunk = moves[start : start + BATCH_LIMIT]
        retry = []

        def collect(request_id, response, exception, chunk=chunk, retry=retry):
            if exception is not None:
                retry.append(chunk[int(request_id)])

        try:
            batch = drive.new_batch_http_request(callback=collect)
            for i, m in enumerate(chunk):
                batch.add(_move_request(drive, *m), request_id=str(i))
            batch.execute()
        except Exception:  # the whole batch failed to send; fall back to single calls
            retry = list(chunk)
        for m in retry:
            try:
                move(drive, *m)
            except Exception as e:
                failed[m[0]] = e
    return failed


def trash(drive, file_id):
    drivecalls.run(
        drive.files().update(fileId=file_id, body={"trashed": True}, fields="id"), "putting a file in the trash"
    )


def is_zip(data):
    return data[:4] == b"PK\x03\x04"


ZIP_PARSERS = {amazon.NAME: amazon, google_takeout.NAME: google_takeout}  # read their files out of an export zip


def parse_zip(data):
    """The result for an export zip: every member a zip-reading parser recognizes, combined.

    Returns None when no member is recognized (the zip stays in the inbox).
    """
    found = {}
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        infos = z.infolist()
        if len(infos) > ZIP_LIMITS["members"]:
            raise ParseError(f"zip holds {len(infos)} files, more than {ZIP_LIMITS['members']}")
        biggest = max((i.file_size for i in infos), default=0)
        if biggest > ZIP_LIMITS["member_bytes"]:
            raise ParseError(f"zip holds a file of {biggest} bytes unpacked, more than {ZIP_LIMITS['member_bytes']}")
        total = sum(i.file_size for i in infos)
        if total > ZIP_LIMITS["total_bytes"]:
            raise ParseError(f"zip unpacks to {total} bytes, more than {ZIP_LIMITS['total_bytes']}")
        names = z.namelist()
        for member in sorted(names):
            if not member.lower().endswith(".csv"):
                continue
            text = to_text(member, "text/csv", z.read(member))
            parser = identify(text)
            if parser is not None and parser.NAME in ZIP_PARSERS:
                found.setdefault(parser.NAME, []).append(parser.parse(text))
    if len(found) != 1:
        if found:
            raise ParseError(f"zip holds exports of several services: {sorted(found)}")
        # an export split across zips: a part holding nothing read is still that service's, and trashed
        owner = next(
            (
                p
                for p in ZIP_PARSERS.values()
                if getattr(p, "ZIP_PREFIX", None) and names and all(n.startswith(p.ZIP_PREFIX) for n in names)
            ),
            None,
        )
        return owner.combine([]) if owner else None
    name, results = next(iter(found.items()))
    return ZIP_PARSERS[name].combine(results)


def is_pdf(name, mime):
    return mime == PDF or name.lower().endswith(".pdf")


XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def is_xlsx(name, mime):
    return mime == XLSX or name.lower().endswith(".xlsx")


UNREADABLE = "unreadable"  # the folder, beside the inbox, a file that cannot be opened is moved to


class Unreadable(Exception):
    """The file cannot be opened at all: empty, damaged or cut short. No parser is at fault and no later run
    would read it, so it is moved out of the inbox (to UNREADABLE) and said in plain words."""


def to_text(name, mime, data, all_pages=False):
    if is_xlsx(name, mime):  # a workbook's first sheet, as CSV text
        try:
            return xlsx.to_csv(data)
        except xlsx.NotAWorkbook as e:
            raise Unreadable(f"the workbook can't be opened ({e})") from e
    if is_pdf(name, mime):
        logging.getLogger("pypdf").setLevel(logging.ERROR)
        try:
            return pdftext.extract(data, max_pages=None if all_pages else pdftext.MAX_PAGES)
        except Exception as e:  # whatever the PDF library says of a file it cannot open
            raise Unreadable("the PDF can't be opened; it may be damaged or cut short") from e
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    try:  # OFX 1.x downloads declare CHARSET:1252
        return data.decode("cp1252")
    except UnicodeDecodeError:
        return ""


def _key(df, keys):
    return df[keys].astype(str).apply(lambda c: c.str.replace(r"\.0+$", "", regex=True)).agg("|".join, axis=1)


def fresh_rows(incoming, existing, keys):
    """Rows of incoming whose key columns do not match any existing row."""
    if incoming.empty or existing.empty:
        return incoming
    return incoming[~_key(incoming, keys).isin(set(_key(existing, keys)))]


def overlapping_docs(incoming, existing, keys):
    """doc_ids of existing rows that incoming repeats."""
    if incoming.empty or existing.empty or "doc_id" not in existing:
        return set()
    hit = _key(existing, keys).isin(set(_key(incoming, keys)))
    return set(existing.loc[hit, "doc_id"].astype(str)) - {""}


def canonical_name(result, sha, original):
    extension = original.rsplit(".", 1)[-1].lower() if "." in original else "bin"
    return f"{result.label}_{sha[:8]}.{extension}"


def _concat(existing, rows):
    """Append rows, without pandas warning about concatenating an empty frame."""
    if existing is None or existing.empty:
        return rows.reset_index(drop=True)
    return pd.concat([existing, rows], ignore_index=True)


# tables whose row for a key stands by being the latest recorded (people.in_force, owners.events_in_force,
# records.in_force), with the key
LATEST_BY_TIME = {
    "people": ["person_id"],
    "events": ["event_id"],
    **{r.table: list(r.key) for r in records.RECORDS.values()},
}


class _Tables:
    """Ledger tables read once per run; staged rows are visible to later files at once."""

    def __init__(self, ledger):
        self.ledger, self.cache, self.pending = ledger, {}, {}
        self.spec = {t.name: t for t in schema.LEDGER}

    def read(self, name):
        if name not in self.cache:
            self.cache[name] = sheets.read_table(self.ledger, self.spec[name])
        return self.cache[name]

    def settings(self):
        """The parameters as the engine reads them: with the facts kept on records (an account's shown name)."""
        return facts.with_records(self.read("parameters"), self.read)

    def stage(self, name, rows):
        if rows.empty:
            return
        rows = self._in_time(name, self.carried(name, rows))[list(self.spec[name].columns)]
        self.cache[name] = _concat(self.read(name), rows)
        self.pending[name] = _concat(self.pending.get(name), rows)

    def _in_time(self, name, rows):
        """rows of a table whose latest row by recorded_at stands (people, events, the records), each recorded
        no earlier than the row of its key the ledger already holds. A change set is recorded at the time it
        was saved, and one applied late (a file refused, then read by a later release) can be older than a row
        the engine wrote meanwhile: having passed the check that nothing it read has changed, it is the newer
        word and has to stand, so it takes that row's time and, coming after it in the sheet, stands."""
        key = LATEST_BY_TIME.get(name)
        held = self.read(name) if key else None
        if held is None or held.empty or rows.empty:
            return rows
        when = pd.to_datetime(held["recorded_at"], utc=True, errors="coerce", format="mixed")
        of = held[key].astype(str).apply(lambda c: c.str.strip()).agg("|".join, axis=1)
        newest = when.groupby(of).idxmax().dropna()
        out = rows.copy()
        mine = pd.to_datetime(rows["recorded_at"], utc=True, errors="coerce", format="mixed")
        ids = rows[key].astype(str).apply(lambda c: c.str.strip()).agg("|".join, axis=1)
        for i, (k, at) in enumerate(zip(ids, mine)):
            if k in newest.index and pd.notna(at) and when[newest[k]] > at:
                out.iloc[i, out.columns.get_loc("recorded_at")] = held.at[newest[k], "recorded_at"]
        return out

    def carried(self, name, rows):
        """rows with what a writer left out of the carried columns (schema.CARRIED) filled in: a column it does
        not have at all, or a cell it marked schema.CARRY (a change set from a page that does not know the
        column). Each takes what the row it replaces says there, blank when it replaces none."""
        key, columns = schema.CARRIED.get(name, ([], ()))
        left = {c: None if c not in rows.columns else rows[c].astype(str) == schema.CARRY for c in columns}
        if not any(marks is None or marks.any() for marks in left.values()):
            return rows
        held = self.read(name)
        last = held.drop_duplicates(key, keep="last") if len(held) else held
        was = {tuple(str(r[k]).strip() for k in key): r for r in last.astype(str).to_dict("records")}
        out = rows.copy()
        of = [tuple(str(r[k]).strip() for k in key) for r in rows.astype(str).to_dict("records")]
        for c, marks in left.items():
            kept = [was.get(k, {}).get(c, "") for k in of]
            if marks is None:
                out[c] = kept
            elif marks.any():
                out[c] = [k if m else v for k, m, v in zip(kept, marks, rows[c])]
        return out

    def flush(self):
        """Write every staged row in one atomic write (sheets.append_tables): each file's rows and its
        source_documents row land together or not at all, so a failure leaves the ledger as it was and the
        files in the inbox to be read again."""
        names = sorted(self.pending, key=lambda n: n == "source_documents")
        size = {}
        counts = sheets.append_tables(self.ledger, [(self.spec[n], self.pending[n]) for n in names], size)
        self.pending.clear()
        self.bytes = size.get("bytes", 0)
        return counts


def _quiet(_):
    pass


def _describe(summary):
    if summary["status"] in ("ingested", "already_present"):
        rows = ", ".join(f"{n} {t}" for t, n in summary.get("appended", {}).items() if n)
        detail = f"{summary.get('parser', '')}{': ' + rows if rows else ''}"
        return f"{detail} -> {summary.get('filed_as', 'duplicates')}"
    return summary.get("reason", "")


def process(ledger, drive, folder_id, now=None, clock=None, log=None):
    """Ingest every file in the inbox. Returns one summary dict per file.

    A file that hits an unexpected error (a network timeout, say) is reported
    with status "error" and left in the inbox; the run carries on, and the next
    run picks it up. A file that cannot be opened at all (empty, damaged) is reported
    "unreadable" and moved to the unreadable folder beside the inbox, since no run
    would read it. Pass a Clock as clock to have the seconds spent per stage kept on it,
    and a callable as log (print, say) to see progress line by line.
    """
    log = log or _quiet
    clock = clock or Clock()
    received_at = (now or datetime.now(timezone.utc)).isoformat(timespec="seconds")
    inbox = backup.find_or_create_folder(drive, "inbox", folder_id)
    record = backup.find_or_create_folder(drive, "record_store", folder_id)
    started = time.perf_counter()
    ledger_tables = _Tables(ledger)
    registered = ledger_tables.read("source_documents")
    clock.add("read ledger", started)
    by_sha = dict(zip(registered["sha256"], registered["drive_link"]))
    kinds = dict(zip(registered["sha256"], registered["kind"].astype(str)))  # the latest row for a file wins
    unparsed = {sha for sha, kind in kinds.items() if kind.endswith("_unparsed")}
    trimmed = set(registered.loc[registered["parser"].isin(list(ZIP_PARSERS)), "sha256"])
    names = dict(zip(registered["doc_id"], registered["original_name"]))
    summaries, moves = [], []

    files = list_inbox(drive, inbox)
    log(f"inbox: {len(files)} files")
    for i, f in enumerate(files, start=1):
        summary = {"file": f["name"], "status": None}
        summaries.append(summary)
        started = time.perf_counter()
        try:
            move_to = _read_one(
                f, drive, ledger_tables, by_sha, names, received_at, summary, clock, record, trimmed, unparsed
            )
            if move_to:
                moves.append((f, summary, move_to))
        except Unreadable as e:  # no run will read it: out of the inbox, where it is seen and can be replaced
            summary.update(status="unreadable", reason=f"{e}; moved to the {UNREADABLE} folder")
            moves.append((f, summary, (UNREADABLE, f["name"])))
        except Exception as e:  # keep going; the file stays in the inbox for the next run
            summary.update(status="error", reason=f"{type(e).__name__}: {e}")
        log(
            logs.Line(
                f"[{i}/{len(files)}] {f['name']}: {summary['status']} {_describe(summary)} "
                f"({time.perf_counter() - started:.1f}s)",
                "WARN" if summary["status"] in ("unrecognized", "failed", "refused", "unreadable") else "INFO",
            )
        )
        if summary.get("parser") == changes.NAME and summary["status"] == "ingested":
            for note in summary.get("notes") or []:  # each edit a person made in the views, as it is written
                log(f"  {note}")

    pending = {
        name: len(ledger_tables.pending[name])
        for name in sorted(ledger_tables.pending, key=lambda n: n == "source_documents")
    }
    if pending:
        log("writing to ledger: " + ", ".join(f"{n} rows to {t}" for t, n in pending.items()))
    started = time.perf_counter()
    ledger_tables.flush()
    for summary in summaries:  # its rows are in the ledger now, whatever filing it in Drive says below
        if any((summary.get("appended") or {}).values()):
            summary["written"] = True
    clock.add("write ledger", started)
    if pending:
        size = getattr(ledger_tables, "bytes", 0)
        log(
            f"written in one write of {size / 1e6:.2f} MB ({time.perf_counter() - started:.1f}s)"
            + ("; over the 2 MB Google suggests for one request" if size > 2e6 else "")
        )
    if moves:
        log(f"filing {len(moves)} files in Drive")

    started = time.perf_counter()
    targets = {"record_store": record}
    if any(where == "duplicates" for _, _, (where, _) in moves):
        targets["duplicates"] = backup.find_or_create_folder(drive, "duplicates", record)
    if any(where == UNREADABLE for _, _, (where, _) in moves):
        targets[UNREADABLE] = backup.find_or_create_folder(drive, UNREADABLE, folder_id)
    failed = move_all(
        drive,
        [(f["id"], f.get("parent", inbox), targets[where], name) for f, _, (where, name) in moves if where != "trash"],
    )
    for f, _, (where, _) in moves:
        if where == "trash":
            try:
                trash(drive, f["id"])
            except Exception as e:
                failed[f["id"]] = e
    for f, summary, _ in moves:  # registered but not moved: the next run files it
        if f["id"] in failed:
            error = failed[f["id"]]
            summary.update(status="error", reason=f"not moved: {type(error).__name__}: {error}")
    clock.add("file in Drive", started)
    if moves:
        log(f"filed ({time.perf_counter() - started:.1f}s)")
    return summaries


def _link(file_id):
    return f"https://drive.google.com/file/d/{file_id}"  # leak-guard: allow (template, no ID)


def _read_one(
    f, drive, ledger_tables, by_sha, names, received_at, summary, clock, record=None, trimmed=None, unparsed=None
):
    """Phase 1 for one file: returns (folder, name) to move it to ("trash" too), or None to leave it.

    A file sent before is a duplicate, unless it was filed unread (a pay stub in a layout no parser
    knew then): that one is read again, and if a parser reads it now, it is ingested like a new file
    and its new source_documents row supersedes the old one.
    """
    tables = ledger_tables.spec
    if int(f.get("size") or 0) > MAX_FILE_BYTES:
        summary.update(status="error", reason=f"{f['size']} bytes, more than {MAX_FILE_BYTES}: left in the inbox")
        return None
    started = time.perf_counter()
    data = download(drive, f["id"])
    clock.add("download", started)
    if not data:
        raise Unreadable("the file is empty")
    sha = hashlib.sha256(data).hexdigest()
    unfiled = sha in by_sha and by_sha[sha] == _link(f["id"])  # registered, move had failed
    trimmed = set() if trimmed is None else trimmed
    retry = sha in (unparsed or set()) and not unfiled
    if sha in by_sha and not unfiled and not retry:
        summary["status"] = "duplicate"
        return ("trash" if sha in trimmed else "duplicates", f["name"])

    started = time.perf_counter()
    try:
        if is_zip(data) and not is_xlsx(f["name"], f.get("mimeType", "")):
            try:
                result = parse_zip(data)
            except zipfile.BadZipFile as e:
                raise Unreadable("the zip can't be opened; it may be damaged or cut short") from e
            if result is None:
                summary["status"] = "unrecognized"
                return None
        else:
            text = to_text(f["name"], f.get("mimeType", ""), data)
            parser = identify(text)
            if parser is None:
                summary["status"] = "unrecognized"
                return None
            if getattr(parser, "ALL_PAGES", False) and is_pdf(f["name"], f.get("mimeType", "")):
                text = to_text(f["name"], f.get("mimeType", ""), data, all_pages=True)
            result = parser.parse(text)
        if "transactions" in result.tables:  # a bank download: find its account
            ingest.finish_bank_rows(
                result,
                f["name"],
                ingest.named_accounts(
                    schema.standing("accounts", ledger_tables.read("accounts")), ledger_tables.settings()
                ),
                received_at,
            )
        if "investment_activity" in result.tables:  # an investment account's history: find its account
            ingest.finish_investment_rows(
                result,
                f["name"],
                ingest.named_accounts(
                    schema.standing("accounts", ledger_tables.read("accounts")), ledger_tables.settings()
                ),
                received_at,
            )
        if result.check is not None:  # rows that must fit the ledger as it stands (a change set)
            result.check(ledger_tables.read)
    except ParseError as e:
        summary.update(status="failed", reason=str(e))
        return None
    finally:
        clock.add("parse", started)
    if retry and result.kind.endswith("_unparsed"):  # still no parser for it
        summary["status"] = "duplicate"
        return ("duplicates", f["name"])
    if retry:
        unparsed.discard(sha)
    new_name = canonical_name(result, sha, f["name"])
    if result.record is not None:
        new_name = new_name.rsplit(".", 1)[0] + ".csv"
    if unfiled:
        summary.update(
            status="ingested",
            parser=result.parser,
            filed_as=new_name,
            appended={},
            notes=["registered on an earlier run; filed now"],
        )
        return ("record_store", new_name)

    doc_id = sha[:16]
    staged, overlaps = {}, set()
    for name, rows in result.tables.items():
        if rows.empty:
            continue
        rows = ledger_tables.carried(name, rows.copy())  # before it is held against the rows that stand
        if "doc_id" in tables[name].columns:
            rows["doc_id"] = doc_id
        existing = ledger_tables.read(name)
        # where a later row replaces an earlier one, a row is new unless it repeats the one that stands: going
        # back to an older value is a change too
        in_force = schema.standing(name, existing, schema.REPLACED_BY_KEY)
        staged[name] = (rows, fresh_rows(rows, in_force, result.keys[name]))
        overlaps |= overlapping_docs(rows, existing, result.keys[name])
    if staged and all(new.empty for _, new in staged.values()):
        summary.update(
            status="already_present", parser=result.parser, overlaps=sorted(names.get(d, d) for d in overlaps)
        )
        return ("trash" if result.record is not None else "duplicates", f["name"])
    link = _link(f["id"])
    if result.record is not None:  # file the trimmed copy now; the original goes to the trash
        link = _link(backup.upload_text(drive, new_name, record, result.record)) if result.record else ""

    appended = {}
    for name, (rows, new) in staged.items():
        ledger_tables.stage(name, new)
        appended[name] = len(new)
        summary.setdefault("skipped", {})[name] = len(rows) - len(new)
    if overlaps:
        summary["overlaps"] = sorted(names.get(d, d) for d in overlaps)
    ledger_tables.stage(
        "source_documents",
        pd.DataFrame(
            [
                {
                    "doc_id": doc_id,
                    "kind": result.kind,
                    "sha256": sha,
                    "original_name": f["name"],
                    "drive_link": link,
                    "account_id": result.account_id,
                    "covers_from": result.covers_from,
                    "covers_to": result.covers_to,
                    "parser": result.parser,
                    "received_at": received_at,
                    "precedence": "",
                }
            ]
        ),
    )
    by_sha[sha] = link
    names[doc_id] = f["name"]
    summary.update(status="ingested", parser=result.parser, filed_as=new_name, appended=appended, notes=result.notes)
    if result.record is not None:
        trimmed.add(sha)
        return ("trash", new_name)
    return ("record_store", new_name)
