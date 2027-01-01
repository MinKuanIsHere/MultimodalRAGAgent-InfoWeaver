"""Registration point: the API calls `create` once at startup."""
from ..core import Core
from .ingest import FileIngestor
from .interface import Ingestor


def create(core: Core) -> Ingestor | None:
    """Return the ingestor."""
    return FileIngestor(core)
