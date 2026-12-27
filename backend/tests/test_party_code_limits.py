"""Party code limits (D-080 item 2, D-083): the per-account lockout stops guessing; the per-IP
cap is high, so many people on one Wi-Fi (a hostel, a campus) can still join."""

import pytest

from app.core.config import Settings
from tests.conftest import Browser, Stack, make_settings
from tests.test_catalogue_api import seed
from tests.test_parties_api import join, person, start
from tests.test_parties_api import sfu as sfu


@pytest.fixture
def settings() -> Settings:
    # Small numbers so the test is quick; production defaults are checked below.
    return make_settings(party_code_failures=3, party_code_ip_attempts=10)


def test_defaults_keep_five_wrong_codes_and_allow_two_hundred_tries_per_address() -> None:
    s = make_settings()
    assert (s.party_code_failures, s.party_code_lock_minutes, s.party_code_ip_attempts) == (
        5,
        10,
        200,
    )


@pytest.mark.parametrize("value", [9, 10_001])
def test_out_of_range_ip_caps_are_refused(value: int) -> None:
    with pytest.raises(ValueError, match="PARTY_CODE_IP_ATTEMPTS"):
        make_settings(party_code_ip_attempts=value)


async def test_one_address_is_capped_across_accounts_but_each_account_locks_first(
    stack: Stack, sfu: object
) -> None:
    await seed()
    host = await person(stack, "host@example.com", "Host")
    party = await start(host)
    # Every browser here comes from the same test address.
    guessers: list[Browser] = [
        await person(stack, f"guess{n}@example.com", f"Guess {n}") for n in range(4)
    ]
    for g in guessers[:3]:
        for _ in range(3):
            r = await join(g, "GLOW-AAAA-AAAA")
            assert r.json()["error"]["code"] == "PARTY_CODE_INVALID"
        # The account is locked after its third wrong code, whatever the address allows
        # (a locked account is refused before the address is counted).
        locked = await join(g, party["code"])
        assert locked.status_code == 429 and locked.json()["error"]["code"] == "PARTY_CODE_LOCKED"
    # 9 tries from this address so far; a fresh account behind it gets the 10th...
    last = guessers[3]
    assert (await join(last, "GLOW-AAAA-AAAA")).json()["error"]["code"] == "PARTY_CODE_INVALID"
    # ...and past the cap even the right code waits.
    r = await join(last, party["code"])
    assert r.status_code == 429 and r.json()["error"]["code"] == "PARTY_CODE_LOCKED"
    assert "retry_after_sec" in r.json()["error"]["details"]
