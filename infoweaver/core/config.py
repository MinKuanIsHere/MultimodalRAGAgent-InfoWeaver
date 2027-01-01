"""Settings. Every default lives here and can be overridden by an environment variable."""
import os
from dataclasses import dataclass, field, fields
from pathlib import Path


def _switch(value: str) -> bool:
    try:
        return {"on": True, "off": False}[value.strip().lower()]
    except KeyError:
        raise ValueError(f"A setting is {value!r}, but must be on or off.") from None


@dataclass(frozen=True)
class Settings:
    data_dir: Path = Path("/data")
    state_dir: Path = Path("/state")
    web_dir: Path = Path(__file__).parents[1] / "web"

    # Any OpenAI-compatible API. Some local services need no key.
    api_key: str = field(default="", repr=False, metadata={"env": "LLM_API_KEY"})
    base_url: str = field(default="", metadata={"env": "LLM_BASE_URL"})
    vision_model: str = "gemma-4-26B-A4B-it"
    agent_model: str = "Kimi-K3"
    embed_model: str = "bge-m3"
    asr_model: str = "Whisper-Large-V3-Turbo"
    timeout: float = field(default=180, metadata={"env": "MODEL_TIMEOUT"})
    max_retries: int = 2
    retry_delay: float = 1.0

    ingest_concurrency: int = 2
    max_tool_calls: int = 30
    max_upload_mb: int = 300
    links: bool = field(default=True, metadata={"parse": _switch})  # Whether files are linked and agents see it.

    @property
    def uploads_dir(self) -> Path:
        return self.state_dir / "uploads"

    @property
    def models_ready(self) -> bool:
        """Whether there is a model service to call. It is not asked."""
        return bool(self.base_url)

    @classmethod
    def from_env(cls) -> "Settings":
        values = {}
        for item in fields(cls):
            raw = os.environ.get(item.metadata.get("env", item.name.upper()))
            if raw:
                values[item.name] = item.metadata.get("parse", item.type)(raw)
        return cls(**values)
