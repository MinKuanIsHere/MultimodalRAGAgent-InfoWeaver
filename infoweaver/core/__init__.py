"""Settings, storage, events and models, shared by every other package."""
from .config import Settings
from .db import Database
from .events import EventLog
from .imports import ImportLog
from .llm import ModelClient
from .store import Store


class Core:
    """Everything offline and online need. One instance per process and state directory."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.db = Database(settings.state_dir / "infoweaver.db")
        self.events = EventLog(self.db)
        self.store = Store(self.db, self.events, settings.state_dir)
        self.imports = ImportLog(self.db)
        self.models = ModelClient(settings, self.events)
        self.store.recover()

    def close(self) -> None:
        self.db.close()
