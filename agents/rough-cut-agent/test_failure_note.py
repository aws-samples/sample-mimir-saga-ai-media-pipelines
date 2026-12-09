"""A failed run tells the producer: a short note through the story-status
PATCH the success path already uses (update_story_status), behind the
ROUGH_CUT_FAILURE_NOTE flag (default on).

No AWS, Saga or model calls: Step Functions, the stages and the Saga write
are mocked.
"""
import json
import os
import sys
from unittest.mock import MagicMock, patch

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
sys.modules.setdefault("prompts", MagicMock())

import rough_cut_agent as rca  # noqa: E402
import tools  # noqa: E402


def _payload(assets, rough_cut_type="vosot", token="tok-note"):
    return {"task_token": token, "roughCutType": rough_cut_type, "storyContext": {
        "story": {"mId": "STR-TEST", "mTitle": "Test Story", "mSyncProviders": []},
        "assets": assets, "instances": [], "notes": []}}


_VIDEO = [{"mimirItemId": "vid-1", "itemType": "video"}]


def _invoke(payload, **stage_patches):
    sfn = MagicMock()
    status = MagicMock()
    with patch.object(rca, "stepfunctions", sfn), \
            patch.object(rca, "update_story_status", status), \
            patch.object(rca, "_gather_model_knowledge", return_value=""), \
            patch.object(rca, "_synthesize_script_from_transcripts", return_value="A script."), \
            patch.object(rca, "_save_artifact"):
        patches = [patch.object(rca, name, value) for name, value in stage_patches.items()]
        for p in patches:
            p.start()
        try:
            result = rca.invoke(payload)
        finally:
            for p in patches:
                p.stop()
    return result, sfn, status


class TestFailureNoteText:
    def test_named_errors_get_their_reason(self):
        assert rca._failure_note("RoughCutNoSoundbite", "Generate VOSOT") == (
            "Rough cut failed (Generate VOSOT): no soundbite was found in the story's "
            "video [RoughCutNoSoundbite]")
        assert rca._failure_note("RoughCutNoVideo", "Generate Package") == (
            "Rough cut failed (Generate Package): the story has no usable video "
            "[RoughCutNoVideo]")
        for name in ("ScriptAnalysisError", "SourceMaterialError", "TimelineAssemblyError"):
            note = rca._failure_note(name, "Generate VO")
            assert note.startswith("Rough cut failed (Generate VO): ") and note.endswith(f"[{name}]")
            assert len(note) <= 120

    def test_unknown_error_gets_the_generic_reason(self):
        assert rca._failure_note("KeyError: arn:aws:secret") == (
            "Rough cut failed: an internal error stopped the run [RoughCutAgentError]")


class TestFailureNoteWritten:
    def test_no_video_run_writes_the_note(self):
        result, sfn, status = _invoke(_payload([{"mimirItemId": "a", "itemType": "audio"}],
                                               rough_cut_type="package"))
        assert result["status"] == "error"
        assert sfn.send_task_failure.call_args.kwargs["error"] == "RoughCutNoVideo"
        status.assert_called_once_with(
            story_id="STR-TEST",
            status_note="Rough cut failed (Generate Package): the story has no usable video "
                        "[RoughCutNoVideo]")

    def test_stage_error_text_never_reaches_the_note(self):
        boom = MagicMock(side_effect=ValueError("bad JSON near item MIMIR-123 at https://x"))
        _, sfn, status = _invoke(_payload(_VIDEO), run_script_analysis=boom)
        assert sfn.send_task_failure.call_args.kwargs["error"] == "ScriptAnalysisError"
        note = status.call_args.kwargs["status_note"]
        assert note == ("Rough cut failed (Generate VOSOT): the script could not be analysed "
                        "[ScriptAnalysisError]")
        assert "MIMIR" not in note and "http" not in note
        assert "timeline_item_id" not in status.call_args.kwargs

    def test_vosot_without_soundbite_writes_the_note(self):
        def assembly(**kw):
            rca.send_task_failure(task_token=kw["task_token"], error="RoughCutNoSoundbite",
                                  cause="no soundbite")
            raise rca.RoughCutNoSoundbite("no soundbite")
        _, _, status = _invoke(
            _payload(_VIDEO),
            run_script_analysis=MagicMock(return_value={"parsedSections": []}),
            run_source_material=MagicMock(return_value={"candidateSegments": []}),
            run_timeline_assembly=MagicMock(side_effect=assembly))
        assert status.call_args.kwargs["status_note"].endswith("[RoughCutNoSoundbite]")

    def test_flag_off_writes_nothing(self, monkeypatch):
        monkeypatch.setenv("ROUGH_CUT_FAILURE_NOTE", "false")
        _, sfn, status = _invoke(_payload([], rough_cut_type="package"))
        sfn.send_task_failure.assert_called_once()
        status.assert_not_called()

    def test_missing_story_writes_nothing(self):
        _, sfn, status = _invoke({"task_token": "tok-x", "storyContext": {}})
        assert sfn.send_task_failure.call_args.kwargs["error"] == "PayloadValidationError"
        status.assert_not_called()

    def test_a_failed_note_write_is_logged_without_the_url(self, caplog):
        err = Exception("403 Client Error for url: https://saga.example/stories/STR-TEST")
        err.response = MagicMock(status_code=403)
        sfn = MagicMock()
        with patch.object(rca, "stepfunctions", sfn), \
                patch.object(rca, "update_story_status", MagicMock(side_effect=err)), \
                caplog.at_level("WARNING"):
            result = rca.invoke(_payload([], rough_cut_type="package"))
        assert result["status"] == "error"
        sfn.send_task_failure.assert_called_once()
        assert "Could not write the story status note: Exception (HTTP 403)" in caplog.text
        assert "saga.example" not in caplog.text


class TestStoryStatusPatch:
    def _patch(self, **kwargs):
        sent = {}

        def fake_patch(url, json=None, **kw):
            sent["json"] = json
            return MagicMock(json=lambda: {})

        fake_requests = MagicMock()
        fake_requests.patch.side_effect = fake_patch
        with patch.object(tools, "requests", fake_requests), \
                patch.object(tools, "_get_saga_api_url", return_value="https://saga.test"), \
                patch.object(tools, "_saga_auth_headers", return_value={}):
            tools.update_story_status(story_id="STR-TEST", **kwargs)
        return sent["json"]

    def test_success_payload_is_unchanged(self):
        assert self._patch(timeline_item_id="tl-1") == {"timelineItemId": "tl-1"}

    def test_note_only_leaves_the_timeline_link_alone(self):
        assert self._patch(status_note="Rough cut failed: x [RoughCutAgentError]") == {
            "roughCutStatus": "Rough cut failed: x [RoughCutAgentError]"}


def test_success_writes_the_link_then_a_ready_note():
    agent = MagicMock(return_value="```json\n" + json.dumps({"sequenceDetails": {"tracks": [
        {"id": 1, "clips": [{"mimirItemId": "v", "start": 0, "end": 30000, "duration": 30000,
                             "inPoint": 0, "outPoint": 30000}]},
        {"id": 2, "clips": []}, {"id": 3, "clips": []}, {"id": 4, "clips": []}]}}) + "\n```")
    status = MagicMock()
    with patch("rough_cut_agent.Agent", MagicMock(return_value=agent)), \
            patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
            patch("rough_cut_agent.create_timeline", return_value=json.dumps({"id": "tl-1"})), \
            patch("rough_cut_agent.update_story_status", status), \
            patch("rough_cut_agent.send_task_success"), \
            patch("rough_cut_agent._save_artifact"):
        rca.run_timeline_assembly(
            script_analysis={"parsedSections": []}, source_material={"candidateSegments": []},
            enriched_assets=[], story_id="STR-TEST", story_title="Test", task_token="tok-ok",
            timeline_label="VO", synthesize_voiceover=False)
    assert [c.kwargs for c in status.call_args_list] == [
        {"story_id": "STR-TEST", "timeline_item_id": "tl-1"},
        {"story_id": "STR-TEST", "status_note": "Rough cut ready (VO)"},
    ]
