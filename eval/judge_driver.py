# Appended to the original judge client, which runs unchanged inside the app container.
# `_ITEMS` holds the input. Only the endpoint and the key come from this platform.
# JUDGE_MODEL chooses another model for the judge.
import os as _os
import sys as _sys

from infoweaver.core.config import Settings as _Settings

_settings = _Settings.from_env()
_cfg = JudgeConfig(provider="openai", model=_os.environ.get("JUDGE_MODEL") or "gpt-oss-120b",
                   endpoint=_settings.base_url.rstrip("/"), api_key=_settings.api_key)
_requests = 0
_open = urllib.request.urlopen  # noqa: F821


def _counted(*args, **kwargs):
    global _requests
    _requests += 1
    return _open(*args, **kwargs)


urllib.request.urlopen = _counted  # noqa: F821
_results = []
for _item in json.loads(_ITEMS):  # noqa: F821
    try:
        _result = judge_answer(_item["question"], _item["truth"], _item["answer"], create_judge_fn(_cfg))  # noqa: F821
    except Exception as _exc:
        _result = {"error": f"{type(_exc).__name__}: {_exc}".replace(_settings.api_key or "\0", "***")}
    _results.append({"key": _item["key"], **_result})
    print(_item["key"], _result.get("pred"), _result.get("score"), file=_sys.stderr, flush=True)
print("RESULT:" + json.dumps({"model": _cfg.model, "temperature": _cfg.temperature,  # noqa: F821
                              "max_tokens": _cfg.max_tokens, "requests": _requests, "results": _results}))
