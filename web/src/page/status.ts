// Status: what needs you, the engine log, the projection.

var UNSEEN_NOTE =
  "Ingest ran after it was saved and didn't find it, so the views' folder, web_edits, isn't in the " +
  "household inbox: it starts in My Drive. Move web_edits into the inbox once, then run ingest.";

// Change sets saved and not yet read by ingest, and any it refused.
function drawWaiting(body: HTMLElement) {
  body.textContent = "Loading…";
  call(
    "getWaiting",
    [],
    function (list) {
      body.textContent = "";
      if (!list.length) {
        body.appendChild(el("div", "Nothing waiting: every saved change has been read by ingest.", "note"));
        return;
      }
      list.forEach(function (w) {
        var card = el("div", null, "card" + (w.refused ? "" : " clear"));
        card.appendChild(el("strong", w.name));
        card.appendChild(
          el(
            "div",
            (w.savedAt ? "saved " + when(w.savedAt) + ", " : "") +
              (w.refused ? "refused by the last ingest" : w.unseen ? "not seen by the last ingest" : "waiting for ingest"),
            "detail",
          ),
        );
        if (w.refused) card.appendChild(el("div", w.refused, "detail refused"));
        else if (w.unseen) card.appendChild(el("div", UNSEEN_NOTE, "detail refused"));
        w.edits.forEach(function (text) {
          card.appendChild(el("div", text, "detail"));
        });
        card.appendChild(
          button(
            "Discard",
            function () {
              call(
                "discardWaiting",
                [w.id],
                function (d) {
                  forgetSaved(w.id);
                  drawWaiting(body);
                  if (d && !d.remembered) {
                    // discarded, but the status page won't be able to tell if it was written anyway
                    var msg = byId("pending-msg");
                    msg.className = "error";
                    msg.textContent = d.warning;
                    drawPending();
                  }
                },
                "edit-body",
              );
            },
            "small",
          ),
        );
        body.appendChild(card);
      });
    },
    "edit-body",
  );
}

// Discarded change sets an ingest applied anyway: it was already reading them when they were discarded.
function loadAppliedAnywayCard() {
  ask(
    "getAppliedAnyway",
    [],
    function (list) {
      if (!list.length) return;
      var cards = byId("status-attention");
      var clear = cards.querySelector(".card.clear");
      if (clear) clear.remove();
      var card = attentionCard(
        {
          key: "applied_anyway",
          count: list.length,
          action: "",
          flags: [],
          detail: [],
          label: list.length === 1 ? "discarded change set was applied anyway" : "discarded change sets were applied anyway",
          note:
            "An ingest was already reading " +
            (list.length === 1 ? "it" : "them") +
            " when " +
            (list.length === 1 ? "it was" : "they were") +
            " discarded, and wrote the changes. Edit those settings back if you didn't want them.",
          items: list.map(function (d) {
            return {
              title: d.name,
              detail:
                "written " +
                when(d.writtenAt) +
                (d.edits.length ? ": " + d.edits.join("; ") : "") +
                (d.more ? " and " + d.more + " more" : ""),
            };
          }),
        },
        false,
      );
      var actions = el("div", null, "actions");
      actions.appendChild(
        button(
          "Got it",
          function () {
            list.forEach(function (d) {
              google.script.run.forgetDiscarded(d.id);
            });
            forgetKept(["getAppliedAnyway"]); // not said again from memory
            card.remove();
          },
          "filled",
        ),
      );
      card.lastChild!.appendChild(actions);
      cards.insertBefore(card, cards.firstChild);
    },
    function (error) {
      console.log("could not check discarded change sets: " + ((error && error.message) || error));
    },
  );
}

function loadWaitingCard() {
  ask(
    "getWaiting",
    [],
    function (list) {
      if (!list.length) return;
      var refused = list.filter(function (w) {
        return w.refused;
      });
      var unseen = list.filter(function (w) {
        return w.unseen && !w.refused;
      });
      var cards = byId("status-attention");
      var clear = cards.querySelector(".card.clear");
      if (clear && (refused.length || unseen.length)) clear.remove();
      var card = attentionCard(
        refused.length
          ? {
              key: "waiting_changes",
              count: refused.length,
              action: "waiting",
              flags: [],
              detail: [],
              label: refused.length === 1 ? "saved change set was refused" : "saved change sets were refused",
              note: "Ingest wrote nothing from it. Fix the reason, or discard it and edit again.",
              items: refused.map(function (w) {
                return { title: w.name, detail: w.refused };
              }),
            }
          : unseen.length
            ? {
                key: "waiting_changes",
                count: unseen.length,
                action: "waiting",
                flags: [],
                detail: [],
                label: unseen.length === 1 ? "saved change set ingest hasn't seen" : "saved change sets ingest hasn't seen",
                note: UNSEEN_NOTE,
                items: [],
              }
            : {
                key: "waiting_changes",
                count: list.length,
                action: "waiting",
                flags: [],
                detail: [],
                label: list.length === 1 ? "saved change set waits for ingest" : "saved change sets wait for ingest",
                note: "Run ingest, then compute, to apply it.",
                items: [],
              },
        !refused.length && !unseen.length,
      );
      cards.insertBefore(card, cards.firstChild);
    },
    function (error) {
      // no folder yet is not an error (getWaiting gives []): this is one
      var cards = byId("status-attention");
      cards.insertBefore(
        attentionCard({
          key: "waiting_changes",
          count: 0,
          action: "",
          flags: [],
          detail: [],
          items: [],
          label: "saved changes could not be checked",
          note: String((error && error.message) || error),
        }),
        cards.firstChild,
      );
    },
  );
}

// The view, its period list and the level.
// A Cashflow period in words, as the Budget page names its periods: "October 2001", "2001", "2001, a month on
// average".
function flowPeriodName(p: string) {
  var m = /^(\d{4}) monthly average$/.exec(p);
  if (m) return m[1] + ", a month on average";
  return /^\d{4}(-\d{2}|-Q[1-4])?$/.test(p) ? periodName(p) : p;
}

// Sankey's and Table's period, as the date chip every page has: the arrows step a month or a year at a time.
function fillPeriods(list: string[]) {
  var box = byId("period");
  box.textContent = "";
  if (!chosen[view] || list.indexOf(chosen[view]) < 0) chosen[view] = list[0];
  periodChip(box, list, chosen[view], flowPeriodName, function (p) {
    chosen[view] = p;
    load();
  });
}

/** A day without a time ("Oct 15, 2026"), from an ISO date or time; the text itself when it is neither. */
function dayOf(at: string) {
  var d = new Date(at.slice(0, 10) + "T12:00:00");
  return isNaN(d.getTime()) ? at : d.toLocaleDateString([], { dateStyle: "medium" });
}

function when(at: string) {
  var d = new Date(at);
  return isNaN(d.getTime()) ? at : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

// Material icons (Apache 2.0), drawn inline so they need no font.
var ICONS: Record<string, string> = {
  chevron: "M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z",
  chevron_left: "M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z",
  expand: "M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z",
  close: "M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
  search:
    "M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z",
  calendar:
    "M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-2 .9-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zm0-12H5V6h14v2z",
  group: "M3 18h6v-2H3v2zM3 6v2h18V6H3zm0 7h12v-2H3v2z",
  add: "M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z",
  edit: "M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z",
  download: "M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z",
  inbox:
    "M19 3H4.99C3.89 3 3 3.9 3 5l.01 14c0 1.1.89 2 1.99 2H19c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 12h-4c0 1.66-1.35 3-3 3s-3-1.34-3-3H4.99V5H19v10z",
  copy: "M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z",
  warning: "M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z",
  check: "M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z",
  error: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z",
  trending: "M16 6l2.29 2.29-4.88 4.88-4-4L2 16.59 3.41 18l6-6 4 4 6.3-6.29L22 12V6z",
  open: "M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z",
  mail: "M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z",
  sync: "M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z",
};
var CARD_ICON: Record<string, string> = {
  review_open_lines: "edit",
  review_unowned_lines: "edit",
  care_unmarked_lines: "edit",
  vest_rate_mismatches: "trending",
  downloads_due: "download",
  stubs_missing: "download",
  funds_unclassified: "trending",
  inbox_unread: "inbox",
  possible_duplicates: "copy",
  transfers_unmatched: "edit",
  waiting_changes: "sync",
  budget_checks: "warning",
};
var ACTION_LABEL: Record<string, string> = {
  review: "Answer in Review",
  "review?asks=category": "Answer these in Review",
  "review?asks=owner": "Answer these in Review",
  "merchants?waiting=yes": "Mark these merchants",
  alerts: "Choose who gets them",
  "alerts?unchosen=yes": "Choose who gets them",
  "view:equity": "Open the elections",
  duplicates: "Settle duplicates",
  withholding: "Explain stubs",
  waiting: "See saved changes",
  "view:jobs": "Open Jobs",
  "view:recurring": "Open Recurring",
  "view:budget": "Open Budget",
  "view:investments/accounts": "Open Investments",
};
// what answers a card, said on it
var CARD_NOTE: Record<string, string> = {
  downloads_due: "Download each one into the inbox, then run ingest.",
  stubs_missing:
    "Download each stub from payroll into the inbox, then run. A deposit that isn't pay: open it and change its category.",
  funds_unclassified:
    "The allocation and the rebalance leave a fund out until it has a class. Set it under Accounts, in the list of funds.",
  alerts_unassigned:
    "Until someone is chosen, these go to the account the weekly email runs as. Choose who gets each, or Don't email.",
};
// the part of a view a card's button opens ("view:investments/accounts")
var VIEW_PART: Record<string, (part: string) => void> = {
  investments: function (part) {
    investView = part;
  },
};

function icon(name: string) {
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name] || ICONS.warning);
  svg.appendChild(path);
  return svg;
}

// One thing that needs you: the count and what it counts, a sentence more, the things themselves, and
// the button that answers it.
function attentionCard(a: Attention, waiting?: boolean) {
  var card = el("article", null, "card attention" + (waiting ? " waiting" : ""));
  var badge = el("div", null, "badge-icon");
  badge.appendChild(icon(CARD_ICON[a.key] || "warning"));
  card.appendChild(badge);
  var body = el("div");
  var headline = el("div", null, "headline");
  headline.appendChild(el("span", a.count.toLocaleString(), "num"));
  headline.appendChild(document.createTextNode(a.label));
  body.appendChild(headline);
  var note = [a.note, CARD_NOTE[a.key] || ""].filter(Boolean).join(" ");
  if (note) body.appendChild(el("p", note, "support"));
  if (a.items.length) {
    var list = el("ul", null, "things");
    var under = "";
    a.items.forEach(function (i) {
      if ((i.under || "") !== under) {
        under = i.under || "";
        if (under) {
          var head = el("li", under, "thing-under"); // the institution these downloads are at
          if (i.underNote) head.appendChild(el("span", i.underNote)); // and the file all its accounts take
          list.appendChild(head);
        }
      }
      var li = el("li");
      if (i.link && /^(budget|charge|txn|merchant):/.test(i.link)) {
        // a line item's check opens its drawer on the Budget page, where what it rests on is one click away; a
        // recurring charge opens its own drawer on the Recurring tab, its lines there to mark; a line of the
        // ledger opens its own page, where its category is changed; a merchant opens in Books, Merchants, beside
        // the others the card counts
        var link = i.link;
        var go = button(
          "",
          function () {
            var at = link.indexOf(":");
            if (link.slice(0, at) === "txn") {
              openTransaction(link.slice(at + 1));
              return;
            }
            if (link.slice(0, at) === "merchant") {
              openFound(a.action.indexOf("merchants") === 0 ? a.action : "merchants", link.slice(at + 1));
              return;
            }
            if (link.slice(0, at) === "charge") {
              budget.tab = "recurring";
              budget.open = { charge: link.slice(at + 1) };
            } else {
              budget.tab = "lines";
              budget.open = { category: link.slice(at + 1) };
            }
            setView("budget");
          },
          "thing-link",
        );
        go.appendChild(el("strong", i.title));
        go.appendChild(el("span", thingDetail(i)));
        li.appendChild(go);
      } else {
        li.appendChild(el("strong", i.title));
        li.appendChild(el("span", thingDetail(i)));
      }
      list.appendChild(li);
    });
    body.appendChild(list);
  }
  a.detail.forEach(function (d) {
    body.appendChild(el("p", d.replace(/^[a-z_ ]+:\s*/, ""), "support"));
  });
  if (a.action) {
    var actions = el("div", null, "actions");
    actions.appendChild(
      button(
        ACTION_LABEL[a.action] || "Open",
        function () {
          if (a.action.indexOf("view:") === 0) {
            var where = a.action.slice(5).split("/");
            if (where[1] && VIEW_PART[where[0]]) VIEW_PART[where[0]](where[1]);
            setView(where[0]);
            return;
          }
          openFound(a.action);
        },
        "filled",
      ),
    );
    body.appendChild(actions);
  }
  card.appendChild(body);
  return card;
}

// What the last runs warned of that no card above speaks for, so that nothing stays only in the log: each line
// as the engine said it, and the way to where it sits in the log.
function warningsCard(warnings: Warned[]) {
  var card = el("article", null, "card attention waiting warnings");
  var badge = el("div", null, "badge-icon");
  badge.appendChild(icon("warning"));
  card.appendChild(badge);
  var body = el("div");
  var headline = el("div", null, "headline");
  headline.appendChild(el("span", warnings.length.toLocaleString(), "num"));
  headline.appendChild(
    document.createTextNode(warnings.length === 1 ? "other warning in the last run" : "other warnings in the last run"),
  );
  body.appendChild(headline);
  body.appendChild(
    el(
      "p",
      "The engine raised " +
        (warnings.length === 1 ? "it" : "them") +
        " and nothing here answers " +
        (warnings.length === 1 ? "it" : "them") +
        " yet.",
      "support",
    ),
  );
  var list = el("ul", null, "things");
  warnings.forEach(function (w) {
    var li = el("li");
    li.appendChild(el("strong", w.line));
    li.appendChild(el("span", (STAGE_NAME[w.stage] || w.stage) + (w.level === "ERROR" ? ", an error" : "")));
    list.appendChild(li);
  });
  body.appendChild(list);
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(
      "Open the engine log",
      function () {
        setStatusTab("log");
      },
      "tonal",
    ),
  );
  body.appendChild(actions);
  card.appendChild(body);
  return card;
}

function chip(iconName: string, text: string) {
  var c = el("span", null, "chip");
  c.appendChild(icon(iconName));
  c.appendChild(document.createTextNode(text));
  return c;
}

var STAGE_NAME: Record<string, string> = { run: "Run", ingest: "Ingest", compute: "Compute" };

function drawStatus(status: Status) {
  noteRelease(status.versions.views); // speedpart.ts: the release the timed calls are of
  var title = byId("status-title");
  var runs = byId("status-runs");
  var stale = byId("status-stale");
  var cards = byId("status-attention");
  var logs = byId("status-logs");
  [runs, cards, logs].forEach(function (e) {
    e.textContent = "";
  });
  if (!status.stages.length) {
    title.textContent = "No runs yet";
    cards.appendChild(el("p", "Run ingest and compute once with this release, and this page fills in.", "support"));
    return;
  }
  var n = status.attention.length,
    warned = status.warnings.length;
  title.textContent = n
    ? n === 1
      ? "One thing needs you"
      : n + " things need you"
    : warned
      ? warned === 1
        ? "One warning to read"
        : warned + " warnings to read"
      : "Nothing needs you";
  status.stages.forEach(function (s) {
    runs.appendChild(chip("sync", STAGE_NAME[s.stage] + " " + when(s.at)));
  });
  // the receipt exporter's last finished run, as the last compute read it: emailed receipts come by it
  if (status.exporter) {
    var exported = chip(
      "mail",
      "Receipt exporter ran " +
        dayOf(status.exporter.ranAt) +
        ": " +
        status.exporter.receipts7d.toLocaleString() +
        (status.exporter.receipts7d === 1 ? " receipt" : " receipts") +
        " that week",
    );
    exported.title = "As the last compute saw it. The exporter runs every day, and the weekly email says when it stops.";
    exported.id = "status-exporter";
    runs.appendChild(exported);
  }
  // which release made the reports and which these views are, and what to do when they differ
  var versions = byId("status-versions");
  if (status.versions.engine) runs.appendChild(el("span", "Engine " + status.versions.engine, "chip"));
  if (status.versions.views) runs.appendChild(el("span", "Views " + status.versions.views, "chip"));
  // the page keeps what it reads and looks for a new run by itself when it is looked at again (kept.ts); this
  // asks now, for someone who has just run the engine and is still here
  var check = button(
    "Check for a new run",
    function () {
      checkFresh(0, true);
    },
    "text",
  );
  check.id = "status-check";
  runs.appendChild(check);
  versions.hidden = !status.versions.note;
  versions.textContent = status.versions.note;
  stale.hidden = !status.stale;
  stale.textContent = "Compute hasn't run since the last ingest, so these numbers are from before it. Run compute.";
  var flagged: Record<string, boolean> = {};
  status.attention.forEach(function (a) {
    a.flags.forEach(function (l) {
      flagged[l] = true;
    });
    cards.appendChild(attentionCard(a));
  });
  if (!n && !warned) {
    var clear = el("article", null, "card attention clear");
    var badge = el("div", null, "badge-icon");
    badge.appendChild(icon("check"));
    clear.appendChild(badge);
    clear.appendChild(el("div", "Every line has a category, every download is current, and every check agrees.", "headline"));
    cards.appendChild(clear);
  }
  if (warned) cards.appendChild(warningsCard(status.warnings));
  drawBreakdown(status.categories);
  drawProjection(status.projection, status.projectionYear, status.wiProjection);
  status.stages.forEach(function (s) {
    var panel = el("details", null, "panel");
    var head = el("summary");
    head.appendChild(el("h2", STAGE_NAME[s.stage]));
    var levelOf = function (i: number) {
      return (s.levels && s.levels[i]) || "INFO";
    };
    var flags = s.lines.filter(function (l) {
      return flagged[l];
    }).length;
    var errors = s.lines.filter(function (l, i) {
      return levelOf(i) === "ERROR";
    }).length;
    var warns = s.lines.filter(function (l, i) {
      return levelOf(i) === "WARN";
    }).length;
    head.appendChild(el("span", when(s.at) + ", run " + s.runId + ", " + s.lines.length + " lines", "support"));
    if (errors) head.appendChild(el("span", errors + (errors === 1 ? " error" : " errors"), "tag error"));
    if (warns) head.appendChild(el("span", warns + (warns === 1 ? " warning" : " warnings"), "tag warn"));
    if (flags) head.appendChild(el("span", flags === 1 ? "1 line needs you" : flags + " lines need you", "tag warn"));
    panel.appendChild(head);
    logTopics(s.lines).forEach(function (t) {
      var topic = el("details", null, "topic");
      var th = el("summary", t.name);
      th.appendChild(el("span", " " + t.lines.length, "count"));
      var worst = t.at.map(levelOf).reduce(function (w, l) {
        return LEVEL_RANK[l] > LEVEL_RANK[w] ? l : w;
      }, "INFO");
      if (worst !== "INFO") th.appendChild(el("span", worst, "tag " + (worst === "ERROR" ? "error" : "warn")));
      topic.appendChild(th);
      var list = el("ol");
      t.lines.forEach(function (l, k) {
        var lv = levelOf(t.at[k]);
        var li = el("li", null, flagged[l] || lv === "ERROR" ? "flag" : lv === "WARN" ? "warn" : /^\s/.test(l) ? "indent" : "");
        li.appendChild(el("span", lv, "lvl " + lv.toLowerCase()));
        li.appendChild(document.createTextNode(l));
        list.appendChild(li);
      });
      topic.appendChild(list);
      topic.open =
        worst !== "INFO" ||
        t.lines.some(function (l) {
          return flagged[l];
        });
      panel.appendChild(topic);
    });
    logs.appendChild(panel);
  });
}

// A run's lines by topic, in the order each topic first appears: a line's topic is the words before its first
// colon (a year or a run id left off), and an indented line belongs to the line above it.
var LEVEL_RANK: Record<string, number> = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };

function logTopics(lines: string[]) {
  var topics: { name: string; lines: string[]; at: number[] }[] = [],
    by: Record<string, { name: string; lines: string[]; at: number[] }> = {},
    last = "run";
  lines.forEach(function (l, i) {
    var name = last;
    if (!/^\s/.test(l)) {
      var m = /^([A-Za-z][A-Za-z _'-]{0,40}?)(?: \d{4}\b[^:]*| [0-9A-Z]{8,}[^:]*)?:/.exec(l);
      name = m ? m[1].trim() : "run";
    }
    if (!by[name]) {
      by[name] = { name: name, lines: [], at: [] };
      topics.push(by[name]);
    }
    by[name].lines.push(l);
    by[name].at.push(i);
    last = name;
  });
  return topics;
}

var statusTab = "overview";

function setStatusTab(tab: string) {
  statusTab = tab;
  pressTab(byId("status-tabs"), tab);
  byId("status-overview").hidden = tab !== "overview";
  byId("status-log").hidden = tab !== "log";
  byId("status-speed").hidden = tab !== "speed";
  if (tab === "speed") openSpeed(); // speedpart.ts
}

var SEGMENT_COLOR: Record<string, string> = { waiting: "var(--waiting)", open: "var(--error)" };

function drawBreakdown(c: Status["categories"]) {
  var box = byId("status-categories");
  var since = byId("status-since");
  box.textContent = "";
  if (!c || !c.total) {
    since.textContent = "";
    box.appendChild(el("p", "The next compute fills this in.", "support"));
    return;
  }
  var d = new Date(c.since + "T00:00:00");
  since.textContent =
    c.total.toLocaleString() + " lines since " + (/^\d{4}-\d\d-\d\d/.test(c.since) ? longDate(c.since) : c.since);
  var stack = el("div", null, "stack");
  stack.setAttribute("role", "img");
  stack.setAttribute(
    "aria-label",
    c.segments
      .map(function (s) {
        return s.label + " " + s.count;
      })
      .join(", "),
  );
  var legend = el("ul", null, "legend");
  var shade = 0;
  c.segments.forEach(function (s) {
    var color = SEGMENT_COLOR[s.kind] || "var(--seg-" + Math.min(5, ++shade) + ")";
    var part = el("span");
    part.style.flex = String(s.count);
    part.style.background = color;
    part.title = s.label + ": " + s.count.toLocaleString();
    stack.appendChild(part);
    var li = el("li");
    var swatch = el("span", null, "swatch");
    swatch.style.background = color;
    li.appendChild(swatch);
    li.appendChild(el("span", s.label));
    li.appendChild(el("span", s.count.toLocaleString(), "n"));
    li.appendChild(el("span", Math.round((100 * s.count) / c.total) + "%", "pct"));
    legend.appendChild(li);
  });
  box.appendChild(stack);
  box.appendChild(legend);
}

// The tax projection in a line, with the way to the tax page.
function drawProjection(rows: [string, number][], year: string, wi: number | null) {
  var box = byId("status-projection");
  byId("status-projection-title").textContent = "Taxes" + (year ? " for " + year : "");
  box.textContent = "";
  var asIs = rows.filter(function (r) {
    return r[0] === "as is";
  })[0];
  if (!asIs) {
    empty(box, "No projection in the last compute.", "Run compute.");
    return;
  }
  var facts = el("dl", null, "facts tax-glance");
  facts.appendChild(el("dt", "Federal"));
  facts.appendChild(el("dd", signed(asIs[1]), "amount " + (asIs[1] > 0 ? "owe" : "refund")));
  if (wi != null) {
    facts.appendChild(el("dt", "Wisconsin"));
    facts.appendChild(el("dd", signed(wi), "amount " + (wi > 0 ? "owe" : "refund")));
  }
  box.appendChild(facts);
  box.appendChild(el("p", "As things stand, projected from this year's pay stubs.", "support"));
  var actions = el("div", null, "actions");
  actions.appendChild(
    button(
      "Open Taxes",
      function () {
        setView("taxes");
      },
      "filled",
    ),
  );
  box.appendChild(actions);
}

/** A thing's line under its title: its day in words, when it has one, then what about it. */
function thingDetail(i: AttentionItem) {
  return i.date ? longDate(i.date) + (i.detail ? ": " + i.detail : "") : i.detail;
}
