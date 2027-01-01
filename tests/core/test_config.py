import pytest

from infoweaver.core import Settings


def test_agent_model_has_a_default_and_can_be_overridden(monkeypatch):
    monkeypatch.setenv("AGENT_MODEL", "")
    assert Settings.from_env().agent_model == "Kimi-K3"
    monkeypatch.setenv("AGENT_MODEL", "other")
    changed = Settings.from_env()
    assert changed.agent_model == "other"
    assert changed.vision_model == Settings().vision_model


def test_environment_values_get_the_type_of_their_setting(monkeypatch):
    monkeypatch.delenv("MODEL_TIMEOUT", raising=False)
    assert Settings.from_env().timeout == 180
    monkeypatch.setenv("MODEL_TIMEOUT", "5")
    assert Settings.from_env().timeout == 5.0


@pytest.mark.parametrize("value, links", [("", True), ("on", True), ("off", False), ("OFF", False)])
def test_links_are_on_unless_turned_off(monkeypatch, value, links):
    monkeypatch.setenv("LINKS", value)
    assert Settings.from_env().links is links


def test_an_unclear_switch_stops_the_start(monkeypatch):
    monkeypatch.setenv("LINKS", "maybe")
    with pytest.raises(ValueError, match="'maybe'.*on or off"):
        Settings.from_env()


def test_the_model_service_comes_from_the_environment(monkeypatch):
    monkeypatch.setenv("LLM_API_KEY", "secret-value")
    monkeypatch.setenv("LLM_BASE_URL", "http://model.test/v1")
    settings = Settings.from_env()
    assert (settings.api_key, settings.base_url) == ("secret-value", "http://model.test/v1")
    assert "secret-value" not in repr(settings)


@pytest.mark.parametrize("key, url, ready", [("", "", False), ("k", "", False), ("", "http://m/v1", True),
                                             ("k", "http://m/v1", True)])
def test_models_need_an_address_but_not_a_key(key, url, ready):
    assert Settings(api_key=key, base_url=url).models_ready is ready


def test_there_is_no_default_service():
    assert (Settings().api_key, Settings().base_url) == ("", "")
