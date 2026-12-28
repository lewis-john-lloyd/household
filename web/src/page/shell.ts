// The page's shared state and its calls to the server.

/** The pages: status, cashflow (flows) and the rest, each a view of its own. */
var view = "status",
  level = "group";
var periodsLoaded: { flows: string[] | null; budget: string[] | null } = { flows: null, budget: null }; // loaded once per view
var chosen: Record<string, string> = { flows: "", budget: "" };
var money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
var cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
var ITEMS_SHOWN = 5; // items listed under a charge before the rest fold into one line
var PRIORITY: Record<string, number> = { high: 0, medium: 1, low: 2 };

/** What a server function returns, less what it says it spent (speed.ts): the page keeps that apart. */
type Answer<K extends keyof ServerCalls> = ReturnType<ServerCalls[K]> extends Timed<infer A> ? A : ReturnType<ServerCalls[K]>;

var serverBusy = 0; // trips to the server on their way

/**
 * One trip to the server: its function name with args; done(its answer), or failed(the error). The page asks
 * through ask (kept.ts), which comes here only for what it does not already hold. Every trip is timed
 * (speedpart.ts): how long the answer took, what the server says it spent, and how long done took with it.
 */
function askServer<K extends keyof ServerCalls>(
  name: K,
  args: Parameters<ServerCalls[K]>,
  done: (answer: Answer<K>) => void,
  failed: (error: Error) => void,
): void {
  var at = Date.now();
  serverBusy += 1;
  var ended = function () {
    serverBusy -= 1;
    setTimeout(warmNext, 0); // the background reads wait their turn behind every trip a person asked for
  };
  var runner = google.script.run
    .withSuccessHandler(function (got: unknown) {
      ended();
      var wait = Date.now() - at;
      var spent = spentOf(got);
      // a null answer loses its property on the way here, so a timed answer with none was null
      var held = spent ? (got as Timed<unknown>).answer : got;
      var answer = (spent && held === undefined ? null : held) as Answer<K>;
      var from = Date.now();
      try {
        done(answer);
      } finally {
        noteCall(name, at, wait, spent, Date.now() - from, answer, true);
      }
    })
    .withFailureHandler(function (error: Error) {
      ended();
      noteCall(name, at, Date.now() - at, null, 0, null, false);
      failed(error);
    });
  (runner[name] as (...a: Parameters<ServerCalls[K]>) => void).apply(runner, args);
}

/** Calls the server's function name with args, then done(its answer); a failure is said in the element where. */
function call<K extends keyof ServerCalls>(
  name: K,
  args: Parameters<ServerCalls[K]>,
  done: (answer: Answer<K>) => void,
  where: string,
) {
  ask(name, args, done, function (error) {
    // said where the answer was to go, if the page still shows that place
    var at = document.getElementById(where);
    if (at) at.textContent = "Could not load: " + ((error && error.message) || error);
  });
}

/** The page's element with this id (the page has every one the code names). */
function byId(id: string): HTMLElement {
  var e = document.getElementById(id);
  if (!e) throw new Error("the page has no #" + id);
  return e;
}

function cell(row: HTMLElement, text: string | number, cls?: string) {
  var td = document.createElement("td");
  td.textContent = String(text);
  if (cls) td.className = cls;
  row.appendChild(td);
  return td;
}
