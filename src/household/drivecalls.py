"""Requests to Drive: counted, timed, and patient when Drive says to slow down.

Drive refuses a request now and then for its rate limit (403 rateLimitExceeded, or 429). The limit is counted
against the Google project a sign-in belongs to, and a notebook's sign-in is shared with everyone else's
notebooks, so a run that asks Drive a dozen things can still be refused in a busy minute. A refusal says
nothing is wrong with the request: it is asked again after a wait, for about four minutes in all, and each wait
is said in the run's own log. A server error or a dropped connection is tried again a few times as well.

A run also keeps what it has looked up (a folder found by its name), so the same search is not asked twice, and
counts what it asked and how long Drive took, for the stage's last line.
"""

import time

RATE_WAITS = (2, 4, 8, 16, 32, 60, 60, 60)  # seconds; a refusal for the rate limit is asked again after each
BRIEF_WAITS = (1, 2, 4, 8, 16)  # a server error, a timeout or a dropped connection

_tally = {"calls": 0, "seconds": 0.0, "refused": 0, "waited": 0.0}
_found: dict = {}  # what this run has looked up, by what was asked: (the answer, when)
KEPT_SECONDS = 600  # a lookup is trusted for a run's length, no longer: a folder can be moved between runs
_listener = None  # where a wait is said: the run's log


def reset(listener=None):
    """A new run: nothing asked, nothing looked up, and where its waits are said."""
    global _listener
    _tally.update(calls=0, seconds=0.0, refused=0, waited=0.0)
    _found.clear()
    _listener = listener


def tally():
    """{calls, seconds, refused, waited} so far this run: requests made, the time they took in all, how many
    times Drive refused for its rate limit, and the seconds waited before asking again."""
    return dict(_tally)


def since(before):
    """The tally since an earlier one."""
    now = tally()
    return {k: now[k] - before[k] for k in now}


def said(spent):
    """A stage's words for what it asked of Drive ("" when nothing): the requests, and the wait when Drive
    refused any."""
    if not spent or not spent.get("calls"):
        return ""
    out = f"Drive asked {spent['calls']} times"
    if spent.get("refused"):
        out += f", refused {spent['refused']} for its rate limit ({round(spent['waited'])}s waited)"
    return out


def remembered(key, find, clock=time.monotonic):
    """What find() gives, asked once a run: a folder's id by its name and parent, say."""
    held = _found.get(key)
    if held is None or clock() - held[1] > KEPT_SECONDS:
        held = _found[key] = (find(), clock())
    return held[0]


def rate_limited(error):
    """Whether Drive refused for its rate limit: slow down and ask again."""
    status = getattr(getattr(error, "resp", None), "status", None)
    if str(status) == "429":
        return True
    content = getattr(error, "content", b"")
    text = (
        str(error) + " " + (content.decode("utf-8", "replace") if isinstance(content, bytes) else str(content))
    ).lower()
    return str(status) == "403" and ("ratelimitexceeded" in text or "rate limit exceeded" in text)


def passing(error):
    """Whether an error is the kind that passes: a server error, a timeout or a dropped connection."""
    status = getattr(getattr(error, "resp", None), "status", None)
    if status is not None:
        return str(status)[:1] == "5"
    return isinstance(error, OSError) or type(error).__module__.split(".")[0] == "httplib2"


def patiently(call, what="a request", sleep=time.sleep, clock=time.monotonic):
    """call(), asked again after a wait when Drive refuses for its rate limit or the error is one that passes;
    any other error, and one that outlasts the waits, is raised as it came."""
    began = clock()
    _tally["calls"] += 1
    limited = brief = 0
    try:
        while True:
            try:
                return call()
            except Exception as e:
                if rate_limited(e) and limited < len(RATE_WAITS):
                    wait, why = RATE_WAITS[limited], "Drive refused for its rate limit"
                    limited += 1
                    _tally["refused"] += 1
                elif passing(e) and brief < len(BRIEF_WAITS):
                    wait, why = BRIEF_WAITS[brief], f"Drive did not answer ({type(e).__name__})"
                    brief += 1
                else:
                    raise
                _tally["waited"] += wait
                if _listener:
                    _listener(f"drive: {why}; asking again in {wait}s ({what})")
                sleep(wait)
    finally:
        _tally["seconds"] += clock() - began


def run(request, what="a request"):
    """A Drive request's answer, patiently."""
    return patiently(request.execute, what)
