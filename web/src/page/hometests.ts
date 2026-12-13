// Home, Tests: a home's test readings (radon, well water, indoor air), each kind against the level to act at,
// with the day it is due again (home_tests and home_test_kinds, from hometests.py). A reading is added,
// corrected or removed here (a home_test edit; a reading is its home, test, day and place), its lab report a
// file kept in Drive or a link. A change in hand (staged, or saved and waiting for a run) shows in every figure
// that follows from it, judged by the engine's rule (homeTestsAfter) and marked as not yet run.

// A paper to attach to something: a file chosen here (kept in Drive by the server, uploadDocument) or the link
// of one already there. problem() says what is wrong with what was given; link() hands on the paper's link,
// uploading the file first, or "" when nothing was given and nothing is required.
function paperFields(form: HTMLElement, required: boolean) {
  var file = document.createElement("input");
  file.type = "file";
  file.accept = PAPER_TYPES.join(",");
  var link = textInput("", "", "https://");
  projectField(form, "File (PDF or image)", file);
  projectField(form, "or its link", link);
  var chosen = function () {
    return (file.files && file.files[0]) || null;
  };
  return {
    problem: function () {
      var f = chosen(),
        at = link.value.trim();
      if (f && PAPER_TYPES.indexOf(f.type) < 0) return "a PDF or an image (PNG, JPEG, WebP, HEIC)";
      if (f && f.size > PAPER_LIMIT) return "a file of 10 MB or less (or its link)";
      if (!f && at && !/^https:\/\/\S+$/.test(at)) return "an https link";
      if (!f && !at && required) return "a file (a PDF or an image, up to 10 MB), or an https link";
      return "";
    },
    link: function (where: string, said: HTMLElement, busy: HTMLButtonElement, done: (link: string) => void) {
      var f = chosen();
      if (!f) {
        done(link.value.trim());
        return;
      }
      busy.disabled = true;
      said.textContent = "Uploading " + f.name + "…";
      var failed = function (error: Error | string) {
        busy.disabled = false;
        said.textContent = "Not uploaded: " + ((error && (error as Error).message) || error);
      };
      var reader = new FileReader();
      reader.onerror = function () {
        failed("the file could not be read");
      };
      reader.onload = function () {
        var data = String(reader.result || "");
        ask(
          "uploadDocument",
          [f!.name, f!.type, data.slice(data.indexOf(",") + 1), where],
          function (kept) {
            done(kept.link);
          },
          failed,
        );
      };
      reader.readAsDataURL(f);
    },
  };
}

function homeTestTarget(property: string, test: string, date: string, location: string) {
  return editTarget({ kind: "home_test", property_id: property, test: test, date: date, location: location } as Edit);
}

// A test's name as a key: "Bedroom CO2" is bedroom_co2.
function testKey(name: string) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function testName(kinds: HomeTestKind[], test: string) {
  var k = kinds.filter(function (x) {
    return x.test === test;
  })[0];
  return k ? k.name : homeTestName(test);
}

// A result as it reads: its number and unit, or found or not.
function resultWords(result: string, unit: string) {
  var found: Record<string, string> = { present: "Found", detected: "Found", positive: "Found" };
  var not: Record<string, string> = { absent: "Not found", "not detected": "Not found", negative: "Not found" };
  return found[result] || not[result] || result + (unit ? " " + unit : "");
}

// What a kind is judged against, in words.
function levelWords(k: HomeTestKind | undefined) {
  if (!k) return "no level set";
  if (k.found) return "none should be found";
  if (k.level === null) return "no level set";
  return (k.inclusive ? "act at " : "act above ") + k.level + (k.unit ? " " + k.unit : "");
}

// The newest reading of a test and place as a status, in the one grammar every view uses.
function testStatus(t: HomeTest, k: HomeTestKind | undefined): LineStatus {
  var found = !!k && k.found;
  if (t.verdict === "act") return { text: found ? "Found" : "Over its level", tone: "over" };
  if (t.verdict === "unread") return { text: "Result can't be read", tone: "check" };
  if (t.due) return { text: "Due again since " + longDate(t.nextDue), tone: "check" };
  if (t.verdict === "watch") return { text: "Worth watching", tone: "watch" };
  if (t.verdict === "ok") return { text: found ? "Not found" : "Under its level", tone: "ok" };
  return { text: "No level set", tone: "" };
}

// The form for a reading. start: its values; editing: the reading it corrects.
function homeTestForm(h: Home, d: HomePage, start: Record<string, string>, editing: boolean, done: () => void) {
  var form = el("div", null, "improvement-form");
  var kinds = d.testKinds || [];
  var OTHER = "(another test)";
  var names: Record<string, string> = {};
  kinds.forEach(function (k) {
    names[k.test] = k.name;
  });
  names[OTHER] = "Another test…";
  var known = kinds.map(function (k) {
    return k.test;
  });
  if (start.test && known.indexOf(start.test) < 0) {
    known.push(start.test);
    names[start.test] = testName(kinds, start.test);
  }
  var test = projectField(
    form,
    "Test",
    choice(known.concat([OTHER]), start.test || known[0] || OTHER, names),
  ) as HTMLSelectElement;
  var own = projectField(form, "Its name", textInput("", "", "Bedroom CO2")) as HTMLInputElement;
  var where = projectField(form, "Where", textInput(start.location || "", "", "basement, kitchen tap")) as HTMLInputElement;
  var date = projectField(form, "Date tested", textInput(start.date || today(), "", "YYYY-MM-DD")) as HTMLInputElement;
  var result = projectField(form, "Result", textInput(start.result || "", "", "3.1, or <0.5")) as HTMLInputElement;
  var found = projectField(
    form,
    "Result",
    choice(["absent", "present"], start.result || "absent", { absent: "Not found", present: "Found" }),
  ) as HTMLSelectElement;
  var unit = projectField(form, "Unit", textInput(start.unit || "", "", "ppm")) as HTMLInputElement;
  var by = projectField(form, "Tested by", textInput(start.by || "", "", "the lab, or the monitor")) as HTMLInputElement;
  var note = projectField(form, "Note", textInput(start.note || "", "", "why, or what was done")) as HTMLInputElement;
  var paper = paperFields(form, false);
  var kindOf = function () {
    return kinds.filter(function (k) {
      return k.test === test.value;
    })[0];
  };
  var shown = function () {
    var k = kindOf();
    (own.parentNode as HTMLElement).hidden = test.value !== OTHER;
    (found.parentNode as HTMLElement).hidden = !(k && k.found);
    (result.parentNode as HTMLElement).hidden = !!(k && k.found);
    (unit.parentNode as HTMLElement).hidden = !!(k && !k.own);
    hint.textContent = k ? (k.says || levelWords(k)) + (k.every ? "" : k.says ? "" : "; not scheduled") : "";
  };
  var hint = el("p", null, "support test-says");
  form.appendChild(hint);
  test.onchange = shown;
  shown();
  var said = el("p", null, "support");
  form.appendChild(said);
  var act = el("div", null, "form-actions");
  var keep = button(
    editing ? "Keep" : "Add reading",
    function () {
      var wrong = [] as string[];
      var key = test.value === OTHER ? testKey(own.value) : test.value;
      var k = kindOf();
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(key)) wrong.push("a test name in letters and digits");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value.trim())) wrong.push("a date as YYYY-MM-DD");
      var value = k && k.found ? found.value : result.value.trim().replace(/\s+/g, "");
      if (!(k && k.found) && !/^[<>]?\d+(\.\d+)?$/.test(value)) wrong.push("a result that is a number (or one like <0.5)");
      var place = where.value.trim().replace(/\s+/g, " ");
      if (place.length > 60) wrong.push("a place of 60 characters or fewer");
      if (note.value.trim().length > 200) wrong.push("a note of 200 characters or fewer");
      if (paper.problem()) wrong.push(paper.problem());
      if (wrong.length) {
        said.textContent = "Needs " + wrong.join(", ") + ".";
        return;
      }
      paper.link("home", said, keep, function (link) {
        var moved =
          editing &&
          (start.test !== key ||
            start.date !== date.value.trim() ||
            (start.location || "").toLowerCase() !== place.toLowerCase());
        if (moved)
          // another test, day or place is another reading: the old one goes
          stage(
            {
              kind: "home_test",
              property_id: h.id,
              test: start.test,
              date: start.date,
              result: start.result,
              location: start.location || "",
              remove: "yes",
            },
            "home " + h.id + ": " + testName(kinds, start.test) + " of " + start.date + " replaced",
          );
        var edit: Edit = { kind: "home_test", property_id: h.id, test: key, date: date.value.trim(), result: value };
        if (place) edit.location = place;
        if (!(k && !k.own) && unit.value.trim()) edit.unit = unit.value.trim();
        if (by.value.trim()) edit.by = by.value.trim();
        if (note.value.trim()) edit.note = note.value.trim();
        // a test of the household's own keeps its name as it was written (its key holds only letters and digits)
        var named = own.value.trim().replace(/\s+/g, " ");
        var known = kinds.some(function (x) {
          return x.test === key;
        });
        if (test.value === OTHER && !known && named && named !== homeTestName(key) && named.length <= 60)
          stage(
            { kind: "parameter", key: "home_test_name:" + key, value: named, was: null },
            "home test " + key + " is named " + named,
          );
        if (link || (editing && start.link)) edit.link = link || start.link;
        stage(
          edit,
          "home " + h.id + ": " + testName(kinds, key) + (place ? ", " + place : "") + " " + value + " on " + edit.date,
        );
        done();
      });
    },
    "tonal",
  );
  act.appendChild(keep);
  act.appendChild(button("Cancel", done, "text"));
  form.appendChild(act);
  return form;
}

function drawHomeTests(body: HTMLElement, d: HomePage, h: Home) {
  var panel = el("section", null, "panel w-wide");
  panel.id = "tests-" + h.id;
  panel.appendChild(el("h3", "Tests"));
  panel.appendChild(
    el(
      "p",
      "Radon, well water and indoor air: each reading against the level to act at, and when the test is due again.",
      "support",
    ),
  );
  var redraw = function () {
    drawHome();
    var at = document.getElementById("tests-" + h.id);
    if (at) at.scrollIntoView({ block: "nearest" });
  };
  // the readings and kinds as the next run will have them, the changes in hand applied by the engine's rule
  var inHand = editsInHand();
  var after = homeTestsAfter(
    (d.tests || []).filter(function (t) {
      return t.property === h.id;
    }),
    d.testKinds || [],
    inHand.filter(function (e) {
      return e.edit.kind !== "home_test" || e.edit.property_id === h.id;
    }),
    today(),
  );
  // a figure is marked when it is not what the last run left: the books' readings and kinds, to set beside
  var booksTop: Record<string, HomeTest> = {},
    booksRow: Record<string, HomeTest> = {},
    booksKind: Record<string, HomeTestKind> = {};
  (d.tests || []).forEach(function (t) {
    if (t.property !== h.id) return;
    booksRow[homeTestTarget(h.id, t.test, t.date, t.location)] = t;
    if (t.latest) booksTop[t.test + "|" + t.location.toLowerCase()] = t;
  });
  (d.testKinds || []).forEach(function (k) {
    booksKind[k.test] = k;
  });
  var kinds = after.kinds;
  var kindOf: Record<string, HomeTestKindAfter> = {};
  kinds.forEach(function (k) {
    kindOf[k.test] = k;
  });
  var readings = after.tests;
  var marked: Unrun = readings.some(function (r) {
    return r.unrun === "staged";
  })
    ? "staged"
    : readings.some(function (r) {
          return r.unrun === "saved";
        })
      ? "saved"
      : "";
  if (marked) panel.appendChild(unrunKey(marked));
  var formData = Object.assign({}, d, { testKinds: kinds }) as HomePage; // the form reads the kinds as they will be
  var formAt = el("div");
  var bar = el("div", null, "form-actions project-actions");
  var open = function (start: Record<string, string>, editing: boolean) {
    formAt.textContent = "";
    var form = homeTestForm(h, formData, start, editing, redraw);
    formAt.appendChild(form);
    bar.hidden = true;
    formAt.scrollIntoView({ block: "nearest" });
    var first = form.querySelector("input, select") as HTMLElement | null;
    if (first) first.focus();
  };
  bar.appendChild(
    button(
      "Add a reading",
      function () {
        open({}, false);
      },
      "tonal",
    ),
  );
  panel.appendChild(bar);
  panel.appendChild(formAt);
  // a series is a test in a place; those needing something lead, then by name
  var order: string[] = [];
  var series: Record<string, HomeTestAfter[]> = {};
  readings.forEach(function (r) {
    var k = r.test + "|" + r.location.toLowerCase();
    if (!series[k]) {
      series[k] = [];
      order.push(k);
    }
    series[k].push(r);
  });
  var newest = function (k: string) {
    return (
      series[k].filter(function (r) {
        return r.latest && !r.gone;
      })[0] || null
    );
  };
  var rank = function (k: string) {
    var n = newest(k);
    return !n ? 5 : n.verdict === "act" ? 1 : n.due ? 2 : n.verdict === "watch" ? 3 : 4;
  };
  order.sort(function (a, b) {
    return rank(a) - rank(b) || series[a][0].name.localeCompare(series[b][0].name) || a.localeCompare(b);
  });
  order.forEach(function (key) {
    var list = series[key].slice().sort(function (a, b) {
      return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
    });
    var first = list[0],
      kind = kindOf[first.test],
      top = newest(key);
    var name = kind ? kind.name : first.name;
    var card = el("section", null, "project home-test");
    card.dataset.test = first.test;
    card.dataset.location = first.location;
    var head = el("div", null, "project-head");
    head.appendChild(el("h4", name + (first.location ? ", " + first.location : "")));
    var was = booksTop[key],
      wasKind = booksKind[first.test];
    var topUnrun: Unrun = top ? top.unrun || (kind ? kind.unrun : "") : "";
    var mark = function (changed: boolean): Unrun {
      return changed ? topUnrun || marked : "";
    };
    if (top)
      head.appendChild(
        unrunMark(statusTag(testStatus(top, kind)), mark(!was || testStatus(was, wasKind).text !== testStatus(top, kind).text)),
      );
    else head.appendChild(unrunMark(el("span", "No reading left", "st st-fact"), list[0].unrun));
    var acts = el("span", null, "row-acts");
    acts.appendChild(
      button(
        "Add a reading",
        function () {
          open({ test: first.test, location: first.location, unit: first.unit, by: first.by }, false);
        },
        "text",
      ),
    );
    head.appendChild(acts);
    card.appendChild(head);
    var sums = el("dl", null, "project-sums");
    var sum = function (label: string, value: string, unrun: Unrun) {
      var box = el("div");
      box.appendChild(el("dt", label));
      box.appendChild(unrunMark(el("dd", value), unrun));
      sums.appendChild(box);
    };
    if (top)
      sum(
        "Latest",
        resultWords(top.result, top.unit) + " on " + longDate(top.date),
        mark(!was || was.date !== top.date || was.result !== top.result),
      );
    sum("Level", levelWords(kind) + (kind && kind.ownLevel ? " (your own)" : ""), mark(levelWords(kind) !== levelWords(wasKind)));
    sum(
      "Due again",
      top && top.nextDue ? longDate(top.nextDue) : "not scheduled",
      mark((was ? was.nextDue : "") !== (top ? top.nextDue : "")),
    );
    card.appendChild(sums);
    if (kind && kind.says) {
      var why = el("p", kind.says + ". ", "support test-says");
      (kind.source || "")
        .split(/\s+/)
        .filter(function (u) {
          return /^https:\/\//.test(u);
        })
        .forEach(function (u, i) {
          var a = el("a", i ? "More" : "Source") as HTMLAnchorElement;
          a.href = u;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          why.appendChild(a);
          why.appendChild(document.createTextNode(" "));
        });
      if (kind.checked) why.appendChild(el("span", "Read against its source " + longDate(kind.checked) + ".", "test-checked"));
      card.appendChild(why);
    }
    // the level and the interval are settings, changed here with what each was before
    var set = document.createElement("details");
    set.className = "test-settings";
    var setTitle =
      kind && !kind.own
        ? "Use your own level or interval"
        : kind && (kind.level !== null || kind.every)
          ? "Change its level or interval"
          : "Give it a level and an interval";
    set.appendChild(el("summary", setTitle));
    var filled = false;
    set.addEventListener("toggle", function () {
      if (!set.open || filled) return;
      filled = true;
      var rows = el("div", null, "test-setting-rows");
      var one = function (label: string, key: string, shown: string) {
        var row = el("div", null, "test-setting");
        row.appendChild(el("span", label, "support"));
        row.appendChild(settingControl(key, shown, redraw));
        rows.appendChild(row);
      };
      if (!(kind && kind.found))
        one(
          "Act " + (kind && kind.inclusive ? "at" : "above"),
          "home_test_level:" + first.test,
          kind && kind.level !== null ? String(kind.level) : "", // the value in use, the kind's own when none is set
        );
      one("Months until it is due again", "home_test_every:" + first.test, kind && kind.every ? String(kind.every) : "");
      if (!kind || kind.own) one("Its name", "home_test_name:" + first.test, name === homeTestName(first.test) ? "" : name);
      set.appendChild(rows);
      set.appendChild(
        el(
          "p",
          kind && !kind.own
            ? "Emptied, each goes back to the kind's own."
            : "Left empty, it is recorded but not judged or scheduled.",
          "support",
        ),
      );
    });
    card.appendChild(set);
    var line = el("ol", null, "timeline");
    list.forEach(function (r) {
      var mine = staged[r.target] ? (staged[r.target].edit as Record<string, string>) : null;
      var over = r.verdict === "act" && !r.gone;
      var li = el("li", null, "tl-item " + (over ? "over" : "doc") + (r.gone ? " struck" : ""));
      li.appendChild(el("time", longDate(r.date), "tl-date"));
      li.appendChild(
        unrunMark(
          el(
            "span",
            over
              ? "Over"
              : r.verdict === "watch"
                ? "Watch"
                : r.verdict === "ok"
                  ? "OK"
                  : r.verdict === "unread"
                    ? "Unread"
                    : "Reading",
            "tag" + (over ? " over" : ""),
          ),
          r.gone || (booksRow[r.target] && booksRow[r.target].verdict === r.verdict) ? "" : r.unrun,
        ),
      );
      var what = el("span", r.by ? "by " + r.by : "", "tl-what");
      if (r.note && r.note.indexOf("from the views ") !== 0) what.appendChild(el("span", (r.by ? ". " : "") + r.note, "support"));
      li.appendChild(what);
      li.appendChild(
        unrunMark(
          el("span", resultWords(r.result, r.unit), "tl-amount"),
          r.gone || (booksRow[r.target] && booksRow[r.target].result === r.result) ? "" : r.unrun,
        ),
      );
      var report = el("span", null, "tl-link");
      var linked = receiptLink(r.link, "Report");
      if (typeof linked === "string") report.textContent = linked;
      else report.appendChild(linked);
      li.appendChild(report);
      var row = el("span", null, "row-acts");
      if (mine) {
        // a change of this sitting is taken back where it shows
        row.appendChild(
          button(
            "Undo",
            function () {
              unstage(r.target);
              redraw();
            },
            "text",
          ),
        );
      } else if (r.gone) {
        row.appendChild(el("span", "removed at the next run", "support"));
      } else {
        row.appendChild(
          button(
            "Change",
            function () {
              open(
                {
                  test: r.test,
                  location: r.location,
                  date: r.date,
                  result: r.result,
                  unit: r.unit,
                  by: r.by,
                  link: r.link,
                  note: r.note.indexOf("from the views ") === 0 ? "" : r.note,
                },
                true,
              );
            },
            "text",
          ),
        );
        row.appendChild(
          button(
            "Remove",
            function () {
              stage(
                {
                  kind: "home_test",
                  property_id: h.id,
                  test: r.test,
                  date: r.date,
                  result: r.result,
                  location: r.location,
                  remove: "yes",
                },
                "home " + h.id + ": " + r.name + " of " + r.date + " removed",
              );
              redraw();
            },
            "text danger",
          ),
        );
      }
      li.appendChild(row);
      line.appendChild(li);
    });
    card.appendChild(line);
    panel.appendChild(card);
  });
  // the kinds with a schedule of their own that this home has no reading of yet
  var tested: Record<string, boolean> = {};
  readings.forEach(function (r) {
    if (!r.gone) tested[r.test] = true;
  });
  var untested = kinds.filter(function (k) {
    return !tested[k.test] && !k.own;
  });
  if (untested.length) {
    var none = el("section", null, "project untested");
    none.appendChild(el("h4", readings.length ? "No reading yet" : "Nothing tested yet"));
    var ul = el("ul", null, "untested-list");
    untested.forEach(function (k) {
      var li = el("li");
      li.appendChild(el("b", k.name));
      li.appendChild(el("span", k.says ? ": " + k.says + " " : " ", "support"));
      li.appendChild(
        button(
          "Add a reading",
          function () {
            open({ test: k.test }, false);
          },
          "text",
        ),
      );
      ul.appendChild(li);
    });
    none.appendChild(ul);
    panel.appendChild(none);
  }
  body.appendChild(panel);
}
