"""The Step Functions task token never reaches the model, and every invocation
with a token sends exactly one callback with the real token."""
import inspect
import json
from unittest.mock import MagicMock

import pytest

import xml_processor_agent as xpa

TOKEN = "AQB4AAAAKgAAAAMAAAAA" + "x" * 1000 + "real-token-end"
MAPPED = {"uri": "TFSMK0001", "provider": "abc", "infosource": "abc", "versioncreated": "2026-12-09T00:00:00Z"}
PAYLOAD = {"task_token": TOKEN, "xml_content": "<NewsStory><StoryNumber>TFSMK0001</StoryNumber></NewsStory>",
           "provider": "abc"}


class FakeAgent:
    """Stands in for strands.Agent; `behaviour(tools, prompt)` plays the model."""
    behaviour = None
    prompts = []

    def __init__(self, model=None, tools=None, system_prompt=None):
        self.tools = {t.__name__: t for t in tools or []}
        self.system_prompt = system_prompt

    def __call__(self, prompt):
        FakeAgent.prompts.append(prompt)
        return FakeAgent.behaviour(self.tools, prompt)


class SyncThread:
    def __init__(self, target, args=(), daemon=None):
        self._target, self._args = target, args

    def start(self):
        self._target(*self._args)


@pytest.fixture
def sfn(monkeypatch):
    client = MagicMock()
    monkeypatch.setattr(xpa, "stepfunctions", client)
    monkeypatch.setattr(xpa, "Agent", FakeAgent)
    monkeypatch.setattr(xpa.threading, "Thread", SyncThread)
    FakeAgent.prompts = []
    return client


def _calls(client):
    return client.send_task_success.call_count + client.send_task_failure.call_count


def test_token_is_not_in_prompt_or_tool_signature(sfn):
    FakeAgent.behaviour = lambda tools, prompt: tools["send_stepfunctions_callback"](json.dumps(MAPPED))
    xpa.invoke(dict(PAYLOAD))
    assert all(TOKEN not in p and "real-token-end" not in p for p in FakeAgent.prompts)
    tool = xpa.make_callback_tool(xpa.StepFunctionsCallback(TOKEN))
    assert list(inspect.signature(tool).parameters) == ["result_data"]


def test_mangling_model_still_succeeds_with_real_token(sfn):
    def mangler(tools, prompt):
        # A model that would garble any token it saw has none to pass back.
        with pytest.raises(TypeError):
            tools["send_stepfunctions_callback"](task_token=TOKEN[:500] + "garbled", result_data="{}")
        return tools["send_stepfunctions_callback"](result_data=json.dumps(MAPPED))
    FakeAgent.behaviour = mangler
    result = xpa.invoke(dict(PAYLOAD))
    assert result["status"] == "processing"
    sfn.send_task_success.assert_called_once()
    kwargs = sfn.send_task_success.call_args.kwargs
    assert kwargs["taskToken"] == TOKEN
    assert json.loads(kwargs["output"])["mappedFeedData"] == MAPPED
    sfn.send_task_failure.assert_not_called()


def test_agent_finishes_without_tool_call_sends_failure(sfn):
    FakeAgent.behaviour = lambda tools, prompt: json.dumps(MAPPED)
    xpa.invoke(dict(PAYLOAD))
    sfn.send_task_success.assert_not_called()
    sfn.send_task_failure.assert_called_once()
    assert sfn.send_task_failure.call_args.kwargs["taskToken"] == TOKEN
    assert sfn.send_task_failure.call_args.kwargs["error"] == "NoCallback"


def test_agent_raises_sends_failure(sfn):
    def boom(tools, prompt):
        raise RuntimeError("model throttled")
    FakeAgent.behaviour = boom
    xpa.invoke(dict(PAYLOAD))
    sfn.send_task_failure.assert_called_once()
    kwargs = sfn.send_task_failure.call_args.kwargs
    assert kwargs["taskToken"] == TOKEN and kwargs["error"] == "ProcessingError"
    assert "model throttled" in kwargs["cause"]


def test_tool_called_twice_sends_one_callback(sfn):
    def twice(tools, prompt):
        tools["send_stepfunctions_callback"](json.dumps(MAPPED))
        return tools["send_stepfunctions_callback"](json.dumps(MAPPED))
    FakeAgent.behaviour = twice
    xpa.invoke(dict(PAYLOAD))
    assert _calls(sfn) == 1
    sfn.send_task_success.assert_called_once()


def test_raise_after_success_sends_no_second_callback(sfn):
    def ok_then_boom(tools, prompt):
        tools["send_stepfunctions_callback"](json.dumps(MAPPED))
        raise RuntimeError("late error")
    FakeAgent.behaviour = ok_then_boom
    xpa.invoke(dict(PAYLOAD))
    assert _calls(sfn) == 1
    sfn.send_task_success.assert_called_once()


def test_object_argument_is_sent_as_is(sfn):
    # Nova Pro passes the feed as an object; a JSON-in-a-string argument made it fail ModelErrorException.
    replies = []
    def as_object(tools, prompt):
        replies.append(tools["send_stepfunctions_callback"](["not", "an", "object"]))
        return tools["send_stepfunctions_callback"](result_data=dict(MAPPED))
    FakeAgent.behaviour = as_object
    xpa.invoke(dict(PAYLOAD))
    assert "must be a JSON object" in replies[0]
    sfn.send_task_success.assert_called_once()
    assert json.loads(sfn.send_task_success.call_args.kwargs["output"])["mappedFeedData"] == MAPPED


def test_invalid_json_lets_model_retry(sfn):
    replies = []
    def bad_then_good(tools, prompt):
        replies.append(tools["send_stepfunctions_callback"]("{not json"))
        return tools["send_stepfunctions_callback"](json.dumps(MAPPED))
    FakeAgent.behaviour = bad_then_good
    xpa.invoke(dict(PAYLOAD))
    assert "not valid JSON" in replies[0]
    assert _calls(sfn) == 1
    sfn.send_task_success.assert_called_once()


def test_success_api_error_falls_back_to_one_failure(sfn):
    sfn.send_task_success.side_effect = RuntimeError("States.DataLimitExceeded")
    FakeAgent.behaviour = lambda tools, prompt: tools["send_stepfunctions_callback"](json.dumps(MAPPED))
    xpa.invoke(dict(PAYLOAD))
    sfn.send_task_failure.assert_called_once()
    kwargs = sfn.send_task_failure.call_args.kwargs
    assert kwargs["taskToken"] == TOKEN and kwargs["error"] == "CallbackError"


def test_missing_xml_sends_agent_error(sfn):
    result = xpa.invoke({"task_token": TOKEN})
    assert result["status"] == "error"
    sfn.send_task_failure.assert_called_once()
    assert sfn.send_task_failure.call_args.kwargs["error"] == "AgentError"
    assert sfn.send_task_failure.call_args.kwargs["taskToken"] == TOKEN


def test_feed_data_passed_through_without_the_model(sfn):
    feed = {"actualMp4Key": "2026/12/09/FEEDS/x.mp4"}
    FakeAgent.behaviour = lambda tools, prompt: tools["send_stepfunctions_callback"](json.dumps(MAPPED))
    xpa.invoke(dict(PAYLOAD, feedData=feed))
    assert all("actualMp4Key" not in p for p in FakeAgent.prompts)
    assert json.loads(sfn.send_task_success.call_args.kwargs["output"])["feedData"] == feed


def test_no_token_runs_synchronously_without_callback(sfn):
    FakeAgent.behaviour = lambda tools, prompt: json.dumps(MAPPED)
    result = xpa.invoke({"xml_content": "<x/>"})
    assert result["status"] == "success" and result["result"] == MAPPED
    assert _calls(sfn) == 0
