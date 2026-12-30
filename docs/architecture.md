# How it fits together

Where the data lives, which piece reads and writes what, and the path an edit takes from the page to the
ledger. The reasons behind these choices are in [decisions.md](decisions.md); what each piece does in detail
is in the other pages.

## The pieces

Everything runs under the owner's own Google sign-in. Nothing in this repo stores data or credentials.

```mermaid
flowchart TB
    banks["Banks, cards, brokers,<br/>pay stubs, statements"] -- "downloads, PDFs" --> inbox
    gmail["Gmail receipts"] --> exporter["exporter<br/>(Apps Script)"] --> inbox
    county["County parcel pages"] --> assessor["assessor<br/>(Apps Script)"] --> inbox
    inbox[("Drive: inbox")] --> ingest["Ingest (Colab)<br/>the only ledger writer"]
    ingest -- "every file it read" --> records[("Drive: record_store")]
    ingest -- "a zip before writing" --> backups[("Drive: backups")]
    ingest -- "appends rows" --> ledger[("Sheets: ledger<br/>append-only")]
    ledger --> compute["Compute (Colab)"]
    compute -- "rebuilds every table" --> reports[("Sheets: Reports")]
    reports --> views["The views<br/>(Apps Script web app)"]
    reports --> nudge["nudge: weekly email<br/>(Apps Script)"]
    views -- "change sets" --> inbox
```

- **The inbox** is the only way in. A bank download, a statement, a seed file and an edit made in the views
  are all files dropped there, and ingest reads each the same way: identify it, check it, and file it.
- **The ledger** keeps every row ingest ever wrote. A correction is a new row, never an edit of an old one.
- **Reports** is rebuilt from the ledger by every compute. Nothing else writes it, and nothing in it is
  the only copy of anything.
- **The views** read Reports and never write the ledger: an edit becomes a change set in the inbox.
- **The Apps Scripts** (exporter, assessor, nudge) each do one small job on a schedule and are set up once
  ([apps-scripts.md](apps-scripts.md)).

## Inside the engine

`runner.run` calls the stages through `engine`, in order:

| Module | What it does |
| --- | --- |
| `stage_legacy` | The old workbooks into the ledger, once each; safe to run every time |
| `stage_ingest` | Every file in the inbox into the ledger, then review answers and prices |
| `stage_compute` | Reports rebuilt from the ledger |
| `ledgerio` | Opens the ledger and Reports, once for a whole run, and reads the ledger the way compute sees it |
| `sheets` | A spreadsheet held for a run (`Book`): each tab read once, and a stage's Reports tables written together |
| `fingerprints` | What a slow part rested on last time, so a run keeps what it made when nothing under it changed |
| `drivecalls` | Every request to Drive: counted, timed, and asked again after a wait when Drive refuses for its rate limit |
| `books` | The transactions as both stages reason about them |
| `runlog` | What each stage prints, kept for the views' Status page |
| `parsers/` | One module per kind of file: `sniff` says whether it is one, `parse` reads it |
| `retirement/` | The retirement plan: model, Social Security, tax, simulation, reports, inputs |

**Drive's rate limit.** Drive counts a request against the Google project a sign-in belongs to, and a notebook's
sign-in shares its project with every other notebook, so a run that asks Drive a dozen things can be refused in
a busy minute (403 `rateLimitExceeded`). A refusal is asked again after 2, 4, 8, 16, 32 and then 60 seconds, about
four minutes in all, each wait a line in the run's log; a server error or a dropped connection is tried a few
times. A run looks a folder up by its name once, and each stage's last line says what it asked of Drive and
what it waited.

**A day typed into the ledger.** Sheets keeps a typed date as a date cell, which reads back as a count of days.
The ledger's date columns are read as days either way (`sheets.iso_date`), and so are the settings whose value is
a day (`settings.DAY_SETTINGS`). A setting the engine cannot use is a warning.

**Settings and records.** A setting is a `parameters` row: something the household chose, or what a plan supposes.
A fact about a thing the ledger has a record of (a job, a grant, an account, a Line Item, a person, a fund, a loan, a
tax bill, a kind of home test) is kept on that thing's record instead (`records.py` lists the records and the kind
of value each field holds; `valuekinds.py` is the one list of kinds, which every setting has too). Most of the
engine still asks for such a fact by the setting name it once had: `ledgerio.read_ledger` adds the records' facts
to the parameters as they are read (`facts.with_records`), marked so the settings list and the settings check pass
them over, and nothing writes them down. Every ingest carries a fact still found as a setting to its record and
clears the setting in one write (`facts.move`). A ledger table that gained columns at its end takes them in its
header, its rows left alone (`sheets.ensure_tables`). Decision 30 in [decisions.md](decisions.md) has the reasons.

The rest of the package is the domain: categorization, budget, flows, investments, lots and wash sales,
taxes by year and state, mortgage, homes. Each takes frames read from the ledger and returns frames for
Reports, so it can be tested without Google.

## An edit, from the page to the page

```mermaid
sequenceDiagram
    actor You
    participant Page as The views (browser)
    participant Server as The views (Apps Script)
    participant Drive as Drive: web_edits, in the inbox
    participant Ingest as Ingest (Colab)
    participant Ledger as Ledger
    participant Compute as Compute (Colab)
    participant Reports as Reports

    You->>Page: change a Line Item, a budget line, a setting
    Page->>Page: stage it in the bar at the bottom
    You->>Page: Save
    Page->>Server: saveChanges(edits, an id for this save)
    Server->>Drive: changes_<time>Z.json
    Server-->>Page: the file, or an error
    Note over Page,Server: a save that didn't answer is checked (findSave) before the next one
    Ingest->>Drive: read the change set from the inbox
    Ingest->>Ingest: check every edit alone, then against the ledger
    alt any edit bad or stale
        Ingest-->>Drive: leave the file in the inbox, with every reason
    else all good
        Ingest->>Ledger: one atomic write: the edits' rows and the file's source_documents row
        Ingest->>Drive: file it in record_store
    end
    Compute->>Ledger: read
    Compute->>Reports: rebuild every table, editor_* and changes_written included
    Page->>Reports: next load shows the change
```

The details of each step, and how a discard or a lost answer is handled, are in
[views.md](views.md#editing-in-the-views).
