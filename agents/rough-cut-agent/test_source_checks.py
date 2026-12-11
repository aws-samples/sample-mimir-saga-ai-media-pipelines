"""Stage 1 source checks: SOT quotes must be in the story's transcripts or
script, and a story whose text and media name different people is flagged.

Found in the 2026-12-11 VOSOT dry runs: the story text (a pasted article)
named one case, the story's interview and the research notes written from it
another. The interview quotes are grounded and kept; the mismatch now raises
``sources-disagree``. All text here is invented. No AWS or model calls.
"""
import json
import os
from unittest.mock import MagicMock, patch

import pytest

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
os.environ.setdefault("VECTOR_BUCKET_NAME", "fake-bucket")
os.environ.setdefault("VECTOR_INDEX_NAME", "fake-index")

import rough_cut_agent as rca  # noqa: E402

# The story's interview: a neighbour, Alan Brook, talking about Carla Dunn.
_INTERVIEW = ("I'm Alan Brook, I live two doors down. Carla Dunn was the kindest woman on "
              "this street. She would bring soup to anyone who was sick. When I drove in "
              "there were cruisers everywhere and deputies had the road blocked. I feel "
              "awful, you never know what is in people's heads.")
# The story text, about a different case.
_OTHER_STORY = ("The woman found shot near her home Sunday has been identified as "
                "41-year-old Erin Vale. Investigators named 29-year-old Gary Holt as a "
                "person of interest. He has not been charged.")
_SAME_STORY = ("Neighbors are mourning Carla Dunn, found dead in her home Sunday. "
               "Neighbor Alan Brook says she was the kindest woman on the street.")


def _sot(order, quote, speaker="Alan Brook"):
    return {"sectionType": "pkg_sot", "content": f"{speaker} SOT", "orderIndex": order,
            "estimatedDurationMs": 5000, "speaker": speaker, "quotedText": quote}


def _vo(order, text="narration"):
    return {"sectionType": "pkg_vo", "content": text, "orderIndex": order,
            "estimatedDurationMs": 5000}


def _analysis(sections):
    return {"scriptFormat": "broadcast_script", "parsedSections": [dict(s) for s in sections],
            "soundbites": [], "interviewSegments": [], "voiceOverSections": []}


class TestSotGrounding:
    def test_a_quote_from_the_interview_is_kept(self):
        # Cleaned up the way the models quote: 0.75+ of the word pairs match.
        sa = _analysis([_vo(0), _sot(1, "Carla Dunn was the kindest woman on this street, "
                                        "she'd bring soup to anyone who was sick.")])
        assert rca._drop_ungrounded_sots(sa, "", [_INTERVIEW]) == 0
        assert len(sa["parsedSections"]) == 2

    def test_a_quote_in_the_script_is_kept(self):
        sa = _analysis([_sot(0, "He has not been charged with anything yet.", "Deputy")])
        script = "SOT Deputy: He has not been charged with anything yet."
        assert rca._drop_ungrounded_sots(sa, script, [_INTERVIEW]) == 0

    def test_a_quote_in_neither_is_dropped_and_the_rest_reindexed(self):
        sa = _analysis([_vo(0), _sot(1, "We will rebuild the old pier before the summer storms."),
                        _vo(2), _sot(3, "I feel awful, you never know what is in people's heads.")])
        assert rca._drop_ungrounded_sots(sa, _OTHER_STORY, [_INTERVIEW]) == 1
        assert [(s["sectionType"], s["orderIndex"]) for s in sa["parsedSections"]] == [
            ("pkg_vo", 0), ("pkg_vo", 1), ("pkg_sot", 2)]

    def test_short_quotes_and_topic_only_sots_are_not_judged(self):
        topic = {"sectionType": "pkg_sot", "content": "Neighbor on the victim",
                 "orderIndex": 1, "estimatedDurationMs": 5000}
        sa = _analysis([_sot(0, "So sad."), topic])
        assert rca._drop_ungrounded_sots(sa, "", [_INTERVIEW]) == 0
        assert len(sa["parsedSections"]) == 2

    def test_without_a_transcript_nothing_is_dropped(self):
        sa = _analysis([_sot(0, "We will rebuild the old pier before the summer storms.")])
        assert rca._drop_ungrounded_sots(sa, "", []) == 0
        assert len(sa["parsedSections"]) == 1


class TestSourcesDisagree:
    def test_different_people_on_each_side(self):
        assert rca._sources_disagree(_OTHER_STORY, [_INTERVIEW]) is True

    def test_the_same_people(self):
        assert rca._sources_disagree(_SAME_STORY, [_INTERVIEW]) is False

    def test_one_shared_name_is_enough_to_agree(self):
        assert rca._sources_disagree(_OTHER_STORY + " Alan Brook lives nearby.", [_INTERVIEW]) is False

    def test_no_transcript_or_no_names_is_never_flagged(self):
        assert rca._sources_disagree(_OTHER_STORY, []) is False
        assert rca._sources_disagree(_OTHER_STORY, ["the water came up over the road again"]) is False
        assert rca._sources_disagree("A storm hit the coast on Sunday.", [_INTERVIEW]) is False


def _run(rough_cut_type, sections, script, transcripts, content=""):
    patches = {
        "run_script_analysis": MagicMock(return_value=_analysis(sections)),
        "run_source_material": MagicMock(return_value={"candidateSegments": [], "gaps": []}),
        "_detect_reporter_vo": MagicMock(return_value={}),
        "_synthesize_voiceovers": MagicMock(return_value={}),
        "_gather_model_knowledge": MagicMock(return_value=""),
        "_synthesize_script_from_transcripts": MagicMock(return_value=script),
        "run_timeline_assembly": MagicMock(return_value={
            "timelineItemId": "tl-1", "summary": {}, "sequenceDetails": {"tracks": []}}),
        "create_or_update_linear_instance": MagicMock(
            return_value=json.dumps({"instanceId": "INS-1", "status": "success"})),
        "_save_artifact": MagicMock(),
        "_staged_transcript": MagicMock(
            side_effect=lambda mid: {"fullTranscript": transcripts.get(mid, "")}),
    }
    story = {"mId": "STR-1", "mTitle": "Story", "mSyncProviders": []}
    if content:
        story["content"] = {"document": [{"children": [{"text": content}]}]}
    payload = {"task_token": "", "roughCutType": rough_cut_type, "storyContext": {
        "story": story,
        "assets": [{"mimirItemId": "interview", "itemType": "video", "hasTranscript": True},
                   {"mimirItemId": "broll", "itemType": "video"}],
        "instances": [], "notes": []}}
    with patch.multiple("rough_cut_agent", **patches):
        rca.invoke(payload)
    written = {c.kwargs["instance_title"]: json.loads(c.kwargs["script_sections_json"])
               for c in patches["create_or_update_linear_instance"].call_args_list}
    return written, patches["run_timeline_assembly"].call_args.kwargs["source_warnings"], patches


_GROUNDED = [_vo(0), _sot(1, "Carla Dunn was the kindest woman on this street."), _vo(2),
             _sot(3, "I feel awful, you never know what is in people's heads.")]


class TestInvoke:
    def test_story_and_media_agree_nothing_changes(self):
        written, warnings, patches = _run("vosot", _GROUNDED, _SAME_STORY, {"interview": _INTERVIEW})
        assert warnings == ()
        assert written["Story - VOSOT SOT"] == rca._build_script_sections_from_analysis(
            rca._sections_subset(_analysis(_GROUNDED), rca._SOT_SECTION_TYPES))
        # Only the clip with a transcript is read.
        assert [c.args[0] for c in patches["_staged_transcript"].call_args_list] == ["interview"]

    def test_grounded_sots_are_kept_and_the_mismatch_is_flagged(self):
        # The dry-run shape: the story text names other people than the media.
        written, warnings, _ = _run("vosot", _GROUNDED, _OTHER_STORY, {"interview": _INTERVIEW})
        assert warnings == ("sources-disagree",)
        assert [s["label"] for s in written["Story - VOSOT SOT"]] == ["SOT (Alan Brook):"] * 2

    def test_story_content_counts_as_story_text(self):
        _, warnings, _ = _run("vosot", _GROUNDED, _OTHER_STORY, {"interview": _INTERVIEW},
                              content="Alan Brook said the street is in shock.")
        assert warnings == ()

    @pytest.mark.parametrize("rough_cut_type, title", [
        ("vosot", "Story - VOSOT SOT"), ("package", "Story - Package")])
    def test_an_invented_quote_never_reaches_saga(self, rough_cut_type, title):
        invented = "We will rebuild the old pier before the summer storms arrive."
        sections = _GROUNDED + [_sot(4, invented)]
        written, warnings, _ = _run(rough_cut_type, sections, _SAME_STORY, {"interview": _INTERVIEW})
        assert warnings == ("sot-not-in-media",)
        assert invented not in [s["text"] for s in written[title]]
        assert sum(s["label"].startswith("SOT") for s in written[title]) == 2

    def test_vo_profiles_only_get_the_name_check(self):
        _, warnings, _ = _run("vo", _GROUNDED, _OTHER_STORY, {"interview": _INTERVIEW})
        assert warnings == ("sources-disagree",)


def test_source_warnings_reach_the_run_summary(monkeypatch):
    import test_talking_cover as tc
    transcripts = {"q1": tc._QUIET, "q2": tc._QUIET, "q3": tc._QUIET, "q4": tc._QUIET}
    result, _ = tc._run(transcripts, monkeypatch, source_warnings=("sources-disagree",))
    assert result["summary"]["warnings"][-1] == "sources-disagree"
    assert result["summary"]["warnings"].count("sources-disagree") == 1
