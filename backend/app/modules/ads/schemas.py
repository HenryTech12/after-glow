"""The ad a viewer is shown (D-111), with the signed token its events carry."""

from typing import Literal

from pydantic import BaseModel

from app.core.config import Settings
from app.modules.ads import service


class AdOut(BaseModel):
    id: str
    placement: Literal["preroll", "banner"]
    sponsor: str
    headline: str
    click_url: str | None
    images: dict[str, str]
    seconds: int
    skip_after: int
    token: str


def ad_out(settings: Settings, choice: service.AdChoice) -> AdOut:
    return AdOut(
        id=choice.id,
        placement=choice.placement,
        sponsor=choice.sponsor,
        headline=choice.headline,
        click_url=choice.click_url,
        images=service.image_urls(settings, choice),
        seconds=choice.seconds,
        skip_after=choice.skip_after,
        token=service.sign_token(settings, choice.id, choice.placement),
    )
