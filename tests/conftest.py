import pytest

from infoweaver.core import Core
from infoweaver.core.config import Settings


@pytest.fixture
def settings(tmp_path):
    for name in ("data", "state"):
        (tmp_path / name).mkdir()
    return Settings(data_dir=tmp_path / "data", state_dir=tmp_path / "state", api_key="test-key",
                    base_url="http://model.test/v1", retry_delay=0)


@pytest.fixture
def core(settings):
    core = Core(settings)
    yield core
    core.close()
