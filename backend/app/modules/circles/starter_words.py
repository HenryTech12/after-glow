"""The starter blocked-word list seeded into circle_blocked_words (migration 0010, D-077):
common insults in Nigerian Pidgin and Yorùbá, written without tone marks (comments are matched
after accents are folded). Moderators remove or add words in Studio. Kept out of the public
docs on purpose: listing them there would only teach the spellings that get past them.

Chosen to be unambiguous as whole words, so ordinary English is never caught ("were", "ode"
and "ole" are left out for that reason)."""

STARTER_WORDS: tuple[tuple[str, str], ...] = (
    # Nigerian Pidgin
    ("ashawo", "pcm"),
    ("ashewo", "pcm"),
    ("mumu", "pcm"),
    ("mugu", "pcm"),
    ("olodo", "pcm"),
    ("werey", "pcm"),
    ("ode buruku", "pcm"),
    # Yorùbá
    ("oloshi", "yo"),
    ("olosi", "yo"),
    ("oloriburuku", "yo"),
    ("olori buruku", "yo"),
    ("omo ale", "yo"),
    ("oponu", "yo"),
    ("agbaya", "yo"),
    ("eranko", "yo"),
    ("didirin", "yo"),
    ("arindin", "yo"),
    ("akisa", "yo"),
    ("alakori", "yo"),
)
