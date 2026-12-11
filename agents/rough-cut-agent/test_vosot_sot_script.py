"""VOSOT always writes the "<story> - VOSOT SOT" script instance.

Claude Sonnet 5.5 and Haiku 5.5 parsed a VO-only script into VO sections
only (pkg_vo/pkg_vo/live_tag and pkg_vo/pkg_vo in the dry runs), so the SOT
instance was skipped although _ensure_soundbite put a soundbite on V1. Stage 4
now scripts the soundbite(s) on the built V1 when Script Analysis wrote no
pkg_sot section. Sonnet 4.6's shape (pkg_sot sections parsed) is unchanged, as
are VO, AI VO and Package. No AWS or model calls: every stage and the
transcript read are mocked.
"""
import json
import os
from unittest.mock import MagicMock, patch

import pytest

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("VECTOR_BUCKET_NAME", "fake-bucket")
os.environ.setdefault("VECTOR_INDEX_NAME", "fake-index")

import rough_cut_agent as rca  # noqa: E402


def _sec(order, kind, content="text", **extra):
    return {"sectionType": kind, "content": f"{kind} {content} {order}", "orderIndex": order,
            "estimatedDurationMs": 5000, **extra}


# Captured section shapes (dry runs 2026-12-11, VERO BEACH MURDER, VOSOT).
_SONNET55 = [_sec(0, "pkg_vo"), _sec(1, "pkg_vo"), _sec(2, "live_tag")]
_HAIKU55_R2 = [_sec(0, "pkg_vo"), _sec(1, "pkg_vo")]
_SONNET46 = [_sec(0, "anchor_intro"), _sec(1, "pkg_vo"),
             _sec(2, "pkg_sot", speaker="Neighbor", quotedText="I just can't believe it."),
             _sec(3, "pkg_vo"),
             _sec(4, "pkg_sot", speaker="Neighbor", quotedText="She was a kindly woman."),
             _sec(5, "live_tag"), _sec(6, "anchor_intro")]


def _analysis(sections):
    return {"scriptFormat": "broadcast_script", "parsedSections": [dict(s) for s in sections],
            "soundbites": [], "interviewSegments": [], "voiceOverSections": []}


# V1 as built in sonnet55-vosot-r1: cover, one pool soundbite (51390-61366 ms
# of the interview), cover.
def _timeline():
    cover = lambda s, e, mid: {"mimirItemId": mid, "start": s, "end": e, "duration": e - s,
                               "inPoint": 0, "outPoint": e - s, "brollCover": True}
    return {"timelineItemId": "tl-1", "summary": {}, "sequenceDetails": {"tracks": [
        {"id": 1, "clips": [cover(0, 10012, "cover-1"),
                            {"mimirItemId": "interview", "start": 10012, "end": 19988,
                             "duration": 9976, "inPoint": 51390, "outPoint": 61366},
                            cover(19988, 30000, "cover-2")]},
        {"id": 2, "clips": []}, {"id": 3, "clips": []}, {"id": 4, "clips": []}]}}


_INTERVIEW = {"fullTranscript": "x", "sentences": [
    {"text": "What did you see?", "startTime": 49.0, "endTime": 51.2},
    {"text": "There were cruisers everywhere.", "startTime": 51.39, "endTime": 55.0},
    {"text": "Deputies had their guns drawn.", "startTime": 55.0, "endTime": 61.2},
    {"text": "It was frightening.", "startTime": 61.2, "endTime": 63.0},
]}


def _run(rough_cut_type, sections, transcripts=None):
    patches = {
        "run_script_analysis": MagicMock(return_value=_analysis(sections)),
        "run_source_material": MagicMock(return_value={"candidateSegments": [], "gaps": []}),
        "_detect_reporter_vo": MagicMock(return_value={}),
        "_synthesize_voiceovers": MagicMock(return_value={}),
        "_gather_model_knowledge": MagicMock(return_value=""),
        "_synthesize_script_from_transcripts": MagicMock(return_value="a synthesized script"),
        "run_timeline_assembly": MagicMock(return_value=_timeline()),
        "create_or_update_linear_instance": MagicMock(
            return_value=json.dumps({"instanceId": "INS-1", "status": "success"})),
        "_save_artifact": MagicMock(),
        "_staged_transcript": MagicMock(side_effect=lambda mid: (transcripts or {}).get(mid, {})),
    }
    payload = {"task_token": "", "roughCutType": rough_cut_type, "storyContext": {
        "story": {"mId": "STR-1", "mTitle": "Story", "mSyncProviders": []},
        "assets": [{"mimirItemId": "interview", "itemType": "video", "hasEmbeddings": True}],
        "instances": [], "notes": []}}
    with patch.multiple("rough_cut_agent", **patches):
        rca.invoke(payload)
    return {c.kwargs["instance_title"]: json.loads(c.kwargs["script_sections_json"])
            for c in patches["create_or_update_linear_instance"].call_args_list}, patches


class TestClaude5Shapes:
    @pytest.mark.parametrize("shape", [_SONNET55, _HAIKU55_R2], ids=["vo-vo-live_tag", "vo-vo"])
    def test_sot_instance_scripts_the_timeline_soundbite(self, shape):
        written, _ = _run("vosot", shape, {"interview": _INTERVIEW})
        assert list(written) == ["Story - VOSOT VO", "Story - VOSOT SOT"]
        assert written["Story - VOSOT SOT"] == [{
            "type": "pkg", "label": "SOT:",
            "text": "There were cruisers everywhere. Deputies had their guns drawn."}]
        # The VO instance is what it was before.
        assert written["Story - VOSOT VO"] == rca._build_script_sections_from_analysis(
            _analysis(shape))

    def test_without_a_transcript_the_sot_names_its_in_and_out(self):
        written, _ = _run("vosot", _SONNET55)
        assert written["Story - VOSOT SOT"] == [{
            "type": "pkg", "label": "SOT:", "text": "Soundbite 0:51-1:01 of the source clip"}]

    def test_supers_only_still_get_the_soundbite(self):
        shape = _HAIKU55_R2 + [_sec(2, "super", "lower third")]
        sot = _run("vosot", shape, {"interview": _INTERVIEW})[0]["Story - VOSOT SOT"]
        assert [s["label"] for s in sot] == ["SOT:", "SUPER:"]


class TestUnchanged:
    def test_sonnet46_shape_writes_the_parsed_sots_only(self):
        written, patches = _run("vosot", _SONNET46, {"interview": _INTERVIEW})
        assert written["Story - VOSOT SOT"] == [
            {"type": "pkg", "label": "SOT (Neighbor):", "text": "I just can't believe it."},
            {"type": "pkg", "label": "SOT (Neighbor):", "text": "She was a kindly woman."}]
        patches["_staged_transcript"].assert_not_called()

    @pytest.mark.parametrize("rough_cut_type, suffix", [
        ("vo", "VO"), ("ai-vo", "AI VO"), ("package", "Package")])
    def test_other_profiles_write_one_instance_from_the_analysis(self, rough_cut_type, suffix):
        shape = _HAIKU55_R2 if rough_cut_type != "package" else _SONNET46
        written, _ = _run(rough_cut_type, shape, {"interview": _INTERVIEW})
        expected = rca._build_script_sections_from_analysis(_analysis(shape))
        if rough_cut_type in ("vo", "ai-vo"):
            # VO-only profiles drop SOT sections before Stage 4, as before.
            expected = [s for s in expected if not s["label"].startswith("SOT")]
        assert written == {f"Story - {suffix}": expected}


class TestSentenceOverlap:
    def test_edge_sentences_count_only_when_half_inside(self):
        seq = {"tracks": [{"id": 1, "clips": [
            {"mimirItemId": "interview", "start": 0, "end": 5000,
             "inPoint": 50000, "outPoint": 60000}]}]}
        with patch.object(rca, "_staged_transcript", return_value=_INTERVIEW):
            sections = rca._sot_sections_from_timeline(seq)
        # "What did you see?" ends 1.2 s inside (>= 500 ms): kept.
        # "Deputies had their guns drawn." is 5 of 6.2 s inside: kept.
        # "It was frightening." starts after the out-point: dropped.
        assert sections[0]["text"] == ("What did you see? There were cruisers everywhere. "
                                       "Deputies had their guns drawn.")

    def test_a_sentence_cut_by_the_out_point_keeps_only_the_words_played(self):
        # Captured shape (sonnet55-vosot-r1): a 14.2 s sentence trimmed to a
        # 9,976 ms bite at a word end.
        words = "one two three four five six seven".split()
        transcript = {"sentences": [{"text": "One two three four five six seven.",
                                     "startTime": 51.39, "endTime": 65.58, "words": [
            {"word": w, "startTime": 51.39 + 2 * i, "endTime": 51.39 + 2 * i + 1.9}
            for i, w in enumerate(words)]}]}
        seq = {"tracks": [{"id": 1, "clips": [
            {"mimirItemId": "interview", "start": 0, "end": 9976,
             "inPoint": 51390, "outPoint": 61366}]}]}
        with patch.object(rca, "_staged_transcript", return_value=transcript):
            assert rca._sot_sections_from_timeline(seq)[0]["text"] == "one two three four five"

    def test_cover_only_v1_gives_no_section(self):
        seq = {"tracks": [{"id": 1, "clips": [
            {"mimirItemId": "c", "start": 0, "end": 5000, "brollCover": True}]}]}
        assert rca._sot_sections_from_timeline(seq) == []
        assert rca._sot_sections_from_timeline(None) == []
