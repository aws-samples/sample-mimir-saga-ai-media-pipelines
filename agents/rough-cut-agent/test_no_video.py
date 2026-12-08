"""A cut with no usable video fails with RoughCutNoVideo instead of succeeding
with a VO-audio-only timeline.

No AWS or model calls: Step Functions, Bedrock and Mimir are mocked.
"""
import json
import os
import sys
from unittest.mock import MagicMock, patch

import pytest

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
sys.modules.setdefault("prompts", MagicMock())

import profiles  # noqa: E402
import rough_cut_agent as rca  # noqa: E402


def _payload(assets, rough_cut_type="package", token="tok-novideo"):
    return {
        "task_token": token,
        "roughCutType": rough_cut_type,
        "storyContext": {
            "story": {"mId": "STR-TEST", "mTitle": "Test Story", "mSyncProviders": []},
            "assets": assets,
            "instances": [],
            "notes": [],
        },
    }


# The failing Package run's shape: audio items (earlier AI VO renders) and
# timeline items (earlier rough cuts), no video.
_AUDIO_AND_TIMELINES = (
    [{"mimirItemId": f"aud-{i}", "itemType": "audio", "hasTranscript": True} for i in range(6)]
    + [{"mimirItemId": f"tl-{i}", "itemType": "timeline"} for i in range(2)]
)


class TestNoVideoAssets:
    def _invoke(self, assets):
        sfn = MagicMock()
        stage1 = MagicMock()
        with patch.object(rca, "stepfunctions", sfn), \
                patch.object(rca, "run_script_analysis", stage1), \
                patch.object(rca, "_gather_model_knowledge") as knowledge, \
                patch.object(rca, "create_timeline") as create:
            result = rca.invoke(_payload(assets))
        return result, sfn, stage1, knowledge, create

    def test_story_with_only_audio_and_timeline_items_fails(self):
        result, sfn, stage1, knowledge, create = self._invoke(_AUDIO_AND_TIMELINES)
        assert result["status"] == "error"
        sfn.send_task_failure.assert_called_once()
        kwargs = sfn.send_task_failure.call_args.kwargs
        assert kwargs["taskToken"] == "tok-novideo"
        assert kwargs["error"] == "RoughCutNoVideo"
        assert "no video assets" in kwargs["cause"]
        assert "audio, timeline" in kwargs["cause"]
        sfn.send_task_success.assert_not_called()
        # Nothing runs: no model call, no timeline.
        stage1.assert_not_called()
        knowledge.assert_not_called()
        create.assert_not_called()

    def test_video_asset_without_a_mimir_id_does_not_count(self):
        result, sfn, *_ = self._invoke([{"mimirItemId": None, "itemType": "video"}])
        assert result["status"] == "error"
        assert sfn.send_task_failure.call_args.kwargs["error"] == "RoughCutNoVideo"

    def test_story_with_no_assets_fails(self):
        _, sfn, *_ = self._invoke([])
        assert sfn.send_task_failure.call_args.kwargs["error"] == "RoughCutNoVideo"


class _FakeAgent:
    payload = ""

    def __init__(self, *a, **k):
        pass

    def __call__(self, _msg):
        return "```json\n" + _FakeAgent.payload + "\n```"


def _vo_only_assembly():
    """Model output with VO audio on A1 and nothing on V1 or V2."""
    return {
        "summary": {"clipCount": 2, "totalDurationMs": 47000, "trackCount": 4},
        "sequenceDetails": {"tracks": [
            {"id": 1, "name": "V1", "mediaType": "video", "clips": []},
            {"id": 2, "name": "V2", "mediaType": "video", "clips": []},
            {"id": 3, "name": "A1 - Voice-over", "mediaType": "audio", "clips": [
                {"mimirItemId": "vo-0", "start": 0, "end": 20000, "duration": 20000,
                 "inPoint": 0, "outPoint": 20000, "sourceType": "audio-only"},
                {"mimirItemId": "vo-1", "start": 20000, "end": 47000, "duration": 27000,
                 "inPoint": 0, "outPoint": 27000, "sourceType": "audio-only"},
            ]},
            {"id": 4, "name": "A2", "mediaType": "audio", "clips": []},
        ]},
    }


class TestEmptyV1AfterAssembly:
    def test_empty_v1_fails_before_create_timeline(self):
        _FakeAgent.payload = json.dumps(_vo_only_assembly())
        script = {"parsedSections": [
            {"sectionType": "pkg_vo", "content": "a", "orderIndex": 0},
            {"sectionType": "pkg_vo", "content": "b", "orderIndex": 1},
        ]}
        vo_clips = {"0": {"mimirItemId": "vo-0", "durationMs": 20000},
                    "1": {"mimirItemId": "vo-1", "durationMs": 27000}}
        with patch("rough_cut_agent.Agent", _FakeAgent), \
             patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
             patch("rough_cut_agent.create_timeline") as create, \
             patch("rough_cut_agent.update_story_status") as status, \
             patch("rough_cut_agent.send_task_success") as success, \
             patch("rough_cut_agent.send_task_failure") as failure, \
             patch("rough_cut_agent._save_artifact"):
            with pytest.raises(rca.RoughCutNoVideo):
                rca.run_timeline_assembly(
                    script_analysis=script,
                    source_material={"candidateSegments": [], "gaps": [], "coveragePercentage": 0},
                    # No asset has embeddings, so the B-roll rebuild has nothing to place.
                    enriched_assets=[{"mimirItemId": "aud-0", "itemType": "audio"}],
                    story_id="STR-TEST", story_title="Test", task_token="tok-empty-v1",
                    vo_clips=vo_clips, shot_config=profiles.get_profile("package")["shot"],
                )
        create.assert_not_called()
        status.assert_not_called()
        success.assert_not_called()
        failure.assert_called_once()
        assert failure.call_args.kwargs["error"] == "RoughCutNoVideo"
        assert failure.call_args.kwargs["task_token"] == "tok-empty-v1"
        assert "V1 is empty" in failure.call_args.kwargs["cause"]
