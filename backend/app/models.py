"""Imports every module's models, so Base.metadata is complete (Alembic, tests)."""

from app.modules.admin import models as admin_models
from app.modules.ads import models as ads_models
from app.modules.audit import models as audit_models
from app.modules.auth import models as auth_models
from app.modules.billing import models as billing_models
from app.modules.catalogue import models as catalogue_models
from app.modules.circles import models as circles_models
from app.modules.community import models as community_models
from app.modules.email import models as email_models
from app.modules.food import models as food_models
from app.modules.library import models as library_models
from app.modules.notifications import models as notifications_models
from app.modules.onboarding import models as onboarding_models
from app.modules.parties import models as parties_models
from app.modules.payouts import models as payouts_models
from app.modules.playback import models as playback_models
from app.modules.premieres import models as premieres_models
from app.modules.producer import models as producer_models
from app.modules.profiles import models as profiles_models
from app.modules.protection import models as protection_models
from app.modules.requests import models as requests_models
from app.modules.subtitles import models as subtitles_models
from app.modules.uploads import models as uploads_models
from app.modules.users import models as users_models
from app.modules.video_processing import models as video_models

__all__ = [
    "admin_models",
    "ads_models",
    "audit_models",
    "auth_models",
    "billing_models",
    "catalogue_models",
    "circles_models",
    "community_models",
    "email_models",
    "food_models",
    "library_models",
    "notifications_models",
    "onboarding_models",
    "parties_models",
    "payouts_models",
    "playback_models",
    "premieres_models",
    "producer_models",
    "profiles_models",
    "protection_models",
    "requests_models",
    "subtitles_models",
    "uploads_models",
    "users_models",
    "video_models",
]
