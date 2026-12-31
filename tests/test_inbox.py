"""Inbox processing against in-memory fakes of Drive and the ledger spreadsheet."""

import re
from pathlib import Path

import pytest

from household import inbox, schema, sheets
from household.clock import Clock
from test_sheets import FakeSpreadsheet

FIXTURES = Path(__file__).parent / "fixtures"
FOLDER = "application/vnd.google-apps.folder"


class Request:
    def __init__(self, result):
        self.result = result

    def execute(self, num_retries=0):
        return self.result


class FakeFiles:
    def __init__(self, drive):
        self.drive = drive

    def list(self, q, fields, pageSize=None):
        parent = re.search(r"'([^']+)' in parents", q).group(1)
        name = re.search(r"name = '([^']+)'", q)
        found = [
            f
            for f in self.drive.items.values()
            if f["parent"] == parent
            and (name is None or f["name"] == name.group(1))
            and (("mimeType != '" + FOLDER) not in q or f["mimeType"] != FOLDER)
            and (("mimeType = '" + FOLDER) not in q or f["mimeType"] == FOLDER)
        ]
        return Request({"files": [dict(f) for f in found]})

    def create(self, body, fields, media_body=None):
        data = media_body.getbytes(0, media_body.size()) if media_body is not None else b""
        return Request({"id": self.drive.add(body["name"], body["parents"][0], body.get("mimeType", "text/csv"), data)})

    def update(self, fileId, body, fields, addParents=None, removeParents=None):
        drive = self.drive

        class Move:  # like Drive, nothing happens until execute
            def execute(self, num_retries=0):
                f = drive.items[fileId]
                if body.get("trashed"):
                    f.update(parent="trash")
                    return {"id": fileId}
                assert f["parent"] == removeParents
                f.update(parent=addParents, name=body["name"])
                return {"id": fileId}

        return Move()


class FakeBatch:
    """Runs each added request in order and reports to the callback, like Drive's batch."""

    def __init__(self, callback, drive):
        self.callback, self.drive, self.requests = callback, drive, []

    def add(self, request, request_id):
        self.requests.append((request_id, request))

    def execute(self):
        self.drive.batches += 1
        for request_id, request in self.requests:
            try:
                self.callback(request_id, request.execute(), None)
            except Exception as e:
                self.callback(request_id, None, e)


class FakeDrive:
    def __init__(self):
        self.items, self.content, self._n, self.batches = {}, {}, 0, 0
        self._files = FakeFiles(self)

    def files(self):
        return self._files

    def new_batch_http_request(self, callback):
        return FakeBatch(callback, self)

    def add(self, name, parent, mime, data):
        self._n += 1
        fid = f"f{self._n}"
        self.items[fid] = {"id": fid, "name": name, "parent": parent, "mimeType": mime}
        self.content[fid] = data
        return fid

    def folder(self, name, parent="root"):
        return self.add(name, parent, FOLDER, b"")

    def names_in(self, parent):
        return sorted(f["name"] for f in self.items.values() if f["parent"] == parent)


@pytest.fixture
def setup(monkeypatch):
    drive, ledger = FakeDrive(), FakeSpreadsheet("ledger")
    sheets.ensure_tables(ledger, schema.LEDGER)
    box = drive.folder("inbox")
    record = drive.folder("record_store")
    monkeypatch.setattr(inbox, "download", lambda d, fid: d.content[fid])
    return drive, ledger, box, record


def drop(drive, box, name):
    return drive.add(name, box, "text/plain", (FIXTURES / name).read_bytes())


def rows(ledger, name):
    return sheets.read_table(ledger, schema.table(schema.LEDGER, name))


def test_ingests_files_registers_and_files_them(setup):
    drive, ledger, box, record = setup
    for name in ("pay_statement.txt", "schwab_equity.csv", "accounts_seed.csv"):
        drop(drive, box, name)
    drive.add("notes.txt", box, "text/plain", b"nothing to see")

    out = {s["file"]: s for s in inbox.process(ledger, drive, "root")}

    assert out["notes.txt"]["status"] == "unrecognized"
    assert out["pay_statement.txt"]["appended"] == {"paystubs": 18}
    assert out["schwab_equity.csv"]["appended"] == {"equity_vests": 2, "equity_sales": 2}
    assert out["accounts_seed.csv"]["appended"] == {"accounts": 2}
    assert len(rows(ledger, "source_documents")) == 3
    docs = rows(ledger, "source_documents").set_index("original_name")
    assert set(rows(ledger, "paystubs")["doc_id"]) == {docs.at["pay_statement.txt", "doc_id"]}
    assert drive.names_in(box) == ["notes.txt"]
    filed = drive.names_in(record)
    assert any(n.startswith("paystub_alex_2001-01-19_") and n.endswith(".txt") for n in filed)


def test_same_file_again_is_a_duplicate(setup):
    drive, ledger, box, record = setup
    drop(drive, box, "pay_statement.txt")
    inbox.process(ledger, drive, "root")
    drop(drive, box, "pay_statement.txt")
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "duplicate"
    assert len(rows(ledger, "paystubs")) == 18
    dup = next(f["id"] for f in drive.items.values() if f["name"] == "duplicates")
    assert drive.names_in(dup) == ["pay_statement.txt"]


def test_overlapping_export_adds_only_new_rows(setup):
    drive, ledger, box, record = setup
    drop(drive, box, "schwab_equity.csv")
    inbox.process(ledger, drive, "root")
    newer = (
        (FIXTURES / "schwab_equity.csv")
        .read_text()
        .replace(
            '"02/27/2001","Sale"',
            '"03/29/2001","Deposit","XYZ","RS","4","","","","","","","","","","","","","","","","","","","","",""\n'
            '"","","","","","","","","12/01/2000","G1","03/25/2001","$90.00","","","","","","","","","","","","","",""\n'  # leak-guard: allow (synthetic)
            '"02/27/2001","Sale"',
            1,
        )
    )
    drive.add("export2.csv", box, "text/csv", newer.encode())
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["appended"] == {"equity_vests": 1, "equity_sales": 0}
    assert summary["skipped"] == {"equity_vests": 2, "equity_sales": 2}


def test_failed_self_check_leaves_file_and_writes_nothing(setup):
    drive, ledger, box, record = setup
    broken = (
        (FIXTURES / "pay_statement.txt").read_text().replace("$4,000.00", "$4,100.00", 1)  # leak-guard: allow (made up)
    )  # leak-guard: allow (synthetic)
    drive.add("stub.txt", box, "text/plain", broken.encode())
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "failed" and "self-checks" in summary["reason"]
    assert rows(ledger, "paystubs").empty and rows(ledger, "source_documents").empty
    assert drive.names_in(box) == ["stub.txt"]


def test_redownload_with_different_bytes_is_already_present(setup):
    drive, ledger, box, record = setup
    drop(drive, box, "schwab_equity.csv")
    inbox.process(ledger, drive, "root")
    same_rows = (FIXTURES / "schwab_equity.csv").read_text() + "\n"  # different bytes, same data
    drive.add("export_again.csv", box, "text/csv", same_rows.encode())
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "already_present"
    assert summary["overlaps"] == ["schwab_equity.csv"]
    assert len(rows(ledger, "source_documents")) == 1


def test_partial_overlap_names_the_earlier_file(setup):
    drive, ledger, box, record = setup
    drop(drive, box, "schwab_equity.csv")
    inbox.process(ledger, drive, "root")
    extra = (
        '"03/29/2001","Deposit","XYZ","RS","4","","","","","","","","","","","","","","","","","","","","",""\n'
        '"","","","","","","","","12/01/2000","G1","03/25/2001","$90.00","","","","","","","","","","","","","",""\n'  # leak-guard: allow (made up)
    )  # leak-guard: allow (synthetic)
    newer = (FIXTURES / "schwab_equity.csv").read_text() + extra
    drive.add("export2.csv", box, "text/csv", newer.encode())
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "ingested" and summary["overlaps"] == ["schwab_equity.csv"]


def test_network_error_on_one_file_does_not_stop_the_run(setup, monkeypatch):
    drive, ledger, box, record = setup
    bad = drop(drive, box, "pay_statement.txt")
    drop(drive, box, "accounts_seed.csv")

    def flaky(d, fid):
        if fid == bad:
            raise TimeoutError("The read operation timed out")
        return d.content[fid]

    monkeypatch.setattr(inbox, "download", flaky)
    out = {s["file"]: s for s in inbox.process(ledger, drive, "root")}
    assert out["pay_statement.txt"]["status"] == "error"
    assert "TimeoutError" in out["pay_statement.txt"]["reason"]
    assert out["accounts_seed.csv"]["status"] == "ingested"
    assert drive.names_in(box) == ["pay_statement.txt"]  # left for the next run

    monkeypatch.setattr(inbox, "download", lambda d, fid: d.content[fid])
    [again] = inbox.process(ledger, drive, "root")
    assert again["status"] == "ingested" and again["appended"] == {"paystubs": 18}


def test_tables_are_read_once_per_run(setup, monkeypatch):
    drive, ledger, box, record = setup
    for name in ("pay_statement.txt", "earnings_statement.txt"):
        drop(drive, box, name)
    reads = []
    real = sheets.read_table
    monkeypatch.setattr(sheets, "read_table", lambda s, t: reads.append(t.name) or real(s, t))
    inbox.process(ledger, drive, "root")
    assert reads.count("paystubs") == 1 and reads.count("source_documents") == 1


def test_one_append_per_table_however_many_files(setup, monkeypatch):
    drive, ledger, box, record = setup
    for name in ("pay_statement.txt", "earnings_statement.txt", "schwab_equity.csv", "accounts_seed.csv"):
        drop(drive, box, name)
    before = len(ledger.batch_updates)
    clock = Clock()
    inbox.process(ledger, drive, "root", clock=clock)
    writes = [b for b in ledger.batch_updates[before:] if any("appendCells" in r for r in b["requests"])]
    assert len(writes) == 1  # every table in one atomic write
    by_id = {ws.id: ws.title for ws in ledger.worksheets()}
    tables = [by_id[r["appendCells"]["sheetId"]] for r in writes[0]["requests"]]
    assert sorted(tables) == ["accounts", "equity_sales", "equity_vests", "paystubs", "source_documents"]
    assert tables[-1] == "source_documents"
    assert {"download", "parse", "write ledger", "file in Drive"} <= set(clock.seconds)


def test_overlapping_files_in_one_run_add_rows_once(setup):
    drive, ledger, box, record = setup
    drop(drive, box, "schwab_equity.csv")
    copy = (FIXTURES / "schwab_equity.csv").read_text() + "\n"
    drive.add("again.csv", box, "text/csv", copy.encode())
    statuses = sorted(s["status"] for s in inbox.process(ledger, drive, "root"))
    assert statuses == ["already_present", "ingested"]
    assert len(rows(ledger, "equity_vests")) == 2


def test_registered_file_left_in_inbox_is_filed_next_run(setup, monkeypatch):
    drive, ledger, box, record = setup
    drop(drive, box, "pay_statement.txt")
    monkeypatch.setattr(inbox, "move_all", lambda d, moves: {m[0]: TimeoutError("timed out") for m in moves})
    [first] = inbox.process(ledger, drive, "root")
    assert first["status"] == "error" and "not moved" in first["reason"]
    monkeypatch.undo()
    monkeypatch.setattr(inbox, "download", lambda d, fid: d.content[fid])
    [second] = inbox.process(ledger, drive, "root")
    assert second["status"] == "ingested" and second["appended"] == {}
    assert drive.names_in(box) == [] and any(n.startswith("paystub_alex") for n in drive.names_in(record))
    assert len(rows(ledger, "paystubs")) == 18 and len(rows(ledger, "source_documents")) == 1


def test_files_are_moved_in_one_batch(setup):
    drive, ledger, box, record = setup
    for name in ("pay_statement.txt", "earnings_statement.txt", "schwab_equity.csv", "accounts_seed.csv"):
        drop(drive, box, name)
    inbox.process(ledger, drive, "root")
    assert drive.batches == 1 and drive.names_in(box) == []


def test_a_move_the_batch_rejects_is_retried_alone(setup, monkeypatch):
    drive, ledger, box, record = setup
    drop(drive, box, "pay_statement.txt")
    drop(drive, box, "accounts_seed.csv")
    real = FakeBatch.execute

    def first_fails(self):
        request_id, request = self.requests[0]
        self.requests[0] = (
            request_id,
            type("Boom", (), {"execute": lambda s: (_ for _ in ()).throw(TimeoutError("timed out"))})(),
        )
        real(self)

    monkeypatch.setattr(FakeBatch, "execute", first_fails)
    out = inbox.process(ledger, drive, "root")
    assert [s["status"] for s in out] == ["ingested", "ingested"], out
    assert drive.names_in(box) == []


def test_a_file_filed_unread_is_read_again_once_a_parser_knows_it(setup, monkeypatch):
    import household.parsers as parsers
    from test_adp_statement import text as adp_text

    drive, ledger, box, record = setup
    stub = adp_text().encode()
    without = tuple(p for p in parsers.PARSERS if p is not parsers.adp_statement)
    monkeypatch.setattr(parsers, "PARSERS", without)
    drive.add("stub.txt", box, "text/plain", stub)
    [first] = inbox.process(ledger, drive, "root")
    assert first["parser"] == "documents" and rows(ledger, "paystubs").empty

    drive.add("stub.txt", box, "text/plain", stub)  # the same file again, still no parser: a duplicate
    assert inbox.process(ledger, drive, "root")[0]["status"] == "duplicate"

    monkeypatch.setattr(parsers, "PARSERS", without[:-1] + (parsers.adp_statement, without[-1]))
    drive.add("stub.txt", box, "text/plain", stub)
    [again] = inbox.process(ledger, drive, "root")
    assert again["status"] == "ingested" and again["parser"] == "adp_statement"
    assert len(rows(ledger, "paystubs")) > 0
    docs = rows(ledger, "source_documents")
    assert docs["kind"].tolist() == ["paystub_unparsed", "paystub"]  # the newer row supersedes


def test_files_in_a_folder_inside_the_inbox_are_read_and_filed_out_of_it(setup):
    drive, ledger, box, record = setup
    exporter = drive.folder("email_receipts", box)
    drop(drive, exporter, "pay_statement.txt")
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["appended"] == {"paystubs": 18}
    assert drive.names_in(exporter) == []
    assert drive.names_in(box) == ["email_receipts"]  # the folder itself stays
    assert any(n.startswith("paystub_alex_") for n in drive.names_in(record))


def test_a_file_too_big_to_download_is_left_in_the_inbox(setup, monkeypatch):
    drive, ledger, box, record = setup
    fid = drop(drive, box, "pay_statement.txt")
    drive.items[fid]["size"] = str(inbox.MAX_FILE_BYTES + 1)
    monkeypatch.setattr(inbox, "download", lambda d, f: pytest.fail("downloaded a file over the limit"))
    [summary] = inbox.process(ledger, drive, "root")
    assert summary["status"] == "error" and "more than" in summary["reason"]
    assert drive.names_in(box) == ["pay_statement.txt"]


def test_a_zip_past_its_limits_is_refused_before_it_is_unpacked(monkeypatch):
    import io as _io
    import zipfile as _zipfile

    buffer = _io.BytesIO()
    with _zipfile.ZipFile(buffer, "w") as z:
        for n in range(3):
            z.writestr(f"part{n}.csv", "a,b\n1,2\n")
    data = buffer.getvalue()
    monkeypatch.setitem(inbox.ZIP_LIMITS, "members", 2)
    with pytest.raises(inbox.ParseError, match="3 files"):
        inbox.parse_zip(data)
    monkeypatch.setitem(inbox.ZIP_LIMITS, "members", 10)
    monkeypatch.setitem(inbox.ZIP_LIMITS, "total_bytes", 10)
    with pytest.raises(inbox.ParseError, match="unpacks to"):
        inbox.parse_zip(data)


def test_a_file_that_cannot_be_opened_is_moved_out_of_the_inbox_and_said_plainly(setup):
    drive, ledger, box, record = setup
    drive.add("receipt.pdf", box, "application/pdf", b"")  # nothing in it
    drive.add("statement.pdf", box, "application/pdf", b"%PDF-1.7 cut short")
    drive.add("export.zip", box, "application/zip", b"PK\x03\x04 not a zip after all")
    drive.add("book.xlsx", box, inbox.XLSX, b"not a workbook")
    drop(drive, box, "accounts_seed.csv")
    out = {s["file"]: s for s in inbox.process(ledger, drive, "root")}
    assert out["accounts_seed.csv"]["status"] == "ingested"  # the run carries on
    said = {name: (s["status"], s["reason"]) for name, s in out.items() if name != "accounts_seed.csv"}
    assert {status for status, _ in said.values()} == {"unreadable"}
    assert said["receipt.pdf"][1] == "the file is empty; moved to the unreadable folder"
    assert said["statement.pdf"][1].startswith("the PDF can't be opened")
    assert said["export.zip"][1].startswith("the zip can't be opened")
    assert said["book.xlsx"][1].startswith("the workbook can't be opened")
    assert not any("Error" in reason for _, reason in said.values())  # no library's name for it
    # out of the inbox, in a folder of their own beside it, so the next run does not meet them again
    [folder] = [f["id"] for f in drive.items.values() if f["name"] == "unreadable" and f["parent"] == "root"]
    assert drive.names_in(folder) == ["book.xlsx", "export.zip", "receipt.pdf", "statement.pdf"]
    assert drive.names_in(box) == []
    assert inbox.process(ledger, drive, "root") == []
