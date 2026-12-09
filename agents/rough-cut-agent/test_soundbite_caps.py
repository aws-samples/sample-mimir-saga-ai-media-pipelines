"""Soundbite caps per profile (#13, #29).

VOSOT keeps one bite of at most 10 s, so the cut stays at its 30 s target.
Package keeps soundbites to at most half of V1 and V1 inside the target
tolerance, dropping the lowest-ranked bites first. Bites are trimmed at
transcript sentence (else word) boundaries, else frame-snapped. VO and AI VO
have no caps. No AWS or model calls: S3, the vector index, Bedrock and Mimir
are mocked.
"""
import json
import os
from unittest.mock import MagicMock, patch

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("VECTOR_BUCKET_NAME", "fake-bucket")
os.environ.setdefault("VECTOR_INDEX_NAME", "fake-index")

import profiles  # noqa: E402
import rough_cut_agent as rca  # noqa: E402
from test_pool_soundbite import _clients, transcript  # noqa: E402

VOSOT = profiles.get_profile("vosot")["shot"]
PACKAGE = profiles.get_profile("package")["shot"]


def _clip(item, in_ms, out_ms, start=0):
    return {"mimirItemId": item, "inPoint": in_ms, "outPoint": out_ms,
            "start": start, "end": start + out_ms - in_ms, "duration": out_ms - in_ms}


def _asm(v1=(), a1=()):
    return {"summary": {"clipCount": 0, "totalDurationMs": 0, "trackCount": 4},
            "sequenceDetails": {"tracks": [
                {"id": 1, "name": "V1", "mediaType": "video", "clips": list(v1)},
                {"id": 2, "name": "V2", "mediaType": "video", "clips": []},
                {"id": 3, "name": "A1 - Voice-over", "mediaType": "audio", "clips": list(a1)},
                {"id": 4, "name": "A2", "mediaType": "audio", "clips": []},
            ]}}


def _sm(*cands):
    """Source Material with one pkg_sot section per candidate."""
    return {"candidateSegments": [
        {"scriptSection": f"pkg_sot_{i}", "candidates": [
            {"mimirItemId": item, "inPointMs": 0, "outPointMs": 10000,
             "matchConfidence": conf, "relevanceScore": rel}]}
        for i, (item, conf, rel) in enumerate(cands)], "gaps": [], "coveragePercentage": 100}


def _v1(assembly):
    return next(t for t in assembly["sequenceDetails"]["tracks"] if t["id"] == 1)["clips"]


def _ms(clips):
    return sum(c["duration"] for c in clips)


class TestProfileCaps:
    def test_caps_live_in_the_profile_config(self):
        assert (VOSOT["max_soundbite_count"], VOSOT["max_soundbite_s"]) == (1, 10)
        assert PACKAGE["max_soundbite_share"] == 0.5
        assert PACKAGE["length_tolerance"] == 0.25
        for name in ("vo", "ai-vo"):
            shot = profiles.get_profile(name)["shot"]
            assert not (shot["max_soundbite_count"] or shot["max_soundbite_s"]
                        or shot["max_soundbite_share"])

    def test_vo_and_ai_vo_are_unchanged(self):
        for name in ("vo", "ai-vo"):
            v1 = [_clip("a", 0, 40000)]
            asm = _asm(v1=v1)
            assert rca._cap_soundbites(asm, _sm(("a", "high", 1)),
                                       profiles.get_profile(name)["shot"]) is None
            assert _v1(asm) == [_clip("a", 0, 40000)]


class TestTrim:
    def test_ends_at_the_last_sentence_that_fits(self, monkeypatch):
        monkeypatch.setenv("TRANSCRIPT_STAGING_BUCKET", "staging")
        t = transcript([("First answer here.", 0.0, 4.2), ("Second answer here.", 4.2, 8.6),
                        ("Third answer runs long.", 8.6, 14.0)])
        clip = _clip("i", 0, 14000, start=500)
        with patch("rough_cut_agent.boto3.client", side_effect=_clients({"i": t})):
            assert rca._trim_soundbite(clip, 10000, 3000)
        assert clip["outPoint"] == rca._frame_floor_ms(8600) <= 8600
        assert clip["end"] == 500 + clip["duration"]

    def test_without_a_transcript_it_is_frame_snapped(self, monkeypatch):
        monkeypatch.delenv("TRANSCRIPT_STAGING_BUCKET", raising=False)
        clip = _clip("i", 2000, 30000)
        rca._trim_soundbite(clip, 10000, 3000)
        # 299 frames at 29.97 fps, the most that fits in 10 s.
        assert clip["duration"] == 9976 and clip["outPoint"] == 11976

    def test_short_clip_is_left_alone(self):
        clip = _clip("i", 0, 8000)
        assert not rca._trim_soundbite(clip, 10000, 3000)
        assert clip["outPoint"] == 8000


class TestPackageShare:
    def test_five_sots_drop_the_lowest_ranked(self):
        # #29: 60 s of VO and five 15 s bites (55% share, 135 s V1).
        cands = [("s-high", "high", 0.9), ("s-med", "medium", 0.8), ("s-low", "low", 0.9),
                 ("s-med2", "medium", 0.5), ("s-none", None, 0.1)]
        v1 = [_clip(item, 0, 15000, start=i * 15000) for i, (item, _, _) in enumerate(cands)]
        a1 = [_clip(f"vo-{i}", 0, 20000) for i in range(3)]
        asm = _asm(v1=v1, a1=a1)
        rca._cap_soundbites(asm, _sm(*cands), PACKAGE)
        kept = _v1(asm)
        assert "s-none" not in [c["mimirItemId"] for c in kept]
        assert [c["mimirItemId"] for c in kept][:3] == ["s-high", "s-med", "s-low"]
        sot_ms = _ms(kept)
        assert sot_ms / (sot_ms + 60000) <= 0.5
        assert 67500 <= sot_ms + 60000 <= 112500

    def test_84_percent_soundbite_package_is_capped(self):
        # 105 s of bites over 20 s of VO: 84% soundbite.
        cands = [(f"s{i}", "high", 1 - i / 10) for i in range(5)]
        v1 = [_clip(item, 0, 21000, start=i * 21000) for i, (item, _, _) in enumerate(cands)]
        a1 = [_clip("vo-0", 0, 10000), _clip("vo-1", 0, 10000)]
        asm = _asm(v1=v1, a1=a1)
        before, after = rca._cap_soundbites(asm, _sm(*cands), PACKAGE)
        assert before == (5, 105000)
        sot_ms = _ms(_v1(asm))
        assert after[1] == sot_ms and sot_ms / (sot_ms + 20000) <= 0.5
        assert [c["mimirItemId"] for c in _v1(asm)] == ["s0"]

    def test_without_ai_voice_only_the_length_limit_applies(self):
        v1 = [_clip(f"s{i}", 0, 30000, start=i * 30000) for i in range(5)]
        asm = _asm(v1=v1)
        rca._cap_soundbites(asm, _sm(*[(f"s{i}", "high", 1) for i in range(5)]), PACKAGE)
        assert _ms(_v1(asm)) <= 112500
        assert len(_v1(asm)) == 4  # 3 whole bites + one trimmed to the 22.5 s left

    def test_best_bite_always_stays(self):
        # VO alone is over the length limit: no budget, the best bite is kept short.
        v1 = [_clip("s0", 0, 20000), _clip("s1", 0, 20000, start=20000)]
        a1 = [_clip("vo", 0, 120000)]
        asm = _asm(v1=v1, a1=a1)
        rca._cap_soundbites(asm, _sm(("s1", "high", 1), ("s0", "low", 1)), PACKAGE)
        assert [c["mimirItemId"] for c in _v1(asm)] == ["s1"]
        assert _v1(asm)[0]["duration"] <= 3000


# --- the 94 s VOSOT, end to end through run_timeline_assembly -------------

_SCRIPT = {"parsedSections": [
    {"sectionType": "pkg_vo", "content": "vo", "orderIndex": 0, "estimatedDurationMs": 10000},
] + [{"sectionType": "pkg_sot", "content": f"quote {i}", "orderIndex": i + 1,
      "estimatedDurationMs": 13000} for i in range(6)]}


class _FakeAgent:
    payload = ""

    def __init__(self, *a, **k):
        pass

    def __call__(self, _msg):
        return "```json\n" + _FakeAgent.payload + "\n```"


def test_94s_vosot_is_trimmed_to_one_capped_bite(monkeypatch):
    monkeypatch.setenv("TRANSCRIPT_STAGING_BUCKET", "staging")
    # Six bites from one 1,100-word interview, 79 s of soundbite (the 94 s shape).
    interview = transcript([(f"Answer number {n} " + " ".join(["word"] * 14), n * 4.0, n * 4.0 + 4.0)
                            for n in range(60)])
    bites = [_clip("interview", i * 13000, i * 13000 + 13200, start=i * 13200) for i in range(6)]
    _FakeAgent.payload = json.dumps(_asm(v1=bites))
    source = {"candidateSegments": [
        {"scriptSection": f"pkg_sot_{i + 1}", "candidates": [
            {"mimirItemId": "interview", "inPointMs": i * 13000, "outPointMs": i * 13000 + 13200,
             "matchConfidence": "high", "relevanceScore": 0.9}]} for i in range(6)],
        "gaps": [], "coveragePercentage": 100}
    enriched = [{"mimirItemId": "interview", "itemType": "video", "hasEmbeddings": True}] + [
        {"mimirItemId": f"c{i}", "itemType": "video", "hasEmbeddings": True} for i in range(20)]
    with patch("rough_cut_agent.Agent", _FakeAgent), \
         patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
         patch("rough_cut_agent.boto3.client", side_effect=_clients({"interview": interview})), \
         patch("rough_cut_agent._load_stability_cache", return_value={}), \
         patch("rough_cut_agent.create_timeline", return_value=json.dumps({"id": "tl-1"})), \
         patch("rough_cut_agent.update_story_status"), \
         patch("rough_cut_agent.send_task_success"), \
         patch("rough_cut_agent.send_task_failure") as failure, \
         patch("rough_cut_agent._save_artifact"):
        result = rca.run_timeline_assembly(
            script_analysis=_SCRIPT, source_material=source, enriched_assets=enriched,
            story_id="STR-TEST", story_title="Test", task_token="tok-cap",
            shot_config=VOSOT, synthesize_voiceover=False, timeline_label="VOSOT",
            require_soundbite=True, include_sot=True)
    failure.assert_not_called()
    v1 = sorted(_v1(result), key=lambda c: c["start"])
    sots = [c for c in v1 if not c.get("brollCover")]
    assert len(sots) == 1
    # The first bite, ending at the last whole sentence inside 10 s (8 s).
    assert (sots[0]["inPoint"], sots[0]["outPoint"]) == (0, rca._frame_floor_ms(8000))
    summary = result["summary"]
    assert summary["v1DurationMs"] == 30000
    assert summary["soundbiteCount"] == 1 and summary["soundbiteShare"] <= 0.34
    assert "v1-length-off-target" not in summary["warnings"]
