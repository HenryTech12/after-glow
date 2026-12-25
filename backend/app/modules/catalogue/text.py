"""Text folding shared with the web app (mocks/data/catalogue.ts `fold` and `personSlug`), so
slugs made here match the ones the web app links to."""

import re
import unicodedata

_COMBINING = re.compile("[\u0300-\u036f]")
_NOT_SLUG = re.compile("[^a-z0-9]+")


def fold(value: str) -> str:
    """Lower-case and strip combining accents (NFD), like the web app's `fold`."""
    return _COMBINING.sub("", unicodedata.normalize("NFD", value)).lower()


def person_slug(name: str) -> str:
    return _NOT_SLUG.sub("-", fold(name)).strip("-")


def title_slug(name: str) -> str:
    return _NOT_SLUG.sub("-", fold(name)).strip("-")[:60]
