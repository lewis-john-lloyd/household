// Books's Events: the named happenings lines are tagged with (a trip, a tournament, a party), each with what
// it cost by what was bought and by the line items that paid. An event is a name and the days it spans, its
// first day to its last (one day when it has no last day); a line is tagged by hand, on its own page, in Review
// or many at once in Search. A tag never changes where a line is filed or the day it counts on (owners.py), and
// the span says nothing about its lines: an event's cost is every line tagged with it whenever it was paid.

var EVENT_FIELDS: ListField<EventAfter>[] = [
  {
    key: "name",
    label: "Name",
    hint: "",
    kind: "text",
    of: function (e) {
      return e.name;
    },
  },
  {
    key: "year",
    label: "Year",
    hint: "the year it happens",
    kind: "text",
    group: true,
    of: function (e) {
      return e.date.slice(0, 4);
    },
  },
  {
    key: "amount",
    label: "Cost",
    hint: "50, >50, <20 or 20..100 dollars",
    kind: "amount",
    of: function (e) {
      return String(e.total);
    },
  },
];

// The event as the page read it from the ledger, which a save holds against the ledger as it stands: null for a
// new one.
function eventWas(id: string): Record<string, string> | null {
  var r = ((editor && editor.events) || []).filter(function (x) {
    return x.event_id === id;
  })[0];
  return r ? { name: r.name || "", date: (r.date || "").slice(0, 10), ends: (r.ends || "").slice(0, 10) } : null;
}

function eventTarget(id: string) {
  return editTarget({ kind: "event", event_id: id });
}

function drawEvents(body: HTMLElement) {
  var events = eventsNow();
  masterDetail(body, {
    items: events,
    noun: "events",
    unit: ["event", "events"],
    fields: EVENT_FIELDS,
    key: function (e) {
      return e.id;
    },
    title: function (e) {
      return e.name;
    },
    sub: function (e) {
      return (
        eventSpan(e) +
        ", " +
        cents.format(e.total) +
        ", " +
        (e.lines === 1 ? "1 line" : e.lines.toLocaleString("en-US") + " lines") +
        eventPending(e)
      );
    },
    section: function (e) {
      return e.date.slice(0, 4);
    },
    staged: function (e) {
      return changeNote(eventTarget(e.id));
    },
    empty:
      "Choose an event to see what it cost, or add one. Tag its lines on a line's own page, or many at once in " +
      "Search's bulk edit, where a line item and an event can be set together.",
    none:
      "No events yet. Add one (a trip, a tournament, a party), then tag its lines in Search: find them, open Bulk " +
      "edit and choose the event.",
    add: [
      {
        label: "New event",
        form: function (panel, done) {
          panel.appendChild(eventForm(null, done));
        },
      },
    ],
    detail: function (e, panel, done) {
      var total = el("span", cents.format(e.total));
      if (e.tagged || e.untagged) unrunMark(total, e.unrun);
      facts(panel, [
        ["Happens", eventSpan(e) + (e.ends ? ", " + eventDays(e.date, e.ends) + " days" : "")],
        ["Cost", total],
        ["Lines", e.lines.toLocaleString("en-US") + eventPending(e)],
      ]);
      if (e.tagged || e.untagged)
        panel.appendChild(
          el(
            "p",
            "The cost is as of the last run: lines tagged or untagged since are counted once the changes are saved and the engine has run.",
            "support",
          ),
        );
      panel.appendChild(
        button(
          "Find its lines in Search",
          function () {
            searchState.query = { text: {}, direction: "any", recurring: "any", oneOff: "any", split: "any", status: "any" };
            searchState.query.text.event = "^" + searchEscape(e.id) + "$";
            searchState.range = { unit: "all", days: 90, end: "today" } as SearchRange;
            searchState.groupBy = "";
            searchState.shown = SEARCH_PAGE;
            openPart("flows", "search");
          },
          "text",
        ),
      );
      // changing or removing an event is rare: the form comes when it is asked for, and stays while its change waits
      var asks = "event-form-" + e.id;
      var open = askedFor[asks] || !!staged[eventTarget(e.id)];
      if (!open) panel.appendChild(askButton(asks, "Change or remove", done));
      eventSums_(panel, "By what was bought", e.byType, e.total);
      eventSums_(panel, "By who paid", e.byLineItem, e.total);
      if (!open) return;
      var change = section(
        panel,
        "Name and days",
        "Its first day places it in a year. Lines dated in or near its days are offered it first when tagging; " +
          "a line paid long before or after is tagged with it all the same.",
      );
      change.id = asks;
      change.appendChild(eventForm(e, done));
      if (!staged[eventTarget(e.id)]) change.appendChild(askClose(asks, done));
    },
  });
}

function eventPending(e: EventAfter) {
  var said = [e.tagged ? e.tagged + " more tagged" : "", e.untagged ? e.untagged + " untagged" : ""].filter(Boolean).join(", ");
  return said ? " (" + said + ", not run yet)" : "";
}

// one breakdown of an event's cost, biggest first, each with its share
function eventSums_(panel: HTMLElement, title: string, sums: [string, number][], total: number) {
  if (!sums.length) return;
  var box = section(panel, title);
  var table = el("table", null, "w-table event-sums");
  sums.forEach(function (s) {
    var row = el("tr");
    row.appendChild(el("td", pretty(s[0])));
    row.appendChild(el("td", cents.format(s[1]), "num"));
    row.appendChild(el("td", total ? Math.round((s[1] / total) * 100) + "%" : "", "num support"));
    table.appendChild(row);
  });
  box.appendChild(table);
}

// A new event, or an event's name and days; removing one takes it out of the list and leaves its lines' tags
// pointing at nothing, which the next run drops from every total.
function eventForm(e: EventAfter | null, done: () => void) {
  var form = el("form", null, "edit");
  var name = field(form, "Name", textInput(e ? e.name : "", "wide"));
  var date = field(form, "First day", dateInput(e ? e.date : today()));
  var ends = field(form, "Last day, if it runs longer", dateInput(e ? e.ends : ""));
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", e ? "Keep" : "Add event", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var n = name.value.trim().replace(/\s+/g, " ");
    if (!n || n.length > 80) {
      error.textContent = "Give it a name of 80 characters or fewer.";
      return;
    }
    if (!isDate(date.value)) {
      error.textContent = "Give its first day.";
      return;
    }
    if (ends.value && ends.value < date.value) {
      error.textContent = "Its last day is before its first.";
      return;
    }
    var last = eventEnds(date.value, ends.value); // the same day is an event of one day
    if (e && n === e.name && date.value === e.date && last === e.ends) {
      error.textContent = "Nothing changed.";
      return;
    }
    var id = e
      ? e.id
      : eventId(
          n,
          date.value,
          eventsNow().map(function (x) {
            return x.id;
          }),
        );
    stage(
      { kind: "event", event_id: id, name: n, date: date.value, ends: last, was: eventWas(id) },
      eventSaid(n, { date: date.value, ends: last }),
    );
    if (!e) selected[editTab] = id;
    done();
  };
  if (e) {
    var target = eventTarget(e.id);
    if (staged[target])
      actions.appendChild(
        button(
          "Undo",
          function () {
            unstage(target);
            done();
          },
          "text",
        ),
      );
    actions.appendChild(
      button(
        "Remove event",
        function () {
          stage(
            { kind: "event", event_id: e.id, name: e.name, date: e.date, ends: e.ends, remove: "TRUE", was: eventWas(e.id) },
            "event " + e.name + ": removed",
          );
          selected[editTab] = null;
          done();
        },
        "text danger",
      ),
    );
  }
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}
