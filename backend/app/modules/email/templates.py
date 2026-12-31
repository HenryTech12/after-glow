"""Email templates: a subject, plain text and simple branded HTML with one action link.

Non-security email also carries, in its footer, a link to the preference centre and a one-click
unsubscribe (context keys `prefs_link` and `unsubscribe_link`, D-143); security email never
does, because it cannot be turned off.
"""

import json
from dataclasses import dataclass
from html import escape

# Account and security email (D-142, D-143): always sent, never held for the cap, never in a
# digest and never with an unsubscribe link.
SECURITY = frozenset(
    {
        "verify_email",
        "password_reset",
        "signup_existing",
        "deletion_scheduled",
        "new_device",
        "payout_account_changed",
        "account_restricted",
        "appeal_outcome",
    }
)
# Records of something the person did or is owed (receipts, payouts): sent at once, never in a
# digest, and without an unsubscribe link, but held for the cap like party email.
ACCOUNT = frozenset(
    {"payment_receipt", "payment_refund", "renewal_failed", "payout_sent", "payout_failed"}
)


@dataclass(frozen=True)
class Rendered:
    subject: str
    text: str
    html: str


def _manage(context: dict[str, str]) -> str:
    prefs, unsub = context.get("prefs_link"), context.get("unsubscribe_link")
    if not prefs or not unsub:
        return ""
    return (
        f'<tr><td style="padding:0 28px 28px;font-size:12px;line-height:1.5;color:#ADA79D">'
        f'<a href="{escape(prefs, quote=True)}" style="color:#E6CFA0">Email settings</a> · '
        f'<a href="{escape(unsub, quote=True)}" style="color:#E6CFA0">Unsubscribe</a></td></tr>'
    )


def _items(context: dict[str, str]) -> str:
    rows = json.loads(context.get("items", "[]"))
    return "".join(
        '<tr><td style="padding:6px 28px;font-size:15px;line-height:1.4">'
        f'<a href="{escape(r["link"], quote=True)}" style="color:#F4F1EB;font-weight:600">'
        f"{escape(r['title'])}</a><br>"
        f'<span style="color:#D1CCC2;font-size:14px">{escape(r["body"])}</span></td></tr>'
        for r in rows
    )


def _html(
    brand: str,
    heading: str,
    body: str,
    action: str,
    link: str,
    footer: str,
    extra: str = "",
    manage: str = "",
) -> str:
    # Inline styles only (email clients); the palette's midnight, cinema red and ivory.
    return f"""<!doctype html>
<html><body style="margin:0;background:#090909;font-family:Inter,Arial,sans-serif;color:#F4F1EB">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" style="max-width:480px;background:#1B1B1B;border-radius:12px" cellpadding="0" cellspacing="0">
<tr><td style="padding:28px 28px 8px;font-size:13px;letter-spacing:.38em;color:#D1CCC2">{escape(brand.upper())}</td></tr>
<tr><td style="padding:8px 28px;font-size:22px;font-weight:700">{escape(heading)}</td></tr>
<tr><td style="padding:8px 28px 20px;font-size:15px;line-height:1.5;color:#D1CCC2">{escape(body)}</td></tr>
{extra}<tr><td style="padding:0 28px 28px"><a href="{escape(link, quote=True)}" style="display:inline-block;background:#B51224;color:#F4F1EB;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:999px">{escape(action)}</a></td></tr>
<tr><td style="padding:0 28px 28px;font-size:12px;line-height:1.5;color:#ADA79D">{escape(footer)}<br>{escape(link)}</td></tr>
{manage}</table></td></tr></table></body></html>"""


def render(template: str, brand: str, context: dict[str, str]) -> Rendered:
    name = context.get("name", "there")
    link = context["link"]
    if template == "verify_email":
        subject = f"Verify your email for {brand}"
        body = f"Hi {name}, confirm this address to finish setting up your account."
        action = "Verify email"
        footer = "The link works for 24 hours. If you didn't sign up, you can ignore this email."
    elif template == "password_reset":
        subject = f"Reset your {brand} password"
        body = (
            "Someone asked to reset your password. If it was you, choose a new one. "
            "If not, ignore this email: your password stays the same."
        )
        action = "Choose a new password"
        footer = "The link works for 1 hour and only once."
    elif template == "signup_existing":
        subject = f"About signing up for {brand}"
        body = (
            f"Hi {name}, someone tried to create a {brand} account with this address, but you "
            "already have one. Sign in, or use “Forgot password” if you need a new password."
        )
        action = "Sign in"
        footer = "If it wasn't you, ignore this email: nothing on your account has changed."
    elif template == "deletion_scheduled":
        subject = f"Your {brand} account will be deleted"
        body = (
            f"Hi {name}, your account and everything in it will be deleted on "
            f"{context['date']}. Changed your mind? Keep your account with the button below."
        )
        action = "Keep my account"
        footer = "The link works until then. After that, the account can't be brought back."
    elif template == "party_invite":
        subject = f"{context['host']} invited you to a watch party"
        body = (
            f"Hi {name}, {context['host']} is hosting a watch party for {context['title']} "
            f"on {brand}, starting {context['when']}. Accept the invite to join them."
        )
        action = "Accept invite"
        footer = (
            "You get party invites because your settings allow them. Change who can invite "
            "you in Settings, Privacy."
        )
    elif template == "party_reminder":
        subject = f"{context['title']} starts in 10 minutes"
        body = f"Hi {name}, the watch party for {context['title']} starts at {context['when']}."
        action = "Open the party"
        footer = "You asked to be reminded about this party. Turn reminders off in Settings."
    elif template == "party_live":
        subject = f"The {context['title']} watch party is live"
        body = f"Hi {name}, {context['host']} has started the party. Join in when you're ready."
        action = "Join the party"
        footer = "Turn party alerts off in Settings, Notifications."
    elif template == "party_cancelled":
        subject = f"{context['host']} cancelled the watch party"
        body = (
            f"Hi {name}, the watch party for {context['title']} on {context['when']} "
            "is cancelled. You can still watch the film any time."
        )
        action = "See the title"
        footer = "Nothing else on your account has changed."
    elif template == "request_arrived":
        subject = f"{context['title']} is on {brand}"
        body = (
            f"Hi {name}, you asked for {context['title']}. It's here now, ready to watch "
            "whenever you are."
        )
        action = "Watch now"
        footer = (
            "You get this because you requested the film. Turn these emails off in Settings, "
            "Notifications."
        )
    elif template == "producer_approved":
        subject = f"Welcome to {brand} Studio"
        body = (
            f"Hi {name}, your application for {context['title']} is approved. You can now add "
            f"your films in the Studio, accept the licence for each one and upload them."
        )
        action = "Open the Studio"
        footer = "You get this because you applied to submit films."
    elif template == "producer_declined":
        subject = f"About your {brand} application"
        body = (
            f"Hi {name}, thank you for applying with {context['title']}. We can't accept it "
            f"for now. The reason: {context['reason']}"
        )
        action = "See your application"
        footer = "You can apply again later with another film or more details."
    elif template == "payment_receipt":
        subject = f"Your {brand} receipt: {context['item']}"
        body = (
            f"Hi {name}, thank you. We received {context['amount']} for {context['item']} on "
            f"{context['date']}, paid by {context['channel']}. That includes VAT of "
            f"{context['vat']} ({context['vat_rate']}). Reference: {context['reference']}."
        )
        action = "See your membership"
        footer = (
            "Keep this email as your receipt. Questions about a payment? Reply with the reference."
        )
    elif template == "payment_refund":
        subject = f"Your {brand} refund of {context['amount']}"
        body = (
            f"Hi {name}, we have refunded {context['amount']} for {context['item']} "
            f"(reference {context['reference']}). Banks usually take a few working days to show it."
        )
        action = "See your membership"
        footer = "Keep this email as a record of the refund."
    elif template == "renewal_failed":
        subject = f"We couldn't renew your {brand} Premium"
        body = (
            f"Hi {name}, your card payment for Premium didn't go through. Premium keeps working "
            f"until {context['grace_until']} while we try again. Check your card, or pay another way."
        )
        action = "Update payment"
        footer = "If you meant to stop Premium, you don't need to do anything."
    elif template == "payout_account_changed":
        subject = f"Your {brand} payout account was changed"
        body = (
            f"Hi {name}, payouts will go to {context['account']} from {context['from']}. "
            "Until then nothing is paid out. If you didn't make this change, cancel it in "
            "Studio straight away and change your password."
        )
        action = "Review payout account"
        footer = "We send this for every change to where your earnings are paid."
    elif template == "payout_sent":
        subject = f"{brand} paid you {context['amount']}"
        body = (
            f"Hi {name}, we have sent {context['amount']} for {context['month']} to "
            f"{context['account']} (reference {context['reference']}). Your statement is in Studio."
        )
        action = "See your statement"
        footer = "Banks usually show a transfer within a few hours."
    elif template == "payout_failed":
        subject = f"We couldn't pay out your {brand} earnings"
        body = (
            f"Hi {name}, the transfer of {context['amount']} for {context['month']} to "
            f"{context['account']} didn't go through. The amount is back in your balance and "
            "goes out with the next run. Check your payout account in Studio."
        )
        action = "Check payout account"
        footer = "Nothing is lost: the balance carries over."
    elif template == "account_restricted":
        subject = f"Changes to your {brand} account"
        body = (
            f"Hi {name}, {context['what']} This follows a review of how the account was used "
            f"against our terms. Our reason: {context['reason']} If you think we got this "
            "wrong, appeal: tell us what happened, and a person will decide and email you."
        )
        action = "Appeal this decision"
        footer = (
            f"The appeal link works once, for {context['days']} days, and only for this "
            "account. We send this whenever we limit an account."
        )
    elif template == "appeal_outcome":
        overturned = context["outcome"] == "overturned"
        subject = (
            f"Your {brand} appeal: restriction lifted"
            if overturned
            else f"Your {brand} appeal: decision upheld"
        )
        body = (
            f"Hi {name}, we have reviewed your appeal and lifted the restriction on your "
            f"account. You can sign in again. Our note: {context['note']}"
            if overturned
            else f"Hi {name}, we have reviewed your appeal and the restriction stays in place. "
            f"Our note: {context['note']}"
        )
        action = f"Go to {brand}"
        footer = "A person reviewed your appeal. We send this once, when it is decided."
    elif template == "new_device":
        subject = f"New sign-in to your {brand} account"
        body = (
            f"Hi {name}, your account was just signed in on {context['device']} at "
            f"{context['when']}. If this was you, there's nothing to do. If it wasn't, sign out "
            "everywhere now: we'll end every session and help you choose a new password."
        )
        action = "This wasn't me"
        footer = (
            "We email you when your account is used on a browser it hasn't been used on "
            "before. The link works for 7 days."
        )
    elif template == "digest":
        count = int(context["count"])
        subject = (
            f"Your {brand} day: {count} update"
            if count == 1
            else f"Your {brand} day: {count} updates"
        )
        body = f"Hi {name}, here's what happened since your last email."
        action = "Open notifications"
        footer = "One email a day at most, with everything that could wait."
    else:
        raise ValueError(f"Unknown email template: {template}")
    lines = ""
    if template == "digest":
        lines = "".join(
            f"- {r['title']}: {r['body']}\n  {r['link']}\n" for r in json.loads(context["items"])
        )
        lines = f"\n{lines}"
    manage_text = ""
    if context.get("prefs_link") and context.get("unsubscribe_link"):
        manage_text = f"\nEmail settings: {context['prefs_link']}\nUnsubscribe: {context['unsubscribe_link']}\n"
    text = f"{body}\n{lines}\n{action}: {link}\n\n{footer}\n{manage_text}"
    extra = _items(context) if template == "digest" else ""
    return Rendered(
        subject,
        text,
        _html(brand, subject, body, action, link, footer, extra=extra, manage=_manage(context)),
    )
