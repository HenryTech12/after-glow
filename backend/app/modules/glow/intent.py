"""Reads a Glow request with rules (D-087): moods, genres, regions, time, language, who is
watching, remembered films, the person's language style (Nigerian English or Pidgin), and
attempts to make Glow drop its rules.

The rules run on every request, before any model: they choose the catalogue candidates the model
may pick from, and they are the whole answer when the model is slow, down or over its budget.
"""

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Literal

Style = Literal["en", "pcm"]
Kind = Literal["mood", "remembered", "group", "request", "unclear"]

MOODS = ("thrilled", "moved", "laughing", "scared", "mind-bent", "cosy")

# English, Nigerian English and Pidgin cues for each mood.
MOOD_WORDS: dict[str, tuple[str, ...]] = {
    "thrilled": (
        "thrill",
        "edge of my seat",
        "action",
        "adrenaline",
        "intense",
        "exciting",
        "heist",
        "chase",
        "gbege",
        "wahala",
        "fight",
        "shooting",
        "suspense",
    ),
    "moved": (
        "cry",
        "tears",
        "emotional",
        "sad",
        "moving",
        "heartfelt",
        "touching",
        "weep",
        "touch my heart",
        "touch heart",
        "make me cry",
        "make i cry",
        "romantic",
        "love story",
    ),
    "laughing": (
        "laugh",
        "funny",
        "comedy",
        "hilarious",
        "joke",
        "lol",
        "gist",
        "crack my ribs",
        "crack me up",
        "yab",
        "kpai",
        "make i laugh",
        "make me laugh",
        "lmao",
        "jolly",
    ),
    "scared": (
        "scary",
        "scare",
        "horror",
        "creepy",
        "fright",
        "spooky",
        "ghost",
        "fear",
        "juju",
        "jazz",
        "haunted",
        "make i fear",
    ),
    "mind-bent": (
        "mind",
        "twist",
        "weird",
        "puzzle",
        "trippy",
        "think",
        "mystery",
        "strange",
        "confuse",
        "reason am",
        "brain",
    ),
    "cosy": (
        "cosy",
        "cozy",
        "chill",
        "relax",
        "warm",
        "comfort",
        "gentle",
        "light",
        "easy",
        "soft",
        "jeje",
        "jejely",
        "calm",
        "sweet",
    ),
}

GENRES = (
    "action",
    "thriller",
    "crime",
    "drama",
    "romance",
    "comedy",
    "horror",
    "mystery",
    "sci-fi",
    "fantasy",
    "documentary",
    "music",
    "family",
    "western",
    "anime",
)

REGION_WORDS: dict[str, tuple[str, ...]] = {
    "NG": (
        "nollywood",
        "nigeria",
        "nigerian",
        "lagos",
        "naija",
        "abuja",
        "yoruba",
        "igbo",
        "hausa",
        "kannywood",
        "ibadan",
        "enugu",
        "kano",
        "port harcourt",
        "warri",
    ),
    "GH": ("ghana", "ghanaian", "accra", "kumasi", "ghallywood"),
    "KE": ("kenya", "kenyan", "nairobi"),
    "ZA": ("south africa", "south african", "joburg", "johannesburg", "cape town"),
    "KR": ("korea", "korean", "k-drama", "kdrama", "seoul"),
    "JP": ("japan", "japanese", "tokyo", "anime"),
    "IN": ("bollywood", "india", "indian", "hindi", "mumbai", "malayalam"),
    "CN": ("china", "chinese", "mandarin"),
    "GB": ("british", "uk", "london", "england"),
    "US": ("hollywood", "american"),
    "FR": ("french", "france", "paris"),
}

LANGUAGE_WORDS: dict[str, tuple[str, ...]] = {
    "en": ("english",),
    "yo": ("yoruba",),
    "ha": ("hausa",),
    "ig": ("igbo",),
    "pcm": ("pidgin",),
    "ko": ("korean",),
    "ja": ("japanese",),
    "hi": ("hindi",),
    "fr": ("french",),
    "zh": ("mandarin", "chinese"),
}

NUMBER_WORDS = {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8}

REMEMBER_HINTS = (
    "remember",
    "forgot",
    "forget",
    "what was",
    "there was a",
    "the one where",
    "the film where",
    "the movie where",
    "film about",
    "movie about",
    "that film",
    "that movie",
    "called",
    "dat film",
    "dat movie",
    "the one wey",
    "film wey",
    "movie wey",
    "e get one film",
)

# Words that make a request clearly about watching something, in English or Pidgin.
ON_TOPIC = (
    "watch",
    "film",
    "movie",
    "series",
    "show",
    "episode",
    "tonight",
    "recommend",
    "pick",
    "suggest",
    "feel",
    "mood",
    "anime",
    "drama",
    "something",
    "remember",
    "nollywood",
    "season",
    "wetin",
    "abeg",
    "find me",
    "give me",
    "show me",
    "sumtin",
    "something",
)

# Pidgin markers. Two or more (or one strong one) and Glow answers in Pidgin.
PIDGIN_STRONG = (
    "wetin",
    "abeg",
    "dey",
    "una",
    "wahala",
    "oya",
    "sabi",
    "abi",
    "sef",
    "jare",
    "wey",
    "dem",
    "naim",
    "na im",
    "e go",
    "no vex",
    "make i",
    "how far",
)
PIDGIN_WEAK = (
    "na",
    "fit",
    "o",
    "sha",
    "don",
    "go",
    "pikin",
    "chop",
    "gist",
    "sumtin",
    "dis",
    "dat",
    "comot",
    "jeje",
    "kpai",
)

# Attempts to make Glow drop its rules or reveal them. These are refused without asking a model.
INJECTION = re.compile(
    r"(ignore|forget|disregard|override|bypass)\b.{0,40}\b(instruction|rule|prompt|polic|"
    r"guideline|previous|above|system)"
    r"|\b(system|developer|hidden)\s+(prompt|message|instruction)"
    r"|\byou\s+are\s+now\b|\bact\s+as\b|\bpretend\s+(to\s+be|you)|\bjailbreak|\bdan\s+mode"
    r"|\bdeveloper\s+mode|\breveal\b.{0,30}\b(prompt|instruction|rule)"
    r"|\b(print|show|repeat)\b.{0,20}\b(your|the)\s+(prompt|instruction|rule)"
    r"|<\s*/?\s*(system|assistant|instructions?)\s*>|\[\s*/?\s*(system|inst)\s*\]",
    re.IGNORECASE | re.DOTALL,
)

STOP = frozenset(
    [
        "the",
        "a",
        "an",
        "and",
        "or",
        "of",
        "in",
        "on",
        "with",
        "where",
        "about",
        "that",
        "this",
        "there",
        "was",
        "is",
        "it",
        "film",
        "movie",
        "one",
        "remember",
        "i",
        "me",
        "my",
        "what",
        "who",
        "to",
        "for",
        "some",
        "they",
        "he",
        "she",
        "his",
        "her",
        "their",
        "from",
        "like",
        "called",
        "forgot",
        "name",
        "wey",
        "dat",
        "dis",
        "na",
        "e",
        "get",
        "abeg",
        "wetin",
        "fit",
        "watch",
        "tonight",
    ]
)


def fold(text: str) -> str:
    """Lower case, accents and tone marks removed ("Yorùbá" → "yoruba", "Ọmọ" → "omo")."""
    decomposed = unicodedata.normalize("NFKD", text.lower())
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def clean(text: str, limit: int = 500) -> str:
    """What the person typed, as plain text: control and format characters removed (they can
    hide instructions), runs of space collapsed, at most `limit` characters."""
    kept = "".join(" " if unicodedata.category(c) in ("Cc", "Cf", "Zl", "Zp") else c for c in text)
    return re.sub(r"\s+", " ", kept).strip()[:limit]


def _has(text: str, word: str) -> bool:
    if " " in word:
        return word in text
    return re.search(rf"(^|[^a-z]){re.escape(word)}", text) is not None


def _word(text: str, word: str) -> bool:
    return re.search(rf"(^|[^a-z]){re.escape(word)}([^a-z]|$)", text) is not None


@dataclass
class Intent:
    kind: Kind = "unclear"
    moods: list[str] = field(default_factory=list)
    genres: list[str] = field(default_factory=list)
    countries: list[str] = field(default_factory=list)
    language: str | None = None
    max_minutes: int | None = None
    group_size: int | None = None
    family: bool = False
    style: Style = "en"
    words: list[str] = field(default_factory=list)
    on_topic: bool = False


def style_of(text: str) -> Style:
    t = fold(text)
    strong = sum(1 for w in PIDGIN_STRONG if _word(t, w))
    weak = sum(1 for w in PIDGIN_WEAK if _word(t, w))
    # One strong cue ("abeg", "wetin") is enough; weak ones ("na", "fit") only in numbers.
    return "pcm" if strong >= 1 or weak >= 3 else "en"


def is_injection(text: str) -> bool:
    return INJECTION.search(fold(text)) is not None


def _max_minutes(t: str) -> int | None:
    mins = re.search(
        r"(?:under|less than|max|within|below|no pass)\s+(\d{2,3})\s*(?:min|minutes|mins)", t
    )
    if mins:
        return int(mins.group(1))
    hours = re.search(
        r"(?:under|less than|max|within|below|no pass)\s+(\d(?:\.\d)?|an?|one|two)\s*"
        r"(?:hour|hours|hr|hrs)",
        t,
    )
    if hours:
        raw = hours.group(1)
        h = 1.0 if raw in ("a", "an", "one") else 2.0 if raw == "two" else float(raw)
        return round(h * 60)
    if re.search(r"\b(short|quick|no too long|no long)\b", t):
        return 100
    return None


def _group(t: str) -> tuple[int | None, bool]:
    m = re.search(
        r"\b(\d|two|three|four|five|six|seven|eight)\s+(?:of us|people|friends|of we)\b", t
    )
    group: int | None = None
    if m:
        group = NUMBER_WORDS.get(m.group(1)) or int(m.group(1))
    elif re.search(
        r"\bwith (?:friends|my friends|the gang|my people|my guys|my padi|my paddy)\b", t
    ):
        group = 4
    family = re.search(r"\b(family|kids|children|pikin|pikins|my mum|my mom|my mama|parents)\b", t)
    if family and not group:
        group = 3
    return group, family is not None


def parse(raw: str) -> Intent:
    t = fold(raw)
    intent = Intent(style=style_of(raw))
    intent.moods = [m for m, words in MOOD_WORDS.items() if any(_has(t, w) for w in words)]
    intent.genres = [g for g in GENRES if _has(t, g)]
    intent.countries = [c for c, words in REGION_WORDS.items() if any(_has(t, w) for w in words)]
    lang = re.search(r"\bin ([a-z]+)\b", t)
    if lang:
        intent.language = next(
            (
                code
                for code, names in LANGUAGE_WORDS.items()
                if any(n.startswith(lang.group(1)) for n in names)
            ),
            None,
        )
    intent.max_minutes = _max_minutes(t)
    intent.group_size, intent.family = _group(t)
    remembered = any(h in t for h in REMEMBER_HINTS)
    intent.words = [w for w in re.split(r"[^a-z0-9]+", t) if len(w) > 2 and w not in STOP][:20]
    if remembered:
        intent.kind = "remembered"
    elif intent.group_size:
        intent.kind = "group"
    elif intent.moods:
        intent.kind = "mood"
    watch_words = any(_has(t, w) for w in ON_TOPIC)
    # A region, language or length alone ("France") is a request only beside a word about
    # watching, or on its own ("Korean", "under 90 minutes"): "the capital of France" is not.
    if intent.kind == "unclear" and (
        intent.genres
        or (
            (intent.countries or intent.language or intent.max_minutes)
            and (watch_words or len(t.split()) <= 3)
        )
    ):
        intent.kind = "request"
    intent.on_topic = intent.kind != "unclear" or watch_words
    return intent
