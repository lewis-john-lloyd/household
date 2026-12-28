import pytest

from household import drivecalls


@pytest.fixture(autouse=True)
def _a_run_of_its_own():
    """Each test is a run of its own: nothing asked of Drive yet, and nothing looked up."""
    drivecalls.reset()
    yield
    drivecalls.reset()
