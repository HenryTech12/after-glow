"""What a circle comment may say (spec 8.8, 13; D-077). Checked on the server before a comment
is stored. Profanity is matched on a normalised form, so spacing, punctuation, repeated letters
and look-alike digits ("f.u.c.k", "fuuuck", "sh1t") do not get past it. The built-in list is
English and Nigerian Pidgin; operators add words in any language with CIRCLE_BLOCKED_WORDS."""

import hashlib
import re
import unicodedata
from dataclasses import dataclass

# Kept short on purpose: words whose every use in a film chat is abuse. Matched as whole words
# after normalisation, so "class" or "Scunthorpe" are not caught by "ass" or "cunt".
BLOCKED_WORDS = frozenset(
    {
        "fuck",
        "fucker",
        "fucking",
        "motherfucker",
        "shit",
        "bullshit",
        "cunt",
        "bitch",
        "bastard",
        "asshole",
        "dickhead",
        "wanker",
        "slut",
        "whore",
        "retard",
        "faggot",
        "nigger",
        "nigga",
        "ashawo",
        "mumu",
        "olodo",
        "werey",
    }
)
# Phrases refused anywhere in the text.
BLOCKED_PHRASES = ("kill yourself", "kys", "go and die")

LOOKALIKE = str.maketrans({"0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a"})
LINK = re.compile(
    r"(https?://|www\.|\b[a-z0-9-]+\.(com|net|org|io|ng|co|tv|me|ly|gg|xyz|app|link)\b)", re.I
)
REPEATED = re.compile(r"(.)\1{9,}")
MENTIONS = re.compile(r"@\w+")
MAX_MENTIONS = 3


@dataclass(frozen=True)
class Refusal:
    code: str
    message: str


def _strip_accents(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text)
    return "".join(c for c in folded if not unicodedata.combining(c))


def normalise(text: str) -> str:
    """Lower case, accents and look-alike digits folded, runs of a letter collapsed to one,
    everything that is not a letter turned into single spaces."""
    lowered = _strip_accents(text).lower().translate(LOOKALIKE)
    letters = re.sub(r"[^a-z]+", " ", lowered)
    return re.sub(r"([a-z])\1+", r"\1", letters).strip()


def _squeezed_words(text: str) -> set[str]:
    """Each word as written, and every run of single letters joined up ("f u c k")."""
    words = normalise(text).split()
    found = set(words)
    run: list[str] = []
    for w in [*words, ""]:
        if len(w) == 1:
            run.append(w)
            continue
        if len(run) >= 3:
            found.add("".join(run))
        run = []
    return found


MASKED = re.compile(r"[a-z]*[*#$%]+[a-z*#$%]*")


def _masked_hits(text: str, blocked: set[str]) -> bool:
    """Words with letters masked ("f*ck", "sh#t"): each mask stands for one or two letters."""
    lowered = _strip_accents(text).lower().translate(LOOKALIKE)
    for token in MASKED.findall(lowered):
        if not re.search(r"[a-z]", token):
            continue
        squeezed = re.sub(r"([a-z])\1+", r"\1", token)
        pattern = re.compile(
            "".join("[a-z]{1,2}" if c in "*#$%" else re.escape(c) for c in squeezed)
        )
        if any(pattern.fullmatch(word) for word in blocked):
            return True
    return False


def _collapsed(words: frozenset[str] | set[str]) -> set[str]:
    return {re.sub(r"([a-z])\1+", r"\1", w) for w in words}


def fingerprint(text: str) -> str:
    """Identifies the same comment written again, whatever its spacing or case."""
    return hashlib.sha256(normalise(text).encode()).hexdigest()


def check(text: str, extra_words: frozenset[str] = frozenset()) -> Refusal | None:
    """Why a comment is refused, or None when it may be posted."""
    if LINK.search(text):
        return Refusal("COMMENT_FILTERED", "Links are not allowed in circles.")
    if REPEATED.search(text):
        return Refusal("COMMENT_FILTERED", "That looks like spam. Write it as a sentence.")
    if len(MENTIONS.findall(text)) > MAX_MENTIONS:
        return Refusal("COMMENT_FILTERED", "Mention at most three people in one comment.")
    words = _squeezed_words(text)
    blocked = _collapsed(BLOCKED_WORDS | extra_words)
    flat = " ".join(normalise(text).split())
    phrase = any(p in f" {flat} " for p in (f" {x} " for x in BLOCKED_PHRASES))
    if words & blocked or phrase or _masked_hits(text, blocked):
        return Refusal("COMMENT_FILTERED", "That comment breaks the community rules.")
    return None
