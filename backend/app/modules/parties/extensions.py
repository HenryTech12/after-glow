"""The extension point for things a party can carry later (D-080): food ordering (spec 8.9,
Increment 16) and ticketed premiere parties. Nothing is registered yet.

An extension registers a `PartyExtension` under its name; the parties service calls it when a
party is created and when it finishes, and its own settings live in `parties.extensions`
under that name. Its routes go in its own module (e.g. food_ordering) and authorise through
`parties.service.find`, so the party's access rules apply to it unchanged.
"""

from typing import Protocol

from app.modules.parties.models import Party


class PartyExtension(Protocol):
    name: str

    async def on_created(self, party: Party) -> None: ...

    async def on_finished(self, party: Party) -> None: ...


_registered: dict[str, PartyExtension] = {}


def register(extension: PartyExtension) -> None:
    if extension.name in _registered:
        raise ValueError(f"party extension {extension.name!r} is already registered")
    _registered[extension.name] = extension


def registered() -> list[str]:
    return sorted(_registered)


async def created(party: Party) -> None:
    for extension in _registered.values():
        await extension.on_created(party)


async def finished(party: Party) -> None:
    for extension in _registered.values():
        await extension.on_finished(party)
