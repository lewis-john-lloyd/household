import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// The household's defined terms (budgetview.ts TERMS) are written with their capitals wherever a page means the
// defined thing: a Transaction, a Line Item, a Group. The same words in lower case are ordinary nouns, and each
// ordinary use a page makes is listed here, so a new sentence that says "line" for a Transaction, or "group" for a
// Group, fails instead of shipping.

const SRC = join(__dirname, "..", "..", "src");

/** Every string in a TypeScript source (quoted, or the text of a template between its ${}), with its line. Comments
 * and regular expressions are passed over. */
function stringsOf(src: string): [number, string][] {
  const out: [number, string][] = [];
  let i = 0;
  let line = 1;
  const quoted = (): void => {
    const q = src[i++];
    let text = "";
    while (i < src.length && src[i] !== q && src[i] !== "\n") {
      if (src[i] === "\\") {
        text += src[i + 1];
        i += 2;
      } else text += src[i++];
    }
    i++;
    out.push([line, text]);
  };
  const template = (): void => {
    let text = "";
    let from = line;
    i++;
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") {
        text += src[i + 1];
        i += 2;
      } else if (src[i] === "$" && src[i + 1] === "{") {
        out.push([from, text]);
        text = "";
        i += 2;
        code(true);
        from = line;
      } else {
        if (src[i] === "\n") line++;
        text += src[i++];
      }
    }
    i++;
    out.push([from, text]);
  };
  /** Code to the end of the source, or to the } that closes a template's ${. */
  const code = (inTemplate: boolean): void => {
    let depth = 0;
    let last = ""; // the last character of code that was not a space
    while (i < src.length) {
      const c = src[i];
      if (c === "/" && src[i + 1] === "/") {
        while (i < src.length && src[i] !== "\n") i++;
      } else if (c === "/" && src[i + 1] === "*") {
        const end = src.indexOf("*/", i + 2);
        line += src.slice(i, end).split("\n").length - 1;
        i = end + 2;
      } else if (c === "/" && ("(,=:[!&|?{};+".indexOf(last) >= 0 || /\breturn\s*$/.test(src.slice(Math.max(0, i - 12), i)))) {
        let inClass = false; // a regular expression: to the / that closes it
        i++;
        while (i < src.length && (src[i] !== "/" || inClass) && src[i] !== "\n") {
          if (src[i] === "\\") i++;
          else if (src[i] === "[") inClass = true;
          else if (src[i] === "]") inClass = false;
          i++;
        }
        i++;
        last = "/";
      } else if (c === "`") {
        template();
        last = "`";
      } else if (c === "'" || c === '"') {
        quoted();
        last = c;
      } else {
        if (inTemplate && c === "{") depth++;
        if (inTemplate && c === "}" && !depth--) {
          i++;
          return;
        }
        if (c === "\n") line++;
        if (c.trim()) last = c;
        i++;
      }
    }
  };
  code(false);
  return out;
}

/** Words a page shows: more than one word, and not class names, a selector or a path. */
function shown(text: string): boolean {
  const t = text.trim();
  if (t.indexOf(" ") < 0) return false;
  if (CLASS_NAMES.indexOf(t) >= 0) return false;
  return !/^[.#][\w-]+|\[[\w-]+[\]=^$*]|^[a-z-]+\[|aria-|data-/.test(t);
}

// class names that happen to hold a term's word
const CLASS_NAMES = [
  "group fold",
  "line fold loan nested",
  "line part",
  "line unplanned fold nested",
  "line unplanned-item",
  "line nested charge",
];

// The ordinary nouns. A pattern here is a use that does not mean the defined term.
const ORDINARY: Record<string, RegExp[]> = {
  // a Group is a set of Line Items; a search's grouping and a setting's place in a list are not
  group: [/\bgroups by the field\b/],
  // a Transaction is one movement of money in the ledger; nothing else on the pages is called one
  transaction: [],
  "line item": [],
  // the word the pages used before Line Item; only a bank's own word for a Transaction is still a category
  category: [/\bbank's (own )?categor(y|ies)\b/],
  // a line is whatever is not a Transaction: a pay stub's, a return's or a form's, a chart's, a plan's own
  line: [
    /\bpay stubs?' own lines\b/,
    /\bbottom line\b/,
    /\b(below|under) the line\b/,
    /\bline by line\b/,
    /\b(Schedule [A-Z0-9]+|W-4|Form \w+) line \w+/,
    /\bfiled tax lines?\b/,
    /\bline \d+\w? as filed\b/,
  ],
};

// Pages whose lines are their own thing throughout: a return's lines, the retirement plan's spending lines, a
// chart's lines, a job's pay line.
const LINES_OF_THEIR_OWN = [
  "page/taxes.ts",
  "page/retire.ts",
  "page/investments.ts",
  "page/jobs.ts",
  "page/paycharts.ts",
  "taxes.ts",
];

const WORDS: [string, RegExp][] = [
  ["group", /(?<![\w.#-])groups?(?![\w-])/g],
  ["transaction", /(?<![\w.#-])transactions?(?![\w-])/g],
  ["line item", /(?<![\w.#-])line items?(?![\w-])/g],
  ["category", /(?<![\w.#-])[Cc]ategor(y|ies)(?![\w-])/g],
  ["line", /(?<![\w.#-])[Ll]ines?(?![\w-]| Items?\b)/g],
];

function sources(): string[] {
  const under = (dir: string): string[] =>
    readdirSync(join(SRC, dir))
      .filter((f) => f.endsWith(".ts"))
      .map((f) => (dir ? dir + "/" : "") + f);
  return under("").concat(under("page")).sort();
}

/** The lower-case uses of a defined term's word in what a file shows, less the ordinary ones. */
function slips(file: string, src: string): string[] {
  const found: string[] = [];
  stringsOf(src).forEach(([line, text]) => {
    if (!shown(text)) return;
    WORDS.forEach(([word, pattern]) => {
      if (word === "line" && LINES_OF_THEIR_OWN.indexOf(file) >= 0) return;
      let rest = text;
      ORDINARY[word].forEach((ok) => {
        rest = rest.replace(new RegExp(ok.source, "g"), "");
      });
      if (rest.match(pattern)) found.push(`${file}:${line} says ${JSON.stringify(word)}: ${text.trim().slice(0, 90)}`);
    });
  });
  return found;
}

test("the scanner reads quoted strings and a template's text, and passes over comments and patterns", () => {
  const src = [
    "// a line in a comment",
    'var a = "one line"; /* two lines */',
    "var b = `a ${ c ? 'group here' : \"\" } line`;",
    "var d = /a line/.test(x) ? 'x' : 'y';",
  ].join("\n");
  assert.deepEqual(
    stringsOf(src).map((s) => s[1]),
    ["one line", "a ", "group here", "", " line", "x", "y"],
  );
});

test("a defined term in lower case is a slip, and an ordinary noun is not", () => {
  const at = (text: string) => slips("page/x.ts", `var s = ${JSON.stringify(text)};`).length;
  assert.equal(at("Choose a Group to rename it"), 0);
  assert.equal(at("Choose a group to rename it"), 1);
  assert.equal(at("3 transactions found"), 1);
  assert.equal(at("3 Transactions found"), 0);
  assert.equal(at("its line item is asked"), 2); // the term, and the bare word
  assert.equal(at("Every line has a Line Item"), 1);
  assert.equal(at("what moved the bottom line"), 0);
  assert.equal(at("Schedule D line 7"), 0);
  assert.equal(at("the category it is filed to"), 1);
  assert.equal(at("the bank's category for it"), 0);
  assert.equal(at("line fold loan nested"), 0); // class names
  assert.equal(at("tr.line td:has-text('x')"), 0); // a selector
  assert.equal(slips("page/taxes.ts", 'var s = "each line of the return";').length, 0);
});

test("no page says a defined term in lower case", () => {
  const found = sources().flatMap((f) => slips(f, readFileSync(join(SRC, f), "utf8")));
  assert.deepEqual(found, []);
});
