"""Short-form head/tail nats padding (issue #34).

Short-form profiles (VO / VOSOT / AI-VO, target TRT <= 30s) center the
narrative in the target and pad V1 to the target with nats-only B-roll cover.
Package (~90s target) keeps the narrative-length timeline. The reported
summary.totalDurationMs is the built length, not the model's estimate.
"""
import json
import os
from unittest.mock import MagicMock, patch

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("VECTOR_BUCKET_NAME", "fake-bucket")
os.environ.setdefault("VECTOR_INDEX_NAME", "fake-index")

import profiles  # noqa: E402
import rough_cut_agent as rca  # noqa: E402


def _assembly(v1_clips=(), vo_clips=()):
    return {
        "summary": {"clipCount": 1, "totalDurationMs": 32000, "trackCount": 4},
        "sequenceDetails": {"tracks": [
            {"id": 1, "name": "V1", "mediaType": "video", "clips": [dict(c) for c in v1_clips]},
            {"id": 2, "name": "V2", "mediaType": "video", "clips": []},
            {"id": 3, "name": "A1 - Voice-over", "mediaType": "audio",
             "clips": [dict(c) for c in vo_clips]},
            {"id": 4, "name": "A2", "mediaType": "audio", "clips": []},
        ]},
    }


def _vo_clip(dur_ms, item="vo-0"):
    # Model placed the VO at 0 (as observed in the issue's runs).
    return {"mimirItemId": item, "start": 0, "end": dur_ms, "duration": dur_ms,
            "inPoint": 0, "outPoint": dur_ms, "sourceType": "audio-only"}


def _sot_clip(dur_ms, item="sot-0"):
    return {"mimirItemId": item, "start": 0, "end": dur_ms, "duration": dur_ms,
            "inPoint": 1000, "outPoint": 1000 + dur_ms}


_VO_SCRIPT = {"parsedSections": [
    {"sectionType": "pkg_vo", "content": "vo line", "orderIndex": 0},
]}
_VO_CLIPS = {"0": {"mimirItemId": "vo-0", "durationMs": 20000}}

_SOT_SCRIPT = {"parsedSections": [
    {"sectionType": "pkg_sot", "content": "soundbite", "orderIndex": 0},
]}
_SOT_SOURCE = {"candidateSegments": [
    {"scriptSection": "pkg_sot_0", "candidates": [{"mimirItemId": "sot-0"}]},
]}

_ENRICHED = [{"mimirItemId": f"c{i}", "hasEmbeddings": True} for i in range(20)]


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


def _layout(assembly, script, source, vo_clips, shot):
    """Run the deterministic normalization + V1/V2 rebuild with fake AWS clients."""
    rca._normalize_primary_sequence(assembly, script, source, vo_clips, shot)
    with patch("rough_cut_agent.boto3.client", side_effect=_fake_clients()), \
         patch("rough_cut_agent._load_stability_cache", return_value={}):
        rca._rebuild_broll_tracks(assembly, _ENRICHED, script, shot)
    tracks = {t["id"]: t for t in assembly["sequenceDetails"]["tracks"]}
    return tracks[1]["clips"], tracks[3]["clips"]


def _assert_gapless(v1, end_ms):
    cursor = 0
    for c in sorted(v1, key=lambda c: c["start"]):
        assert c["start"] == cursor, f"V1 gap at {cursor}-{c['start']}ms"
        cursor = c["end"]
    assert cursor == end_ms


class TestShortFormPadding:
    def test_ai_vo_20s_narrative_pads_to_30s_target(self):
        # The issue's case: 20 000 ms of VO, 30 s target.
        shot = profiles.get_profile("ai-vo")["shot"]
        v1, vo = _layout(_assembly(vo_clips=[_vo_clip(20000)]), _VO_SCRIPT,
                         {"candidateSegments": []}, _VO_CLIPS, shot)
        assert (vo[0]["start"], vo[0]["end"]) == (5000, 25000)
        _assert_gapless(v1, 30000)
        # Head and tail are B-roll cover (nats at reduced gain), no VO there.
        assert all(c.get("brollCover") for c in v1)
        assert min(c["start"] for c in v1) == 0
        assert max(c["end"] for c in v1) == 30000

    def test_vosot_sot_is_centered_with_cover_head_and_tail(self):
        shot = profiles.get_profile("vosot")["shot"]
        v1, _ = _layout(_assembly(v1_clips=[_sot_clip(10000)]), _SOT_SCRIPT,
                        _SOT_SOURCE, {}, shot)
        sot = next(c for c in v1 if c["mimirItemId"] == "sot-0")
        assert (sot["start"], sot["end"]) == (10000, 20000)
        _assert_gapless(v1, 30000)
        assert all(c.get("brollCover") for c in v1 if c is not sot)

    def test_narrative_longer_than_target_is_unchanged(self):
        # Run B in the issue: 36 s of VO against a 30 s target. No head pad,
        # no clipping; V1 runs to the end of the VO as before.
        shot = profiles.get_profile("ai-vo")["shot"]
        v1, vo = _layout(_assembly(vo_clips=[_vo_clip(36000)]), _VO_SCRIPT,
                         {"candidateSegments": []},
                         {"0": {"mimirItemId": "vo-0", "durationMs": 36000}}, shot)
        assert (vo[0]["start"], vo[0]["end"]) == (0, 36000)
        _assert_gapless(v1, 36000)

    def test_package_narrative_is_not_centred_and_pads_to_the_floor(self):
        # Package (90 s target) does not centre the narrative (#34 is
        # short-form only): VO from 0, as in the pre-#34 layout. A narrative
        # under the 67.5 s floor gets trailing cover to 68 s (#78).
        shot = profiles.get_profile("package")["shot"]
        assert shot["target_video_duration_s"] > 30
        with_pkg = _layout(_assembly(vo_clips=[_vo_clip(20000)]), _VO_SCRIPT,
                           {"candidateSegments": []}, _VO_CLIPS, shot)
        legacy_asm = _assembly(vo_clips=[_vo_clip(20000)])
        rca._normalize_primary_sequence(legacy_asm, _VO_SCRIPT,
                                        {"candidateSegments": []}, _VO_CLIPS)
        legacy_vo = legacy_asm["sequenceDetails"]["tracks"][2]["clips"]
        v1, vo = with_pkg
        assert (vo[0]["start"], vo[0]["end"]) == (0, 20000)
        assert vo[0]["start"] == legacy_vo[0]["start"]
        _assert_gapless(v1, 68000)

    def test_short_form_target_helper(self):
        assert rca._short_form_target_ms(profiles.get_profile("ai-vo")["shot"]) == 30000
        assert rca._short_form_target_ms(profiles.get_profile("vo")["shot"]) == 30000
        assert rca._short_form_target_ms(profiles.get_profile("package")["shot"]) == 0
        assert rca._short_form_target_ms(None) == 0


class _FakeAgent:
    payload = ""

    def __init__(self, *a, **k):
        pass

    def __call__(self, _msg):
        return "```json\n" + _FakeAgent.payload + "\n```"


class TestReportedDuration:
    def _run(self, shot):
        _FakeAgent.payload = json.dumps(_assembly(vo_clips=[_vo_clip(20000)]))
        with patch("rough_cut_agent.Agent", _FakeAgent), \
             patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
             patch("rough_cut_agent.boto3.client", side_effect=_fake_clients()), \
             patch("rough_cut_agent._load_stability_cache", return_value={}), \
             patch("rough_cut_agent.create_timeline", return_value=json.dumps({"id": "tl-1"})), \
             patch("rough_cut_agent.update_story_status"), \
             patch("rough_cut_agent.send_task_success") as success, \
             patch("rough_cut_agent._save_artifact"):
            result = rca.run_timeline_assembly(
                script_analysis=_VO_SCRIPT,
                source_material={"candidateSegments": [], "gaps": []},
                enriched_assets=_ENRICHED,
                story_id="STR-TEST", story_title="Test", task_token="",
                vo_clips=_VO_CLIPS, shot_config=shot,
            )
        return result, success.call_args.kwargs["summary"]

    def test_total_duration_is_built_length_for_short_form(self):
        # The model claimed 32 000 ms; the built AI-VO timeline is 30 000 ms.
        result, sent = self._run(profiles.get_profile("ai-vo")["shot"])
        assert result["summary"]["totalDurationMs"] == 30000
        assert sent["totalDurationMs"] == 30000

    def test_total_duration_is_built_length_for_package(self):
        result, _ = self._run(profiles.get_profile("package")["shot"])
        assert result["summary"]["totalDurationMs"] == 68000
