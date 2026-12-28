"""Pre-write backups: every ledger tab to CSV, zipped into backups/ledger_<run_id>.zip.

One zip per run keeps a backup to a single Drive upload however many tabs the
ledger has. It holds <tab>.csv for every tab plus manifest.json with each tab's
row count and SHA-256, so a restore can be checked.
"""

import csv
import hashlib
import io
import json
import zipfile

from . import drivecalls

FOLDER_MIME = "application/vnd.google-apps.folder"


def find_or_create_folder(drive, name, parent_id):
    """A folder's id by its name and parent, made when there is none. A run looks each one up once."""

    def find():
        query = f"name = '{name}' and '{parent_id}' in parents and mimeType = '{FOLDER_MIME}' and trashed = false"
        found = drivecalls.run(drive.files().list(q=query, fields="files(id)"), f"finding {name}").get("files", [])
        if found:
            return found[0]["id"]
        body = {"name": name, "mimeType": FOLDER_MIME, "parents": [parent_id]}
        return drivecalls.run(drive.files().create(body=body, fields="id"), f"making {name}")["id"]

    return drivecalls.remembered(("folder", name, parent_id), find)


def upload_text(drive, name, parent_id, text, mime="text/csv"):
    return upload_bytes(drive, name, parent_id, text.encode("utf-8"), mime)


def upload_bytes(drive, name, parent_id, data, mime):
    from googleapiclient.http import MediaIoBaseUpload

    media = MediaIoBaseUpload(io.BytesIO(data), mimetype=mime)
    body = {"name": name, "parents": [parent_id]}
    return drivecalls.run(drive.files().create(body=body, media_body=media, fields="id"), f"uploading {name}")["id"]


def to_csv(rows):
    buffer = io.StringIO()
    csv.writer(buffer, lineterminator="\n").writerows(rows)
    return buffer.getvalue()


def snapshot_ledger(ledger, drive, root_folder_id, run_id):
    """Zip each ledger tab as CSV, plus a manifest of row counts and hashes, and upload it once.

    Returns the manifest.
    """
    backups = find_or_create_folder(drive, "backups", root_folder_id)
    manifest = {"run_id": run_id, "tables": {}}
    snapshot = getattr(ledger, "snapshot", None)
    if snapshot:  # a Book (sheets.py): the one read is also what the rest of the run reads from
        tabs = snapshot()
    else:
        titles = [ws.title for ws in ledger.worksheets()]
        result = ledger.values_batch_get([f"'{t}'" for t in titles], params={"valueRenderOption": "UNFORMATTED_VALUE"})
        tabs = {t: vr.get("values", []) for t, vr in zip(titles, result.get("valueRanges", []))}
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
        for title, rows in tabs.items():
            text = to_csv(rows)
            bundle.writestr(f"{title}.csv", text)
            manifest["tables"][title] = {
                "rows": max(text.count("\n") - 1, 0),
                "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            }
        bundle.writestr("manifest.json", json.dumps(manifest, indent=1))
    upload_bytes(drive, f"ledger_{run_id}.zip", backups, buffer.getvalue(), "application/zip")
    return manifest
