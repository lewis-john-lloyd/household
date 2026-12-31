"""What a line bought, who it was for, and what happening it was part of: three facts kept apart.

Categorization says what a line is: a meal out, a pair of shoes, groceries, a mortgage payment. For most lines
that is also the budget line that pays for it. For some it is not: a meal, a hotel night or a shirt belongs
to whoever it was for, and what it was is only its type. Those are the owned types, the household's
types that ask (the ledger's types records, read here as owned_types) from the day in owned_from. A line of one keeps its type and takes its owner as its
Line Item, the budget line item, so everything downstream (budgets, flows, the spending chart) counts it where
it belongs and can still be asked what was bought.

Who owns a line, the first that answers:

  1. the person's answer for the line          txn_corrections field owner (any line, of any type or date)
  2. a standing answer for its merchant         proposal_decisions kind owner, key owner:<merchant key>
  3. the household's default_owner, if set      marked "default", so those lines can be found and swept
  4. no one yet: the line stays under its type's own name, and review asks who it was for

2 to 4 are for lines of an owned type from owned_from on; any other line is its own line item unless a person
says otherwise. A split line's parts are each a type: its owned parts take the line's owner, the others stay
what they are, and a part written type@owner ("hobby@kids 20") names its own. The parts stay in one order
in two columns, splits by line item and type_splits by type.

A Line Item named in retired_categories is no longer used: from its day a line decided into one is asked about
again, since what it was called said where it was bought and not what. Its day is its own when the setting
gives one ("name@2026-01-01") and the household's cutover day (owned_from) otherwise.

An event is a named happening with a date (a trip, a tournament, a party) that lines are tagged with by hand:
txn_corrections field event holds the event's id. A tag is a third fact about the line. It never changes the
line's type, its line item or the day it counts on.
"""

import json

import pandas as pd

from . import categorize, decisions

OWNED_TYPES, OWNED_FROM, DEFAULT_OWNER, RETIRED = "owned_types", "owned_from", "default_owner", "retired_categories"
OWNERS = "owners"  # the line items offered first when the views ask who something was for
OWNER_KIND = "owner"
AT = "@"  # a split part that names its own owner: type@owner
YOU, MERCHANT, DEFAULT = "you", "merchant", "default"
ASK = "ask"  # owner_by for a line no one owns yet
ASK_MERCHANT, ASK_LINE = "owner", "owner_line"  # the review rows' kinds
WHO = "who:"  # what a review row's key begins with when it asks who a merchant's or a line's spending was for
EVENT_COLUMNS = ["event_id", "name", "date", "ends"]  # date its first day, ends its last ("" for one day)


def names(text):
    """The names in a comma separated setting, lower case. A name's own day ("name@2026-01-01") is left off."""
    return {n.partition("@")[0].strip().lower() for n in str(text or "").split(",") if n.partition("@")[0].strip()}


def shared_names(groups, gone=()):
    """The names that are both a Line Item and a Group, sorted. groups: {Line Item: its Group}; gone: the Line
    Items that have ended or been renamed away, which count for neither side. A Line Item and a Group may not
    share a name: a setting or a page that names one could not tell which is meant, and a Line Item split in
    two would leave its Group answering to what was said of it."""
    live = {str(name).strip(): str(group or "").strip() for name, group in groups.items() if name not in gone}
    return sorted(set(live) & {g for g in live.values() if g})


def ended(household):
    """{line_item: day} for each Line Item no longer used: the day written with it in retired_categories
    ("name@YYYY-MM-DD"), else the household's cutover day (owned_from), "" when it has neither."""
    household = household or {}
    cutover = str(household.get(OWNED_FROM, "") or "").strip()[:10]
    out = {}
    for entry in str(household.get(RETIRED, "") or "").split(","):
        name, _, day = entry.partition("@")
        if name.strip():
            out[name.strip().lower()] = day.strip()[:10] or cutover
    return out


def settings(household):
    """{owned, since, default, retired, ended} from the household's settings ({key: value}). retired is the
    names no longer used and ended each one's day."""
    household = household or {}
    since = str(household.get(OWNED_FROM, "") or "").strip()[:10]
    owned = names(household.get(OWNED_TYPES))
    return {
        "owned": owned,
        "since": since if owned else "",
        "default": str(household.get(DEFAULT_OWNER, "") or "").strip().lower(),
        "retired": names(household.get(RETIRED)),
        "ended": ended(household),
    }


def answers(decided):
    """{merchant key: owner} from the standing owner answers in force."""
    return {k: v.lower() for k, v in decisions.approved_notes(decided, OWNER_KIND).items()}


def events_in_force(events):
    """The events that stand: the latest row per event_id, the removed ones left out."""
    if events is None or events.empty:
        return pd.DataFrame(columns=EVENT_COLUMNS)
    latest = events.sort_values("recorded_at", kind="stable").groupby("event_id", as_index=False).last()
    if "ends" not in latest.columns:  # a list read before events had a last day
        latest = latest.assign(ends="")
    removed = latest["removed"].astype(str).str.strip().str.upper() == "TRUE"
    out = latest.loc[~removed, EVENT_COLUMNS].fillna("").astype(str)
    out["ends"] = out["ends"].str.strip().str[:10]
    out.loc[out["ends"] <= out["date"].str[:10], "ends"] = ""  # the same day is an event of one day
    return out.sort_values(["date", "name"]).reset_index(drop=True)


def _parts(text):
    """A splits cell ("household -20.00; hobby@kids -5.50") as [(type, owner or "", amount), ...]."""
    out = []
    for piece in str(text).split("; "):
        name, amount = piece.rsplit(" ", 1)
        kind, _, owner = name.partition(AT)
        out.append((kind, owner, float(amount)))
    return out


def retire(categorized, days):
    """Lines decided into a Line Item that is no longer used are asked about again, from the day it ended
    (days: ended()): by merchant where the line names one, else each on its own. A Line Item with no day has not
    ended yet."""
    days = {name: day for name, day in (days or {}).items() if day}
    if not days or categorized.empty:
        return categorized
    out = categorized.copy()
    retired = set(days)
    day = out["date"].astype(str).str[:10]
    live = out["era"] != "legacy"
    # a line is past a Line Item's end when it is dated on or after that Line Item's own day
    past = lambda names: (day >= names.map(days).fillna("9999")) & live  # noqa: E731
    out.loc[past(out["guess"]) & (out["status"] != "decided"), "guess"] = ""
    again = (out["status"] == "decided") & (out["splits"] == "") & past(out["line_item"])
    if again.any():
        was = out.loc[again, "line_item"]
        out.loc[again, "decided_by"] = was + " is no longer used"
        out.loc[again, "status"] = "open"
        out.loc[again, "ask"] = ["payee" if str(k) else "line" for k in out.loc[again, "key"]]
        out.loc[again, "guess"] = ""
        out.loc[again, "confidence"] = float("nan")
    # a split with a part in one: the line is asked about by itself and keeps its parts until it is answered,
    # so its total stays where it was
    split = (out["status"] == "decided") & (out["splits"] != "") & live
    for i in out.index[split]:
        named = sorted(k for k in {kind for kind, _, _ in _parts(out.at[i, "splits"])} & retired if day[i] >= days[k])
        if named:
            out.at[i, "decided_by"] = f"its split names {', '.join(named)}, no longer used"
            out.at[i, "status"], out.at[i, "ask"] = "open", "line"
            out.at[i, "guess"], out.at[i, "confidence"] = "", float("nan")
    return out


def apply(categorized, decided, household, line_items=None):
    """categorized with each line's type, its line item as Line Item, and how its owner was found.

    Adds type (what was bought; a split line's biggest part), type_splits (a split line's parts by type, in
    the order of splits) and owner_by ("" for a line that is its own line item, else you, merchant, default
    or ask). owner and event, a person's answers for the line, come with the transactions.

    Line Items, when given, are the Line Items in force: an answer that names anything a line can't be given
    to (may_own: a Line Item since removed, retired, or made an owned type) is passed over as if it had not
    been given, so the line falls to the next answer or is asked about again, and problems() says so."""
    cfg = settings(household)
    valid = None if line_items is None else may_own(line_items, household)

    def ok(owner):
        return bool(owner) and (valid is None or owner in valid)

    out = retire(categorized, cfg["ended"]).copy()
    for column in ("owner", "event"):
        out[column] = out[column].astype(str).str.strip().replace("nan", "") if column in out else ""
    out["owner"] = out["owner"].str.lower()
    out["type"] = out["line_item"]
    out["type_splits"] = out["splits"]
    out["owner_by"] = ""
    if out.empty:
        return out
    owned, since = cfg["owned"], cfg["since"]
    by_merchant = {k: v for k, v in answers(decided).items() if ok(v)}
    index = categorize._by_first_word(by_merchant)
    default = cfg["default"] if ok(cfg["default"]) else ""
    recent = (out["date"].astype(str) >= since) & (out["era"] != "legacy") if since else False
    decided_rows = out["status"] == "decided"
    for i in out.index[decided_rows]:
        split, mine = out.at[i, "splits"], out.at[i, "owner"]
        mine = mine if ok(mine) else ""
        parts = _parts(split) if split else [(out.at[i, "line_item"], "", 0.0)]
        parts = [(kind, own if ok(own) else "", v) for kind, own, v in parts]
        late = bool(since) and bool(recent[i])
        wants = [kind in owned and late and not own for kind, own, _ in parts]  # parts with no owner of their own
        named = any(own for _, own, _ in parts)
        if not (mine or named or any(wants)):
            continue
        key = str(out.at[i, "key"])
        hit = categorize._longest_prefix(key, index) if key and any(wants) else None
        if mine:
            owner, how = mine, YOU
        elif hit is not None:
            owner, how = by_merchant[hit], MERCHANT
        elif any(wants) and default:
            owner, how = default, DEFAULT
        elif any(wants):
            owner, how = "", ASK
        else:
            owner, how = "", YOU  # only its parts name owners
        out.at[i, "owner_by"] = how
        if split:
            items = [own or (owner if kind in owned and owner else kind) for kind, own, _ in parts]
            out.at[i, "splits"] = "; ".join(f"{item} {v:.2f}" for item, (_, _, v) in zip(items, parts))
            out.at[i, "type_splits"] = "; ".join(f"{kind} {v:.2f}" for kind, _, v in parts)
            biggest = max(range(len(parts)), key=lambda n: abs(parts[n][2]))
            out.at[i, "line_item"], out.at[i, "type"] = items[biggest], parts[biggest][0]
        elif owner:
            out.at[i, "line_item"] = owner
    return out


def problems(effective, decided, household, line_items, events):
    """What in the owners' settings, records and answers can't be used, in words, one per problem: one that names
    a Line Item the ledger doesn't have, an owner that is not a line item a line can be given to, and a tag
    that names no event. Each is passed over (apply), never guessed at, so each is said."""
    cfg, out = settings(household), []
    known = {str(c).strip() for c in line_items}
    valid = may_own(line_items, household)
    listed = names((household or {}).get(OWNERS))
    for key, named in ((OWNED_TYPES, cfg["owned"]), (RETIRED, cfg["retired"]), (OWNERS, listed)):
        missing = sorted(named - known)
        if missing:
            out.append(
                f"{key} names {', '.join(missing)}, not a Line Item in the ledger: it does nothing until it is one"
            )
    if cfg["owned"] and not cfg["since"]:
        out.append(
            f"{OWNED_TYPES} is set and {OWNED_FROM} is not: no Transaction is filed under who it was for until it is"
        )
    undated = sorted(name for name, day in cfg["ended"].items() if not day)
    if undated:
        out.append(
            f"{RETIRED} names {', '.join(undated)} with no day, and {OWNED_FROM} is not set: "
            "it has not ended until one of them says when"
        )
    if cfg["default"] and cfg["default"] not in valid:
        out.append(
            f"{DEFAULT_OWNER} is {cfg['default']}, which a Transaction can't be given to: Transactions with no owner are asked about"
        )
    unusable = sorted(listed & known - valid)
    if unusable:
        out.append(f"{OWNERS} names {', '.join(unusable)}, which a Transaction can't be given to")
    merchants = sorted(k for k, v in answers(decided).items() if v not in valid)
    if merchants:
        out.append(
            f"{len(merchants)} merchants' standing owners are no longer Line Items a Transaction can be given to, "
            f"so their Transactions are asked about again: {', '.join(merchants[:5])}"
            + (", ..." if len(merchants) > 5 else "")
        )
    if effective is not None and len(effective):
        text = lambda column: (  # noqa: E731
            effective[column].astype(str).str.strip().replace("nan", "")
            if column in effective
            else pd.Series("", index=effective.index)
        )
        owner = text("owner").str.lower()
        lost = int(((owner != "") & ~owner.isin(valid)).sum())
        parts = sum(
            1
            for s in text("split")
            if AT in s
            and any(
                p.split()[0].partition(AT)[2] not in valid for p in s.lower().replace(",", ";").split(";") if AT in p
            )
        )
        if lost or parts:
            out.append(
                f"{lost} Transactions and {parts} splits name an owner that is no longer a Line Item a Transaction can be given to: "
                "each is treated as having none"
            )
        event = text("event")
        standing = set(events_in_force(events)["event_id"])
        dangling = event[(event != "") & ~event.isin(standing)]
        if len(dangling):
            out.append(
                f"{len(dangling)} Transactions are tagged with an event that is not in the list "
                f"({', '.join(sorted(set(dangling))[:5])}): the tag counts toward nothing until the event is added again"
            )
    return out


def questions(categorized, carry=None):
    """The review rows that ask who a line of an owned type was for: one per merchant, biggest first, then one
    per line that names no merchant. Their keys begin with WHO, so a merchant asked what it is and asked who
    it is for are two rows. carry: rows of the previous review tab; an answer that could not be used, or a
    note, is kept on the row with the same key."""
    columns = list(categorize.REVIEW_COLUMNS)
    if "owner_by" not in categorized:
        return pd.DataFrame(columns=columns)
    asked = categorized[categorized["owner_by"] == ASK]
    rows = []
    named = asked[asked["key"].astype(str) != ""].copy()
    if not named.empty:
        root = categorize._merge_keys(named["key"])
        named["group"] = named["key"].map(root)
        for key, g in named.groupby("group"):
            rows.append(
                {
                    "key": WHO + key,
                    "answer": "",
                    "split": "",
                    "guess": "",
                    "lines": len(g),
                    "total": round(float(pd.to_numeric(g["amount"]).sum()), 2),
                    "example": " | ".join(categorize._shown(g).value_counts().index[:3]),
                    "first": g["date"].min(),
                    "last": g["date"].max(),
                    "accounts": ", ".join(sorted(set(g["account_id"]))),
                    "guessed_by": g["type"].mode().iloc[0],  # what it is, which is why it needs an owner
                    "confidence": "",
                    "kind": ASK_MERCHANT,
                    "note": "",
                }
            )
    rows.sort(key=lambda r: (-r["lines"], -abs(r["total"]), r["key"]))
    for r in asked[asked["key"].astype(str) == ""].sort_values(["date", "txn_id"]).to_dict("records"):
        rows.append(
            {
                "key": WHO + str(r["txn_id"]),
                "answer": "",
                "split": "",
                "guess": "",
                "lines": 1,
                "total": round(float(r["amount"]), 2),
                "example": categorize._shown(pd.DataFrame([r])).iloc[0],
                "first": r["date"],
                "last": r["date"],
                "accounts": r["account_id"],
                "guessed_by": r["type"],
                "confidence": "",
                "kind": ASK_LINE,
                "note": "",
            }
        )
    out = pd.DataFrame(rows, columns=columns)
    if carry is not None and not carry.empty and len(out):
        kept = carry.drop_duplicates("key", keep="last").set_index("key")
        for i, key in out["key"].items():
            if key in kept.index:
                out.at[i, "answer"], out.at[i, "note"] = kept.at[key, "answer"], kept.at[key, "note"]
    return out


def is_question(kind):
    return str(kind) in (ASK_MERCHANT, ASK_LINE)


def harvest(review, owners, now):
    """Answers to the who-was-it-for rows of the review tab, as ledger rows.

    Returns (decisions, corrections, left): a merchant's answer is its standing owner, a line's answer a
    correction to that line. owners: the names an answer may be. A row whose answer is not one stays, with the
    reason in note."""
    decided, corrected, left = [], [], []
    for r in review.to_dict("records"):
        answer = str(r.get("answer", "") or "").strip().lower()
        if not is_question(r.get("kind")) or not answer or answer == "nan":
            continue
        key = str(r.get("key", "")).strip()
        key = key[len(WHO) :] if key.startswith(WHO) else key
        if answer not in owners or not key:
            left.append({**r, "note": f"not a Line Item to give it to: {answer}" if key else "no key"})
        elif r.get("kind") == ASK_LINE:
            corrected.append(
                {
                    "txn_id": key,
                    "field": "owner",
                    "value": answer,
                    "recorded_at": now,
                    "reason": "review",
                    "source": "hand",
                }
            )
        else:
            decided.append(decision(categorize.payee_key(key) or key.upper(), answer, now))
    return (
        pd.DataFrame(decided, columns=["proposal_key", "kind", "decided_at", "decision", "note"]),
        pd.DataFrame(corrected, columns=["txn_id", "field", "value", "recorded_at", "reason", "source"]),
        pd.DataFrame(left, columns=list(categorize.REVIEW_COLUMNS)),
    )


def may_own(line_items, household):
    """The Line Items a line may be given to: every one but the owned types and the ones no longer used."""
    cfg = settings(household)
    return {str(c).strip() for c in line_items} - cfg["owned"] - cfg["retired"] - {"", "transfer"}


def rules_into_retired(rules, household, today):
    """[(pattern, line_item)] for each payee rule in force that files lines under a Line Item no longer used:
    its lines would be asked about every time until the rule names what they are."""
    retired = settings(household)["retired"]
    if not retired or rules is None or rules.empty:
        return []
    r = rules[rules["effective"].astype(str).str[:10] <= str(today)[:10]]
    r = r.sort_values("effective", kind="stable").drop_duplicates("pattern", keep="last")
    hit = r[r["line_item"].astype(str).str.strip().isin(retired)]
    return sorted(zip(hit["pattern"].astype(str), hit["line_item"].astype(str).str.strip()))


def decision(key, owner, at):
    """The proposal_decisions row for a merchant's standing owner: owner "" takes the answer back."""
    owner = str(owner or "").strip().lower()
    return {
        "proposal_key": f"{OWNER_KIND}:{key}",
        "kind": OWNER_KIND,
        "decided_at": at,
        "decision": "approve" if owner else "reject",
        "note": owner,
    }


def event_totals(rows, events):
    """Each event that stands with what it cost: its lines, their sum (spending positive), and the same by
    type and by the line items that paid, as JSON {name: amount} biggest first. rows are
    categorize.actual_rows' (a split line's parts each on a row, by line item and by type); an event no line
    is tagged with is listed at nothing."""
    out = []
    tagged = rows[rows["event"].astype(str) != ""] if len(rows) and "event" in rows else rows.iloc[0:0]
    spent = -pd.to_numeric(tagged["amount"]) if len(tagged) else pd.Series(dtype=float)
    for e in events_in_force(events).to_dict("records"):
        mine = tagged[tagged["event"] == e["event_id"]]

        def by(column, mine=mine):
            sums = spent.loc[mine.index].groupby(mine[column].astype(str)).sum().round(2)
            sums = sums[sums != 0].sort_values(ascending=False, kind="stable")
            return json.dumps({k: float(v) for k, v in sums.items()})

        out.append(
            {
                **e,
                "lines": int(mine["txn_id"].nunique()),
                "total": round(float(spent.loc[mine.index].sum()), 2),
                "by_type": by("type"),
                "by_line_item": by("line_item"),
            }
        )
    return pd.DataFrame(out, columns=EVENT_COLUMNS + ["lines", "total", "by_type", "by_line_item"])
