"""Checks the sending domain's SPF, DKIM and DMARC records for Brevo (D-142) and explains each
result in plain language: `python -m app.cli email-domain-check [domain]`.

Brevo's records, as its domain authentication page shows them:
- SPF: one TXT record at the domain, `v=spf1 include:spf.brevo.com ~all` (older accounts:
  spf.sendinblue.com), merged into any SPF record already there.
- DKIM: two CNAME records, brevo1._domainkey and brevo2._domainkey, pointing at Brevo; older
  accounts have one TXT record at mail._domainkey.
- DMARC: one TXT record at _dmarc, `v=DMARC1; p=none; rua=mailto:...` at first.
- Ownership: a TXT record `brevo-code:...` at the domain.

The DNS lookups go through a small resolver interface, so the rules are tested without DNS.
"""

import re
from dataclasses import dataclass
from typing import Literal, Protocol

State = Literal["pass", "warn", "fail"]
BREVO_SPF = ("spf.brevo.com", "spf.sendinblue.com")
# SPF terms that cost a DNS lookup; receivers give up after 10 (RFC 7208, 4.6.4).
LOOKUP_TERMS = re.compile(r"^(?:[+~?-])?(include:|a\b|a:|mx\b|mx:|ptr|exists:|redirect=)", re.I)


class DnsUnavailable(Exception):
    """The lookup itself failed (timeout, no resolver): not the same as a missing record."""


class Resolver(Protocol):
    def txt(self, name: str) -> list[str]:
        """The TXT strings at `name` (each record's parts joined); [] when there are none."""
        ...

    def cname(self, name: str) -> str | None:
        """The CNAME target at `name`, or None."""
        ...


@dataclass(frozen=True)
class Finding:
    check: str
    state: State
    message: str
    fix: str = ""


def _spf(domain: str, dns: Resolver) -> Finding:
    records = [r for r in dns.txt(domain) if r.lower().startswith("v=spf1")]
    add = f'Add a TXT record at {domain}: "v=spf1 include:spf.brevo.com ~all".'
    if not records:
        return Finding(
            "SPF",
            "fail",
            "There is no SPF record, so receivers can't tell that "
            "Brevo may send for this domain. Mail is likely to land in spam.",
            add,
        )
    if len(records) > 1:
        return Finding(
            "SPF",
            "fail",
            f"There are {len(records)} SPF records. Receivers treat "
            "more than one as an error and ignore all of them.",
            "Merge them into one TXT record with every include in it.",
        )
    record = records[0]
    terms = record.split()[1:]
    if not any(f"include:{host}" in record.lower() for host in BREVO_SPF):
        return Finding(
            "SPF",
            "fail",
            "The SPF record doesn't include Brevo, so mail Brevo sends for you fails SPF.",
            'Add "include:spf.brevo.com" to it, before the "all" at the end.',
        )
    if any(t.lower() == "+all" for t in terms):
        return Finding(
            "SPF",
            "fail",
            'The SPF record ends in "+all": it lets anyone on the internet send as this domain.',
            'Change "+all" to "~all".',
        )
    lookups = sum(1 for t in terms if LOOKUP_TERMS.match(t))
    if lookups > 10:
        return Finding(
            "SPF",
            "fail",
            f"The SPF record needs {lookups} DNS lookups; receivers stop at 10 and then fail it.",
            "Remove includes you no longer use, or flatten some into ip4: entries.",
        )
    if not any(t.lower() in ("~all", "-all") for t in terms):
        return Finding(
            "SPF",
            "warn",
            "SPF includes Brevo but doesn't end with ~all or -all, so "
            "it doesn't say what to do with other senders.",
            'End the record with "~all".',
        )
    return Finding("SPF", "pass", "SPF lets Brevo send for this domain.")


def _dkim(domain: str, dns: Resolver) -> Finding:
    targets = {s: dns.cname(f"{s}._domainkey.{domain}") for s in ("brevo1", "brevo2")}
    found = [s for s, t in targets.items() if t and "brevo" in t.lower()]
    fix = (
        "In Brevo, open Senders, Domains & Dedicated IPs, then Domains, choose this domain "
        "and add the DKIM records it shows."
    )
    if len(found) == 2:
        return Finding(
            "DKIM",
            "pass",
            "DKIM is set up: Brevo signs your mail, so receivers can "
            "check it wasn't changed and really came from you.",
        )
    if found:
        missing = next(s for s in targets if s not in found)
        return Finding(
            "DKIM",
            "warn",
            f"Only one of Brevo's two DKIM records is there "
            f"({missing}._domainkey is missing). Brevo switches between them when it "
            "rotates keys.",
            fix,
        )
    legacy = [r for r in dns.txt(f"mail._domainkey.{domain}") if "p=" in r]
    if legacy:
        return Finding(
            "DKIM",
            "pass",
            "DKIM is set up with Brevo's older single record (mail._domainkey). That still works.",
        )
    return Finding(
        "DKIM",
        "fail",
        "There is no DKIM record for Brevo, so mail isn't signed. "
        "Gmail and Yahoo may reject it or send it to spam.",
        fix,
    )


def _tag(record: str, name: str) -> str | None:
    for part in record.split(";"):
        key, _, value = part.strip().partition("=")
        if key.strip().lower() == name:
            return value.strip()
    return None


def _dmarc(domain: str, dns: Resolver) -> Finding:
    records = [r for r in dns.txt(f"_dmarc.{domain}") if r.lower().startswith("v=dmarc1")]
    if not records:
        return Finding(
            "DMARC",
            "fail",
            "There is no DMARC record. Gmail and Yahoo require one "
            "from senders, and without it anyone can pretend to be you.",
            f'Add a TXT record at _dmarc.{domain}: "v=DMARC1; p=none; rua=mailto:dmarc@{domain}".',
        )
    if len(records) > 1:
        return Finding(
            "DMARC",
            "fail",
            "There is more than one DMARC record; receivers ignore them all.",
            "Keep one TXT record at _dmarc.",
        )
    record = records[0]
    policy = (_tag(record, "p") or "").lower()
    if policy not in ("none", "quarantine", "reject"):
        return Finding(
            "DMARC",
            "fail",
            "The DMARC record has no valid policy (p=).",
            'Add "p=none" to start with.',
        )
    if not _tag(record, "rua"):
        return Finding(
            "DMARC",
            "warn",
            f"DMARC is on (p={policy}) but asks for no reports, so "
            "you won't see who sends as your domain.",
            f'Add "rua=mailto:dmarc@{domain}" (any inbox you read).',
        )
    if policy == "none":
        return Finding(
            "DMARC",
            "warn",
            "DMARC is on in watch-only mode (p=none): receivers "
            "report but don't act on mail that fails. That's the right start.",
            "After a few weeks of clean reports, change it to p=quarantine.",
        )
    return Finding(
        "DMARC",
        "pass",
        f"DMARC is on (p={policy}): receivers act on mail that "
        "fails SPF and DKIM, and send you reports.",
    )


def _ownership(domain: str, dns: Resolver) -> Finding:
    if any(r.lower().startswith("brevo-code:") for r in dns.txt(domain)):
        return Finding("Brevo ownership", "pass", "Brevo's ownership code is in place.")
    return Finding(
        "Brevo ownership",
        "warn",
        "Brevo's ownership code (a TXT record starting "
        '"brevo-code:") isn\'t there. Brevo needs it once to verify the domain.',
        "Add the brevo-code record from Brevo's domain page. If Brevo already shows "
        "the domain as verified, you can ignore this.",
    )


def check(domain: str, dns: Resolver) -> list[Finding]:
    domain = domain.strip().lower().rstrip(".")
    findings = []
    for rule in (_spf, _dkim, _dmarc, _ownership):
        try:
            findings.append(rule(domain, dns))
        except DnsUnavailable as exc:
            name = rule.__name__.strip("_").upper()
            findings.append(
                Finding(
                    name,
                    "fail",
                    f"Couldn't look this up: {exc}.",
                    "Check your internet connection and try again.",
                )
            )
    return findings


MARK = {"pass": "OK  ", "warn": "WARN", "fail": "FAIL"}


def report(domain: str, findings: list[Finding]) -> str:
    lines = [f"Email authentication for {domain}", ""]
    for f in findings:
        lines.append(f"[{MARK[f.state]}] {f.check}: {f.message}")
        if f.fix:
            lines.append(f"       What to do: {f.fix}")
    fails = sum(f.state == "fail" for f in findings)
    warns = sum(f.state == "warn" for f in findings)
    lines.append("")
    if fails:
        lines.append(f"{fails} problem(s) to fix before sending from this domain.")
    elif warns:
        lines.append(f"Ready to send. {warns} thing(s) worth improving.")
    else:
        lines.append("All set: this domain is ready to send through Brevo.")
    lines.append("DNS changes can take up to a few hours to show; run this again after a change.")
    return "\n".join(lines)


class DnsPythonResolver:
    """The real resolver (dnspython), with a short timeout."""

    def __init__(self, lifetime: float = 5.0) -> None:
        import dns.resolver

        self._resolver = dns.resolver.Resolver()
        self._resolver.lifetime = lifetime

    def _query(self, name: str, kind: str) -> list[object]:
        import dns.exception
        import dns.resolver

        try:
            return list(self._resolver.resolve(name, kind))
        except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer):
            return []
        except (dns.exception.Timeout, dns.resolver.NoNameservers) as exc:
            raise DnsUnavailable(type(exc).__name__) from exc

    def txt(self, name: str) -> list[str]:
        return [
            b"".join(r.strings).decode(errors="replace")  # type: ignore[attr-defined]
            for r in self._query(name, "TXT")
        ]

    def cname(self, name: str) -> str | None:
        found = self._query(name, "CNAME")
        return str(found[0].target).rstrip(".") if found else None  # type: ignore[attr-defined]
