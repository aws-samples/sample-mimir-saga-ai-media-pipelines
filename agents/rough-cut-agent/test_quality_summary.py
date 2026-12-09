"""Run quality fields in the output summary, computed from the built tracks.

No AWS or model calls: the vector index, Bedrock and Mimir are mocked.
"""
import json
import os
from unittest.mock import MagicMock, patch

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("VECTOR_BUCKET_NAME", "fake-bucket")
os.environ.setdefault("VECTOR_INDEX_NAME", "fake-index")

import profiles  # noqa: E402
import rough_cut_agent as rca  # noqa: E402

SHORT = profiles.get_profile("vosot")["shot"]
PACKAGE = profiles.get_profile("package")["shot"]


def _clip(start, end, item="c", cover=False):
    c = {"mimirItemId": item, "start": start, "end": end, "duration": end - start,
         "inPoint": 0, "outPoint": end - start}
    if cover:
        c["brollCover"] = True
    return c


def _asm(v1=(), v2=(), a1=(), a2=()):
    return {"sequenceDetails": {"tracks": [
        {"id": 1, "clips": list(v1)}, {"id": 2, "clips": list(v2)},
        {"id": 3, "clips": list(a1)}, {"id": 4, "clips": list(a2)},
    ]}}


def _cover(start, end, step=4000):
    return [_clip(s, min(s + step, end), f"b{s}", cover=True) for s in range(start, end, step)]


class TestQualitySummary:
    def test_healthy_live_read_vo(self):
        q = rca._quality_summary(_asm(v1=_cover(0, 30000)), SHORT)
        assert q == {"clipCount": 8, "v1DurationMs": 30000, "soundbiteCount": 0,
                     "soundbiteShare": 0, "a1ClipCount": 0, "targetMs": 30000,
                     "coverFromTalkingClips": None, "warnings": []}

    def test_vosot_with_a_centred_soundbite(self):
        v1 = _cover(0, 11000) + [_clip(11000, 19000, "sot")] + _cover(19000, 30000)
        q = rca._quality_summary(_asm(v1=v1), SHORT, include_sot=True)
        assert (q["soundbiteCount"], q["soundbiteShare"], q["v1DurationMs"]) == (1, 0.267, 30000)
        assert q["warnings"] == []

    def test_long_soundbite_heavy_vosot(self):
        # 94.2 s VOSOT with 84% soundbites.
        v1 = _cover(0, 15072) + [_clip(15072, 94200, "sot")]
        q = rca._quality_summary(_asm(v1=v1), SHORT, include_sot=True)
        assert q["v1DurationMs"] == 94200
        assert q["soundbiteShare"] == 0.84
        assert q["warnings"] == ["v1-length-off-target", "soundbite-share-high"]

    def test_no_video_package_shape(self):
        # VO audio on A1 to 47.6 s, nothing on V1.
        a1 = [_clip(0, 20000, "vo-0"), _clip(20000, 47639, "vo-1")]
        q = rca._quality_summary(_asm(a1=a1), PACKAGE, include_sot=True, synthesize_voiceover=True)
        assert (q["clipCount"], q["v1DurationMs"], q["a1ClipCount"], q["targetMs"]) == (2, 0, 2, 90000)
        assert q["warnings"] == ["v1-length-off-target", "no-soundbite", "audio-past-v1"]

    def test_ai_vo_without_voice_and_with_a_gap(self):
        v1 = [_clip(0, 10000, "a", cover=True), _clip(12000, 30000, "b", cover=True)]
        q = rca._quality_summary(_asm(v1=v1), SHORT, synthesize_voiceover=True)
        assert q["warnings"] == ["v1-not-gapless", "no-ai-voice"]

    def test_package_tolerance_is_25_percent(self):
        sot = [_clip(0, 20000, "sot")]
        ok = rca._quality_summary(_asm(v1=sot + _cover(20000, 70000)), PACKAGE, include_sot=True)
        short = rca._quality_summary(_asm(v1=sot + _cover(20000, 67000)), PACKAGE, include_sot=True)
        assert "v1-length-off-target" not in ok["warnings"]
        assert "v1-length-off-target" in short["warnings"]

    def test_no_shot_config_skips_the_length_check(self):
        q = rca._quality_summary(_asm(v1=_cover(0, 5000)), None)
        assert q["targetMs"] == 0 and q["warnings"] == []


def _fake_clients():
    vectors = {"vectors": [
        {"metadata": {"itemId": f"c{i}", "segmentIndex": 0,
                      "startTimeSeconds": 0, "endTimeSeconds": 10}, "distance": 0.01 * i}
        for i in range(20)
    ]}
    s3v = MagicMock()
    s3v.query_vectors.return_value = vectors
    bedrock = MagicMock()
    bedrock.invoke_model.return_value = {
        "body": MagicMock(read=lambda: json.dumps({"embeddings": [{"embedding": [0.0] * 8}]}))
    }
    return lambda name, *a, **k: bedrock if name == "bedrock-runtime" else s3v


class _FakeAgent:
    payload = ""

    def __init__(self, *a, **k):
        pass

    def __call__(self, _msg):
        return "```json\n" + _FakeAgent.payload + "\n```"


class TestSummaryInTheCallback:
    def test_ai_vo_output_carries_the_quality_fields(self):
        model = _asm(a1=[_clip(0, 20000, "vo-0")])
        # The model's own counts, which the built values replace.
        model["summary"] = {"clipCount": 99, "totalDurationMs": 32000, "trackCount": 4,
                            "coveragePercentage": 80, "voiceoverClipCount": 1, "gapCount": 0}
        _FakeAgent.payload = json.dumps(model)
        with patch("rough_cut_agent.Agent", _FakeAgent), \
             patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
             patch("rough_cut_agent.boto3.client", side_effect=_fake_clients()), \
             patch("rough_cut_agent._load_stability_cache", return_value={}), \
             patch("rough_cut_agent.create_timeline", return_value=json.dumps({"id": "tl-1"})), \
             patch("rough_cut_agent.update_story_status"), \
             patch("rough_cut_agent.send_task_success") as success, \
             patch("rough_cut_agent._save_artifact"):
            result = rca.run_timeline_assembly(
                script_analysis={"parsedSections": [
                    {"sectionType": "pkg_vo", "content": "vo", "orderIndex": 0}]},
                source_material={"candidateSegments": [], "gaps": []},
                enriched_assets=[{"mimirItemId": f"c{i}", "hasEmbeddings": True} for i in range(20)],
                story_id="STR-TEST", story_title="Test", task_token="",
                vo_clips={"0": {"mimirItemId": "vo-0", "durationMs": 20000}},
                shot_config=profiles.get_profile("ai-vo")["shot"], synthesize_voiceover=True,
            )
        sent = success.call_args.kwargs["summary"]
        assert sent is result["summary"]
        v1 = next(t for t in result["sequenceDetails"]["tracks"] if t["id"] == 1)["clips"]
        assert sent["clipCount"] == len(v1) + 1
        assert sent["v1DurationMs"] == sent["totalDurationMs"] == 30000
        assert (sent["soundbiteCount"], sent["soundbiteShare"], sent["a1ClipCount"]) == (0, 0, 1)
        assert sent["targetMs"] == 30000
        assert sent["warnings"] == []
        # Existing fields stay.
        assert (sent["trackCount"], sent["coveragePercentage"], sent["gapCount"]) == (4, 80, 0)
