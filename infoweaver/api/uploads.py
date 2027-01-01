"""Receives uploaded files and stores them under the state directory."""
import asyncio
import hashlib
import tempfile
import unicodedata
from collections.abc import AsyncIterable, Collection
from itertools import count
from pathlib import Path

from fastapi import HTTPException
from starlette.requests import ClientDisconnect

from ..core.paths import UPLOADS

PARTIAL = ".upload-"  # Hidden, so an import never picks up an unfinished file.
BUFFER = 1024 * 1024
MAX_NAME_BYTES = 240  # File systems allow 255. The rest is for the number added to a taken name.
TEXT_DIRECTION = {"LRE", "RLE", "LRO", "RLO", "PDF", "LRI", "RLI", "FSI", "PDI"}


class Uploads:
    def __init__(self, directory: Path, suffixes: Collection[str], max_bytes: int):
        self._directory, self._suffixes, self._max_bytes = directory, suffixes, max_bytes
        self._naming = asyncio.Lock()
        directory.mkdir(parents=True, exist_ok=True)
        for left in directory.glob(f"{PARTIAL}*"):
            left.unlink()

    @property
    def limits(self) -> dict:
        return {"max_bytes": self._max_bytes, "suffixes": list(self._suffixes)}

    async def receive(self, filename: str, body: AsyncIterable[bytes]) -> str:
        """Store one file and return its source path. Nothing is left behind if this raises."""
        name = self._check_name(filename)
        with tempfile.NamedTemporaryFile(dir=self._directory, prefix=PARTIAL, delete=False) as file:
            partial = Path(file.name)
            try:
                digest = await self._write(file, body)
                file.flush()
                async with self._naming:
                    return f"{UPLOADS}/{await asyncio.to_thread(self._keep, partial, name, digest)}"
            finally:
                partial.unlink(missing_ok=True)

    def _check_name(self, filename: str) -> str:
        # Some systems send accents as separate characters; both spellings are one name.
        name = unicodedata.normalize("NFC", filename).strip()
        if not name or name.startswith(".") or "/" in name or "\\" in name or any(
                unicodedata.category(c) in ("Cc", "Cs", "Zl", "Zp") or unicodedata.bidirectional(c) in TEXT_DIRECTION
                for c in name):
            raise HTTPException(400, "The file name is not allowed.")
        if len(name.encode()) > MAX_NAME_BYTES:
            raise HTTPException(400, f"The file name is longer than {MAX_NAME_BYTES} bytes.")
        suffix = Path(name).suffix.lower()
        if suffix not in self._suffixes:
            raise HTTPException(415, f"Files of type {suffix or '(no extension)'} are not supported. "
                                     f"Supported: {' '.join(self._suffixes)}")
        return name

    async def _write(self, file, body: AsyncIterable[bytes]) -> bytes:
        """Write the body in blocks and return its SHA-256."""
        digest, size, buffer = hashlib.sha256(), 0, bytearray()

        def flush() -> None:
            digest.update(buffer)
            file.write(buffer)
            buffer.clear()

        try:
            async for chunk in body:
                size += len(chunk)
                if size > self._max_bytes:
                    raise HTTPException(413, f"The file is larger than {self._max_bytes // 1024 ** 2} MB.")
                buffer += chunk
                if len(buffer) >= BUFFER:
                    await asyncio.to_thread(flush)
        except ClientDisconnect as exc:
            raise HTTPException(400, "The upload was interrupted.") from exc
        if not size:
            raise HTTPException(400, "The file is empty.")
        await asyncio.to_thread(flush)
        return digest.digest()

    def _keep(self, partial: Path, name: str, digest: bytes) -> str:
        """Give the file its name, or a numbered one if other content has it. Same content is stored once."""
        stem, suffix = Path(name).stem, Path(name).suffix
        for number in count(1):
            candidate = name if number == 1 else f"{stem} ({number}){suffix}"
            target = self._directory / candidate
            if not target.exists():
                partial.rename(target)
                return candidate
            if target.stat().st_size == partial.stat().st_size and _sha256(target) == digest:
                return candidate


def _sha256(path: Path) -> bytes:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").digest()
