"""Cost allocation: Bedrock calls go through the rough-cut workflow's tagged
application inference profile when BEDROCK_INFERENCE_PROFILES names one, and
call the model id as before when it does not."""
import json
from unittest.mock import MagicMock, patch

import rough_cut_agent as rca
from cost_allocation import bedrock_model_id

ARN = "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123"
NOVA_ARN = "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/nova456"
CLAUDE = "us.anthropic.claude-sonnet-4-6"


def _profiles(monkeypatch):
    monkeypatch.setenv("BEDROCK_INFERENCE_PROFILES", json.dumps({"rough-cut": {CLAUDE: ARN, rca._DEFAULT_MODEL_ID: NOVA_ARN}}))
    monkeypatch.setenv("COST_WORKFLOW", "rough-cut")


def test_model_id_without_profiles(monkeypatch):
    monkeypatch.delenv("BEDROCK_INFERENCE_PROFILES", raising=False)
    assert bedrock_model_id(CLAUDE) == CLAUDE


def test_profile_for_the_workflow_and_model(monkeypatch):
    _profiles(monkeypatch)
    assert bedrock_model_id(CLAUDE) == ARN
    assert bedrock_model_id("other.model") == "other.model"
    assert bedrock_model_id(CLAUDE, "summarize") == CLAUDE


def test_bad_json_falls_back_to_the_model_id(monkeypatch):
    monkeypatch.setenv("BEDROCK_INFERENCE_PROFILES", "{nope")
    assert bedrock_model_id(CLAUDE) == CLAUDE


def _model_for(monkeypatch, converse):
    monkeypatch.setenv("AGENT_MODEL_ID", CLAUDE)
    client = MagicMock()
    client.converse.side_effect = converse
    with patch.object(rca.boto3, "client", return_value=client), \
            patch.object(rca, "BedrockModel") as model_cls:
        rca._get_bedrock_model()
    return model_cls.call_args.kwargs, [c.kwargs["modelId"] for c in client.converse.call_args_list]


def test_agent_model_goes_through_the_profile(monkeypatch):
    _profiles(monkeypatch)
    kwargs, probes = _model_for(monkeypatch, lambda **_: {})
    assert kwargs["model_id"] == ARN
    assert kwargs["max_tokens"] == rca._CLAUDE_MAX_TOKENS
    assert probes == [ARN]


def test_unusable_profile_falls_back_to_the_model_id(monkeypatch):
    _profiles(monkeypatch)
    from test_failure_paths import _client_error

    def converse(modelId, **_):
        if modelId == ARN:
            raise _client_error("AccessDeniedException")
        return {}

    kwargs, probes = _model_for(monkeypatch, converse)
    assert kwargs["model_id"] == CLAUDE
    assert kwargs["max_tokens"] == rca._CLAUDE_MAX_TOKENS
    assert probes == [ARN, CLAUDE]
