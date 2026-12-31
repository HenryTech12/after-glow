# Privacy-policy notes for counsel

What Afterglow records, why, for how long, and who can see it, written so the privacy policy can be
drafted from it. This is an engineering description of the code as built, not legal text, and
not the policy itself. Decision numbers (D-…) are in [DECISIONS.md](DECISIONS.md).

Last updated: 2026-12-31 (P4 producer trust and its appeal path; P5 food ordering; full data export).

## Session watermark records (D-122)

**What happens.** During a live premiere, and on any title whose producer turns on "watermark every
viewing", the player draws a faint code (8 letters and numbers, like `QX7M-RK42`) over the film. The
code is random and contains no personal data. If a recording of the film is shared online, the code
seen in the copy lets us find which playback session it came from.

**What is stored with each code** (table `watermark_codes`, one row per marked playback session):

| Field | What it is |
| --- | --- |
| Code | The random code drawn on screen |
| Session id | The playback session it was drawn over |
| Account and profile | Who was signed in (none for a guest) |
| Title and episode | What was being watched |
| Why it was marked | Premiere, or the producer's choice |
| Device | A short device label from the browser (for example "Chrome on Android") |
| Country | The two-letter country the request came from |
| Network | A keyed hash of the network address: it can match other sessions from the same network but is not the IP address and can't be turned back into it |
| Watch party | The party id, if the film was watched in one |
| Issued at | When the code was issued |

When a code is traced, the playback session's own record is also shown if it still exists (start,
last seen and end times, and seconds played).

**Retention: 730 days.** A daily task deletes codes older than `WATERMARK_RETENTION_DAYS` (730 by
default; set in the deployment). Two years was chosen because leaked copies often surface months
after a release. Counsel may want a shorter or longer period.

**If the account is deleted,** the code stays until its retention period ends, but its link to the
account is removed, so it no longer traces to a person.

**Who can see it.** Only Studio admins, through the leak-trace tool. Every look-up is written to the
audit log (who looked up which code, and when). Viewers never see anyone else's code.

**What it is used for.** Tracing a leaked recording. An admin may then bar the account from
premieres and/or suspend it.

## Restrictions and appeals (D-123, D-128)

- **Restriction:** when an admin restricts an account, we store the reason they wrote, who did it and
  when (`premiere_blocks`, `users.suspended_reason`, audit log). The holder is emailed the reason
  and a link to appeal.
- **Appeal link:** single-use and valid for 60 days. Only a hash of it is stored.
- **Appeal:** what the holder writes, when they sent it, the admin's decision and note, and who
  decided and when (`restriction_appeals`, audit log). The decision is emailed to the holder.
- **Retention:** appeals are kept until the account is deleted (they are deleted with it). There is
  no separate period yet; counsel may want one.

## Piracy reports and takedown cases (D-124, D-125)

- **Viewer report:** the link to the copy, the platform, an optional note, the reporting account
  and the time (`piracy_reports`). Reporters are never named to staff or producers. Staff see a count
  of reports.
- **Takedown cases:** the copy's link, the title, the platform, the status, dates and staff notes
  (`takedown_cases`, `takedown_events`).
- **Retention:** kept with no end date.

## YouTube search (D-126)

The daily search stores public information about suspected copies: video id, title, channel name,
publish date and length (`monitor_hits`). It stores no information about our own viewers.

## Food ordering with Chowdeck (D-129 to D-133)

Only for accounts that link Chowdeck themselves (Settings → Connected apps); never kids profiles.

- **Chowdeck link** (`food_links`): Chowdeck's access and refresh tokens, encrypted, with the
  permissions granted and the link and refresh dates. We never see the Chowdeck password. Kept until
  the person unlinks (both tokens deleted at once) or deletes their account. Linking and unlinking
  are in the audit log.
- **Orders** (`food_orders`): Chowdeck's references for the checkout and order, the total and
  currency, payment state, delivery status, the title (and party) it was ordered from, the profile
  name, and timestamps. **Not stored by us:** the address, the dishes, or any payment details: those
  stay with Chowdeck, and are only passed through to show the person their own order.
- **Sharing:** with Chowdeck, as the person's own app acting for them, and only what each step needs.
  In a watch party, only if the person ticks "Tell the party": the other members see "{name} ordered
  food 🍔", nothing more.
- **Not yet set:** a retention period for food orders (currently kept until the account is
  deleted). See the open questions.

## Community (D-135 to D-140)

Accounts with a profile only; never kids profiles (they may only give star ratings).

- **Groups** (`community_groups`, `group_members`): name, description, visibility, the invite
  link's keyed hash and a sealed copy, and each member's role and the profile name and avatar they
  joined as. A private group can't be seen by non-members at all.
- **Posts and replies** (`group_posts`, `group_debate_replies`, votes): text, the title shared,
  poll and debate choices, and the author's profile name at the time. Members of the group see
  them; people the reader blocked are left out. Removed posts keep a removed date and who removed
  them (staff and group admins appear only as "removed", never by name to members).
- **Follows, blocks and mutes** (`follows`, `user_blocks`, `user_mutes`): who, and when. Who you
  follow is visible to you; that someone follows you is visible to you in People. Blocks and mutes
  are never shown to the other person.
- **Ratings and reviews** (`title_ratings`, `title_reviews`): per profile. Reviews are public on
  the title page under the profile name; ratings are only counted into the title's average.
- **Reports** (`community_reports`): reporter, target, reason, optional note, an excerpt of what
  was reported, and the moderator's decision. Moderators never see who reported.
- **Export and deletion:** all of the above is in "Export my data" (D-134's coverage test covers
  every new column); where another person is named (who you follow, who decided a report) only
  their role is kept, not their identity. Deleting the account deletes the person's groups' memberships,
  posts, replies, votes, follows, mutes, ratings and reviews. Groups the person owns pass to the
  next admin, or are deleted with them if there is none.
- **Not yet set:** a retention period for group posts (kept until removed, the group is deleted
  or the author deletes their account).

## Email, devices and push (D-142 to D-146)

- **Suppression list** (`email_suppressions`): a keyed hash of an address that bounced, complained or was blocked, the reason and when. Never the address itself, so the list can't be read back into a mailing list. Kept while the address is suppressed and after the account is deleted (so a bounced address isn't mailed again if someone re-registers with it). Lifted when the person resumes (complaints, blocks, soft bounces).
- **Email log** (`email_events`): template, queue, status (sent, held, suppressed, bounced) and Brevo's message id. Already in the export.
- **Digest items** (`email_digest_items`): the notices waiting for tomorrow's digest (category, title, a link). Deleted when the digest goes, or with the account.
- **Known devices** (`known_devices`): a keyed hash of the `ag_device` cookie, a short label ("Chrome on Android"), first and last seen. Used only to notice a sign-in from a new browser. In the export; "This wasn't me" and account deletion delete them.
- **Push subscriptions** (`push_subscriptions`): the browser's push endpoint and keys, a label, whether push is allowed under Data Saver, last sent and failures. The endpoint is a URL at the browser vendor (Google, Mozilla, Apple or Microsoft); pushes go through that vendor, encrypted end to end, so it sees only that a push arrived, not what it says. Deleted on "Turn off push", when the vendor says the subscription is gone, with "This wasn't me", or with the account. In the export (the endpoint and keys are left out, only label and dates).
- **Unsubscribe links** name the account and a category, signed; they carry no address and can only change email settings.
- **Brevo** (processor) receives the address, the subject and the body of each email it sends, and reports bounces and complaints back. A data processing agreement with Brevo is needed before launch (check what Brevo offers and have counsel review it).

## Open questions for counsel

1. **Data export (owner decision, D-134).** "Export my data" now returns every table that holds
   data about the person, including playback sessions, watermark code records, piracy reports,
   appeals, food links and orders, payments and subscriptions, and a producer's payout accounts
   (last 4 digits), lines, transfers and ledger. Left out: credentials (password hash, sign-in and
   link tokens, two-step secrets, Chowdeck tokens, the full bank account number) and private
   storage keys, each named in the export; and, in rows about other people, who they are (staff
   who acted, people who blocked the person). Counsel to confirm that giving watermark records is
   acceptable, since a holder learns which sessions were marked; the owner chose to include them.
2. **Retention periods:** confirm 730 days for watermark records. Set periods for appeals, piracy
   reports and takedown cases, which currently have none.
3. **Policy wording:** the policy should say that premieres (and titles a producer chooses) carry a
   per-session mark that can identify the account, and that accounts which leak them may be
   restricted, with a right to appeal.
4. **Food orders.** Set a retention period for `food_orders` (they hold no address or dishes). The
   policy should name Chowdeck as the delivery partner a person chooses to link, and say that
   Chowdeck's own terms and privacy policy govern the order itself.
