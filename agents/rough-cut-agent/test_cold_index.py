"""A story's first rough cut on a cold vector index.

GatherStoryContext sets hasEmbeddings before EnsureEmbeddings embeds the
story's clips, so in the msaitf round-1 smoke every clip reached the agent with
hasEmbeddings false: the agent skipped every vector search and VO, AI VO and
Package failed RoughCutNoVideo (VOSOT came out 19.7 s with a gap).
invoke-rough-cut-agent now marks the clips embedded in the run
(embeddedThisRun); these tests cover the agent side: cold story, a slow index,
and a story with no usable video.
No AWS or model calls: the vector index, Bedrock and S3 are mocked.
"""
import json
import os
from unittest.mock import MagicMock, patch

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("VECTOR_BUCKET_NAME", "fake-bucket")
os.environ.setdefault("VECTOR_INDEX_NAME", "fake-index")

import pytest  # noqa: E402

import profiles  # noqa: E402
import rough_cut_agent as rca  # noqa: E402

PACKAGE = profiles.get_profile("package")["shot"]
VO = profiles.get_profile("vo")["shot"]
N = 12


def _assets(has_embeddings, fresh=False):
    return [dict({"mimirItemId": f"c{i}", "itemType": "video", "hasEmbeddings": has_embeddings},
                 **({"embeddedThisRun": True} if fresh else {}))
            for i in range(N)]


def _stability():
    return {f"c{i}": {"durationMs": 12000,
                      "segments": [{"startMs": 0, "endMs": 12000, "label": "usable"}]}
            for i in range(N)}


def _hits(n):
    return {"vectors": [{"metadata": {"itemId": f"c{i % N}", "segmentIndex": i,
                                      "startTimeSeconds": 0, "endTimeSeconds": 12},
                         "distance": 0.01 * i} for i in range(n)]}


def _clients(s3v):
    bedrock = MagicMock()
    bedrock.invoke_model.return_value = {
        "body": MagicMock(read=lambda: json.dumps({"embeddings": [{"embedding": [0.0] * 8}]}))}
    return lambda name, *a, **k: bedrock if name == "bedrock-runtime" else s3v


def _gapless_end(clips):
    cursor = 0
    for c in sorted(clips, key=lambda c: c["start"]):
        assert c["start"] == cursor, f"V1 gap at {cursor}-{c['start']}ms"
        cursor = c["end"]
    return cursor


def _assembly(a1_end_ms=0):
    a1 = [{"mimirItemId": "vo-1", "start": 0, "end": a1_end_ms, "duration": a1_end_ms,
           "inPoint": 0, "outPoint": a1_end_ms, "sourceType": "audio-only"}] if a1_end_ms else []
    return {"sequenceDetails": {"tracks": [
        {"id": 1, "name": "V1", "mediaType": "video", "clips": []},
        {"id": 2, "name": "V2", "mediaType": "video", "clips": []},
        {"id": 3, "name": "A1", "mediaType": "audio", "clips": a1},
        {"id": 4, "name": "A2", "mediaType": "audio", "clips": []}]}}


_VO_SCRIPT = {"parsedSections": [
    {"sectionType": "pkg_vo", "orderIndex": i, "content": f"line {i}", "estimatedDurationMs": 6000}
    for i in range(5)]}


def _rebuild(assets, s3v, shot, assembly, script=None, stability=None):
    with patch("rough_cut_agent.boto3.client", side_effect=_clients(s3v)), \
         patch("rough_cut_agent._load_stability_cache",
               return_value=_stability() if stability is None else stability), \
         patch("rough_cut_agent.time.sleep") as sleep:
        rca._reset_vector_retry_budget()
        rca._rebuild_broll_tracks(assembly, assets, script or {"parsedSections": []}, shot)
    return {t["id"]: t["clips"] for t in assembly["sequenceDetails"]["tracks"]}, sleep


class TestColdStory:
    """No embeddings before the run, all embedded during it."""

    def test_clips_marked_fresh_are_searched(self):
        s3v = MagicMock()
        s3v.query_vectors.return_value = _hits(40)
        tracks, sleep = _rebuild(_assets(True, fresh=True), s3v, PACKAGE, _assembly(70000))
        assert s3v.query_vectors.called
        assert _gapless_end(tracks[1]) >= 68000
        sleep.assert_not_called()  # a full answer is not retried

    def test_round1_shape_still_covers_v1_from_the_story_clips(self):
        # The input round 1 sent (every clip hasEmbeddings false): no vector
        # search, but V1 is covered from the clips instead of left empty.
        s3v = MagicMock()
        tracks, _ = _rebuild(_assets(False), s3v, PACKAGE, _assembly(70000))
        s3v.query_vectors.assert_not_called()
        assert _gapless_end(tracks[1]) >= 68000
        assert {c["mimirItemId"] for c in tracks[1]} <= {f"c{i}" for i in range(N)}

    def test_live_read_vo_round1_shape_is_not_empty(self):
        s3v = MagicMock()
        tracks, _ = _rebuild(_assets(False), s3v, VO, _assembly(), _VO_SCRIPT)
        assert _gapless_end(tracks[1]) == 30000

    def test_fresh_ids_are_the_clips_embedded_this_run(self):
        assets = _assets(True, fresh=True)[:2] + [{"mimirItemId": "warm", "hasEmbeddings": True}]
        assert rca._fresh_item_ids(assets) == {"c0", "c1"}


class TestSlowIndex:
    """The first query after embedding comes back short."""

    def _query(self, fresh, answers, topK=10, ids=None):
        s3v = MagicMock()
        s3v.query_vectors.side_effect = answers
        sleep = MagicMock()
        rca._reset_vector_retry_budget()
        resp = rca._query_vectors(s3v, fresh, sleep=sleep, topK=topK,
                                  filter={"itemId": {"$in": ids or [f"c{i}" for i in range(N)]}})
        return resp, s3v, sleep

    def test_short_answer_for_fresh_clips_is_retried(self):
        resp, s3v, sleep = self._query({"c0"}, [_hits(0), _hits(10)])
        assert len(resp["vectors"]) == 10
        assert s3v.query_vectors.call_count == 2
        sleep.assert_called_once_with(rca._FRESH_RETRY_DELAYS_S[0])

    def test_keeps_the_fullest_answer_when_it_stays_short(self):
        resp, s3v, _ = self._query({"c0"}, [_hits(3), _hits(5), _hits(4)])
        assert len(resp["vectors"]) == 5
        assert s3v.query_vectors.call_count == 1 + len(rca._FRESH_RETRY_DELAYS_S)

    def test_warm_clips_are_never_retried(self):
        resp, s3v, sleep = self._query(set(), [_hits(1)])
        assert s3v.query_vectors.call_count == 1
        sleep.assert_not_called()

    def test_expected_hits_capped_by_clips_in_the_filter(self):
        # 2 clips in the filter, topK 50: 2 hits is a full answer.
        resp, s3v, _ = self._query({"c0"}, [_hits(2)], topK=50, ids=["c0", "c1"])
        assert s3v.query_vectors.call_count == 1

    def test_retry_budget_is_per_run(self):
        s3v = MagicMock()
        s3v.query_vectors.return_value = _hits(0)
        sleep = MagicMock()
        rca._reset_vector_retry_budget()
        for _ in range(10):
            rca._query_vectors(s3v, {"c0"}, sleep=sleep, topK=5,
                               filter={"itemId": {"$in": ["c0"]}})
        assert sum(c.args[0] for c in sleep.call_args_list) <= rca._FRESH_RETRY_BUDGET_S

    def test_empty_index_falls_back_to_story_clips(self):
        # Fresh clips, the index never answers: V1 is still gapless.
        s3v = MagicMock()
        s3v.query_vectors.return_value = _hits(0)
        tracks, sleep = _rebuild(_assets(True, fresh=True), s3v, PACKAGE, _assembly(70000))
        assert sleep.called
        assert _gapless_end(tracks[1]) >= 68000

    def test_live_read_vo_with_an_empty_index_is_not_empty(self):
        s3v = MagicMock()
        s3v.query_vectors.return_value = _hits(0)
        tracks, _ = _rebuild(_assets(True, fresh=True), s3v, VO, _assembly(), _VO_SCRIPT)
        assert _gapless_end(tracks[1]) == 30000


class TestNoUsableVideo:
    def test_audio_only_story_places_no_cover(self):
        assets = [{"mimirItemId": f"a{i}", "itemType": "audio"} for i in range(3)]
        s3v = MagicMock()
        tracks, _ = _rebuild(assets, s3v, PACKAGE, _assembly(70000))
        assert tracks[1] == []
        s3v.query_vectors.assert_not_called()

    def test_video_without_embeddings_or_stability_maps_leaves_v1_empty(self):
        # Nothing to cut from: V1 stays empty, so run_timeline_assembly still
        # raises RoughCutNoVideo.
        s3v = MagicMock()
        tracks, _ = _rebuild(_assets(False), s3v, PACKAGE, _assembly(70000), stability={})
        assert tracks[1] == []


@pytest.fixture(autouse=True)
def _reset_budget():
    rca._reset_vector_retry_budget()
    yield
    rca._reset_vector_retry_budget()
