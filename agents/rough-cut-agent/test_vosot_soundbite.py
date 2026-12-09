"""VOSOT always carries a soundbite (#27).

When the model places no soundbite on V1, run_timeline_assembly inserts the
best Source Material candidate before the re-layout, so the cut is
cover / SOT / cover instead of a plain VO. With no candidate the run fails
with RoughCutNoSoundbite. No AWS or model calls: the vector index, Bedrock
and Mimir are mocked.
"""
import json
import os
from unittest.mock import MagicMock, patch

import pytest

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("VECTOR_BUCKET_NAME", "fake-bucket")
os.environ.setdefault("VECTOR_INDEX_NAME", "fake-index")

import profiles  # noqa: E402
import rough_cut_agent as rca  # noqa: E402

_VOSOT_SHOT = profiles.get_profile("vosot")["shot"]

_SCRIPT = {"parsedSections": [
    {"sectionType": "pkg_vo", "content": "vo before", "orderIndex": 0, "estimatedDurationMs": 10000},
    {"sectionType": "pkg_sot", "content": "a quote", "orderIndex": 1, "estimatedDurationMs": 8000},
    {"sectionType": "pkg_vo", "content": "vo after", "orderIndex": 2, "estimatedDurationMs": 10000},
]}


def _cand(item, in_ms, out_ms, confidence=None, relevance=0.5, **extra):
    c = {"mimirItemId": item, "inPointMs": in_ms, "outPointMs": out_ms,
         "relevanceScore": relevance, "trackPlacement": "v1_aroll", "audioType": "interview"}
    if confidence:
        c["matchConfidence"] = confidence
    c.update(extra)
    return c


def _source(*sot_candidates):
    return {"candidateSegments": [
        {"scriptSection": "pkg_vo_0", "candidates": [_cand("cover-1", 0, 5000)]},
        {"scriptSection": "pkg_sot_1", "candidates": list(sot_candidates)},
    ], "gaps": [], "coveragePercentage": 100}


def _empty_v1_assembly():
    return {
        "summary": {"clipCount": 0, "totalDurationMs": 30000, "trackCount": 4},
        "sequenceDetails": {"tracks": [
            {"id": 1, "name": "V1", "mediaType": "video", "clips": []},
            {"id": 2, "name": "V2", "mediaType": "video", "clips": []},
            {"id": 3, "name": "A1 - Voice-over", "mediaType": "audio", "clips": []},
            {"id": 4, "name": "A2", "mediaType": "audio", "clips": []},
        ]},
    }


_ENRICHED = [{"mimirItemId": f"c{i}", "itemType": "video", "hasEmbeddings": True} for i in range(20)]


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


def _run(source, require_soundbite=True, assembly=None, shot=_VOSOT_SHOT):
    _FakeAgent.payload = json.dumps(assembly or _empty_v1_assembly())
    with patch("rough_cut_agent.Agent", _FakeAgent), \
         patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
         patch("rough_cut_agent.boto3.client", side_effect=_fake_clients()), \
         patch("rough_cut_agent._load_stability_cache", return_value={}), \
         patch("rough_cut_agent.create_timeline", return_value=json.dumps({"id": "tl-1"})) as create, \
         patch("rough_cut_agent.update_story_status"), \
         patch("rough_cut_agent.send_task_success") as success, \
         patch("rough_cut_agent.send_task_failure") as failure, \
         patch("rough_cut_agent._save_artifact"):
        try:
            result = rca.run_timeline_assembly(
                script_analysis=_SCRIPT, source_material=source, enriched_assets=_ENRICHED,
                story_id="STR-TEST", story_title="Test", task_token="tok-vosot",
                shot_config=shot, synthesize_voiceover=False, timeline_label="VOSOT",
                require_soundbite=require_soundbite,
            )
        except rca.RoughCutQualityError as exc:
            result = exc
    return result, create, success, failure


def _v1(result):
    return sorted(next(t for t in result["sequenceDetails"]["tracks"] if t["id"] == 1)["clips"],
                  key=lambda c: c["start"])


def _assert_gapless(v1, end_ms):
    cursor = 0
    for c in v1:
        assert c["start"] == cursor, f"V1 gap at {cursor}-{c['start']}ms"
        cursor = c["end"]
    assert cursor == end_ms


class TestVosotSoundbiteInserted:
    def test_sot_candidates_but_none_placed_gets_a_soundbite(self):
        # The #27 case: Source Material matched a soundbite, the model left V1 empty.
        result, create, success, failure = _run(_source(_cand("sot-a", 4000, 12000, "high")))
        v1 = _v1(result)
        sots = [c for c in v1 if not c.get("brollCover")]
        assert len(sots) == 1
        sot = sots[0]
        assert sot["mimirItemId"] == "sot-a"
        assert (sot["inPoint"], sot["outPoint"]) == (4000, 12000)
        # Centred in the 30 s target, with B-roll cover before and after.
        assert (sot["start"], sot["end"]) == (11000, 19000)
        assert any(c.get("brollCover") and c["end"] <= 11000 for c in v1)
        assert any(c.get("brollCover") and c["start"] >= 19000 for c in v1)
        _assert_gapless(v1, 30000)
        create.assert_called_once()
        success.assert_called_once()
        failure.assert_not_called()

    def test_prefers_a_bite_that_leaves_room_for_the_vo_read(self):
        # 20 s high-confidence bite vs 8 s medium: the 8 s one leaves the
        # live read its ~20 s, so it wins.
        result, *_ = _run(_source(_cand("long-high", 0, 20000, "high", 0.9),
                                  _cand("short-medium", 1000, 9000, "medium", 0.4)))
        assert [c["mimirItemId"] for c in _v1(result) if not c.get("brollCover")] == ["short-medium"]

    def test_confidence_then_relevance_break_ties(self):
        clip = rca._ensure_soundbite(_empty_v1_assembly(), _source(
            _cand("low", 0, 6000, "low", 0.99),
            _cand("high-less-relevant", 0, 6000, "high", 0.2),
            _cand("high-more-relevant", 0, 6000, "high", 0.8),
        ), _VOSOT_SHOT)
        assert clip["mimirItemId"] == "high-more-relevant"

    def test_overlong_bites_fall_back_to_the_shortest(self):
        clip = rca._ensure_soundbite(_empty_v1_assembly(), _source(
            _cand("sixty", 0, 60000, "high"), _cand("forty", 0, 40000, "low"),
        ), _VOSOT_SHOT)
        assert clip["mimirItemId"] == "forty"

    def test_broll_candidates_in_a_sot_section_are_not_soundbites(self):
        source = _source(_cand("broll-1", 0, 5000, assetType="broll", trackPlacement="v2_broll"),
                         _cand("sot-a", 2000, 9000, "high"))
        clip = rca._ensure_soundbite(_empty_v1_assembly(), source, _VOSOT_SHOT)
        assert clip["mimirItemId"] == "sot-a"

    def test_model_placed_soundbite_is_left_alone(self):
        assembly = _empty_v1_assembly()
        placed = {"mimirItemId": "sot-a", "start": 0, "end": 5000, "duration": 5000,
                  "inPoint": 1000, "outPoint": 6000}
        assembly["sequenceDetails"]["tracks"][0]["clips"] = [dict(placed)]
        assert rca._ensure_soundbite(assembly, _source(_cand("sot-a", 0, 9000, "high"),
                                                       _cand("sot-b", 0, 4000, "high")),
                                     _VOSOT_SHOT) is None
        assert assembly["sequenceDetails"]["tracks"][0]["clips"] == [placed]

    def test_model_placed_soundbite_without_candidate_points_is_left_alone(self):
        # The model placed the clip from a candidate that has no in/out points:
        # still a soundbite, so no insert and no RoughCutNoSoundbite.
        assembly = _empty_v1_assembly()
        assembly["sequenceDetails"]["tracks"][0]["clips"] = [
            {"mimirItemId": "sot-a", "start": 0, "end": 5000, "inPoint": 0, "outPoint": 5000}]
        assert rca._ensure_soundbite(
            assembly, _source({"mimirItemId": "sot-a", "matchConfidence": "low"}), _VOSOT_SHOT) is None


class TestVosotNoCandidates:
    def test_no_sot_candidate_fails_with_named_error(self):
        source = {"candidateSegments": [
            {"scriptSection": "pkg_vo_0", "candidates": [_cand("cover-1", 0, 5000)]},
        ], "gaps": [{"scriptSection": "pkg_sot_1", "unmatchedContent": "a quote"}]}
        result, create, success, failure = _run(source)
        assert isinstance(result, rca.RoughCutNoSoundbite)
        create.assert_not_called()
        success.assert_not_called()
        failure.assert_called_once()
        assert failure.call_args.kwargs["error"] == "RoughCutNoSoundbite"
        assert failure.call_args.kwargs["task_token"] == "tok-vosot"

    def test_unusable_in_out_points_count_as_no_candidate(self):
        result, *_ = _run(_source(_cand("bad", 9000, 9000, "high"),
                                  {"mimirItemId": "no-points", "matchConfidence": "high"}))
        assert isinstance(result, rca.RoughCutNoSoundbite)

    def test_profiles_without_the_flag_keep_model_placement(self):
        # Package also includes SOT, but only VOSOT requires a soundbite here.
        result, create, success, failure = _run(
            {"candidateSegments": [], "gaps": []}, require_soundbite=False,
            shot=profiles.get_profile("vo")["shot"])
        assert not isinstance(result, Exception)
        assert all(c.get("brollCover") for c in _v1(result))
        success.assert_called_once()


class TestInvokePassesTheFlag:
    @pytest.mark.parametrize("rough_cut_type, expected", [
        ("vosot", True), ("package", False), ("vo", False), ("ai-vo", False),
    ])
    def test_only_vosot_requires_a_soundbite(self, rough_cut_type, expected):
        assembly = MagicMock(return_value={"timelineItemId": "tl-1", "summary": {},
                                           "sequenceDetails": {"tracks": []}})
        payload = {
            "task_token": "", "roughCutType": rough_cut_type,
            "storyContext": {
                "story": {"mId": "STR-TEST", "mTitle": "Test Story", "mSyncProviders": []},
                "assets": [{"mimirItemId": "c0", "itemType": "video", "hasEmbeddings": True}],
                "instances": [], "notes": [],
            },
        }
        analysis = {"parsedSections": [{"sectionType": "pkg_vo", "content": "x", "orderIndex": 0}],
                    "soundbites": [], "interviewSegments": []}
        with patch.multiple(
                "rough_cut_agent",
                _gather_model_knowledge=MagicMock(return_value=""),
                _synthesize_script_from_transcripts=MagicMock(return_value="a script"),
                run_script_analysis=MagicMock(return_value=analysis),
                run_source_material=MagicMock(return_value={"candidateSegments": [], "gaps": []}),
                _detect_reporter_vo=MagicMock(return_value={}),
                _synthesize_voiceovers=MagicMock(return_value={}),
                run_timeline_assembly=assembly,
                create_or_update_linear_instance=MagicMock(return_value=json.dumps({"status": "success"})),
                _save_artifact=MagicMock()):
            rca.invoke(payload)
        assert assembly.call_args.kwargs["require_soundbite"] is expected
