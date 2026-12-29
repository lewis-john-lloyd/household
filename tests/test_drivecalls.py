import pandas as pd
import pytest

from household import backup, drivecalls, runner, settings, sheets


class Refusal(Exception):
    """An error as Google's client raises one: the response's status, and what Drive said."""

    def __init__(self, status, reason=""):
        super().__init__(f"HttpError {status}: {reason}")
        self.resp = type("Resp", (), {"status": status})()
        self.content = ('{"error": {"errors": [{"reason": "%s"}]}}' % reason).encode()


def answers(*outcomes):
    """A call that raises or returns each outcome in turn, and the count of times it was made."""
    made = []

    def call():
        made.append(1)
        outcome = outcomes[len(made) - 1]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    return call, made


def test_a_refusal_for_the_rate_limit_is_asked_again_after_a_wait_and_said_in_the_log():
    heard, slept = [], []
    drivecalls.reset(heard.append)
    call, made = answers(Refusal(403, "rateLimitExceeded"), Refusal(429), Refusal(403, "userRateLimitExceeded"), "done")
    assert drivecalls.patiently(call, "finding inbox", sleep=slept.append) == "done"
    assert len(made) == 4
    assert slept == list(drivecalls.RATE_WAITS[:3])
    assert heard == [
        f"drive: Drive refused for its rate limit; asking again in {w}s (finding inbox)"
        for w in drivecalls.RATE_WAITS[:3]
    ]
    spent = drivecalls.tally()
    assert (spent["calls"], spent["refused"], spent["waited"]) == (1, 3, sum(drivecalls.RATE_WAITS[:3]))
    assert drivecalls.said(spent) == "Drive asked 1 times, refused 3 for its rate limit (14s waited)"


def test_a_refusal_that_outlasts_the_waits_is_raised_as_it_came():
    slept = []
    refusals = [Refusal(403, "rateLimitExceeded") for _ in range(len(drivecalls.RATE_WAITS) + 1)]
    call, made = answers(*refusals)
    with pytest.raises(Refusal) as raised:
        drivecalls.patiently(call, sleep=slept.append)
    assert raised.value is refusals[-1]
    assert slept == list(drivecalls.RATE_WAITS)  # about four minutes in all
    assert 200 <= sum(drivecalls.RATE_WAITS) <= 300


def test_an_error_that_passes_is_tried_a_few_times_and_any_other_is_raised_at_once():
    slept = []
    call, made = answers(Refusal(503), TimeoutError("timed out"), ConnectionResetError("reset"), {"id": "f1"})
    assert drivecalls.patiently(call, sleep=slept.append) == {"id": "f1"}
    assert slept == list(drivecalls.BRIEF_WAITS[:3])
    assert drivecalls.tally()["refused"] == 0  # none of them the rate limit
    # not found, not allowed, a mistake in the code: asking again would change nothing
    for error in (Refusal(404, "notFound"), Refusal(403, "insufficientFilePermissions"), ValueError("a bug")):
        call, made = answers(error, "never")
        with pytest.raises(type(error)):
            drivecalls.patiently(call, sleep=slept.append)
        assert len(made) == 1


def test_a_run_looks_a_folder_up_once_and_a_lookup_is_not_kept_past_a_runs_length():
    asked = []

    class Request:
        def __init__(self, result):
            self.result = result

        def execute(self):
            return self.result

    class Files:
        def list(self, q, fields):
            asked.append(q)
            return Request({"files": [{"id": "inbox-id"}]})

    class Drive:
        def files(self):
            return Files()

    assert backup.find_or_create_folder(Drive(), "inbox", "root") == "inbox-id"
    assert backup.find_or_create_folder(Drive(), "inbox", "root") == "inbox-id"  # another service object, same run
    assert len(asked) == 1
    assert backup.find_or_create_folder(Drive(), "record_store", "root") == "inbox-id"
    assert len(asked) == 2
    drivecalls.reset()  # the next run asks again
    backup.find_or_create_folder(Drive(), "inbox", "root")
    assert len(asked) == 3
    # and so does a call long after, with no run begun between
    now = [0.0]
    assert drivecalls.remembered("k", lambda: "first", clock=lambda: now[0]) == "first"
    assert drivecalls.remembered("k", lambda: "second", clock=lambda: now[0]) == "first"
    now[0] = drivecalls.KEPT_SECONDS + 1
    assert drivecalls.remembered("k", lambda: "second", clock=lambda: now[0]) == "second"


def test_a_stage_says_what_it_asked_of_drive_and_the_wait_when_drive_refused():
    assert drivecalls.said({"calls": 0, "seconds": 0, "refused": 0, "waited": 0}) == ""
    assert drivecalls.said({"calls": 9, "seconds": 3.2, "refused": 0, "waited": 0}) == "Drive asked 9 times"
    before = drivecalls.tally()
    call, _ = answers(Refusal(429), "ok")
    drivecalls.patiently(call, sleep=lambda s: None)
    spent = drivecalls.since(before)
    assert runner.brief("prices", {"added": 0, "rounds": 1, "wanted": 0}, spent).endswith(
        "; Drive asked 1 times, refused 1 for its rate limit (2s waited)"
    )
    assert "Drive" not in runner.brief("prices", {"added": 0, "rounds": 1, "wanted": 0})


def test_a_day_typed_into_a_setting_is_read_as_that_day():
    # Sheets keeps a typed date as a count of days; read unformatted it is that number, or formatted, 1/1/2026
    params = pd.DataFrame(
        [
            ["", "household", "owned_from", 46023, "typed"],
            ["", "household", "hsa_established", "7/1/2025", "typed"],
            ["", "household", "property_tax_paid:2026", "2027-01-15", "web"],
            ["", "household", "target_refund", 2000, "web"],  # a number that is a number stays one
            ["2026", "federal", "owned_from", 46023, "not a household setting"],
        ],
        columns=["year", "jurisdiction", "key", "value", "source"],
    )
    read = settings.days_read(params, sheets.iso_date)
    assert list(read["value"]) == ["2026-01-01", "2025-07-01", "2027-01-15", 2000, 46023]
    assert list(params["value"])[0] == 46023  # the frame given is left as it was
    assert not [p for p in settings.check(read) if p[0] in ("owned_from", "hsa_established")]
    assert [p[0] for p in settings.check(params) if p[0] == "owned_from"] == ["owned_from"]  # as it was read before
    assert settings.days_read(params.iloc[0:0], sheets.iso_date).empty


def test_the_ledgers_settings_are_read_with_their_days_whichever_way_the_ledger_is_read(monkeypatch):
    from household import ledgerio

    typed = pd.DataFrame(
        [["", "household", "owned_from", 46023, "typed"]], columns=["year", "jurisdiction", "key", "value", "source"]
    )
    # every other table is empty: the facts kept on records are read with the settings, and here there are none
    monkeypatch.setattr(
        ledgerio.sheets,
        "read_table",
        lambda ledger, t: typed.copy() if t.name == "parameters" else pd.DataFrame(columns=list(t.columns)),
    )
    assert list(ledgerio.read_ledger(None, "parameters")["value"]) == ["2026-01-01"]
    view = ledgerio.LedgerView(None, ledgerio.LedgerReading())
    assert list(ledgerio.read_ledger(view, "parameters")["value"]) == ["2026-01-01"]
