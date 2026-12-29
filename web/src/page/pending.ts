// Editing: the pending changes and saving them as a change set.

// --- editing ---------------------------------------------------------------------------------------
// Edits are staged here, one per setting (a newer edit of the same thing replaces the older), and
// shown in the pending bar. Save sends them to saveChanges, which writes one change set for ingest.
var editor: EditorData | null = null,
  editTab = "review";
/** A staged edit and how it reads in the pending bar. */
interface StagedEdit {
  edit: Edit;
  text: string;
}
/** An entry a Save sent: the setting it changes and the staged edit. */
interface SentEdit {
  target: string;
  entry: StagedEdit;
}
var staged: Record<string, StagedEdit> = {},
  stagedOrder: string[] = [];
/** A saved edit no run has applied yet, and the change set it is in. */
interface SavedEdit extends StagedEdit {
  set: string;
}
// What was saved and is waiting for ingest and compute: shown as saved, not as unchanged, until a run applies
// it and the page reads the result (a staged edit of the same setting comes first).
var savedEdits: Record<string, SavedEdit> = {};

/** The edit in hand for a setting: one waiting to be saved, else one saved and not yet applied, else null. */
function edited(t: string): StagedEdit | null {
  return staged[t] || savedEdits[t] || null;
}

/**
 * Every edit in hand, in the order it applies: those saved and waiting for a run, then those staged (a staged
 * edit of the same thing takes the saved one's place). What a page shows follows from these as if a run had
 * applied them (afteredits.ts), marked as resting on facts no run has applied (unrunMark).
 */
function editsInHand(): EditInHand[] {
  var out: EditInHand[] = [];
  Object.keys(savedEdits).forEach(function (t) {
    if (!staged[t]) out.push({ edit: savedEdits[t].edit as Record<string, string>, saved: true });
  });
  stagedOrder.forEach(function (t) {
    out.push({ edit: staged[t].edit as Record<string, string>, saved: false });
  });
  return out;
}

/**
 * What a setting's edit replaces, for ingest to check that nothing changed under it: the value a saved change
 * waiting for a run gives it (ingest applies the change sets in order, so that is what it will find), else the
 * ledger's as the last run read it.
 */
function parameterWas(key: string, ledger: { value: string } | null): { value: string } | null {
  var saved = savedEdits[editTarget({ kind: "parameter", key: key })];
  return saved ? { value: String((saved.edit as Record<string, string>).value) } : ledger;
}

// --- records: a fact about a thing is kept on that thing's record (records.py), and edited there whole ---

/** Whether two names are one employer: one's first word is a word of the other (jobs.same_employer). */
function sameEmployer(a: string, b: string): boolean {
  var words = function (name: string) {
    return String(name)
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, " ")
      .split(" ")
      .filter(Boolean);
  };
  var wa = words(a),
    wb = words(b);
  return wa.length > 0 && wb.length > 0 && (wb.indexOf(wa[0]) >= 0 || wa.indexOf(wb[0]) >= 0);
}

/** A record's fields as the ledger has them (editor_records), or null when it has none. */
function recordStored(kind: string, id: string): Row | null {
  var of = editor && editor.records ? editor.records[kind] : null;
  return (of && of[id]) || null;
}

/** Every field of a record's kind, from a row that may leave some out. */
function recordFields(kind: string, from: Row | Record<string, unknown> | null): Row {
  var out: Row = {};
  Object.keys(RECORD_KINDS[kind].fields).forEach(function (f) {
    out[f] = String((from && (from as Row)[f]) || "").trim();
  });
  return out;
}

/** A record as it will be: the staged or saved edit of it, else the ledger's; null when there is none, or it
 * is taken out. */
function recordNow(kind: string, id: string): Row | null {
  var e = edited(kind + "|" + id);
  if (e) return (e.edit as Row).remove === "yes" ? null : recordFields(kind, e.edit as Row);
  var stored = recordStored(kind, id);
  return stored ? recordFields(kind, stored) : null;
}

/** What an edit of a record replaces, for ingest to check that nothing changed under it: what a saved change
 * waiting for a run leaves (ingest applies the change sets in order), else the ledger's; null when neither. */
function recordWas(kind: string, id: string): Row | null {
  var saved = savedEdits[kind + "|" + id];
  if (saved) return (saved.edit as Row).remove === "yes" ? null : recordFields(kind, saved.edit as Row);
  var stored = recordStored(kind, id);
  return stored ? recordFields(kind, stored) : null;
}

/** One field of a record as it will be, "" when it is not set. */
function fieldNow(kind: string, key: Row, field: string): string {
  var now = recordNow(kind, recordId(kind, key));
  return now ? now[field] || "" : "";
}

/** Whether a field of a record rests on a change no run has applied: staged, saved, or "" for neither. */
function fieldUnrun(kind: string, key: Row, field: string): Unrun {
  var id = recordId(kind, key);
  var t = kind + "|" + id;
  var stored = recordStored(kind, id);
  var was = stored ? String(stored[field] || "") : "";
  var at = function (e: StagedEdit | undefined) {
    if (!e) return false;
    return (e.edit as Row).remove === "yes" ? was !== "" : String((e.edit as Row)[field] || "") !== was;
  };
  return at(staged[t]) ? "staged" : at(savedEdits[t]) ? "saved" : "";
}

/**
 * Stage a record with some of its fields changed: the whole record goes, as it will stand, with the one it
 * replaces. A change that leaves it as it already stands takes the staged edit back instead. remove takes the
 * record out.
 */
function stageRecord(kind: string, key: Row, changes: Row, text: string, remove?: boolean) {
  var id = recordId(kind, key);
  var t = kind + "|" + id;
  var was = recordWas(kind, id);
  var next = recordFields(kind, recordNow(kind, id));
  Object.keys(changes).forEach(function (f) {
    next[f] = String(changes[f] || "").trim();
  });
  var head: Edit = { kind: kind };
  Object.keys(RECORD_KINDS[kind].key).forEach(function (k) {
    head[k] = String(key[k] || "").trim();
  });
  if (remove) {
    if (!was) unstage(t);
    else stage(Object.assign(head, { remove: "yes", was: was }), text);
    return;
  }
  var same = Object.keys(next).every(function (f) {
    return next[f] === (was ? was[f] : "");
  });
  if (same) {
    unstage(t);
    return;
  }
  stage(Object.assign(head, next, { was: was }), text);
}

// A form that is rarely needed is not on the page until it is asked for, from a button where the thing it
// changes is shown (askButton). It stays while it is in use, and its caller keeps it while something it made
// is waiting, so that can be undone. What was asked for is kept for the visit, like everything else on the page.
var askedFor: Record<string, boolean> = {};

/** The button that brings a form up: it redraws, then takes the reader to the form (the element of this id). */
function askButton(id: string, label: string, redraw: () => void, look?: string): HTMLButtonElement {
  var ask = button(
    label,
    function () {
      askedFor[id] = true;
      redraw();
      var form = document.getElementById(id);
      if (form) {
        form.scrollIntoView({ block: "nearest" });
        var first = form.querySelector("input, select") as HTMLElement | null;
        if (first) first.focus();
      }
    },
    look || "text",
  );
  ask.dataset.asks = id;
  return ask;
}

/** The button that puts a form away again. */
function askClose(id: string, redraw: () => void, label?: string): HTMLButtonElement {
  return button(
    label || "Close",
    function () {
      askedFor[id] = false;
      redraw();
    },
    "text",
  );
}

// A record's field's history where it is changed, as a setting's is (settingHistory): every value it has had,
// newest first, each with the day it was recorded. Null when it has only ever had one.
function fieldHistory(kind: string, id: string, field: string): HTMLElement | null {
  var rows = ((editor && editor.recordHistory) || [])
    .filter(function (r) {
      return r.kind === kind && r.id === id && r.field === field;
    })
    .sort(function (a, b) {
      return Number(b.n) - Number(a.n);
    });
  if (rows.length < 2) return null;
  var box = el("div", null, "setting-history");
  box.appendChild(el("h4", "Its history"));
  var list = el("ol");
  rows.forEach(function (r, i) {
    var li = el("li");
    li.appendChild(el("strong", r.value === "" ? "(blank)" : r.value));
    li.appendChild(el("span", (r.recorded ? " from " + longDay(r.recorded) : "") + (i === 0 ? ", in force" : ""), "support"));
    list.appendChild(li);
  });
  box.appendChild(list);
  return box;
}

/**
 * One field of a record, shown with what changes it: its value, its name in plain words, and Change. The twin
 * of settingControl for a fact kept on a record: a job's match, a grant's price. shown stands in for a value
 * that is not set (what the engine takes it to be). choices, when the field is one of a few things (a person
 * of the household), gives them once the editor's data is in, and the field is picked and not typed.
 */
function fieldControl(
  kind: string,
  key: Row,
  field: string,
  label: string,
  shown?: string | null,
  after?: () => void,
  choices?: () => string[],
): HTMLElement {
  var box = el("span", null, "setting-control");
  var id = recordId(kind, key);
  box.dataset.record = kind + "|" + id + "|" + field;
  var draw = function () {
    box.textContent = "";
    var now = fieldNow(kind, key, field);
    var unrun = fieldUnrun(kind, key, field);
    // before the editor's data is in, a field with nothing to show says nothing of its value (Change reads it)
    if (now !== "" || shown || editor)
      box.appendChild(el("strong", now !== "" ? now : shown != null && shown !== "" ? shown : "not set", "setting-value"));
    box.appendChild(el("span", label, "setting-key"));
    if (unrun)
      box.appendChild(
        el(
          "span",
          (now === "" ? "cleared" : "set to " + now) +
            (unrun === "staged" ? ", waiting to be saved" : ", applies at the next run"),
          "tag warn",
        ),
      );
    var change = button(
      "Change",
      function () {
        var at = "field-" + (kind + "-" + id + "-" + field).replace(/[^a-z0-9]+/gi, "-");
        box.id = at;
        withEditor(function () {
          box.textContent = "";
          var value: HTMLInputElement | HTMLSelectElement = choices
            ? choice([""].concat(choices()), fieldNow(kind, key, field), { "": "not set" })
            : RECORD_KINDS[kind].fields[field] === "day"
              ? dateInput(fieldNow(kind, key, field)) // a day is picked, as everywhere else
              : textInput(fieldNow(kind, key, field), "");
          value.setAttribute("aria-label", label);
          box.appendChild(value);
          var problem = el("span", "", "error");
          problem.setAttribute("role", "alert");
          box.appendChild(
            button(
              "Keep",
              function () {
                var v = value.value.trim();
                var why = valueProblem(RECORD_KINDS[kind].fields[field], v);
                if (why) {
                  problem.textContent = label + " " + why;
                  return;
                }
                var change: Row = {};
                change[field] = v;
                stageRecord(
                  kind,
                  key,
                  change,
                  RECORD_KINDS[kind].words + " " + id.split("|").join(", ") + ": " + label + " " + (v || "cleared"),
                );
                if (after) after();
                else draw();
              },
              "text",
            ),
          );
          if (fieldUnrun(kind, key, field) === "staged")
            box.appendChild(
              button(
                "Undo",
                function () {
                  // back to what the staged change replaced: a saved change's value, else the ledger's
                  var was = recordWas(kind, id);
                  var back: Row = {};
                  back[field] = was ? was[field] || "" : "";
                  stageRecord(
                    kind,
                    key,
                    back,
                    RECORD_KINDS[kind].words + " " + id.split("|").join(", ") + ": " + label + " put back",
                  );
                  if (after) after();
                  else draw();
                },
                "text",
              ),
            );
          box.appendChild(button("Cancel", draw, "text"));
          box.appendChild(problem);
          var history = fieldHistory(kind, id, field); // what it was before, so a change can be checked or put back
          if (history) box.appendChild(history);
          value.focus();
        }, at);
      },
      "text",
    );
    change.setAttribute("aria-label", "Change " + label);
    box.appendChild(change);
  };
  draw();
  return box;
}

var UNRUN_WORDS: Record<string, string> = {
  staged: "includes a change not saved yet",
  saved: "includes a saved change the next run will apply",
};

// Marks a figure that rests on changes no run has applied: quiet to the eye (a dotted underline), said in
// words to a pointer and to a screen reader. The figure itself reads as it will once the run has applied them.
function unrunMark<T extends HTMLElement>(at: T, unrun: Unrun): T {
  if (!unrun) return at;
  at.classList.add("unrun");
  at.title = UNRUN_WORDS[unrun];
  at.appendChild(el("span", " (" + UNRUN_WORDS[unrun] + ")", "sr-only"));
  return at;
}

// The one line that says what the mark means, where a page shows any.
function unrunKey(unrun: Unrun) {
  var p = el("p", null, "support unrun-key");
  p.appendChild(el("span", "Dotted", "unrun"));
  p.appendChild(
    document.createTextNode(
      unrun === "staged"
        ? " figures include changes not saved yet, shown as the next run will work them out."
        : " figures include saved changes, shown as the next run will work them out.",
    ),
  );
  return p;
}

/** Keep a saved change set's edits until a run applies them (a later save of the same setting wins). */
function keepSaved(set: string, entries: { target: string; entry: StagedEdit }[]) {
  entries.forEach(function (e) {
    savedEdits[e.target] = { edit: e.entry.edit, text: e.entry.text, set: set };
  });
  drawWaitingCount();
}

/** Forget a discarded change set's edits. */
function forgetSaved(set: string) {
  Object.keys(savedEdits).forEach(function (t) {
    if (savedEdits[t].set === set) delete savedEdits[t];
  });
  savedChanged(); // and the kept list of saved change sets still names it
  drawWaitingCount();
}

var WAITING_SHOWN = 8; // the newest saved changes listed in the header's menu; the rest are counted

// The header's count of saved changes no run has applied yet, on every page, so none is forgotten: a menu
// listing each in words (what it will do), and the way to the full list, where one can be discarded.
function drawWaitingCount() {
  var at = document.getElementById("waiting-count");
  if (!at) return;
  at.textContent = "";
  var keys = Object.keys(savedEdits);
  if (!keys.length) return;
  var panel = el("div");
  panel.appendChild(el("p", "Saved, and applied when ingest and compute next run:", "support"));
  var list = el("ul", null, "waiting-list");
  keys.slice(-WAITING_SHOWN).forEach(function (k) {
    list.appendChild(el("li", savedEdits[k].text));
  });
  panel.appendChild(list);
  if (keys.length > WAITING_SHOWN) panel.appendChild(el("p", "and " + (keys.length - WAITING_SHOWN) + " more", "support"));
  panel.appendChild(
    button(
      "See saved changes",
      function () {
        (at!.firstChild as HTMLDetailsElement).open = false;
        openEdit("waiting");
      },
      "text",
    ),
  );
  var says = el("span");
  says.appendChild(icon("sync"));
  says.appendChild(document.createTextNode(countOf(keys.length, "change waits", "changes wait") + " for a run"));
  at.appendChild(popMenu("waiting-menu", says, panel, false));
}

/** The change sets saved and waiting, read once as the page opens; then the page shows them as saved. */
function loadSavedEdits() {
  ask(
    "getWaitingEdits",
    [],
    function (sets) {
      (sets || []).forEach(function (w) {
        keepSaved(
          w.id,
          w.edits.map(function (edit, n) {
            return { target: editTarget(edit), entry: { edit: edit, text: w.texts[n] || editTarget(edit) } };
          }),
        );
      });
      if (sets && sets.length) redrawPage();
    },
    function (error) {
      console.log("saved changes could not be read: " + ((error && error.message) || error));
    },
  );
}
var RULES = ["fixed", "billed", "billed_average", "recurring", "trailing", "lookback", "seasonal", "sinking_fund", "loan"];
var PERS = ["monthly", "biweekly", "weekly", "semi_monthly", "quarterly", "semi_annually", "annually"];
var PRIORITIES = ["", "high", "medium", "low"];

function stage(edit: Edit, text: string) {
  var t = editTarget(edit); // the setting it changes (edits.ts)
  if (!staged[t]) stagedOrder.push(t);
  staged[t] = { edit: edit, text: text };
  drawPending();
  return t;
}

function unstage(t: string) {
  if (!staged[t]) return;
  delete staged[t];
  stagedOrder.splice(stagedOrder.indexOf(t), 1);
  drawPending();
}

function drawPending() {
  var bar = byId("pending");
  var n = stagedOrder.length;
  bar.hidden = !n && !unconfirmed && !byId("pending-msg").textContent;
  document.body.classList.toggle("editing", !bar.hidden);
  byId("pending-count").textContent = n ? n + (n === 1 ? " change" : " changes") + " not saved" : "";
  // a save not yet answered keeps Save and Discard all, so it can still be settled with nothing staged
  ["pending-save", "pending-discard"].forEach(function (id) {
    byId(id).hidden = !n && !unconfirmed;
  });
  byId("pending-show").hidden = !n;
  (byId("pending-save") as HTMLButtonElement).disabled = busy();
  (byId("pending-discard") as HTMLButtonElement).disabled = busy();
  byId("pending-dismiss").hidden = !!n || !!unconfirmed;
  var list = byId("pending-list");
  list.textContent = "";
  stagedOrder.forEach(function (t) {
    var li = document.createElement("li");
    li.textContent = staged[t].text;
    var undo = document.createElement("button");
    undo.className = "small";
    undo.textContent = "undo";
    if (locked(t)) {
      // it went to a save not yet answered: undoing it here would not take it out of Drive
      undo.disabled = true;
      undo.title = "Sent in a save that hasn't confirmed yet";
    }
    undo.onclick = function () {
      unstage(t);
      redrawPage();
    };
    li.appendChild(undo);
    list.appendChild(li);
  });
  if (!n) list.hidden = true;
}

// Save sends what is staged now, with an id for this request. Editing stays open while it runs, so on
// success only the entries sent, and still the same entries, are cleared: one staged or changed meanwhile
// stays, to go in the next save. When Save fails the change set may still have been written (its answer
// can be lost after Drive has it), so the request is kept: the next Save first asks whether it landed,
// and writes nothing twice.
// Discard and undo must not quietly drop what a save may already have written: while a save or a check
// runs, Save and Discard all wait, and an entry sent in an unanswered save can't be undone until it is.
var unconfirmed: { request: string; sent: SentEdit[] } | null = null; // a Save that failed
var inFlight: SentEdit[] | true | null = null; // what the running Save sent, or true while a check runs

function busy() {
  return !!inFlight;
}

function sentIn(sent: SentEdit[], t: string) {
  return sent.some(function (x) {
    return x.target === t && staged[t] === x.entry;
  });
}

function locked(t: string) {
  return !!(inFlight && inFlight !== true && sentIn(inFlight, t)) || !!(unconfirmed && sentIn(unconfirmed.sent, t));
}

// Asks whether the unconfirmed save landed; then(r) with its file, or null when it did not.
function checkUnconfirmed(
  then: (r: SaveResult | null, u: { request: string; sent: SentEdit[] }) => void,
  onError: (error: Error) => void,
) {
  var u = unconfirmed!; // called only while a save is unconfirmed
  inFlight = true;
  drawPending();
  ask(
    "findSave",
    [u.request],
    function (r) {
      inFlight = null;
      unconfirmed = null;
      then(r, u);
    },
    function (error) {
      inFlight = null;
      drawPending();
      onError(error);
    },
  );
}

function newRequest() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return "r" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
}

function saveStaged() {
  if (busy()) return;
  var msg = byId("pending-msg");
  msg.className = "";
  if (unconfirmed) {
    msg.textContent = "Checking whether the last save went through…";
    checkUnconfirmed(
      function (r, u) {
        if (!r && !stagedOrder.length) {
          msg.textContent = "The last save hadn't gone through, and nothing is staged now: nothing to save.";
          drawPending();
          return;
        }
        if (!r) {
          saveNow();
          return;
        } // it did not: save what is staged now
        if (r.discarded) {
          // it did, but that file is in the trash: nothing of it will be applied
          msg.className = "error";
          msg.textContent =
            "The last save went through as " +
            r.name +
            ", but that change set has been discarded since, " +
            "so ingest won't read it. Your changes are still here: Save again to send them.";
          drawPending();
          return;
        }
        saved(u.sent, r, "The last save did go through. ");
      },
      function (error) {
        msg.className = "error";
        msg.textContent =
          "Could not check the last save (your changes are still here): " +
          ((error && error.message) || error) +
          ". Save again to check once more; nothing is saved twice.";
      },
    );
    return;
  }
  saveNow();
}

function saveNow() {
  var msg = byId("pending-msg");
  var sent = stagedOrder.map(function (t) {
    return { target: t, entry: staged[t] };
  });
  var request = newRequest();
  var edits = sent.map(function (s) {
    return s.entry.edit;
  });
  var texts = sent.map(function (s) {
    return s.entry.text;
  });
  msg.className = "";
  msg.textContent = "Saving " + edits.length + " changes…";
  inFlight = sent;
  drawPending();
  ask(
    "saveChanges",
    [edits, texts, request],
    function (r) {
      inFlight = null;
      saved(sent, r, "");
    },
    function (error) {
      inFlight = null;
      unconfirmed = { request: request, sent: sent };
      msg.className = "error";
      msg.textContent =
        "Save did not confirm (your changes are still here): " +
        ((error && error.message) || error) +
        ". Saving again first checks whether it went through, so nothing is saved twice.";
      drawPending();
    },
  );
}

// Discard all drops what is staged here. After a save that didn't confirm it first learns whether that
// save wrote a change set: if it did, those changes are saved, not discarded, and the page offers to
// discard that file too, since only that takes them out of ingest's way.
function discardStaged() {
  if (busy()) return;
  var msg = byId("pending-msg");
  function dropAll(lead: string) {
    stagedOrder.slice().forEach(unstage);
    msg.className = "";
    msg.textContent = lead + "Discarded every change on this page.";
    drawPending();
    redrawPage();
  }
  if (!unconfirmed) {
    dropAll("");
    return;
  }
  msg.className = "";
  msg.textContent = "Checking whether the last save went through before discarding…";
  checkUnconfirmed(
    function (r, u) {
      if (!r || r.discarded) {
        dropAll(r ? "The last save's change set was discarded already. " : "The last save hadn't gone through. ");
        return;
      }
      u.sent.forEach(function (x) {
        if (staged[x.target] === x.entry) unstage(x.target);
      });
      stagedOrder.slice().forEach(unstage);
      msg.className = "error";
      msg.textContent =
        "The last save did go through, as " +
        r.name +
        ", so its " +
        r.count +
        " changes are saved and ingest will apply them. Everything else on this page is discarded. ";
      msg.appendChild(
        button(
          "Discard that change set too",
          function () {
            this.disabled = true;
            ask(
              "discardWaiting",
              [r.id],
              function (d) {
                forgetSaved(r.id);
                redrawPage();
                msg.className = d && d.remembered ? "" : "error";
                msg.textContent =
                  "Discarded " +
                  r.name +
                  " too: no ingest from now on will read it. An ingest already " +
                  "running may have read it first; " +
                  (d && d.remembered
                    ? "if one did, the status page will say so, and you can edit those settings back."
                    : "and " +
                      ((d && d.warning) || "the views could not remember this discard, so check the next ingest's file list."));
                drawPending();
              },
              function (error) {
                msg.className = "error";
                msg.textContent =
                  "Could not discard " +
                  r.name +
                  ": " +
                  ((error && error.message) || error) +
                  ". If ingest has read it already, edit the settings back instead.";
                drawPending();
              },
            );
          },
          "small",
        ),
      );
      drawPending();
      redrawPage();
    },
    function (error) {
      msg.className = "error";
      msg.textContent =
        "Could not check the last save, so nothing is discarded yet: " +
        ((error && error.message) || error) +
        ". Try Discard all again.";
    },
  );
}

function saved(sent: SentEdit[], r: SaveResult, lead: string) {
  var msg = byId("pending-msg");
  keepSaved(r.id, sent);
  savedChanged(); // the list of saved change sets the page keeps is one short now
  sent.forEach(function (s) {
    if (staged[s.target] === s.entry) unstage(s.target);
  });
  var left = stagedOrder.length;
  msg.className = "saved";
  msg.textContent =
    lead +
    "Saved " +
    r.count +
    " changes as " +
    r.name +
    ". Run ingest, then compute, to apply them." +
    (left
      ? " " +
        left +
        (left === 1 ? " change" : " changes") +
        " made since " +
        (left === 1 ? "is" : "are") +
        " still here, for the next save."
      : "") +
    (r.madeFolder ? " This first save made the folder web_edits in My Drive: move it into the household inbox once." : "") +
    (r.warning ? " " + r.warning : "");
  drawPending();
  redrawPage();
}

// Small builders for the editor's forms.
