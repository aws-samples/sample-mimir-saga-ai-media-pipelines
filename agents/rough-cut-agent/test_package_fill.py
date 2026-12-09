"""Package fill and length (issue #78).

A Package V1 must reach a gapless length of at least the floor (67.5 s for the
90 s target, padded to 68 s) whenever the story has any usable video: a spent
B-roll pool reuses the rest of a window, then repeats windows, before leaving
a gap. A2 stays inside V1 and the reported length is the V1 length.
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

PACKAGE = profiles.get_profile("package")["shot"]


def _gapless_end(clips):
    cursor = 0
    for c in sorted(clips, key=lambda c: c["start"]):
        assert c["start"] == cursor, f"V1 gap at {cursor}-{c['start']}ms"
        assert c["end"] > c["start"]
        cursor = c["end"]
    return cursor


def _window(item, seg, start_s, end_s):
    return {"itemId": item, "segmentIndex": seg, "startTimeSeconds": start_s,
            "endTimeSeconds": end_s, "distance": 0.1}


class TestFillSpansReuse:
    def test_pool_smaller_than_span_reuses_windows_without_a_gap(self):
        # 3 windows of 10 s, cut in 4 s shots, cannot fill 60 s once.
        pool = [_window(f"i{k}", 0, 0.0, 10.0) for k in range(3)]
        filled = rca._fill_spans([(0, 60000)], pool, set(), broll_cover=True,
                                 min_clip_ms=3000, target_clip_ms=4000, max_clip_ms=5000)
        assert _gapless_end(filled) == 60000
        assert all(c["outPoint"] - c["inPoint"] == c["duration"] for c in filled)
        # The rest of each window is cut (new in-points) before any repeat.
        first_three = filled[:3]
        assert {c["inPoint"] for c in first_three} == {0}
        assert filled[3]["inPoint"] > 0
        # Every shot stays inside its 10 s source window.
        assert all(c["outPoint"] <= 10000 for c in filled)

    def test_unused_pool_is_used_first_and_layout_unchanged_when_it_suffices(self):
        pool = [_window(f"i{k}", 0, 0.0, 10.0) for k in range(10)]
        filled = rca._fill_spans([(0, 20000)], pool, set(),
                                 min_clip_ms=3000, target_clip_ms=4000, max_clip_ms=5000)
        assert _gapless_end(filled) == 20000
        assert len({c["mimirItemId"] for c in filled}) == len(filled)
        assert all(c["inPoint"] == 0 for c in filled)

    def test_single_short_clip_fills_the_span(self):
        # One 2 s clip, under the 3 s minimum shot: still a gapless V1.
        pool = [_window("only", 0, 0.0, 2.0)]
        filled = rca._fill_spans([(0, 30000)], pool, set(), broll_cover=True,
                                 min_clip_ms=3000, target_clip_ms=4000, max_clip_ms=5000)
        assert _gapless_end(filled) == 30000
        assert {c["mimirItemId"] for c in filled} == {"only"}
        assert all(c["outPoint"] <= 2000 for c in filled)

    def test_empty_pool_still_leaves_the_gap(self):
        assert rca._fill_spans([(0, 10000)], [], set()) == []


class TestLengthFloor:
    def test_floor_values(self):
        assert rca._length_floor_ms(PACKAGE) == 68000
        assert rca._length_floor_ms(profiles.get_profile("vo")["shot"]) == 0
        assert rca._length_floor_ms(profiles.get_profile("ai-vo")["shot"]) == 0
        assert rca._length_floor_ms(None) == 0


# --- The 49-video story shape from the #78 smoke run -------------------------
# 49 clips of 5-20 s (plus a few long ones), all with embeddings; the vector
# query returned only 10 segments of up to 15 s. Narrative as in that run:
# soundbites at 0-8 s, 30.9-46.4 s and 74.8-84.5 s, VO in between.
_DURS_S = [5.3, 6.0, 6.2, 6.7, 6.8, 7.3, 7.3, 7.5, 7.7, 7.7, 8.2, 8.2, 8.3, 8.5,
           9.3, 9.5, 9.5, 9.5, 9.5, 10.8, 11.2, 12.0, 12.3, 12.5, 12.7, 12.8, 12.8,
           12.8, 13.0, 13.0, 14.0, 14.2, 14.7, 15.2, 17.2, 17.2, 17.5, 17.9, 19.9,
           20.4, 21.0, 24.7, 26.0, 34.4, 37.7, 73.1, 76.4, 172.5, 513.0]
_ENRICHED = [{"mimirItemId": f"v{i}", "itemType": "video", "hasEmbeddings": True}
             for i in range(len(_DURS_S))]


def _stability(with_maps=True):
    if not with_maps:
        return {}
    return {f"v{i}": {"durationMs": int(d * 1000),
                      "segments": [{"startMs": 0, "endMs": int(d * 1000), "label": "usable"}]}
            for i, d in enumerate(_DURS_S)}


def _clients(n_vectors=10):
    vectors = {"vectors": [
        {"metadata": {"itemId": f"v{40 + i % 9}", "segmentIndex": i,
                      "startTimeSeconds": 0, "endTimeSeconds": 15}, "distance": 0.01 * i}
        for i in range(n_vectors)]}
    s3v = MagicMock()
    s3v.query_vectors.return_value = vectors
    bedrock = MagicMock()
    bedrock.invoke_model.return_value = {
        "body": MagicMock(read=lambda: json.dumps({"embeddings": [{"embedding": [0.0] * 8}]}))}
    return lambda name, *a, **k: bedrock if name == "bedrock-runtime" else s3v


def _clip(start, end, item, in_ms=0, **extra):
    return dict({"mimirItemId": item, "start": start, "end": end, "duration": end - start,
                 "inPoint": in_ms, "outPoint": in_ms + end - start}, **extra)


def _round1_assembly():
    return {"summary": {"clipCount": 17, "totalDurationMs": 84507, "trackCount": 4},
            "sequenceDetails": {"tracks": [
                {"id": 1, "name": "V1", "mediaType": "video", "clips": [
                    _clip(0, 8000, "v0", 2000), _clip(30927, 46427, "v48", 218230),
                    _clip(74816, 84507, "v47", 15000)]},
                {"id": 2, "name": "V2", "mediaType": "video", "clips": []},
                {"id": 3, "name": "A1", "mediaType": "audio", "clips": [
                    _clip(8000, 30927, "vo-1", sourceType="audio-only"),
                    _clip(46427, 63930, "vo-3", sourceType="audio-only"),
                    _clip(63930, 68281, "vo-4", sourceType="audio-only"),
                    _clip(68281, 74816, "vo-6", sourceType="audio-only")]},
                {"id": 4, "name": "A2", "mediaType": "audio", "clips": []},
            ]}}


def _rebuild(assembly, stability, n_vectors=10):
    with patch("rough_cut_agent.boto3.client", side_effect=_clients(n_vectors)), \
         patch("rough_cut_agent._load_stability_cache", return_value=stability):
        rca._rebuild_broll_tracks(assembly, _ENRICHED, {"parsedSections": []}, PACKAGE)
    return {t["id"]: t["clips"] for t in assembly["sequenceDetails"]["tracks"]}


class TestPackageFill49Videos:
    def test_v1_is_gapless_with_stability_top_up(self):
        tracks = _rebuild(_round1_assembly(), _stability())
        assert _gapless_end(tracks[1]) == 84507
        cover = [c for c in tracks[1] if c.get("brollCover")]
        # The top-up brings in clips the 10-segment query missed.
        assert len({c["mimirItemId"] for c in cover}) > 9

    def test_v1_is_gapless_from_reuse_alone(self):
        # No stability maps, so nothing to top up: the 10 query segments are
        # cut again at new in-points.
        tracks = _rebuild(_round1_assembly(), _stability(False))
        assert _gapless_end(tracks[1]) == 84507

    def test_failed_query_still_covers_v1_from_the_story_clips(self):
        tracks = _rebuild(_round1_assembly(), _stability(), n_vectors=0)
        assert _gapless_end(tracks[1]) == 84507

    def test_short_narrative_reaches_the_floor(self):
        asm = _round1_assembly()
        v1, a1 = asm["sequenceDetails"]["tracks"][0], asm["sequenceDetails"]["tracks"][2]
        v1["clips"] = v1["clips"][:2]          # narrative ends at 74 816 ms...
        a1["clips"] = a1["clips"][:2]          # ...then 63 930 ms: under the floor
        tracks = _rebuild(asm, _stability())
        assert _gapless_end(tracks[1]) == 68000
        assert max(c["end"] for c in tracks[3]) <= 68000


# --- Round 2 shape: A2 ran to 217 s on a 91.7 s V1 ---------------------------

class _FakeAgent:
    payload = ""

    def __init__(self, *a, **k):
        pass

    def __call__(self, _msg):
        return "```json\n" + _FakeAgent.payload + "\n```"


def _round2_assembly():
    asm = _round1_assembly()
    # The model's soundbite audio on A2, at positions the re-layout no longer
    # uses, plus one quiet nats clip that runs past the end of V1.
    asm["sequenceDetails"]["tracks"][3]["clips"] = [
        _clip(28671, 173571, "v48", 217760), _clip(189298, 217298, "v47", 15000),
        _clip(80000, 95000, "v3")]
    return asm


def _run_assembly(assembly):
    _FakeAgent.payload = json.dumps(assembly)
    with patch("rough_cut_agent.Agent", _FakeAgent), \
         patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
         patch("rough_cut_agent.boto3.client", side_effect=_clients()), \
         patch("rough_cut_agent._load_stability_cache", return_value=_stability()), \
         patch("rough_cut_agent.create_timeline", return_value=json.dumps({"id": "tl-1"})), \
         patch("rough_cut_agent.update_story_status"), \
         patch("rough_cut_agent._post_story_note"), \
         patch("rough_cut_agent.send_task_success") as success, \
         patch("rough_cut_agent._save_artifact"):
        result = rca.run_timeline_assembly(
            script_analysis={"parsedSections": []},
            source_material={"candidateSegments": [], "gaps": []},
            enriched_assets=_ENRICHED, story_id="STR-TEST", story_title="Test",
            task_token="", vo_clips={}, shot_config=PACKAGE,
            synthesize_voiceover=True, include_sot=True)
    return result, success.call_args.kwargs["summary"]


class TestAudioInsideV1:
    def test_no_track_runs_past_v1_and_length_matches_v1(self):
        result, sent = _run_assembly(_round2_assembly())
        tracks = {t["id"]: t["clips"] for t in result["sequenceDetails"]["tracks"]}
        v1_end = _gapless_end(tracks[1])
        for tid in (2, 3, 4):
            assert all(c["end"] <= v1_end for c in tracks[tid]), tid
        # Soundbite audio plays from V1; only the quiet nats clip stays, trimmed.
        assert [c["mimirItemId"] for c in tracks[4]] == ["v3"]
        assert tracks[4][0]["outPoint"] - tracks[4][0]["inPoint"] == tracks[4][0]["duration"]
        for summary in (result["summary"], sent):
            assert summary["totalDurationMs"] == summary["v1DurationMs"] == v1_end
            assert "audio-past-v1" not in summary["warnings"]
            assert "v1-not-gapless" not in summary["warnings"]

    def test_fit_a2_drops_clips_after_v1(self):
        asm = {"sequenceDetails": {"tracks": [
            {"id": 1, "clips": [_clip(0, 10000, "s", brollCover=True)]},
            {"id": 4, "clips": [_clip(12000, 15000, "n")]}]}}
        assert rca._fit_a2(asm) == 1
        assert asm["sequenceDetails"]["tracks"][1]["clips"] == []
