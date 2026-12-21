"""API path conventions.

Module routers declare their full prefix (``f"{API_PREFIX}/<module>"``) and are included
without an extra prefix, so the route template seen by metrics and logs is complete.
"""

API_PREFIX = "/api/v1"
