"""`app.cli email-domain-check` (D-142): SPF, DKIM and DMARC for Brevo, in plain language."""

import pytest

from app.modules.email.domain_check import DnsUnavailable, check, report

DOMAIN = "afterglow.film"


class FakeDns:
    def __init__(self, txt: dict[str, list[str]], cname: dict[str, str] | None = None) -> None:
        self._txt = txt
        self._cname = cname or {}

    def txt(self, name: str) -> list[str]:
        return self._txt.get(name, [])

    def cname(self, name: str) -> str | None:
        return self._cname.get(name)


GOOD = FakeDns(
    {
        DOMAIN: ["v=spf1 include:spf.brevo.com ~all", "brevo-code:abc123"],
        f"_dmarc.{DOMAIN}": ["v=DMARC1; p=quarantine; rua=mailto:dmarc@afterglow.film"],
    },
    {
        f"brevo1._domainkey.{DOMAIN}": "b1.afterglow-film.dkim.brevo.com",
        f"brevo2._domainkey.{DOMAIN}": "b2.afterglow-film.dkim.brevo.com",
    },
)


def states(dns: FakeDns) -> dict[str, str]:
    return {f.check: f.state for f in check(DOMAIN, dns)}


def test_a_fully_set_up_domain_passes() -> None:
    findings = check(DOMAIN, GOOD)
    assert {f.state for f in findings} == {"pass"}
    text = report(DOMAIN, findings)
    assert "All set" in text and "[FAIL]" not in text


def test_nothing_set_up_fails_each_check_with_what_to_do() -> None:
    findings = check(DOMAIN, FakeDns({}))
    assert states(FakeDns({})) == {
        "SPF": "fail",
        "DKIM": "fail",
        "DMARC": "fail",
        "Brevo ownership": "warn",
    }
    text = report(DOMAIN, findings)
    assert "v=spf1 include:spf.brevo.com ~all" in text
    assert "_dmarc.afterglow.film" in text
    assert "3 problem(s) to fix" in text


@pytest.mark.parametrize(
    ("records", "state", "words"),
    [
        (["v=spf1 include:_spf.google.com ~all"], "fail", "doesn't include Brevo"),
        (["v=spf1 include:spf.brevo.com ~all", "v=spf1 -all"], "fail", "2 SPF records"),
        (["v=spf1 include:spf.brevo.com +all"], "fail", "+all"),
        (["v=spf1 include:spf.brevo.com"], "warn", "~all or -all"),
        (["v=spf1 include:spf.sendinblue.com -all"], "pass", "Brevo send"),
        (
            [
                "v=spf1 "
                + " ".join(f"include:s{n}.example.com" for n in range(10))
                + " include:spf.brevo.com ~all"
            ],
            "fail",
            "11 DNS lookups",
        ),
    ],
)
def test_spf_rules(records: list[str], state: str, words: str) -> None:
    dns = FakeDns({DOMAIN: records})
    spf = next(f for f in check(DOMAIN, dns) if f.check == "SPF")
    assert spf.state == state and words in spf.message


def test_dkim_one_of_two_records_or_the_legacy_one() -> None:
    one = FakeDns({}, {f"brevo1._domainkey.{DOMAIN}": "b1.x.dkim.brevo.com"})
    assert states(one)["DKIM"] == "warn"
    legacy = FakeDns({f"mail._domainkey.{DOMAIN}": ["k=rsa;p=MIGfMA0GCSqGSIb3DQEB"]})
    assert states(legacy)["DKIM"] == "pass"
    elsewhere = FakeDns({}, {f"brevo1._domainkey.{DOMAIN}": "x.example.net"})
    assert states(elsewhere)["DKIM"] == "fail"


@pytest.mark.parametrize(
    ("record", "state"),
    [
        ("v=DMARC1; p=none; rua=mailto:d@afterglow.film", "warn"),
        ("v=DMARC1; p=reject", "warn"),
        ("v=DMARC1; rua=mailto:d@afterglow.film", "fail"),
        ("v=DMARC1; p=reject; rua=mailto:d@afterglow.film", "pass"),
    ],
)
def test_dmarc_rules(record: str, state: str) -> None:
    assert states(FakeDns({f"_dmarc.{DOMAIN}": [record]}))["DMARC"] == state


def test_a_dns_failure_is_reported_not_raised() -> None:
    class Down(FakeDns):
        def txt(self, name: str) -> list[str]:
            raise DnsUnavailable("Timeout")

    findings = check(DOMAIN, Down({}))
    assert all(f.state == "fail" for f in findings if f.check != "DKIM")
    assert "Couldn't look this up" in report(DOMAIN, findings)
