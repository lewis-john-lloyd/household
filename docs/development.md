# Development, tax law and releases

Working on the code.

## Development

```
pip install -e ".[dev]"
pytest
python -m ruff check src tests tools
python -m ruff format src tests tools
python -m mypy
python tools/leak_guard.py
```

Type annotations are gradual: the functions where one stage hands work to another are annotated (`tests/test_typed.py` keeps them so, with the types they share in `kinds.py`), and mypy checks every annotated function (`[tool.mypy]` in pyproject). The money modules (`lots`, `allocation`, `tax`, `retirement`) are typed in full: mypy rejects an unannotated function there (decision 8). The web app's TypeScript, the page's own code included, is strict throughout (`npm run typecheck` checks the server, the page and the tests). Ruff checks for real errors and likely bugs (pyflakes and bugbear) and keeps every file in one format (120 columns); CI and the push guard run both. A formatting-only commit goes in `.git-blame-ignore-revs` (`git config blame.ignoreRevsFile .git-blame-ignore-revs` once per clone). `tests/test_golden.py` pins whole outputs on made-up data (digests in `tests/golden.json`): a refactor must leave them alone, and a change meant to change an output re-pins them with `HOUSEHOLD_GOLDEN=update pytest tests/test_golden.py`.

The engine notebook calls `runner.run`, which calls the stages through `engine`: `stage_legacy` (the old workbooks into the ledger), `stage_ingest` (the inbox, review answers and prices; the only writer of the ledger) and `stage_compute` (Reports from the ledger). `ledgerio` opens the two spreadsheets and reads ledger tables; compute reads through a `LedgerView`, the ledger with a `LedgerReading` attached (renamed accounts, moved readings, corrected activity), worked out once from the ledger and passed along explicitly, `books` gives both stages the transactions as they now stand, and `runlog` keeps what each stage prints for the Status page.

The views' page modules (`web/src/page`) share one script, so a top-level name two of them declare is one name and the later silently replaces the earlier (TypeScript allows a `var` declared twice). `web/scripts/copy.mjs` refuses to build when that happens. A new edit kind needs its place in `changes.KINDS`, `_target` and the views' `edits.ts`; `tests/test_edit_contract.py` holds the two sides together and computes every sample's target, so a kind without one fails there rather than at ingest.

Every code file is named in lower case, the Apps Scripts' included (`code.js`, `web/src/code.ts`, `index.html`); only the top-level docs keep their conventional `README.md` and `CLAUDE.md`. Apps Script runs a project's files in its own order, so no file's top level calls into another's.

Optional local hooks: `pip install pre-commit && pre-commit install`, and `git config core.hooksPath .githooks` for the push guard.

An answer the page gets from the server (`google.script.run`) is a copy in which an object's property whose
value is `null` is gone: the page reads `undefined`. So the page asks `== null`, never `=== null`, of anything
the server sent, and the browser tests' stand-in for the server drops those properties the same way (`asSent`).

## Tax law

Federal and state rates, limits and withholding tables live in `src/household/taxdata.py`; each state's return and withholding method is in a module of its own. Every value cites the page of a source document that states it (`CITATIONS`), and each source is pinned by the SHA-256 of the PDF it was checked against (`DOCUMENTS`). The `tax_sources` report lists every value with its citation and a link to the PDF in the record store.

A release that changes tax law (each January) adds the new year's values and citations, then checks them against the PDFs:

```
python tools/verify_tax_law.py <folder of source PDFs>
```

It checks that each quote is on its cited page and states the value the code uses, that every bracket threshold appears, and that every row of Pub 15-T's annual married-filing-jointly table equals the brackets shifted by the table floor. Where a state prints no rate schedule or deduction formula, those are proved by reproducing every row of its printed tables and the amounts in its worksheets. It exits nonzero on any failure, missing document, or uncited value.

## Releases

The engine notebook installs a release tag: by default the newest one (`git ls-remote --tags`), so tagging a release is what upgrades it, and only the owner tags. Setting its `RELEASE` to a tag (`"v0.0.1"`) pins that one instead, which is how to roll back. Either way it installs `git+https://github.com/lewis-john-lloyd/household@<tag>` and prints the tag it installed.

The notebook holds only the household folder's id. It calls `runner.run(session, folder_id)`, which runs every stage in order: the legacy investments workbook, ingest, the legacy Net Worth tab, the legacy stock plan tabs, prices and compute. The old workbooks and how their tabs map onto the ledger come from `engine_settings.json` in the household folder (see `runner.py` for its parts; each is optional, and a part left out skips its stage), so a new legacy import needs a settings change, not a notebook change. A legacy stage that fails says why and the run goes on.

Ordinary commits leave the version number alone. When work is ready to run, one release commit sets the version in `pyproject.toml` and `household/__init__.py`, and the owner tags that commit.

`node tools/release.mjs` deploys a release from a checkout of it, step by step, each command echoed before it runs. With no option it is a dry run: it checks that the checkout is the release (the two versions agree, nothing uncommitted, the commit is origin's main or the release's tag), asks CI for its verdict on the commit (through `gh`, when installed), builds the views and runs the Node suites on what it built, then reads each Apps Script project's script through clasp and says file by file how the checkout differs from it, and whether the web app serves this build. `--apply` pushes each project that differs, reads it back, and points the web app's deployment at a new version of the script, so its address stays the same. A project whose manifest changed (its permissions or services) is pushed only with `--permissions`, after showing the change. It never tags: it prints the tag command for the owner. `tools/test/release.test.mjs` runs it in CI against a made-up checkout with clasp and gh faked.

The views carry the release they were built from: the build writes `dist/version.js` from `pyproject.toml` (`web/scripts/copy.mjs`), and the Status page sets it beside the release that made the reports (each stage records its own in `run_log`), saying what to do when they differ.

Versions are semantic, before 1.0 (the ledger's layout may still change between minor releases):

- **Minor (0.X.0):** a release that adds something to use: a reader, a page or view, a ledger or Reports table or column, an edit kind or a setting, or a change in what the engine computes.
- **Patch (0.X.Y):** fixes and hardening that add nothing new, and tooling, CI and docs.
- A release holding both is a minor one. Release notes cover everything since the last tag.
