// Status, Alerts: every alert the weekly emails can send, by section, each with who gets it, and the people
// they go to. The people are the household's (Setup, Household): one who has an address can be emailed, and the
// address is kept on the person's own record. Who gets an alert is a household setting, staged like any other:
// alert_to:<alert> (people separated by commas, or none). nudges.py lists the alerts.

var ALERT_SECTIONS = ["Taxes and benefits", "Books upkeep", "Spending", "Home", "System"];
var ALERT_LIVE = ["inbox", "compute", "email"]; // found by the weekly script when it runs, not by compute

// A person's name as the household has it, or made from their id ("sam_lee" is Sam Lee) for one it does not list.
function recipientName(id: string) {
  var known = peopleNow().filter(function (p) {
    return p.id === id;
  })[0];
  if (known && known.name) return known.name;
  return id
    .split("_")
    .filter(Boolean)
    .map(function (w) {
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

// A setting's row in the ledger, or null when it isn't set there.
function storedRow(key: string): Row | null {
  return (
    (editor!.parameters || []).filter(function (p) {
      return p.key === key && p.source !== "not set";
    })[0] || null
  );
}

// A setting as it will be: staged or saved for the next run, else as the ledger has it, else "".
function settingNow(key: string): string {
  var e = edited(editTarget({ kind: "parameter", key: key }));
  if (e) return String((e.edit as Record<string, string>).value);
  var row = storedRow(key);
  return row ? row.value : "";
}

// Stage a setting's new value, or take back the staged one when the value is what it already is.
function stageSetting(key: string, value: string, text: string) {
  var t = editTarget({ kind: "parameter", key: key });
  var row = storedRow(key);
  var saved = savedEdits[t] ? String((savedEdits[t].edit as Record<string, string>).value) : null;
  if (value === (saved != null ? saved : row ? row.value : "")) {
    unstage(t);
    return;
  }
  stage({ kind: "parameter", key: key, value: value, was: row ? { value: row.value } : null }, text);
}

// Everyone alerts can go to, as it will be: {person: address}, the household's people who have an address.
function alertPeople(): Record<string, string> {
  var out: Record<string, string> = {};
  peopleNow().forEach(function (p) {
    if (p.email) out[p.id] = p.email;
  });
  return out;
}

// Who an alert goes to, as it will be: "none", or the names it lists.
function alertRoute(key: string): { off: boolean; names: string[] } {
  var v = settingNow("alert_to:" + key).trim();
  if (v.toLowerCase() === "none") return { off: true, names: [] };
  return {
    off: false,
    names: v
      .split(",")
      .map(function (n) {
        return n.trim().toLowerCase();
      })
      .filter(Boolean),
  };
}

function setRoute(key: string, name: string, off: boolean, names: string[]) {
  var value = off ? "none" : names.join(", ");
  stageSetting(
    "alert_to:" + key,
    value,
    name +
      ": " +
      (off
        ? "don't email"
        : names.length
          ? "email " +
            names
              .map(function (n) {
                return recipientName(n);
              })
              .join(" and ")
          : "no one chosen"),
  );
}

// What an alert is doing now, in words: in this week's emails, from a later day, or nothing to do.
function alertState(rows: Row[], now: string): { words: string; due: boolean } {
  var due = rows.filter(function (r) {
    return r.show_from && r.show_from <= now && (!r.show_until || r.show_until >= now);
  });
  if (due.length)
    return {
      due: true,
      words:
        "Due now: " +
        due
          .map(function (r) {
            return (r.item !== r.name ? r.item + ", " : "") + r.detail;
          })
          .join("; "),
    };
  var later = rows
    .filter(function (r) {
      return r.show_from && r.show_from > now;
    })
    .sort(function (a, b) {
      return a.show_from.localeCompare(b.show_from);
    })[0];
  if (later) return { due: false, words: "Emailed from " + dayWords(later.show_from) + " if nothing changes: " + later.detail };
  var first = rows[0];
  if (ALERT_LIVE.indexOf(first.key) >= 0)
    return { due: false, words: "Checked when the weekly email runs: " + first.detail.replace(/^checked live: /, "") };
  return { due: false, words: "Nothing to do: " + first.detail };
}

// Opened from the card that counts them, the page shows only the alerts no one is chosen for: the ones it found
// then, so that one stays in view while its people are chosen.
var alertsUnchosenOnly = false;
var alertsShown: string[] | null = null;

function drawAlerts(body: HTMLElement) {
  var rows = editor!.alerts || [];
  var page = el("div", null, "alerts");
  body.appendChild(page);
  page.appendChild(
    el(
      "p",
      "Each Saturday, everyone below is emailed the alerts set for them that need doing, in one email, or nothing " +
        "when none do. An alert no one is chosen for goes to the account the weekly email runs as, marked, until " +
        "someone is chosen or it is set to Don't email.",
      "support",
    ),
  );
  var people = alertPeople();
  var names = Object.keys(people);
  drawAlertPeople(page, people);
  if (!rows.length) {
    empty(page, "No alerts yet.", "The next compute lists every alert the weekly emails can send.");
    return;
  }
  // each line item once, its rows together, in its section
  var keys: string[] = [];
  var byKey: Record<string, Row[]> = {};
  rows.forEach(function (r) {
    if (!byKey[r.key]) {
      keys.push(r.key);
      byKey[r.key] = [];
    }
    byKey[r.key].push(r);
  });
  var now = today();
  var unchosen = keys.filter(function (k) {
    var route = alertRoute(k);
    return (
      !route.off &&
      !route.names.some(function (n) {
        return !!people[n];
      })
    );
  });
  if (unchosen.length)
    page.appendChild(
      el(
        "p",
        unchosen.length +
          (unchosen.length === 1 ? " alert has" : " alerts have") +
          " no one chosen. Choose who gets each, or check Don't email.",
        "note warn alerts-unchosen",
      ),
    );
  if (alertsUnchosenOnly && !alertsShown) alertsShown = unchosen.slice();
  if (!alertsUnchosenOnly) alertsShown = null;
  if (alertsShown) {
    var only = el("p", null, "support alerts-only");
    only.appendChild(
      document.createTextNode(
        "Showing only the " +
          alertsShown.length +
          (alertsShown.length === 1 ? " alert" : " alerts") +
          " that had no one chosen. ",
      ),
    );
    only.appendChild(
      button(
        "Show every alert",
        function () {
          alertsUnchosenOnly = false;
          redrawEditor();
        },
        "text",
      ),
    );
    page.appendChild(only);
  }
  ALERT_SECTIONS.concat(
    keys
      .map(function (k) {
        return byKey[k][0].section;
      })
      .filter(function (s, i, all) {
        return ALERT_SECTIONS.indexOf(s) < 0 && all.indexOf(s) === i;
      }),
  ).forEach(function (section) {
    var mine = keys.filter(function (k) {
      return byKey[k][0].section === section && (!alertsShown || alertsShown.indexOf(k) >= 0);
    });
    if (!mine.length) return;
    var box = el("section", null, "card alert-section");
    box.appendChild(el("h3", section || "Other"));
    var list = el("ul", null, "alert-list");
    mine.forEach(function (key) {
      var first = byKey[key][0];
      var route = alertRoute(key);
      var state = alertState(byKey[key], now);
      var li = el("li", null, "alert-row" + (state.due ? " due" : ""));
      li.dataset.alert = key;
      var what = el("div", null, "alert-what");
      what.appendChild(el("strong", first.name));
      what.appendChild(el("span", state.words, "support"));
      var note = changeNote("parameter|alert_to:" + key);
      if (note) what.appendChild(el("span", note, "md-staged"));
      li.appendChild(what);
      var who = el("div", null, "alert-who");
      who.setAttribute("role", "group");
      who.setAttribute("aria-label", "Who is emailed " + first.name);
      names.forEach(function (n) {
        var on = route.names.indexOf(n) >= 0;
        var b = button(
          "",
          function () {
            var next = on
              ? route.names.filter(function (x) {
                  return x !== n;
                })
              : route.names.concat([n]);
            setRoute(key, first.name, false, next);
            redrawEditor();
          },
          "chip person",
        );
        if (on) b.appendChild(icon("check"));
        b.appendChild(document.createTextNode(recipientName(n)));
        b.setAttribute("aria-pressed", String(on));
        b.disabled = route.off;
        who.appendChild(b);
      });
      if (
        !route.off &&
        !route.names.some(function (n) {
          return !!people[n];
        })
      )
        who.appendChild(el("span", "No one chosen", "tag warn"));
      li.appendChild(who);
      var off = el("label", null, "alert-off");
      var check = document.createElement("input");
      check.type = "checkbox";
      check.checked = route.off;
      check.onchange = function () {
        setRoute(key, first.name, check.checked, check.checked ? [] : route.names);
        redrawEditor();
      };
      off.appendChild(check);
      off.appendChild(document.createTextNode("Don't email"));
      li.appendChild(off);
      list.appendChild(li);
    });
    box.appendChild(list);
    page.appendChild(box);
  });
}

// The household's people, each with the address the emails reach them at, to set, change or take away. Who is
// in the household is kept under Setup, Household: this is the same list.
function drawAlertPeople(page: HTMLElement, people: Record<string, string>) {
  var box = el("section", null, "card alert-people");
  box.appendChild(el("h3", "People"));
  var everyone = peopleNow();
  if (!everyone.length) empty(box, "No one is listed in the household yet.", "Add its people under Setup, Household.");
  var list = el("ul", null, "alert-list");
  everyone.forEach(function (p) {
    var li = el("li", null, "alert-row person");
    li.dataset.person = p.id;
    var shown = function () {
      li.textContent = "";
      var what = el("div", null, "alert-what");
      what.appendChild(el("strong", p.name));
      what.appendChild(el("span", people[p.id] || "No address: not emailed", "support"));
      var note = changeNote(personTarget(p.id));
      if (note) what.appendChild(el("span", note, "md-staged"));
      li.appendChild(what);
      var acts = el("div", null, "actions");
      acts.appendChild(
        button(
          people[p.id] ? "Change" : "Add an address",
          function () {
            li.textContent = "";
            li.appendChild(addressForm(p, people[p.id] || "", shown));
          },
          "text",
        ),
      );
      if (people[p.id])
        acts.appendChild(
          button(
            "Stop emailing",
            function () {
              moveAlerts(p.id, null);
              stagePersonEmail(p, "");
              redrawEditor();
            },
            "text",
          ),
        );
      li.appendChild(acts);
    };
    shown();
    list.appendChild(li);
  });
  box.appendChild(list);
  var more = el("p", null, "support");
  more.appendChild(document.createTextNode("These are the household's people. Someone new is added here:"));
  more.appendChild(
    button(
      "Setup, Household",
      function () {
        openEdit("people");
      },
      "text",
    ),
  );
  box.appendChild(more);
  page.appendChild(box);
}

// A person's address, new or changed.
function addressForm(p: PersonAfter, address: string, cancel: () => void) {
  var form = el("form", null, "edit person-form") as HTMLFormElement;
  form.noValidate = true; // what is wrong with an address is said here, in the page's own words
  var mail = field(form, "Email for " + p.name, textInput(address, "wide", "sam@example.com"));
  mail.type = "email";
  var error = el("div", "", "error");
  var actions = el("div", null, "actions");
  var keep = el("button", "Keep", "filled");
  keep.type = "submit";
  actions.appendChild(keep);
  form.onsubmit = function (ev) {
    ev.preventDefault();
    var to = mail.value.trim();
    if (valueProblem("email", to) || !to) {
      error.textContent = "That is not one email address.";
      return;
    }
    stagePersonEmail(p, to);
    redrawEditor();
  };
  actions.appendChild(button("Cancel", cancel, "text"));
  form.appendChild(actions);
  form.appendChild(error);
  return form;
}

// Every alert that names one person names another instead (none: names no one).
function moveAlerts(from: string, to: string | null) {
  (editor!.alerts || [])
    .map(function (r) {
      return [r.key, r.name];
    })
    .filter(function (k, i, all) {
      return (
        all.findIndex(function (x) {
          return x[0] === k[0];
        }) === i
      );
    })
    .forEach(function (k) {
      var route = alertRoute(k[0]);
      if (route.off || route.names.indexOf(from) < 0) return;
      var names = route.names
        .map(function (n) {
          return n === from ? to : n;
        })
        .filter(function (n, i, all): n is string {
          return !!n && all.indexOf(n) === i;
        });
      setRoute(k[0], k[1], false, names);
    });
}
