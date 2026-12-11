"""No talking clip under the voice-over (#22).

The global cover path (AI VO, Package, VOSOT) now keeps talking clips (at
least 50 transcript words) out of the cover pool, as the live-read
per-section path already did. When fewer than 3 low-speech clips exist the
pool stays whole so V1 stays gapless, and any talking clip that lands in
cover is muted. Model-placed A2 clips from talking items are dropped.
``summary.coverFromTalkingClips`` counts cover clips from talking clips. No
AWS or model calls: S3, the vector index, Bedrock and Mimir are mocked.
"""
import json
import os
from unittest.mock import MagicMock, patch

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("VECTOR_BUCKET_NAME", "fake-bucket")
os.environ.setdefault("VECTOR_INDEX_NAME", "fake-index")

import profiles  # noqa: E402
import rough_cut_agent as rca  # noqa: E402

AI_VO = profiles.get_profile("ai-vo")["shot"]

_WORDY = {"fullTranscript": " ".join(["reporter"] * 240)}   # a pre-produced package
_QUIET = {"fullTranscript": "wind and traffic"}


def _clients(transcripts, queries):
    """S3 serves *transcripts*; the vector index honours the itemId filter and
    records each query's item list in *queries*."""
    s3v = MagicMock()

    def query_vectors(**kw):
        allowed = kw["filter"]["itemId"]["$in"]
        queries.append(list(allowed))
        # The talking clip is the closest match, so only the filter keeps it out.
        order = sorted(transcripts, key=lambda m: (m not in ("talk", "talk-2"), m))
        return {"vectors": [
            {"metadata": {"itemId": m, "segmentIndex": seg, "startTimeSeconds": seg * 10,
                          "endTimeSeconds": seg * 10 + 10}, "distance": 0.01 * i}
            for i, m in enumerate(order) if m in allowed for seg in range(3)]}

    s3v.query_vectors.side_effect = query_vectors
    bedrock = MagicMock()
    bedrock.invoke_model.return_value = {
        "body": MagicMock(read=lambda: json.dumps({"embeddings": [{"embedding": [0.0] * 8}]}))
    }

    class _S3:
        def get_object(self, Bucket, Key):
            body = json.dumps(transcripts[Key.split("/")[1]]).encode()
            return {"Body": MagicMock(read=lambda: body)}

    return lambda name, *a, **k: {"bedrock-runtime": bedrock, "s3": _S3()}.get(name, s3v)


def _assembly(a2=()):
    return {"summary": {"clipCount": 0, "totalDurationMs": 30000, "trackCount": 4},
            "sequenceDetails": {"tracks": [
                {"id": 1, "name": "V1", "mediaType": "video", "clips": []},
                {"id": 2, "name": "V2", "mediaType": "video", "clips": []},
                {"id": 3, "name": "A1 - Voice-over", "mediaType": "audio", "clips": [
                    {"mimirItemId": "vo-0", "start": 0, "end": 10000, "duration": 10000,
                     "inPoint": 0, "outPoint": 10000, "sourceType": "audio-only"},
                    {"mimirItemId": "vo-1", "start": 10000, "end": 20000, "duration": 10000,
                     "inPoint": 0, "outPoint": 10000, "sourceType": "audio-only"}]},
                {"id": 4, "name": "A2", "mediaType": "audio", "clips": list(a2)},
            ]}}


class _FakeAgent:
    payload = ""

    def __init__(self, *a, **k):
        pass

    def __call__(self, _msg):
        return "```json\n" + _FakeAgent.payload + "\n```"


_SCRIPT = {"parsedSections": [
    {"sectionType": "pkg_vo", "content": "vo one", "orderIndex": 0, "estimatedDurationMs": 10000},
    {"sectionType": "pkg_vo", "content": "vo two", "orderIndex": 1, "estimatedDurationMs": 10000},
]}


def _run(transcripts, monkeypatch, a2=(), **extra):
    monkeypatch.setenv("TRANSCRIPT_STAGING_BUCKET", "staging")
    _FakeAgent.payload = json.dumps(_assembly(a2))
    queries = []
    enriched = [{"mimirItemId": m, "itemType": "video", "hasEmbeddings": True} for m in transcripts]
    with patch("rough_cut_agent.Agent", _FakeAgent), \
         patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
         patch("rough_cut_agent.boto3.client", side_effect=_clients(transcripts, queries)), \
         patch("rough_cut_agent._load_stability_cache", return_value={}), \
         patch("rough_cut_agent.create_timeline", return_value=json.dumps({"id": "tl-1"})), \
         patch("rough_cut_agent.update_story_status"), \
         patch("rough_cut_agent.send_task_success"), \
         patch("rough_cut_agent.send_task_failure") as failure, \
         patch("rough_cut_agent._save_artifact"):
        result = rca.run_timeline_assembly(
            script_analysis=_SCRIPT, source_material={"candidateSegments": []},
            enriched_assets=enriched, story_id="STR-TEST", story_title="Test",
            task_token="tok-22", shot_config=AI_VO, synthesize_voiceover=True,
            timeline_label="AI VO", **extra)
    failure.assert_not_called()
    return result, queries


def _track(result, tid):
    return next(t for t in result["sequenceDetails"]["tracks"] if t["id"] == tid)["clips"]


class TestTalkingClipsOutOfCover:
    def test_ai_vo_cover_candidate_with_50_plus_words_is_excluded(self, monkeypatch):
        transcripts = {"talk": _WORDY, "q1": _QUIET, "q2": _QUIET, "q3": _QUIET, "q4": _QUIET}
        result, queries = _run(transcripts, monkeypatch)
        assert queries and all("talk" not in q for q in queries)
        v1 = _track(result, 1)
        assert v1 and all(c["mimirItemId"] != "talk" for c in v1)
        assert not any(c.get("muteAudio") for c in v1)
        assert result["summary"]["coverFromTalkingClips"] == 0
        assert "cover-from-talking-clip" not in result["summary"]["warnings"]

    def test_threshold_is_50_words(self, monkeypatch):
        transcripts = {"talk": {"fullTranscript": " ".join(["w"] * 50)},
                       "edge": {"fullTranscript": " ".join(["w"] * 49)},
                       "q1": _QUIET, "q2": _QUIET}
        _, queries = _run(transcripts, monkeypatch)
        assert "talk" not in queries[0] and "edge" in queries[0]

    def test_too_few_quiet_clips_keeps_the_pool_but_mutes_talking_cover(self, monkeypatch):
        transcripts = {"talk": _WORDY, "talk-2": _WORDY, "q1": _QUIET, "q2": _QUIET}
        result, queries = _run(transcripts, monkeypatch)
        assert "talk" in queries[0]  # fallback: whole pool, so V1 stays gapless
        v1 = sorted(_track(result, 1), key=lambda c: c["start"])
        talking = [c for c in v1 if c["mimirItemId"] in ("talk", "talk-2")]
        assert talking and all(c.get("muteAudio") for c in talking)
        assert not any(c.get("muteAudio") for c in v1 if c not in talking)
        assert result["summary"]["coverFromTalkingClips"] == len(talking)
        assert "cover-from-talking-clip" in result["summary"]["warnings"]

    def test_model_a2_nats_from_a_talking_clip_is_dropped(self, monkeypatch):
        transcripts = {"talk": _WORDY, "q1": _QUIET, "q2": _QUIET, "q3": _QUIET}
        a2 = [{"mimirItemId": "talk", "start": 0, "end": 3000, "duration": 3000,
               "inPoint": 0, "outPoint": 3000},
              {"mimirItemId": "q1", "start": 3000, "end": 6000, "duration": 3000,
               "inPoint": 0, "outPoint": 3000}]
        result, _ = _run(transcripts, monkeypatch, a2=a2)
        assert [c["mimirItemId"] for c in _track(result, 4)] == ["q1"]


def test_cover_count_is_unknown_without_a_staging_bucket(monkeypatch):
    monkeypatch.delenv("TRANSCRIPT_STAGING_BUCKET", raising=False)
    asm = {"sequenceDetails": {"tracks": [{"id": 1, "clips": [
        {"mimirItemId": "x", "start": 0, "end": 30000, "brollCover": True}]}]}}
    assert rca._quality_summary(asm, AI_VO)["coverFromTalkingClips"] is None
