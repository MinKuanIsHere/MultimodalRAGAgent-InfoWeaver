from types import SimpleNamespace

import httpx
import pytest
from online_helpers import FakeModel, png, text

from infoweaver.core.llm import ModelClient
from infoweaver.core.models import Locator
from infoweaver.online.interface import StartArgs
from infoweaver.online.provider import create


@pytest.fixture
def library(core):
    """A fictional tea house manual: two units on a page with a picture, and one on a page without."""
    store = core.store
    manual = store.add_source("manual.pdf", "application/pdf", 1)
    page = store.save_asset(manual.id, "page", png(), ".png", 100, 50, Locator(page=1))
    units = store.save_units(manual.id, [
        text("The red kettle holds two litres.", locator=Locator(page=1, region=(0, 0, 40, 50)), asset_id=page.id,
             embedding=[1, 0]),
        text("Pour the tea after five minutes.", locator=Locator(page=1, region=(60, 0, 40, 50)), asset_id=page.id,
             embedding=[0, 1]),
        text("紅色茶壺每天清洗一次。", locator=Locator(page=2), embedding=[0.9, 0.1])])
    return SimpleNamespace(source=manual, units=units, page=page)


@pytest.fixture
def play(core):
    """Replace the model API with a script."""
    def install(*script, vector=(1, 0)):
        model = FakeModel(script, vector)
        core.models = ModelClient(core.settings, core.events, httpx.MockTransport(model))
        return model
    return install


@pytest.fixture
def tools(core, play):
    play({"content": "unused"})
    return create(core)


@pytest.fixture
def begin(tools):
    async def start(question="How large is the red kettle?"):
        return (await tools.start(StartArgs(question=question))).run_id
    return start


@pytest.fixture
def events(core):
    def of(run_id, kind="tool.returned"):
        return [e.payload for e in core.events.list(f"run:{run_id}") if e.type == kind]
    return of
