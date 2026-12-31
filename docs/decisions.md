# Decisions

Why the system is built the way it is, for the choices the code alone doesn't explain. Each says what was
decided, why, and what it costs. A new decision goes at the end; one that is reversed stays, marked as
replaced, with a pointer to the one that replaced it.

## 1. The ledger is a Google Sheet

**Decided.** The household's records live in a Google Sheet (the ledger), and every derived table in a second
one (Reports), both in the owner's Drive.

**Why.** The data stays in an account the household already controls and backs up, under its own sign-in
and Drive sharing; nothing runs a server or holds credentials. A person can open the ledger and read any row,
or fix a seed file, without this code. Sheets also evaluates GOOGLEFINANCE, which is how the engine gets
prices without network access of its own.

**Cost.** Sheets is slow and rate-limited (the views batch their reads and wait out quota errors), has no
transactions beyond one batch write, and keeps everything as text, so every reader parses columns
(`schema.py` declares them, and every table is read through it).

## 2. Only ingest writes the ledger

**Decided.** Ingest is the one writer of the ledger, and it only appends. Compute only reads the ledger and
replaces Reports (`sheets.replace_table` refuses any other spreadsheet). The views never write either.

**Why.** One writer means one place to check what goes in, one backup before each write, and a ledger that
can always be rebuilt from `record_store`. Append-only means a correction never erases what it corrects: the
earlier value stays as a row, and the later one is in force.

**Cost.** Every correction needs a way to be expressed as a new row: `txn_corrections`,
`activity_corrections`, settings that rename or move accounts. A wrong row can't simply be fixed in place.

## 3. The views edit through change sets

**Decided.** An edit made in the views is saved as a change set, a JSON file, into a Drive folder in the
inbox. Ingest reads it like any other file: checked, then appended, or refused whole with its reasons.

**Why.** It keeps decision 2: one writer, one set of checks, one record (`source_documents`) of where every
row came from. The web app needs only `drive.file` permission, not access to the ledger. A change set that
fails stays visible with every reason instead of half-applying.

**Cost.** An edit appears on the pages only after the next ingest and compute. Saving safely over an
unreliable connection takes care (an id per save, `findSave`, remembered discards; see
[views.md](views.md#saving-safely)).

## 4. Every file read is kept

**Decided.** `record_store` keeps every file ingest read, for good, under a descriptive name, and a backup
zip of the ledger is made before every ingest.

**Why.** The ledger can be rebuilt from the documents, a figure can be traced to the page it came from, and
a parser fixed later can read old files again.

**Cost.** The documents are as sensitive as the ledger, and removing something for good means removing it
from the ledger, `record_store` and every backup by hand ([safety.md](safety.md)).

## 5. Filed and computed taxes are kept apart

**Decided.** A tax year has the return as filed (`return_facts`, kind `filed`) and the return as computed
from pay stubs, vests and sales, shown side by side. Tax law values each cite the page of a source PDF,
pinned by its hash.

**Why.** The filed return is what the IRS has; the computed one shows whether the data explains it.
Keeping them apart turns every difference into a question to answer rather than a number silently
overwritten. Citations make each rate and limit checkable against the law, every year.

**Cost.** Two numbers for one line, and a yearly round of adding the new year's values and checking them
(`tools/verify_tax_law.py`).

## 6. The package's imports are an allowlist

**Decided.** `tools/import_guard.py` allows only pure standard-library modules, pandas, numpy,
scikit-learn, scipy's optimizer, pypdf and Google's clients. No network, subprocess or `os`.

**Why.** The engine runs with the owner's Google access, so what it may do should be visible at a glance;
widening the list is a reviewed change to one file. It is a policy that keeps changes reviewable, not a
sandbox.

**Cost.** Some conveniences are out of reach (no HTTP: prices come through Sheets).

## 7. Formatting and linting by tool

**Decided.** Ruff checks Python for errors and likely bugs (pyflakes and bugbear) and formats it at 120
columns; Prettier formats the web app's TypeScript and tests at 130. CI and the push guard check both.
Formatting-only commits are listed in `.git-blame-ignore-revs`. The page's HTML is left as written; its script
lives in `web/src/page` as TypeScript, formatted like the rest.

**Why.** Reviews look at logic, not layout, and a formatter settles every layout question the same way.

**Cost.** One large commit per formatter, which blame is told to look past.

## 8. Gradual typing: the boundaries, and the money calculations in full

**Decided.** The functions where one stage hands work to another are annotated, with the shared types in
`kinds.py`; `tests/test_typed.py` keeps them annotated, and mypy checks every annotated function. The modules
that do the money arithmetic (`lots`, `allocation`, `tax` and `retirement`) are typed in full: mypy refuses an
unannotated function there and checks every body (`[[tool.mypy.overrides]]` in pyproject). Their state has
named shapes rather than dicts of mixed values: the simulation's `Accounts`, `Year`, `Lifetime` and
`Outcome`, and the retirement inputs' `_Held`, `_Saved` and `_Spent`. Elsewhere, annotations are welcome but
not required. pandas frames are typed as frames, not by their columns.

**Why.** The contracts between stages are where a mistake spreads furthest, and they are few. The money
modules are where a wrong type turns into a wrong number without an error. Annotating every helper elsewhere
would add more noise than safety, since most of the code passes frames whose columns `schema.py` already
declares.

**Cost.** A frame's columns are not checked by mypy; the schema, the tests and the pinned outputs check them.
A new helper in a money module needs its types before it passes.

## 9. TypeScript's unchecked index access stays off

**Decided.** The web app compiles with `strict` and `exactOptionalPropertyTypes`, but not
`noUncheckedIndexedAccess`. That holds for the page's own code too (`web/src/page`, `tsconfig.page.json`),
which is checked against the server's types.

**Why.** Turning it on gave 190 errors, nearly all from reading a Reports row by its column name, where the
code already falls back for a missing cell (an empty string, zero, or null). Fixing them would add a fallback
to almost every line that reads a row without catching a real mistake.

**Cost.** A misspelled column name reads as missing rather than failing to compile. The end-to-end test
(`tests/test_end_to_end.py`) runs the pages on Reports that compute really wrote, which catches a renamed
column.

## 10. Whole outputs are pinned before a refactor

**Decided.** `tests/test_golden.py` runs the retirement plan, and ingest plus compute for two made-up
households, and compares a digest of every table with `tests/golden.json`. Digests are letters only.

**Why.** A refactor should change nothing, and module tests alone can miss a change in a table nobody
asserted on. Digests rather than the tables keep made-up figures out of the history, where one could look
like a household value to the push guard.

**Cost.** A change meant to change an output re-pins the digests (`HOUSEHOLD_GOLDEN=update`) and says in its
commit what changed; a failure names the table, not the row.

## 11. A budget is Groups of line items, and a line item is a Line Item

*Replaced by decision 31: a budget is its Line Item's, and nothing sits below a Line Item.*

**Decided.** The Budget page has three levels. A Group (`line_items.group`) is a high-level description:
home, media, giving. A line item is one Line Item, the level spending is categorized at. A budget line
(`budget_rules`) says how a line item's budget is set; most line items have one, and one with several (a
camp per child) shows each as its own row. A line item's kind comes from its budget lines' rules: Recurring
(`recurring`, `billed`, `loan`), Annual (`sinking_fund`, judged on the year so far), Floating (`trailing`,
`lookback`, `seasonal`) or Fixed; a line item with no budget line in force is Unplanned and folds into one
row at its Group's foot. Recurring charges, a giving line's recipients and a Line Item's budget lines are a
line item's breakdown, never line items of their own.

**Why.** A subscription is a line item of the media Group, not the other way round, and spending is only
ever categorized one level deep, so the budget can't be finer than a Line Item without guessing. Keeping the
kind derived from the rule means there is nothing new to keep in step.

**Cost.** Anything that wants its own line item needs its own Line Item (each streaming service, each part
of the mortgage), so Line Items multiply; a Group is a label, with no budget of its own beyond the sum.

## 12. A loan payment is split as it is categorized, by the schedule

**Decided.** A loan's monthly payment is one bank line. With the loan's parts recorded (`loan_parts`), categorizing
the books splits it: interest and principal from the amortization schedule that month, and what is left,
the escrow, shared across the escrow parts by their amounts (`mortgage.split_payments`). The ledger keeps the
payment as it came; the split is derived every compute. A `loan` budget rule budgets a part from the same
schedule.

**Why.** The schedule already knows each month's interest and principal, and the escrow moves at each
review: deriving the split means a recast, an extra payment or an escrow change is right everywhere at the
next compute, with nothing to re-enter. A split kept in the ledger would go stale.

**Cost.** A month with two running loans that both have the setting, or a payment that doesn't cover the
schedule's principal and interest, is left whole. The escrow parts' amounts are estimates, so their shares
are only as good as the setting.

## 13. Answers about merchants are proposal_decisions, read one way

**Decided.** An answer a person gives about a merchant key or a stub (its Line Item, whether its charges
recur, its name, the budget line it pays, whether gifts to it are deductible, why a stub's withholding is
off) is a `proposal_decisions` row of its own kind, keyed `<kind>:<key>`. The latest row per key is in force.
Every reader goes through `decisions.latest`; the module that uses a kind says what it means.

**Why.** One table and one rule (latest wins, the ledger keeps both) make a new kind of answer a few lines in
the change set reader and one reader call, with no schema change, and the history of every answer is kept.

**Cost.** The table is untyped: a kind's note means different things for different kinds, and nothing but
the reader enforces it. A kind with more than one value to keep would need its own table.

## 14. The views and ingest share the edit contract by test

**Decided.** A change set's edit kinds, their fields, the fields `was` carries and which edits replace each
other are written twice: in `web/src/edits.ts` for the views and in `parsers/changes.py` for ingest.
`tests/test_edit_contract.py` runs the built `edits.js` under Node beside the Python and fails when they
differ.

**Why.** Apps Script can't import Python and the engine can't run the page's code, so one of them would have
to be generated from the other; a test is simpler, and a drift is caught when it is made rather than when
someone saves.

**Cost.** A new kind is written in both places. The test needs Node and the built web app, so it runs in
CI's end-to-end job, not the Python job.

## 15. A run reads once, writes together, and keeps what hasn't changed

**Decided.** For one run, each spreadsheet is a `sheets.Book`: a tab is read once and held (a write through
`sheets` drops what was held; `review` and `price_requests`, which a person or a formula changes while a run
is going, are always read fresh), and a stage's Reports tables are queued and written together at its end
(`sheets.batched`: one request sizing every tab, then the values in a few). `runner.run` gives every stage
the same two Books (`ledgerio.one_run`). A part that is slow and rests on inputs it can name keeps a
fingerprint of them in Reports (`fingerprints`): the review rebuild and the retirement simulation are
skipped when theirs is unchanged and the tables they wrote are still as that run left them, and the log
says which run's work stands. The fingerprint includes the release, so no release keeps what an older one
made.

**Why.** A correction is only as quick as the run that applies it. Read and written a table at a time, a
run on the test fixtures made about 500 Sheets calls, enough on a real ledger to wait on the per-minute
quota; nearly all of a run with nothing new was reading tabs again and rebuilding what had not changed.
The same run now makes about 35.

**Cost.** Reports for a stage land together or not at all: an error in compute leaves Reports as the last
full run left it, which is safer, but a part that finished before the error is not there to look at (the
log has what it said). A skipped part's tables carry the id of the run that made them, not the latest one.
A fingerprint is only as good as the list of what it covers: an input left out of it would keep stale
work, so each is built from the values the part is handed, and a test changes one and checks the part
runs again.

## 16. A change in hand shows in everything that follows from it, marked as not yet run

**Decided.** A change that is staged, or saved and waiting for a run, is shown as if the run had applied
it: in the thing it names and in every figure that follows from it (a status, a sum, a total, a due date).
Each such figure carries a quiet mark, a dotted underline with its meaning in words for a pointer and a
screen reader, and one line on the page says what the mark means. The figure is worked out by the engine's
own rule, held in the views as a pure function (`web/src/afteredits.ts`) and checked against a fixture the
engine writes and checks too (`tests/test_after_edits.py`). What no edit reaches stays exactly as the last
run left it.

**Why.** An edit takes effect only when someone runs ingest and compute, so without this a page says one
thing about what was just changed and another about everything it changes: a line with its papers attached
still reads as needing them, a total does not move, and after Save the change vanishes until the run. The
earlier form, a sentence beside the old number ("after the next run, about"), made the reader do the
subtraction and covered only the figures someone had thought to preview.

**Cost.** Each rule has a second home in the views, kept honest only by its fixture: a rule changed in the
engine without its fixture written again fails both sides' tests, which is the point, but a rule with no
fixture would drift unseen, so none is added without one. The page can only carry a change through what it
holds: a setting that changes which lines exist at all (the medical Line Items) is still changed under
Setup's Settings, and shows at the next run. A second edit of a saved setting says it replaces the saved
value, not the ledger's, since ingest applies change sets in order (`parameterWas`); a saved change set
discarded after that makes the second one stale, and ingest refuses it with the reason.

## 17. What a line is, who it was for and what it was part of are three facts

*Its words are replaced by decision 31 (a line of the ledger is a Transaction, and what it is filed to is a Line Item); what it decides stands.*

**Decided.** A line's Line Item was being asked three things: what was bought, which budget line pays, and
what happening it belonged to. They are kept apart (`owners.py`). Categorization still says what a line is,
and that is its **type**. For most lines the type is also the line item that pays. For the types the
household's types that ask name (the `types` records marked asking), from the day in `owned_from`, it is not: such a line is filed under
its **owner**, the line item it was for, and keeps its type beside it. The owner is the first of: a person's
answer for the line (a `txn_corrections` row, field `owner`), a standing answer for its merchant
(`proposal_decisions`, kind `owner`), the `default_owner` setting, and failing all three the line stays
under its type's name and Review asks who it was for. An **event** is a named happening with the days it spans, a first day and for
a longer one a last (the `events` table), that a line is tagged with by hand (field `event`); the tag changes
neither the line's line item nor the day it counts on, and the span claims no line: a line is the event's because
it was tagged, whenever it was paid. A Line Item whose record says it ended (`retired`) is asked about again from that day.

**Why.** With one label, a meal out on a child's tournament weekend was either a meal or the child's
activity, chosen differently each time, so neither total could be trusted. A line item should say who or
what context pays; what was bought is a property of the merchant or the receipt and can be inferred; an
event cuts across both and across years. Keeping the owner as the Line Item means budgets, flows and the
spending chart need no second code path: they read `line_item` as before, and the type is one more column
for the views that want it (Cashflow and Over time by type, Search, an event's breakdown).

**Cost.** Every line of an owned type needs an answer no merchant can give, so Review has a second kind of
question; a standing answer per merchant and a default keep that short, at the price of some lines filed by
habit. A split's parts share the line's owner unless a part names its own (`type@owner`). An event's cost
counts each line on the day it was paid: a trip booked a year ahead is in that year's budget, not the
trip's. Counting it in the event's year, with the booking held as prepaid, was considered and set aside.

## 18. A merchant is the unit a person corrects, and its history follows

**Decision.** What a person says about a merchant is kept as answers about its key (`proposal_decisions`), and each changes every line the merchant has, past and to come, at the next run (`merchants.py`, `categorize.py`). A merchant's lines are one Line Item (`line_item`), or each asked about (`merchant_ask`), or nothing standing (the answer rejected). Keys said to be one merchant (`merchant_merge`) count under one key from the first step of categorization, so review, answers, owners and recurring charges all see one merchant. An every-line answer can be given over the answers its lines already have (`merchant_sweep`, with its moment): a line's answer recorded before the moment gives way, one recorded after stands.

**Why.** A store answered once as one Line Item and later found to be mixed left its whole history filed wrong, with no way to reopen it short of finding each line; and the other way round, lines answered one by one stayed as they were when the store turned out to be one thing. Order of precedence alone could not say which was meant, since a line's own answer always won. Dating the merchant's answer against the line's makes the later word stand without deleting the earlier one, and taking the merchant's answer back restores every line's own.

**Cost.** A sweep gives way to nothing but time, so a deliberate exception made before it is swept with the rest and has to be made again. A merge changes the key recurring charges and owner answers are looked up by: what was said of the merged key stops applying until it is said of the other.

## 19. The projection reads the books before it reads an estimate

**Decision.** Where the books can say a figure of the return, the projection uses it: deductible giving, mortgage interest and property tax paid, interest and dividends, and the care that counts toward the dependent care credits (`taxbook.booked`, `projection.BOOKED`). A typed estimate is used only for a figure the books have nothing for. Beside each figure the Taxes overview shows what the budget planned, so the gap between the year so far and the year as planned is in view and not folded into the number.

**Why.** The typed estimates went stale without anyone noticing, and one of them had drifted a third away from what was paid. The books are corrected every week; an estimate is typed once.

**Cost.** Early in a year the booked figures are small, so the projection understates the deductions and overstates the tax until the year fills in. The projection does not blend the two.

**Care is asked, not inferred.** Whether care counts turns on why it was bought, which no Line Item or payee says, so a care line counts only when a person marked it tax eligible (`taxuse.py`). An unmarked line is listed as waiting and is not counted either way.

**A home's records come first.** Mortgage interest and property tax are not waited for in the books at all: the loan's schedule gives the whole year's interest in January, and the tax bill gives the tax (`taxbook.home`). They stand ahead of the books' lines and of a typed estimate, so neither a Line Item setting nor an estimate is needed for a home whose loan and bill are in the ledger. A home loan with no row in `loans` adds nothing: the way to count it is to give it one.

## 20. Line Item, Group and type are three things

*Replaced by decision 31: a budget is its Line Item's, and nothing sits below a Line Item.*

**Decision.** A Line Item is the budget primitive: every line, or part of a split, sits in exactly one. A Group is a set of Line Items. A type describes the thing bought and is independent of the Line Item: a line has at most one, from itself, its merchant or its Line Item (`linetypes.py`). The types are a short flat list the household keeps. A line nothing gives a type is untyped, and no one is asked.

**Why.** Type was first drawn as a property of a Line Item, which fails at once: a Line Item like `kids` holds petrol, food and media. And a kind of thing like petrol is spread over Line Items in different Groups, where no Group can gather it without pulling it out of its budget. Asking for a type on every line would have made Review far longer for a view that is looked at now and then.

**What stayed.** A type that asks which budget line each line belongs to is still a Line Item as well (decision 17), since that is how a merchant comes to be of that type. Types are flat: nothing rolls up into a larger type, and what used to be a Line Item for trips is an event (`owners.py`).

## 21. The tax overview holds only what can still move

**Decision.** The Taxes overview shows two kinds of thing and nothing else (`taxlevers.py`). Pay that happens to the household, a vest or a bonus, with what it did to the bottom line. And what the household still decides, what is sold, given, put away before tax and withheld, each with what another 1,000 of it does. A figure fixed before the year starts or pinned by a cap is a line of the return and stays on Return.

**Why.** The first overview gave every figure of the return the same three columns: budgeted, booked, counts. Most of them had no budget, mortgage interest is known from the loan in January, and under the cap on state and local taxes neither property tax nor state withholding can change the return at all. A page of figures that cannot move hides the few that can, and a column that is empty for most rows is not a column.

**How an effect is found.** Both returns are worked again without the pay, or with 1,000 more of the thing, and the difference in what is owed is the answer (`taxlevers.owed`). No marginal rate is looked up, so a floor, a cap, a phase-out and the loss limit count as the returns count them, and an effect of nothing is said as nothing.

**Cost.** Which one-off pay a stub is, the stub says: its income line is named for stock, or a bonus, or neither (`taxlevers.one_off`). The words that mean stock are a short list in `projection.VEST_PAY`, so an employer that calls a vest something else needs its word added. Each effect is measured against the whole year as it stands, so the effects of two things do not add up exactly to the effect of both.

## 22. The rate vests are withheld at is an election with a day

**Decision.** A household elects the federal rate its vests are withheld at, and can change it whenever it likes. So it is kept as what it is: each election a record of the day it starts and the rate (decision 30 says where it is kept), the latest on or before a vest's day in force. The projection withholds each vest to come at the election in force on its day, the plan card shows the elections as a history, and a vest stub withheld at another rate than the election in force that day is flagged.

**Why.** It was one number, `planned_supplemental_rate`, meaning "from now on". That could not say a rate was changed in October, so a year with two rates projected the vests to come at whichever the recent stubs happened to show, and there was nothing to hold a stub against: a payroll that ignored an election looked the same as one that applied it.

**What stayed.** A what-if that asks for one rate (a scenario, the knob's preview) still gets that rate whatever was elected.

**Amended: one rate, for vests and bonuses, said once.** The election is of the rate supplemental pay is withheld at, and a bonus is supplemental pay as a vest is: the stubs show both at the same rate. So the pages name it for supplemental pay, next year's plan withholds the bonus and the vests at it, and a bonus stub of the job that pays the vests is held to the election as a vest stub is. With no election in force on a day, the rate is what the latest supplemental stub was withheld at (a vest's or a bonus's before a small payment's, which payroll does not always withhold at the elected rate). It had been the average of the last ninety days of stubs, and across a change of election that is a rate no one ever chose: two months at one rate and one at another gave a third. The plan's rows carry the rate in force and what says so (`supplemental_rate`, `supplemental_from`), so every page shows the same number and where it comes from, and Pay's Equity has one card for it, not a knob in one card and the elections in another. It was a setting named for its day, `vest_rate:<day>`; decision 30 moved it to the job it is made at.

**Amended again: the history is read from the stubs.** A stub records what payroll withheld, so the rate over time needs no one to write it down: for each job, the first day at each rate (`projection.rate_history`, in Reports as `supplemental_rates`). The elections stay for the one thing a stub cannot say, a change made at payroll that no stub shows yet. The two are read together in date order, the latest on or before a day in force, so an election stands from its day until a later stub says otherwise. The pages list the history from the stubs above the elections, and only an election can be removed.

## 23. Pages are grouped by what a person comes to do

**Decision.** Eight pages and a Setup corner: Pay gathers Jobs, Equity, Withholding and next year's paychecks; Wealth gathers Investments and Retirement; how the household is set up (its people, accounts and settings, and who may use the views) is behind a button in the header.

**Why.** Ten pages had grown one at a time, each named for the data it drew. Pay was in three of them, the vest rate was set on one page and applied on another, and Status held two parts that were not status. A phone showed half the row.

**What stayed.** Each gathered view keeps its own code, state and link, so nothing that opened a page stopped working, and the order of pages is still the household's to drag.

## 24. A record is changed by a form on the page that shows it

**Decision.** An account, a loan and what happens to it, a tax bill, a home's value, the allocation targets and a grant are each an edit kind of their own, declared as one record in `parsers/rowkinds.py` (fields, checks, words, rows) and looked up by `parsers/changes.py`.

**Why.** Each is a yearly event that otherwise meant typing into the ledger: a new grant, the escrow analysis, a tax bill, an account closed. And the kinds before them were branches in four long chains, which a seventh would have made worse.

**How a change reads back.** The ledger only grows. An account or a loan is the last row of its id, everywhere (`schema.standing`), and ingest holds a new row against the rows that stand, so going back to an old value is a change too. A loan's extra principal on a day is what was last said of it. The allocation targets are replaced whole from a day, as they always were read.

## 25. The household's words are in its ledger

**Decision.** What a bank's download calls a kind of spending, and a store's department for an item, are the household's own records (`line_item_words`: a source, a word, the Line Item it means), shown and changed on the Line Item they mean. The engine's source holds no such list.

**Why.** The lists named one household's Line Items in a public repo, against the repo's own rule, and they went stale whenever a Line Item was renamed or ended. As settings they follow a rename, show where they are used, and are nobody else's business.

**Cost.** A new ledger starts with no words. Review's guesses then rest on the model alone until the household adds some.

## 26. Who the adults are, and when anyone was born, is said once

**Decision.** The household's people (Setup, Household) are the one place. The settings `household_adults` and `birth_date:<person>` are retired, as are `planned_supplemental_rate` (an election with a day, decision 22) and `property_tax_paid_next_year` (a day per bill). A retired setting still set is a warning that says where its fact lives now (`settings.RETIRED`).

**Why.** Each was a second home for a fact another page already kept, and the two could disagree with nothing to say which stood.

## 27. The county check names its county

**Decision.** `assessor/` reads one county's site and says which: in its code, its manifest's fetch allowlist and its tests.

**Why.** Apps Script fetches only the addresses its manifest lists, and the manifest is part of the script, so the site's address cannot be a setting. The reader is written to that site's pages besides. A parcel number, an address and an owner's name are household data and are in none of it: each home's parcel is read from the ledger at run time.

## 28. The views time themselves

**Decision.** Every call from the page to the server is timed by the two ends that can see it: the server says what it spent with its answer, and the page, which alone knows how long it waited, keeps the row and sends rows in batches to one file of the views' own in the person's Drive. Status shows the record. A row holds a call's name, times, counts, the screen and the release, and nothing a page shows.

**Why.** The views' own code can be timed under Node on a made-up Reports of the real size, and comes to between 1 and 50 ms a call. The second or so a person waits is Google starting the script, Sheets handing over the tab and the answer's trip, and none of that can be measured anywhere but in use. Writing a file at the end of every call was considered: a call has no shutdown to hook, and a Drive write would cost about what the call it timed did. Sending what the server spent with the answer costs nothing.

**Cost.** A call that reads for a page answers `{answer, spent}`, not the answer bare, so anything that calls one directly takes `.answer`. A batch written in the same second as another, from two tabs, can lose one of them: taking a lock would make a Save wait behind the record.

## 29. The page keeps what it reads, in memory and nowhere else

**Decision.** The page asks the server for a thing once and answers itself after that, for as long as its tab is open. What it keeps is held in the page's variables: nothing of the household's is written to the browser's storage, and closing the tab drops it. The lines are read once as Reports' own tables, and the page makes Search, one line's page, a merchant's lines and the lines behind a number from them with the code the server uses. After the opening page has drawn, the other pages' data is read in the background, the same on a phone as on a computer. What is kept stays until the page is reloaded: the page does not look for a new engine run.

**Why.** The record of the first day of timing says a call takes seconds whatever it returns, most of that outside the script (Google starting it, and the trip there and back). Opening the views on Status made five calls, and coming back to Status three more each time. Reports change only when the engine runs, so asking again between runs buys nothing. Keeping the data in the browser's storage would have made the second visit fast too, and was turned down: the household's books would then sit on the disk of every machine that had opened the views. Memory costs a few megabytes while the tab is open and leaves nothing behind.

**Changes not yet applied.** They are never part of what is kept. Each page draws the saved and the unsaved changes over what it holds every time it draws, so memory cannot make a page forget one or show one twice. The saved ones are read as the page opens, with the numbers, so the two always belong to the same moment.

**Until a reload, not until a run.** A check for a new run was built (a small ask when the tab was looked at again, then everything read afresh with the unsaved changes kept) and taken out. The household uses the views from one device at a time and knows when it has run the engine, so reloading the tab is a rule one sentence long, where the check was the most intricate part of the page's memory and redrew pages by itself.

**Cost.** A tab left open through an engine run shows the run before it until it is reloaded, and nothing on the page says so; a reload drops changes not saved yet (the browser asks first). The lines' tables are the largest thing the page reads (about a megabyte for a made-up Reports of the real size), and are read even by a visit that never opens Search (not with `&warm=no`). An answer made in the page and one made by the server must agree, so both are made by one table of functions in a module both load, and a test compares them. A page open from before a deploy that changes what the server offers must be reloaded. Reading every page in the background spends requests to Sheets that a visit to one page would not, so the server keeps Reports' tab names for ten minutes and each call makes one request where it made two.

## 30. A fact about a thing is kept on that thing's record

**Decision.** A setting is something the household chose, or what a plan supposes: a target refund, the order of the pages, the age the retirement plan runs to. A fact about a thing the ledger has a record of is kept on that thing's record. So a job has a record (`jobs`: the day it ended, its plan's match, the most it lets be deferred, whether it converts after-tax money to Roth, its bonus) and its own elections of the supplemental rate (`supplemental_elections`); a grant has one (`grants`: whose it is and at which job, the company when it has no ticker, a price); an account's record holds the name it is shown as, the payee a transfer to it is named by and the ids the old workbook read it under; a Line Item's holds what it counts as, whether it is offered first and the day it ended; a person's holds their address; a fund's holds the public fund it moves with. The types, a bank's or a store's words for a Line Item, the kinds of home test, a loan's parts and the day a tax bill was paid are tables of their own (`types`, `line_item_words`, `home_test_kinds`, `loan_parts`, `property_tax_payments`). `records.py` lists the records and what kind of value each field holds; a setting may be keyed only by something that has no record (a page, an alert, a store, a plan year, a deduction's name).

**Why.** Thirty-four kinds of setting were facts about an account, a loan, a grant, a Line Item, a person or a job, kept in the settings beside the thing's own table. Each was untyped, so a day typed as a date cell switched a feature off for two days; each was keyed by a name and not the thing, so a match "for a person" would have been read for both of that person's jobs in a year they changed; and a grant, having nowhere to say whose it was, belonged to no one. Next year's plan left a job out because nothing but the age of its stubs said whether it went on.

**How a value is held.** `valuekinds.py` is the one list of what a value may be (a day, a share, an amount, a name). Every setting has a kind (`settings.KIND`) and every field of a record has one, checked where the value is typed in the views and again when ingest reads the change. The views' copy is in `web/src/edits.ts`; `tests/test_edit_contract.py` holds the two together, record by record and value by value.

**How the views edit one.** A record is edited whole: an edit gives its key, every field as it should stand and, in `was`, every field as the page read it, so a change made against a record that has since changed is refused. Compute publishes every record that stands a row a field (`editor_records`), and the page reads any of them the same way (`recordNow`, `stageRecord`, `fieldControl`). A Line Item, a person, a fund and an account were already edited whole; their edits now carry the new columns.

**How the engine reads them.** A job's terms, its elections and a grant's owner are read where they are used (`jobs.py`, `equity.grants`). The rest were read all over the engine by a setting's name, and still are: `facts.as_settings` gives each under the name it has always had, from the records, and `ledgerio.read_ledger` adds those rows to the parameters as they are read (source `record`), so no reader changed and nothing writes them down. The settings list and the settings check pass them over.

**How a ledger gets there.** A ledger table that gained columns at its end takes them in its header with its rows left alone (`sheets.ensure_tables`); a writer that does not know the new columns leaves what the row it replaces says there (`schema.CARRIED`). Every run of ingest, a fact still found as a setting is written to its record and the setting cleared, in one write (`facts.move`); one that names nothing the ledger knows stays where it is and is said, so nothing is dropped unseen. A second run finds nothing to do.

**A change set from a page of before.** A page that was open before a release knows nothing of the fields the release added to a Line Item, a person, a fund or an account, so the record it says it replaces leaves them out. That says nothing of them: they are not held against the ledger, and the row written keeps what the ledger says there (`rowkinds.later`, `schema.CARRY`, `inbox._Tables.carried`). And since an edit is recorded at the time it was saved, one applied late can be older than a row the engine wrote meanwhile (the move's): having passed the check that nothing it read has changed, it takes that row's time and stands (`inbox._Tables._in_time`). Without the two, the first run of 0.80.0 refused a change set saved an hour before it, and would then have written an edit that never stood.

**What stayed a setting.** What a plan supposes of a person or a Line Item (`retirement_spending:<line_item>`, `social_security_claim_age:<person>`), a store's receipt senders, a deduction's kind (`pay_line`), who gets an alert (`alert_to`), and the household's cutover day (`owned_from`).

**Also from the same audit.** The retirement plan's spending starts from the budget's targets where the budget has one for a Line Item, as next year's pay plan does, and from what was spent where it has none (`retirement.ledger.budget_year`). A name the ledger uses (an account's owner, a pay stub's person) is held against the household's people and said when it is not one of them, as is a birth date on a Social Security statement that is not the person's (`people.unknown`). What on a stub is big enough to be a vest or a bonus is said in one place (`jobs.VEST_SIZED`). And each list the page works out again from changes in hand is held to the engine's working of the same changes by a fixture both check (`tests/test_after_edits.py`): medical, home tests, people, events, merchants and home projects.

## 31. A Transaction is filed to a Line Item, a Line Item is in a Group, and a Line Item has one budget

**Decision.** Three defined terms, written with their capitals wherever a page or a doc means the defined thing. A **Transaction** is one movement of money in the ledger. A **Line Item** is what a Transaction (or a part of a split) is filed to, and what a budget is for. A **Group** is a set of Line Items, and is their sum. That is the whole tree: nothing sits below a Line Item and nothing between a Line Item and its Group. The same words in lower case stay ordinary nouns (a pay stub's line, a tax return's line, a bank's own category for a charge).

A Line Item has at most one budget, and the budget is the Line Item's own: how it is worked out, its amount, how often, the account it is paid from. A budget has no name of its own. A recurring charge that has a budget of its own is a Line Item of its own. A loan's principal and interest are one Line Item, and the loan's schedule says how much of a payment is which where the tax return needs the interest.

**Why.** The Budget page had rows that could not say whether they were within budget: a Line Item that held several budgets showed each beneath it with a target and no spending, because spending is filed to the Line Item and not to a budget. Recurring charges and a loan's parts hung beneath Line Items the same way, and who was given what hung beneath a giving Line Item. Every one of those was a level below the one Transactions are filed to. With one budget per Line Item, every row has a budget beside what it spent, and the level between (which the pages had called a category) has nothing left to do.

**How it is held.** The words: the pages' strings are held to the capitals by a test (`web/test/terms.test.ts`), with each ordinary use listed there. The one budget: a change set that gives a Line Item a second budget is refused (`changes._other_budget`), and the pages do not offer one. Several budgets on one Line Item from before are still read and added up, are named on the Status page, and are resolved by the household: merged into one in the Line Item's drawer, or the Line Item split into several on Books, Line Items, each new one taking a budget. A split is the edits there already were (new Line Items, the old budget ended and one started on the Line Item that takes it, the old Line Item ended from the day), so the books ask again about the Transactions filed to what ended, a merchant at a time. A Line Item made without a name says it needs one, and one in no Group says it needs a Group (`stage_compute._line_item_notices`).

**The ledger.** The tables and columns took the new names in place (`schema.RENAMED_TABLES`, `schema.RENAMED_COLUMNS`): the first run after the release renames the tabs and their header cells and changes no row. A word kept as a value in a row from before (an edit's kind, a setting's key) is read as the word of now (`schema.OLD_WORDS`), and a change set saved by a page from before is read the same way (`changes._as_now`). `budget_rules.line` stays as the key a budget row was written under: a new budget is written under its Line Item's name, and one from before keeps the name it had, which no page shows. The settings that list Line Items for a tax or plan use keep the keys they had (`tax_care_categories` and the like).

**What moved.** Who was given what, and whether it is deductible, is on Taxes, Giving, beside Medical: it is a question of the tax year. The Budget page keeps the giving Line Items as rows like any other. A loan's parts are Line Items of their Group; the row that rolled them up is gone, since the Group is that sum.

**What stayed.** Type is still independent of the Line Item (decision 20's substance), and who a Transaction was for and what it was part of are still their own facts (decision 17). The verb is still categorize.

## 32. A tax figure comes from the books, then from you, then from last year; and a child's spending names the child

**Decision.** A figure the projected return needs is taken, in order, from the books or a record that can say it, from an estimate the household typed, and from last year's return. Wisconsin's college savings subtraction and what it adds back come from the education accounts (Schedule CS), its private school tuition subtraction from the tuition Line Items (Schedule PS), and its exemptions from the household's people. A figure that tends to stand from one year to the next (`projection.CARRIED`) is last year's until it is changed on its line, which makes it the year's estimate.

What is spent on a child is filed to a Line Item that is that child's own. A Line Item that counts as care or tuition, or that sits in a Group kept for the children, and names no child is counted as needing one.

**Why.** An estimate typed once goes stale and can hold what the books later give: an estimate of Wisconsin's subtractions made before the engine read the education accounts counted college savings a second time when it did. The books are the record, so they are asked first, and a typed figure is for what they cannot say. Last year is the best first guess at what neither says, and saying so on the line is what lets it be corrected.

The rules that turn on a child need to know which child: the limit on tuition is for one pupil, the care credit turns on a child's age, and a refund for one child must not take away from what was paid for another. A Line Item shared between children cannot answer that, so none is.

**How it is held.** `taxbook.booked` says where each booked figure came from, and `projection.working` gives every line its parts, each named for its source, so the page shows it. A booked figure stands in for the typed one (`projection.BOOKED`). Other Wisconsin additions and subtractions keep their own lines on the return, where they are changed, and an estimate of other subtractions standing beside the booked ones is named in their working and in the run log. `people.needs_child` finds the Line Items, the run counts them, and the Status page lists them.

**Not done.** A part-year return's proration of either Wisconsin subtraction: a part-year year takes the figures typed for it. A year whose last return is not in yet carries nothing.

## 33. A Line Item and a Group do not share a name

**Decision.** No Line Item in use has the name of a Group, its own or another's. A Line Item that has ended, or that was renamed away, counts for neither side, so a Group may keep the name of the Line Item it was split from.

**Why.** A setting and a page name a thing by its name alone. `retirement_spending:<name>` is about a Line Item or a Group, and with one name for both it could not say which: a Line Item split into several left its Group answering to what had been said of the Line Item, and a year of the plan moved for it. One name, one thing, and nothing has to guess.

**How it is held.** `owners.shared_names` finds the names. A change set that would make one is refused whole, with the name (`changes._shared_names`); the forms that name a Line Item or a Group say so before anything is staged (`sharesName`). A name the books already share is not held against an edit that leaves it alone: the run counts it (`line_items_shared_names`) and the Status page lists it under "Line Item shares its name with a Group" until one of the two is renamed.

The words the engine itself reads are the Groups `income`, `savings` and `taxes` and the Line Items `transfer` and `pay`. Nothing reads a Line Item as tax by its name: what the `taxes` Group holds is tax paid from the accounts, whatever the Line Item is called (`flows._tax_parts` names them for Cashflow), and a transfer is left out of spending by the Line Item's name, whatever Group holds it.

**Not done.** Those words are still names in the code, not settings.

