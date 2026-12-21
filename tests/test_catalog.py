"""Direct unit tests for CLI model catalog parsing and caching."""
from cellmate.server import catalog


def test_agy_orchestrator_models_have_no_thinking_levels():
    session_resp = {
        "models": {
            "availableModels": [
                {"modelId": "gemini-4-neon-low", "name": "Gemini Neon (Low)"},
                {"modelId": "gemini-4-neon-high", "name": "Gemini Neon (High)"},
                {"modelId": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)"},
                {"modelId": "gemini-pro-orchestrator", "name": "Orchestrator (Carbon)"},
            ],
            "currentModelId": "gemini-4-neon-high",
        },
        "configOptions": [
            {
                "id": "model",
                "currentValue": "gemini-4-neon",
                "options": [
                    {"value": "gemini-4-neon", "name": "Gemini Neon"},
                    {"value": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)"},
                    {"value": "gemini-pro-orchestrator", "name": "Orchestrator (Carbon)"},
                ],
            },
            {
                "id": "thought_level",
                "currentValue": "high",
                "options": [{"value": "low"}, {"value": "medium"}, {"value": "high"}, {"value": "xhigh"}],
            },
        ],
    }
    cat = catalog.agy_from_session(session_resp)
    by_id = {m["id"]: m for m in cat["models"]}
    assert by_id["gemini-4-neon"]["efforts"] == ["low", "high"]
    assert by_id["gemini-pro-orchestrator-neon"]["efforts"] == []
    assert by_id["gemini-pro-orchestrator"]["efforts"] == []
    assert cat["default"] == {"model": "gemini-4-neon", "effort": "high"}


def test_agy_flat_fallback_without_config_options():
    cat = catalog.agy_from_session({
        "models": {
            "availableModels": [{"modelId": "m1", "name": "Model 1"}, {"modelId": "m2"}],
            "currentModelId": "m2",
        }
    })
    assert cat["models"] == [
        {"id": "m1", "label": "Model 1", "description": "", "efforts": [], "more": False},
        {"id": "m2", "label": "m2", "description": "", "efforts": [], "more": False},
    ]
    assert cat["default"] == {"model": "m2", "effort": ""}


def test_catalog_cache_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path))
    assert catalog.load() == {}
    sample = {"claude": {"models": [{"id": "opus", "label": "Opus"}], "default": {"model": "opus", "effort": ""}}}
    catalog.save(sample)
    assert catalog.load() == sample
