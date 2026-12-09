"""VOSOT soundbite from the input pool (#27).

When Script Analysis writes no pkg_sot section, Source Material has no
soundbite candidate. The agent then picks the best talking clip from the
story's own video items (transcript words and story-query match), trims it to
a sentence-bounded window within the VOSOT soundbite cap and places it on V1.
Only a pool with no talking clip fails with RoughCutNoSoundbite. No AWS or
model calls: S3, the vector index, Bedrock and Mimir are mocked.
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

# No pkg_sot section: Script Analysis wrote VO only.
_SCRIPT = {"parsedSections": [
    {"sectionType": "pkg_vo", "content": "The bridge closed after the flood damage.",
     "orderIndex": 0, "estimatedDurationMs": 10000},
    {"sectionType": "pkg_vo", "content": "Crews expect repairs to take weeks.",
     "orderIndex": 1, "estimatedDurationMs": 10000},
]}
_SOURCE = {"candidateSegments": [
    {"scriptSection": "pkg_vo_0", "candidates": [
        {"mimirItemId": "c1", "inPointMs": 0, "outPointMs": 5000, "trackPlacement": "v2_broll"}]},
], "gaps": [], "coveragePercentage": 100}


def transcript(sentences):
    """A staged transcript from (text, start_s, end_s) tuples, words evenly timed."""
    out = []
    for text, start, end in sentences:
        words = text.split()
        step = (end - start) / len(words)
        out.append({"text": text, "startTime": start, "endTime": end, "words": [
            {"word": w, "startTime": round(start + i * step, 3),
             "endTime": round(start + (i + 1) * step, 3)} for i, w in enumerate(words)]})
    return {"fullTranscript": " ".join(t for t, _, _ in sentences), "sentences": out}


def _filler(n):
    return " ".join(["word"] * n)


# An interview: a question, then answers. 60+ words in all.
_INTERVIEW = transcript([
    ("What happened to the bridge?", 0.0, 2.0),
    ("The flood took out the bridge supports overnight and the water kept rising.", 2.0, 7.0),
    ("Repairs on the bridge will take weeks, the crews told us this morning.", 7.0, 11.0),
    ("We just want our road back " + _filler(30), 11.0, 26.0),
])
# A talking clip off topic, more words but no query terms.
_OFF_TOPIC = transcript([
    ("Our team played well tonight " + _filler(40), 0.0, 6.0),
    ("The season continues next week " + _filler(40), 6.0, 12.0),
])


def _clients(transcripts):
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

    class _S3:
        def get_object(self, Bucket, Key):
            mid = Key.split("/")[1]
            if mid not in transcripts:
                raise Exception("NoSuchKey")
            body = json.dumps(transcripts[mid]).encode()
            return {"Body": MagicMock(read=lambda: body)}

    def client(name, *a, **k):
        return {"bedrock-runtime": bedrock, "s3": _S3()}.get(name, s3v)
    return client


class _FakeAgent:
    def __init__(self, *a, **k):
        pass

    def __call__(self, _msg):
        return "```json\n" + json.dumps({
            "summary": {"clipCount": 0, "totalDurationMs": 30000, "trackCount": 4},
            "sequenceDetails": {"tracks": [
                {"id": 1, "name": "V1", "mediaType": "video", "clips": []},
                {"id": 2, "name": "V2", "mediaType": "video", "clips": []},
                {"id": 3, "name": "A1 - Voice-over", "mediaType": "audio", "clips": []},
                {"id": 4, "name": "A2", "mediaType": "audio", "clips": []},
            ]}}) + "\n```"


def _run(transcripts, extra_assets=(), monkeypatch=None):
    monkeypatch.setenv("TRANSCRIPT_STAGING_BUCKET", "staging")
    assets = list(extra_assets) + [
        {"mimirItemId": f"c{i}", "itemType": "video", "hasEmbeddings": True} for i in range(20)]
    with patch("rough_cut_agent.Agent", _FakeAgent), \
         patch("rough_cut_agent._get_bedrock_model", return_value=MagicMock()), \
         patch("rough_cut_agent.boto3.client", side_effect=_clients(transcripts)), \
         patch("rough_cut_agent._load_stability_cache", return_value={}), \
         patch("rough_cut_agent.create_timeline", return_value=json.dumps({"id": "tl-1"})) as create, \
         patch("rough_cut_agent.update_story_status"), \
         patch("rough_cut_agent.send_task_success") as success, \
         patch("rough_cut_agent.send_task_failure") as failure, \
         patch("rough_cut_agent._save_artifact"):
        try:
            result = rca.run_timeline_assembly(
                script_analysis=_SCRIPT, source_material=_SOURCE, enriched_assets=assets,
                story_id="STR-TEST", story_title="Bridge closed", task_token="tok-pool",
                shot_config=_VOSOT_SHOT, synthesize_voiceover=False, timeline_label="VOSOT",
                require_soundbite=True, include_sot=True,
            )
        except rca.RoughCutQualityError as exc:
            result = exc
    return result, create, success, failure


def _soundbites(result):
    v1 = next(t for t in result["sequenceDetails"]["tracks"] if t["id"] == 1)["clips"]
    return [c for c in v1 if not c.get("brollCover")], sorted(v1, key=lambda c: c["start"])


class TestPoolSoundbite:
    def test_no_pkg_sot_story_with_a_talking_clip_places_it(self, monkeypatch):
        result, create, success, failure = _run(
            {"talk-1": _INTERVIEW}, [{"mimirItemId": "talk-1", "itemType": "video"}], monkeypatch)
        sots, v1 = _soundbites(result)
        assert [c["mimirItemId"] for c in sots] == ["talk-1"]
        sot = sots[0]
        # The two on-topic answers (2-11 s), not the question, within the 10 s cap.
        assert sot["inPoint"] == 2000
        assert 8900 <= sot["outPoint"] <= 11000
        assert sot["outPoint"] - sot["inPoint"] <= 10000  # 30 s target - 20 s live read
        # Gapless cover around it, to the 30 s target.
        cursor = 0
        for c in v1:
            assert c["start"] == cursor
            cursor = c["end"]
        assert cursor == 30000
        assert result["summary"]["soundbiteCount"] == 1
        create.assert_called_once()
        success.assert_called_once()
        failure.assert_not_called()

    def test_prefers_the_clip_that_matches_the_story(self, monkeypatch):
        result, *_ = _run(
            {"talk-off": _OFF_TOPIC, "talk-1": _INTERVIEW},
            [{"mimirItemId": "talk-off", "itemType": "video"},
             {"mimirItemId": "talk-1", "itemType": "video"}], monkeypatch)
        sots, _ = _soundbites(result)
        assert [c["mimirItemId"] for c in sots] == ["talk-1"]

    def test_pool_without_a_talking_clip_fails(self, monkeypatch):
        quiet = transcript([("Sirens and traffic.", 0.0, 3.0)])
        result, create, success, failure = _run(
            {"quiet-1": quiet}, [{"mimirItemId": "quiet-1", "itemType": "video"}], monkeypatch)
        assert isinstance(result, rca.RoughCutNoSoundbite)
        assert "talking clip" in str(result)
        create.assert_not_called()
        success.assert_not_called()
        failure.assert_called_once()
        assert failure.call_args.kwargs["error"] == "RoughCutNoSoundbite"

    def test_audio_items_are_not_soundbites(self, monkeypatch):
        result, create, *_ = _run(
            {"talk-audio": _INTERVIEW}, [{"mimirItemId": "talk-audio", "itemType": "audio"}],
            monkeypatch)
        assert isinstance(result, rca.RoughCutNoSoundbite)
        create.assert_not_called()


class TestPoolWindow:
    def test_long_single_sentence_ends_at_a_word_inside_the_cap(self, monkeypatch):
        monkeypatch.setenv("TRANSCRIPT_STAGING_BUCKET", "staging")
        long_answer = transcript([("The bridge " + _filler(58), 4.0, 34.0)])  # 60 words, 30 s
        with patch("rough_cut_agent.boto3.client", side_effect=_clients({"t": long_answer})):
            clip = rca._pool_soundbite([{"mimirItemId": "t", "itemType": "video"}],
                                       "bridge", _VOSOT_SHOT)
        assert clip["inPoint"] == 4000
        dur = clip["outPoint"] - clip["inPoint"]
        assert 9000 <= dur <= 10000  # last word end at or before 14 s, frame-snapped
        assert (clip["start"], clip["end"], clip["duration"]) == (0, dur, dur)

    def test_without_a_staging_bucket_there_is_no_pool_bite(self, monkeypatch):
        monkeypatch.delenv("TRANSCRIPT_STAGING_BUCKET", raising=False)
        assert rca._pool_soundbite([{"mimirItemId": "t", "itemType": "video"}], "x",
                                   _VOSOT_SHOT) is None
