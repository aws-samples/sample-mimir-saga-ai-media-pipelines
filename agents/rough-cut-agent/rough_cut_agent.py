from bedrock_agentcore.runtime import BedrockAgentCoreApp
from strands import Agent
from strands.models import BedrockModel
from prompts import SCRIPT_ANALYSIS_PROMPT, SOURCE_MATERIAL_PROMPT, TIMELINE_ASSEMBLY_PROMPT
from profiles import get_profile, DEFAULT_ROUGH_CUT_TYPE, ROUGH_CUT_PROFILES, SHORT_FORM_LENGTH_TOLERANCE, PACKAGE_LENGTH_TOLERANCE
from tools import get_transcript, get_generated_transcript, query_embeddings, get_mimir_item_details, create_timeline, update_story_status, get_word_timing, generate_voiceover, upload_voiceover_to_mimir, create_or_update_linear_instance, _build_linear_instance_slate, sanitize_for_tts, synthesize_speech_mp3, strip_url_queries
import json
import logging
import math
import os
import re
import sys
import time
import boto3
import botocore.exceptions
from cost_allocation import bedrock_model_id

# Configure logging so the agent's own INFO logs reach stdout (and therefore the
# AgentCore CloudWatch runtime logs). Without an explicit handler, the root
# logger only emits WARNING+ via Python's lastResort handler, which silently
# dropped every INFO diagnostic (stage progress, "Loaded stability maps",
# "B-roll candidate pool: N stable segments", etc.) — making runs impossible to
# audit even though the code was executing.
logger = logging.getLogger()
logger.setLevel(logging.INFO)
if not logger.handlers:
    _log_handler = logging.StreamHandler(sys.stdout)
    _log_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    logger.addHandler(_log_handler)

app = BedrockAgentCoreApp()

# Initialize Step Functions client for callbacks
stepfunctions = boto3.client('stepfunctions')


# Task tokens that already got a SendTaskSuccess/SendTaskFailure, so invoke()'s
# outer handler only reports errors that no stage reported.
_callback_sent: set = set()


def send_task_success(task_token: str, timeline_item_id: str, summary: dict):
    """Send success callback to Step Functions with timeline results."""
    try:
        output = {
            "timelineItemId": timeline_item_id,
            "summary": summary,
        }
        stepfunctions.send_task_success(
            taskToken=task_token,
            output=json.dumps(output),
        )
        _callback_sent.add(task_token)
        logger.info(f"SendTaskSuccess sent for timeline item {timeline_item_id}")
    except Exception as e:
        logger.error(f"Failed to send task success: {e}")
        raise


def send_task_failure(task_token: str, error: str, cause: str):
    """Send failure callback to Step Functions with error details."""
    try:
        stepfunctions.send_task_failure(
            taskToken=task_token,
            error=error,
            cause=cause,
        )
        _callback_sent.add(task_token)
        logger.info(f"SendTaskFailure sent: {error}")
    except Exception as e:
        logger.error(f"Failed to send task failure: {e}")


class RoughCutQualityError(Exception):
    """The run would produce an unusable cut, so it fails instead.

    ``error_name`` is the error the agent sends with SendTaskFailure; the state
    machine carries it into the execution's failure cause.
    """
    error_name = "RoughCutQualityError"


class RoughCutNoVideo(RoughCutQualityError):
    """No video to cut: the story has no video asset, or V1 ended up empty."""
    error_name = "RoughCutNoVideo"


class RoughCutNoSoundbite(RoughCutQualityError):
    """A VOSOT has no soundbite on V1 and Source Material found none to place."""
    error_name = "RoughCutNoSoundbite"


# ---------------------------------------------------------------------------
# Script Analysis Agent (Graph Node — Task 5.2)
# ---------------------------------------------------------------------------

# Required top-level keys in the ScriptAnalysis output
_SCRIPT_ANALYSIS_REQUIRED_KEYS = {
    "lead", "body", "wrapUp", "soundbites", "interviewSegments", "voiceOverSections",
    "scriptFormat", "parsedSections", "totalEstimatedDurationMs",
}

# Valid values for scriptFormat
_VALID_SCRIPT_FORMATS = {"broadcast_script", "story_overview"}

# Valid section types for parsedSections entries
_VALID_SECTION_TYPES = {
    "anchor_intro", "reporter_live", "pkg_vo", "pkg_sot", "pkg_nats",
    "live_tag", "anchor_qa", "super",
}

# Required keys in each parsedSections entry
_PARSED_SECTION_REQUIRED_KEYS = {"sectionType", "content", "orderIndex", "estimatedDurationMs"}


def _norm_enum(value):
    """Normalise a model-supplied enum string: trim, lower-case, and turn
    spaces/hyphens into underscores ("PKG VO" -> "pkg_vo"). Non-strings are
    returned unchanged so the caller's membership check still rejects them."""
    if isinstance(value, str):
        return re.sub(r"[\s-]+", "_", value.strip().lower())
    return value


def _as_number(value, path: str):
    """Accept a number or a numeric string ("5000", " 5000.0 "); raise otherwise."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value
    if isinstance(value, str):
        try:
            number = float(value.strip())
            return int(number) if number.is_integer() else number
        except ValueError:
            pass
    raise ValueError(f"{path} must be a number")


def _validate_script_analysis(data: dict) -> None:
    """Validate that *data* conforms to the ScriptAnalysis schema.

    Raises ``ValueError`` when required fields are missing or have the wrong
    shape.  Only structural checks are performed — content quality is left to
    the LLM. Formatting differences between models are normalised in place
    instead of failing the run: enum case/whitespace, numeric strings, and
    ``null`` for an empty array.
    """
    missing = _SCRIPT_ANALYSIS_REQUIRED_KEYS - set(data.keys())
    if missing:
        raise ValueError(f"ScriptAnalysis missing required keys: {missing}")

    for key in ("soundbites", "interviewSegments", "voiceOverSections"):
        if data[key] is None:
            data[key] = []
    if isinstance(data.get("body"), dict) and data["body"].get("mainPoints", []) is None:
        data["body"]["mainPoints"] = []

    # scriptFormat
    data["scriptFormat"] = _norm_enum(data["scriptFormat"])
    script_format = data["scriptFormat"]
    if script_format not in _VALID_SCRIPT_FORMATS:
        raise ValueError(
            f"scriptFormat must be one of {_VALID_SCRIPT_FORMATS}, got: {script_format!r}"
        )

    # parsedSections
    parsed_sections = data["parsedSections"]
    if not isinstance(parsed_sections, list):
        raise ValueError("parsedSections must be an array")
    for i, section in enumerate(parsed_sections):
        if not isinstance(section, dict):
            raise ValueError(f"parsedSections[{i}] must be an object")
        section_missing = _PARSED_SECTION_REQUIRED_KEYS - set(section.keys())
        if section_missing:
            raise ValueError(
                f"parsedSections[{i}] missing required keys: {section_missing}"
            )
        section["sectionType"] = _norm_enum(section["sectionType"])
        if section["sectionType"] not in _VALID_SECTION_TYPES:
            raise ValueError(
                f"parsedSections[{i}].sectionType must be one of "
                f"{_VALID_SECTION_TYPES}, got: {section['sectionType']!r}"
            )
        section["estimatedDurationMs"] = _as_number(
            section["estimatedDurationMs"], f"parsedSections[{i}].estimatedDurationMs"
        )

    # totalEstimatedDurationMs
    data["totalEstimatedDurationMs"] = _as_number(
        data["totalEstimatedDurationMs"], "totalEstimatedDurationMs"
    )

    # lead
    lead = data["lead"]
    if not isinstance(lead, dict):
        raise ValueError("lead must be an object")
    for key in ("content", "hookType", "estimatedDurationMs"):
        if key not in lead:
            raise ValueError(f"lead missing required key: {key}")

    # body
    body = data["body"]
    if not isinstance(body, dict) or "mainPoints" not in body:
        raise ValueError("body must be an object with a mainPoints array")
    if not isinstance(body["mainPoints"], list):
        raise ValueError("body.mainPoints must be an array")

    # wrapUp
    wrap_up = data["wrapUp"]
    if not isinstance(wrap_up, dict):
        raise ValueError("wrapUp must be an object")
    for key in ("content", "closureType"):
        if key not in wrap_up:
            raise ValueError(f"wrapUp missing required key: {key}")

    # Arrays
    for key in ("soundbites", "interviewSegments", "voiceOverSections"):
        if not isinstance(data[key], list):
            raise ValueError(f"{key} must be an array")


_JSON_ATTEMPTS = 2


def _run_json_agent(make_agent, user_message: str, parse, stage: str):
    """Run a fresh agent on *user_message* and return ``parse(response_text)``.

    Retries once, with a fresh agent, when ``parse`` raises ``ValueError``
    (invalid JSON or a schema check). Bedrock errors are not retried here:
    botocore and Strands already retry throttling, and a model or access
    error would only repeat.
    """
    for attempt in range(1, _JSON_ATTEMPTS + 1):
        response_text = str(make_agent()(user_message))
        try:
            return parse(response_text)
        except ValueError as exc:
            if attempt == _JSON_ATTEMPTS:
                raise
            logger.warning(f"{stage}: model output rejected ({exc}); retrying once")


def run_script_analysis(story_context: dict, profile_directive: str = "") -> dict:
    """Analyze a story script and return a structured ScriptAnalysis dict.

    This function creates a Strands Agent with the SCRIPT_ANALYSIS_PROMPT,
    sends the story context as a user message, parses the JSON response, and
    validates it against the ScriptAnalysis schema.

    Args:
        story_context: Dict with keys ``title``, ``description``, ``script``,
            ``research`` (optional research section text), and ``notes``
            (list of note dicts).

    Returns:
        A dict conforming to the ScriptAnalysis schema (lead, body, wrapUp,
        soundbites, interviewSegments, voiceOverSections).

    Raises:
        ValueError: If the agent output cannot be parsed or fails validation.

    Requirements: 5.1, 5.2, 5.3, 5.4, 5.5
    """
    title = story_context.get("title", "")
    description = story_context.get("description", "")
    script = story_context.get("script", "")
    research = story_context.get("research", "")
    model_knowledge = story_context.get("model_knowledge", "")
    notes = story_context.get("notes", [])

    # Format editorial notes into a readable block.
    # Notes from story-research-handler have title + description fields.
    # Legacy notes may have type + content fields — handle both.
    notes_text = ""
    if notes:
        note_lines = []
        for note in notes:
            note_title = note.get("title", note.get("type", "note"))
            note_content = note.get("description", note.get("content", ""))
            if note_content:
                note_lines.append(f"- [{note_title}] {note_content}")
        notes_text = "\n".join(note_lines)

    # Build the user message with all available story context
    research_section = (
        f"## Research / Background\n{research}\n\n"
        if research
        else ""
    )
    knowledge_section = (
        f"## Background Knowledge (from AI)\n{model_knowledge}\n\n"
        if model_knowledge
        else ""
    )
    user_message = (
        f"## Story Title\n{title}\n\n"
        f"## Story Description\n{description}\n\n"
        f"{research_section}"
        f"{knowledge_section}"
        f"## Script\n{script}\n\n"
        f"## Editorial Notes\n{notes_text if notes_text else 'No editorial notes provided.'}"
    )

    logger.info(f"Running Script Analysis Agent for story: {title}")

    # Create a dedicated agent for script analysis
    # Use SCRIPT_ANALYSIS_MODEL_ID if set, otherwise fall back to AGENT_MODEL_ID
    bedrock_model = _get_bedrock_model(env_key="SCRIPT_ANALYSIS_MODEL_ID")

    def make_agent():
        return Agent(
            model=bedrock_model,
            system_prompt=SCRIPT_ANALYSIS_PROMPT + (profile_directive or ""),
        )

    def parse(response_text: str) -> dict:
        # Parse JSON from the response — the prompt asks for raw JSON but the
        # model may occasionally wrap it in markdown fences.
        json_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", response_text)
        if json_match:
            json_str = json_match.group(1).strip()
        else:
            json_str = response_text.strip()

        try:
            analysis = json.loads(json_str)
        except json.JSONDecodeError as exc:
            raise ValueError(
                f"Script Analysis Agent returned invalid JSON: {exc}"
            ) from exc
        if not isinstance(analysis, dict):
            raise ValueError("Script Analysis Agent returned JSON that is not an object")

        # Validate the parsed output
        _validate_script_analysis(analysis)
        return analysis

    analysis = _run_json_agent(make_agent, user_message, parse, "Script Analysis")

    logger.info("Script analysis completed and validated successfully")
    return analysis


# ---------------------------------------------------------------------------
# Source Material Agent (Graph Node — Task 6.1)
# ---------------------------------------------------------------------------


_VALID_TRACK_PLACEMENTS = {"v1_aroll", "v2_broll"}
_VALID_AUDIO_TYPES = {"interview", "nats", "none"}
_VALID_MATCH_CONFIDENCES = {"high", "medium", "low"}
_VALID_VOICEOVER_SOURCES = {"reporter_provided", "polly_generated"}


def _validate_source_material(data: dict) -> None:
    """Validate that *data* conforms to the Source Material output schema.

    Lenient validation — defaults missing fields instead of raising.
    """
    if "candidateSegments" not in data:
        data["candidateSegments"] = []
    if not isinstance(data["candidateSegments"], list):
        raise ValueError("candidateSegments must be an array")

    for i, segment in enumerate(data["candidateSegments"]):
        if "scriptSection" not in segment:
            segment["scriptSection"] = "unknown"
        if "candidates" not in segment or not isinstance(segment.get("candidates"), list):
            segment["candidates"] = []

        for j, candidate in enumerate(segment["candidates"]):
            cpath = f"candidateSegments[{i}].candidates[{j}]"

            # Normalise enum formatting; a null optional field counts as absent
            # (newer models send null instead of omitting a key).
            for key in ("trackPlacement", "audioType", "matchConfidence", "voiceoverSource"):
                if key in candidate:
                    if candidate[key] is None or candidate[key] == "":
                        del candidate[key]
                    else:
                        candidate[key] = _norm_enum(candidate[key])

            if "trackPlacement" in candidate:
                if candidate["trackPlacement"] not in _VALID_TRACK_PLACEMENTS:
                    raise ValueError(
                        f"{cpath}.trackPlacement must be one of "
                        f"{_VALID_TRACK_PLACEMENTS}, got: {candidate['trackPlacement']!r}"
                    )

            if "audioType" in candidate:
                if candidate["audioType"] not in _VALID_AUDIO_TYPES:
                    raise ValueError(
                        f"{cpath}.audioType must be one of "
                        f"{_VALID_AUDIO_TYPES}, got: {candidate['audioType']!r}"
                    )

            # Only pkg_sot sections set it; models may send null instead of omitting it.
            if "matchConfidence" in candidate:
                if candidate["matchConfidence"] is not None and candidate["matchConfidence"] not in _VALID_MATCH_CONFIDENCES:
                    raise ValueError(
                        f"{cpath}.matchConfidence must be one of "
                        f"{_VALID_MATCH_CONFIDENCES}, got: {candidate['matchConfidence']!r}"
                    )

            if "voiceoverSource" in candidate:
                if candidate["voiceoverSource"] is not None and candidate["voiceoverSource"] not in _VALID_VOICEOVER_SOURCES:
                    raise ValueError(
                        f"{cpath}.voiceoverSource must be one of "
                        f"{_VALID_VOICEOVER_SOURCES}, got: {candidate['voiceoverSource']!r}"
                    )

    # coveragePercentage — default to 0 if missing, validate type if present
    if data.get("coveragePercentage") is None:
        data["coveragePercentage"] = 0
    else:
        data["coveragePercentage"] = _as_number(data["coveragePercentage"], "coveragePercentage")

    if "gaps" not in data:
        data["gaps"] = []
    if not isinstance(data["gaps"], list):
        data["gaps"] = []

    for i, gap in enumerate(data["gaps"]):
        if "scriptSection" not in gap:
            gap["scriptSection"] = "unknown"
        if "unmatchedContent" not in gap:
            gap["unmatchedContent"] = ""


# ---------------------------------------------------------------------------
# Configurable Bedrock Model Helper
# ---------------------------------------------------------------------------

_TRANSIENT_BEDROCK_CODES = {
    "ThrottlingException", "TooManyRequestsException", "ServiceUnavailableException",
    "InternalServerException", "ModelNotReadyException", "ModelTimeoutException",
}
_TRANSIENT_BEDROCK_ERRORS = (
    botocore.exceptions.ReadTimeoutError,
    botocore.exceptions.ConnectTimeoutError,
    botocore.exceptions.EndpointConnectionError,
)

_DEFAULT_MODEL_ID = "us.amazon.nova-pro-v1:0"
_DEFAULT_MAX_TOKENS = 10000
_CLAUDE_MAX_TOKENS = 16000
# Amazon Ergo always reasons, and its reasoning tokens count against maxTokens
# (its model card asks for at least 8,192). The JSON stages need room after it.
_ERGO_MAX_TOKENS = 32000
_TEMPERATURE = 0.3
# Models that get no temperature: Claude 5.x refuses one ("`temperature` is
# deprecated for this model") and Ergo always reasons (its card recommends the
# default 1.0). Every other model keeps 0.3. Claude Opus 5.5 also always
# thinks, and its thinking counts against _CLAUDE_MAX_TOKENS.
_NO_TEMPERATURE_MODELS = re.compile(r"claude-(sonnet|haiku|opus)-5|amazon\.ergo", re.IGNORECASE)


def _model_settings(model_id: str) -> dict:
    """BedrockModel max_tokens / temperature for ``model_id`` (AgentModelId)."""
    if "ergo" in model_id.lower():
        max_tokens = _ERGO_MAX_TOKENS
    elif "claude" in model_id.lower():
        max_tokens = _CLAUDE_MAX_TOKENS
    else:
        max_tokens = _DEFAULT_MAX_TOKENS
    settings = {"max_tokens": max_tokens}
    if not _NO_TEMPERATURE_MODELS.search(model_id):
        settings["temperature"] = _TEMPERATURE
    return settings


def _get_bedrock_model(env_key: str = "AGENT_MODEL_ID") -> BedrockModel:
    """Return a BedrockModel configured from an environment variable.

    Args:
        env_key: Environment variable name to read the model ID from.
            Defaults to ``AGENT_MODEL_ID``. Falls back to ``AGENT_MODEL_ID``
            if the specified key is empty.

    Logic:
    1. Read the model ID from ``os.environ[env_key]``, falling back to
       ``AGENT_MODEL_ID`` if empty.
    2. If empty or not set → return BedrockModel with the default Nova Pro.
    3. max_tokens and temperature come from ``_model_settings``: 16000 for
       Claude, 32000 for Ergo, 10000 otherwise; temperature 0.3 except for
       Claude 5.x and Ergo, which get none.
    4. Attempt a lightweight Bedrock validation call to verify the model is
       accessible.
    5. On failure → log a warning and fall back to the default model.

    The returned model always uses ``streaming=False``.
    """
    model_id = os.environ.get(env_key, "").strip()
    if not model_id and env_key != "AGENT_MODEL_ID":
        model_id = os.environ.get("AGENT_MODEL_ID", "").strip()

    if not model_id:
        logger.info(f"AGENT_MODEL_ID not set, using default model: {_DEFAULT_MODEL_ID}")
        return BedrockModel(
            model_id=bedrock_model_id(_DEFAULT_MODEL_ID),
            streaming=False,
            **_model_settings(_DEFAULT_MODEL_ID),
        )

    # What to call, in order: the model through the rough-cut workflow's
    # tagged application inference profile (cost allocation, when configured),
    # the model id itself, then the default model the same two ways. The
    # first one a lightweight Bedrock call accepts is used.
    candidates = []
    for mid in (model_id, _DEFAULT_MODEL_ID):
        for target in (bedrock_model_id(mid), mid):
            if (mid, target) not in candidates:
                candidates.append((mid, target))

    bedrock_client = boto3.client("bedrock-runtime")
    chosen = candidates[-1]
    for mid, target in candidates:
        try:
            bedrock_client.converse(
                modelId=target,
                messages=[{"role": "user", "content": [{"text": "hi"}]}],
                inferenceConfig={"maxTokens": 1},
            )
            logger.info(f"Model {mid} validated successfully (via {target})")
            chosen = (mid, target)
            break
        except Exception as e:
            code = ((getattr(e, "response", None) or {}).get("Error") or {}).get("Code", "")
            if code in _TRANSIENT_BEDROCK_CODES or isinstance(e, _TRANSIENT_BEDROCK_ERRORS):
                # A busy model is still the right model: keep it. Strands retries
                # throttling on the real calls; falling back here would silently
                # switch the whole stage to another model for one 1-token probe.
                logger.warning(
                    f"Model {mid} check hit a transient error ({code or type(e).__name__}); "
                    f"keeping {mid}"
                )
                chosen = (mid, target)
                break
            logger.error(f"Model {mid} via {target} is not accessible ({e}), trying the next option")

    if chosen[0] != model_id:
        logger.error(f"Model {model_id} is not accessible, falling back to default: {_DEFAULT_MODEL_ID}")

    settings = _model_settings(chosen[0])
    logger.info(f"Model {chosen[0]}: {settings}")
    return BedrockModel(
        model_id=chosen[1],
        streaming=False,
        **settings,
    )


def _load_stability_cache(enriched_assets: list, staging_bucket: str,
                          raw: bool = False) -> dict:
    """Loads per-clip camera-stability maps written at ingest by the
    stability-analysis handler (stability/{itemId}/segments.json).

    Default: returns {itemId: [{startMs, endMs, label: usable|unusable}, ...]}.
    With ``raw=True``: returns the full stability JSON per clip (including the
    per-second metrics), so callers can re-derive spans with stricter rules
    (e.g. stable-only for B-roll). Clips without a stability file are simply
    absent — consumers treat that as "no stability data, don't filter".
    """
    cache = {}
    if not staging_bucket:
        return cache
    s3c = boto3.client("s3")
    for asset in enriched_assets:
        mid = asset.get("mimirItemId", "")
        if not mid:
            continue
        try:
            resp = s3c.get_object(Bucket=staging_bucket, Key=f"stability/{mid}/segments.json")
            data = json.loads(resp["Body"].read())
            if raw:
                cache[mid] = data
            elif data.get("segments"):
                cache[mid] = data["segments"]
        except Exception:
            pass
    logger.info(f"Loaded stability maps for {len(cache)} clips")
    return cache


def _stability_trim(item_id: str, start_s: float, end_s: float,
                    stability_cache: dict, min_clip_s: float = 2.0):
    """Constrains a candidate window to camera-stable footage.

    Intersects [start_s, end_s] with the clip's usable segments and returns the
    LARGEST usable sub-window as (start_s, end_s), or None when the window is
    entirely (or almost entirely) shaky/hunting footage. Windows for clips
    without stability data pass through unchanged.
    """
    segments = stability_cache.get(item_id)
    if not segments:
        return (start_s, end_s)

    win_start_ms = start_s * 1000
    win_end_ms = end_s * 1000
    best = None
    for seg in segments:
        if seg.get("label") != "usable":
            continue
        lo = max(win_start_ms, seg["startMs"])
        hi = min(win_end_ms, seg["endMs"])
        if hi - lo > (best[1] - best[0] if best else 0):
            best = (lo, hi)

    if not best or (best[1] - best[0]) < min_clip_s * 1000:
        return None
    return (best[0] / 1000.0, best[1] / 1000.0)


# Interrogative openers used (with a trailing "?") to detect an interviewer's
# question in a transcript sentence, so it can be excluded from a soundbite.
_INTERROGATIVE_OPENERS = (
    "what", "how", "why", "when", "where", "who", "which", "whose",
    "can you", "could you", "do you", "did you", "would you", "will you",
    "are you", "were you", "have you", "has ", "is there", "tell me",
    "talk about", "talk to me", "walk me through", "describe", "explain",
)


def _is_question(text: str) -> bool:
    """Heuristic: is this transcript sentence an interviewer's question?

    True when it ends with '?' or opens with a common interrogative. Used to
    exclude the reporter's question from the start/end of an interview soundbite.
    Works on any transcript source (Mimir or AWS Transcribe) since both carry
    sentence punctuation.
    """
    t = (text or "").strip().lower()
    if not t:
        return False
    if t.endswith("?"):
        return True
    return any(t.startswith(opener) for opener in _INTERROGATIVE_OPENERS)


def _precompute_candidates(parsed_sections: list, enriched_assets: list, top_k: int = 5) -> dict:
    """Pre-compute embedding candidates for all parsed sections outside the agent loop.

    Runs one embedding query per section in Python, returning the top-k
    candidates per section. For pkg_vo sections, also runs a separate query
    filtered to B-roll assets (short transcripts) to ensure cover footage
    is surfaced even when interview clips rank higher semantically.

    Args:
        parsed_sections: List of parsed section dicts from script analysis.
        enriched_assets: List of enriched asset dicts with mimirItemId.
        top_k: Number of candidates to return per section.

    Returns:
        Dict mapping section key → list of candidate dicts with itemId,
        distance, startTimeSeconds, endTimeSeconds.
    """
    item_ids = [a["mimirItemId"] for a in enriched_assets if a.get("hasEmbeddings")]
    if not item_ids:
        logger.warning("No assets with embeddings — skipping pre-computation")
        return {}

    vector_bucket = os.environ.get("VECTOR_BUCKET_NAME", "")
    index_name = os.environ.get("VECTOR_INDEX_NAME", "")
    if not vector_bucket or not index_name:
        logger.warning("Vector bucket/index not configured — skipping pre-computation")
        return {}

    s3vectors = boto3.client("s3vectors")
    bedrock = boto3.client("bedrock-runtime")
    fresh_ids = _fresh_item_ids(enriched_assets)

    # Classify assets by transcript length to identify likely B-roll
    # B-roll clips tend to have short/no transcripts (< 100 words)
    broll_item_ids = []
    staging_bucket = os.environ.get("TRANSCRIPT_STAGING_BUCKET", "")
    if staging_bucket:
        s3 = boto3.client("s3")
        for asset in enriched_assets:
            mid = asset.get("mimirItemId", "")
            if not mid or not asset.get("hasEmbeddings"):
                continue
            try:
                key = f"transcripts/{mid}/transcript.json"
                resp = s3.get_object(Bucket=staging_bucket, Key=key)
                data = json.loads(resp["Body"].read())
                word_count = len(data.get("fullTranscript", "").split())
                if word_count < 50:
                    broll_item_ids.append(mid)
            except Exception:
                # No transcript = likely B-roll
                broll_item_ids.append(mid)

        logger.info(f"Classified {len(broll_item_ids)} assets as likely B-roll (< 50 transcript words)")

    # Pre-load transcripts for SOT matching (transcript text search)
    transcript_cache = {}  # itemId -> transcript dict
    if staging_bucket:
        s3_tx = boto3.client("s3")
        for asset in enriched_assets:
            mid = asset.get("mimirItemId", "")
            if not mid or not asset.get("hasEmbeddings"):
                continue
            try:
                key = f"transcripts/{mid}/transcript.json"
                resp = s3_tx.get_object(Bucket=staging_bucket, Key=key)
                transcript_cache[mid] = json.loads(resp["Body"].read())
            except Exception:
                pass
        logger.info(f"Loaded {len(transcript_cache)} transcripts for SOT matching")

    # Camera-stability maps: used to keep shaky/hunting footage out of B-roll
    # picks. These live in the durable media-analysis bucket (STABILITY_BUCKET),
    # not the transient staging bucket, so they persist beyond staging's expiry.
    stability_bucket = os.environ.get("STABILITY_BUCKET") or staging_bucket
    stability_cache = _load_stability_cache(enriched_assets, stability_bucket)

    candidates_by_section = {}

    for section in parsed_sections:
        section_key = f"{section['sectionType']}_{section['orderIndex']}"
        text = section.get("content", "")
        if not text.strip():
            continue

        try:
            # Generate embedding
            embed_resp = bedrock.invoke_model(
                modelId="amazon.nova-2-multimodal-embeddings-v1:0",
                contentType="application/json",
                accept="application/json",
                body=json.dumps({
                    "taskType": "SINGLE_EMBEDDING",
                    "singleEmbeddingParams": {
                        "embeddingPurpose": "VIDEO_RETRIEVAL",
                        "embeddingDimension": 1024,
                        "text": {"truncationMode": "END", "value": text},
                    },
                }),
            )
            embed_body = json.loads(embed_resp["body"].read())
            query_vector = embed_body["embeddings"][0]["embedding"]

            # Query vector index — all assets
            query_resp = _query_vectors(
                s3vectors, fresh_ids,
                vectorBucketName=vector_bucket,
                indexName=index_name,
                queryVector={"float32": query_vector},
                topK=top_k,
                returnMetadata=True,
                returnDistance=True,
                filter={"itemId": {"$in": item_ids}},
            )

            candidates = []
            for v in query_resp.get("vectors", []):
                meta = v.get("metadata", {})
                cand_item = meta.get("itemId")
                start_s = meta.get("startTimeSeconds")
                end_s = meta.get("endTimeSeconds")
                # Constrain the segment to camera-stable footage; drop segments
                # that are entirely operator hunting/reframing.
                if start_s is not None and end_s is not None:
                    trimmed = _stability_trim(cand_item, start_s, end_s, stability_cache)
                    if trimmed is None:
                        continue
                    start_s, end_s = trimmed
                candidates.append({
                    "itemId": cand_item,
                    "distance": round(v.get("distance", 1.0), 4),
                    "startTimeSeconds": start_s,
                    "endTimeSeconds": end_s,
                    "segmentIndex": meta.get("segmentIndex"),
                })

            # Transcript text search: for any section with substantial text,
            # search clip transcripts for word overlap. This catches SOT
            # soundbites, reporter standups, anchor reads — any section where
            # the script text matches spoken words in a clip.
            if transcript_cache and len(text.split()) > 10:
                search_text = section.get("quotedText", "").lower().strip() if section.get("sectionType") == "pkg_sot" else text.lower().strip()
                if search_text:
                    tx_candidates = []
                    search_words = set(search_text.split())
                    for mid, tx in transcript_cache.items():
                        full_text = tx.get("fullTranscript", "").lower()
                        tx_words = set(full_text.split())
                        overlap = len(search_words & tx_words)
                        overlap_pct = overlap / max(len(search_words), 1)
                        if overlap_pct < 0.5:
                            continue
                        # Find the best matching window using sentences
                        best_start = None
                        best_end = None
                        best_score = 0
                        best_window_i = 0
                        best_window_j = 0
                        sentences = tx.get("sentences", [])
                        for i, sent in enumerate(sentences):
                            window_text = ""
                            window_start = sent.get("startTime", 0)
                            window_end = sent.get("endTime", 0)
                            for j in range(i, min(i + 10, len(sentences))):
                                s_text = sentences[j].get("text", "")
                                window_text += " " + s_text
                                window_end = sentences[j].get("endTime", window_end)
                                w_words = set(window_text.lower().split())
                                score = len(search_words & w_words) / max(len(search_words), 1)
                                if score > best_score:
                                    best_score = score
                                    best_start = window_start
                                    best_end = window_end
                                    best_window_i = i
                                    best_window_j = j
                                if score > 0.8:
                                    break
                        if best_score > 0.5 and best_start is not None:
                            # Tighten in-point: skip leading sentences that are
                            # the interviewer's QUESTION (interrogative or
                            # ?-terminated) or that don't contain the script's
                            # answer words (false starts, slate counts,
                            # "ready when you are"). This stops soundbites from
                            # opening on the reporter's question before the answer.
                            answer_start_idx = best_window_i
                            for k in range(best_window_i, best_window_j + 1):
                                sent_text = sentences[k].get("text", "")
                                sent_words = set(sent_text.lower().split())
                                if _is_question(sent_text):
                                    continue
                                if len(search_words & sent_words) >= 2:
                                    best_start = sentences[k].get("startTime", best_start)
                                    answer_start_idx = k
                                    break

                            # Trim out-point: drop trailing sentences that are
                            # follow-up questions so the soundbite ends on the
                            # interviewee's last answer word, not the next question.
                            end_idx = best_window_j
                            while end_idx > answer_start_idx and _is_question(sentences[end_idx].get("text", "")):
                                end_idx -= 1
                            best_end = sentences[end_idx].get("endTime", best_end)

                            tx_candidates.append({
                                "itemId": mid,
                                "distance": round(1.0 - best_score, 4),
                                "startTimeSeconds": best_start,
                                "endTimeSeconds": best_end,
                                "matchType": "transcript_text",
                                "matchConfidence": "high" if best_score > 0.7 else "low",
                            })
                    if tx_candidates:
                        tx_candidates.sort(key=lambda c: c["distance"])
                        candidates = tx_candidates + candidates
                        logger.info(f"Found {len(tx_candidates)} transcript matches for {section_key}")

            # For pkg_vo and pkg_sot sections, also query B-roll assets specifically
            # so cover footage gets surfaced even when interviews rank higher
            if section.get("sectionType") in ("pkg_vo", "pkg_sot") and broll_item_ids:
                try:
                    broll_resp = _query_vectors(
                        s3vectors, fresh_ids,
                        vectorBucketName=vector_bucket,
                        indexName=index_name,
                        queryVector={"float32": query_vector},
                        topK=3,
                        returnMetadata=True,
                        returnDistance=True,
                        filter={"itemId": {"$in": broll_item_ids}},
                    )
                    # Add B-roll candidates, tagged so the agent knows
                    existing_keys = {(c["itemId"], c.get("segmentIndex")) for c in candidates}
                    for v in broll_resp.get("vectors", []):
                        meta = v.get("metadata", {})
                        key = (meta.get("itemId"), meta.get("segmentIndex"))
                        if key not in existing_keys:
                            candidates.append({
                                "itemId": meta.get("itemId"),
                                "distance": round(v.get("distance", 1.0), 4),
                                "startTimeSeconds": meta.get("startTimeSeconds"),
                                "endTimeSeconds": meta.get("endTimeSeconds"),
                                "segmentIndex": meta.get("segmentIndex"),
                                "assetType": "broll",
                            })
                except Exception as e:
                    logger.warning(f"B-roll query failed for {section_key}: {e}")

            # For pkg_vo and pkg_sot sections, put B-roll candidates first so the agent
            # prefers them for V2 track placement
            if section.get("sectionType") in ("pkg_vo", "pkg_sot"):
                broll_cands = [c for c in candidates if c.get("assetType") == "broll"]
                other_cands = [c for c in candidates if c.get("assetType") != "broll"]
                candidates = broll_cands + other_cands

            candidates_by_section[section_key] = candidates
            logger.info(f"Pre-computed {len(candidates)} candidates for section {section_key}")

        except Exception as e:
            logger.warning(f"Failed to pre-compute candidates for section {section_key}: {e}")
            candidates_by_section[section_key] = []

    return candidates_by_section


def run_source_material(script_analysis: dict, enriched_assets: list) -> dict:
    """Search source material and return ranked candidate segments.

    Pre-computes embedding candidates for all parsed sections in Python,
    then passes the ranked candidates directly to a lean agent that only
    needs to do SOT word-timing alignment and produce the final JSON.
    This avoids the agent looping on transcript fetches and embedding queries.

    Args:
        script_analysis: The structured ScriptAnalysis dict produced by
            ``run_script_analysis``.
        enriched_assets: List of enriched asset dicts, each containing at
            least ``mimirItemId``, ``hasTranscript``, and ``hasEmbeddings``.

    Returns:
        A dict with ``candidateSegments`` and ``gaps`` conforming to the
        Source Material output schema.

    Raises:
        ValueError: If the agent output cannot be parsed or fails validation.
    """
    # Check if any assets are searchable — if none, skip the agent call
    has_searchable = any(
        a.get("hasTranscript") or a.get("hasEmbeddings")
        for a in enriched_assets
    )
    if not has_searchable:
        logger.warning("No assets with transcripts or embeddings — returning all gaps")
        gaps = []
        for section in script_analysis.get("parsedSections", []):
            gaps.append({
                "scriptSection": f"{section['sectionType']}_{section['orderIndex']}",
                "unmatchedContent": section.get("content", ""),
            })
        return {"candidateSegments": [], "gaps": gaps, "coveragePercentage": 0}

    parsed_sections = script_analysis.get("parsedSections", [])

    # Pre-compute embedding candidates outside the agent loop
    logger.info(f"Pre-computing embedding candidates for {len(parsed_sections)} sections")
    precomputed = _precompute_candidates(parsed_sections, enriched_assets, top_k=5)

    # Build asset metadata summary for the agent (no full transcripts)
    asset_lines = []
    for asset in enriched_assets:
        item_id = asset.get("mimirItemId", "unknown")
        title = asset.get("title", "untitled")
        line = f"- {title} (mimirItemId: {item_id}, hasTranscript: {asset.get('hasTranscript', False)})"
        if asset.get("generatedTranscriptS3Uri"):
            line += " [has generated transcript]"
        asset_lines.append(line)
    assets_text = "\n".join(asset_lines)

    user_message = (
        f"## Parsed Script Sections\n```json\n{json.dumps(parsed_sections, indent=2)}\n```\n\n"
        f"## Assets\n{assets_text}\n\n"
        f"## Pre-Computed Embedding Candidates\n"
        f"These are the top embedding matches per section (lower distance = more relevant):\n"
        f"```json\n{json.dumps(precomputed, indent=2)}\n```"
    )

    logger.info(f"Running Source Material Agent with {len(enriched_assets)} assets, {len(precomputed)} sections pre-computed")

    bedrock_model = _get_bedrock_model()

    def make_agent():
        return Agent(
            model=bedrock_model,
            system_prompt=SOURCE_MATERIAL_PROMPT,
            tools=[get_word_timing],
        )

    def parse(response_text: str) -> dict:
        # Parse JSON — try all json blocks, prefer the last valid one
        json_blocks = re.findall(r"```(?:json)?\s*([\s\S]*?)```", response_text)
        if not json_blocks:
            xml_match = re.search(r"<json>\s*([\s\S]*?)</json>", response_text)
            if xml_match:
                json_blocks = [xml_match.group(1)]
            else:
                brace_match = re.search(r"\{[\s\S]*\}", response_text)
                json_blocks = [brace_match.group(0)] if brace_match else [response_text]

        source_material = None
        last_error = None
        for block in reversed(json_blocks):
            try:
                candidate = json.loads(block.strip())
                if isinstance(candidate, dict) and "candidateSegments" in candidate:
                    source_material = candidate
                    break
            except json.JSONDecodeError as exc:
                last_error = exc
                continue

        if source_material is None:
            # Fall back to trying the last block raw
            try:
                source_material = json.loads(json_blocks[-1].strip())
            except json.JSONDecodeError as exc:
                raise ValueError(
                    f"Source Material Agent returned invalid JSON: {last_error or exc}"
                ) from exc
        if not isinstance(source_material, dict):
            raise ValueError("Source Material Agent returned JSON that is not an object")

        _validate_source_material(source_material)
        return source_material

    source_material = _run_json_agent(make_agent, user_message, parse, "Source Material")

    # Post-process: inject B-roll candidates for pkg_vo sections from pre-computed data.
    # The agent may not have selected B-roll clips, so we ensure they're available
    # for the Timeline Assembly Agent to use on V2.
    for seg in source_material.get("candidateSegments", []):
        section_key = seg.get("scriptSection", "")
        if not section_key.startswith("pkg_vo") and not section_key.startswith("pkg_sot"):
            continue
        precomputed_cands = precomputed.get(section_key, [])
        broll_cands = [c for c in precomputed_cands if c.get("assetType") == "broll"]
        if broll_cands:
            # Add a B-roll candidate to the segment if not already present
            broll_item_ids = {c.get("itemId") for c in broll_cands}
            existing_ids = {c.get("mimirItemId") for c in seg.get("candidates", [])}
            for bc in broll_cands:
                if bc.get("itemId") not in existing_ids:
                    seg["candidates"].append({
                        "mimirItemId": bc["itemId"],
                        "inPointMs": int((bc.get("startTimeSeconds") or 0) * 1000),
                        "outPointMs": int((bc.get("endTimeSeconds") or 0) * 1000),
                        "relevanceScore": round(1.0 - bc.get("distance", 1.0), 4),
                        "matchType": "embedding",
                        "content": "B-roll cover footage",
                        "trackPlacement": "v2_broll",
                        "audioType": "none",
                        "voiceoverSource": seg["candidates"][0].get("voiceoverSource") if seg.get("candidates") else "polly_generated",
                        "assetType": "broll",
                    })
            logger.info(f"Injected {len(broll_cands)} B-roll candidates into {section_key}")

    logger.info(
        f"Source material search complete: "
        f"{len(source_material['candidateSegments'])} sections matched, "
        f"{len(source_material['gaps'])} gaps"
    )
    return source_material


# ---------------------------------------------------------------------------
# Timeline Assembly Agent (Graph Node — Task 7.1)
# ---------------------------------------------------------------------------

_TIMELINE_REQUIRED_KEYS = {"timelineItemId", "summary", "sequenceDetails"}
_SUMMARY_REQUIRED_KEYS = {"clipCount", "totalDurationMs", "trackCount"}


def _validate_clip(clip: dict, clip_path: str) -> None:
    """Validate a single clip has required fields and fix minor inconsistencies.

    Auto-corrects duration to match end-start and outPoint-inPoint.
    """
    for key in ("start", "end", "duration", "inPoint", "outPoint", "mimirItemId"):
        if key not in clip:
            raise ValueError(f"{clip_path} missing required key: {key}")

    start = clip["start"]
    end = clip["end"]
    in_point = clip["inPoint"]
    out_point = clip["outPoint"]

    if start < 0:
        raise ValueError(f"{clip_path}: start ({start}) must be >= 0")
    if in_point < 0:
        raise ValueError(f"{clip_path}: inPoint ({in_point}) must be >= 0")
    if end <= start:
        raise ValueError(f"{clip_path}: end ({end}) must be > start ({start})")
    if out_point <= in_point:
        raise ValueError(f"{clip_path}: outPoint ({out_point}) must be > inPoint ({in_point})")

    # Auto-correct duration to match end - start
    correct_duration = end - start
    if clip["duration"] != correct_duration:
        logger.warning(f"{clip_path}: auto-correcting duration from {clip['duration']} to {correct_duration}")
        clip["duration"] = correct_duration

    # Auto-correct outPoint to match inPoint + duration if needed
    expected_out = in_point + correct_duration
    if out_point != expected_out:
        logger.warning(f"{clip_path}: auto-correcting outPoint from {out_point} to {expected_out}")
        clip["outPoint"] = expected_out


def _validate_no_overlapping_clips(clips: list, track_path: str) -> None:
    """Validate that clips on a track do not overlap.

    Clips are sorted by ``start`` and checked pairwise.

    Args:
        clips: List of clip dicts (must already have valid start/end).
        track_path: Human-readable path for error messages.

    Raises:
        ValueError: If any two clips overlap.
    """
    if len(clips) < 2:
        return
    sorted_clips = sorted(clips, key=lambda c: c["start"])
    for i in range(len(sorted_clips) - 1):
        if sorted_clips[i]["end"] > sorted_clips[i + 1]["start"]:
            raise ValueError(
                f"{track_path}: clip {i} (end={sorted_clips[i]['end']}) overlaps "
                f"with clip {i + 1} (start={sorted_clips[i + 1]['start']})"
            )


def _validate_timeline_assembly(data: dict) -> None:
    """Validate that *data* conforms to the Timeline Assembly output schema.

    Checks required top-level keys, summary fields, track structure (minimum
    4 tracks with at least 2 video and 2 audio), clip fields, clip invariants,
    and no-overlap constraint.

    Raises:
        ValueError: When required fields are missing or invariants are violated.
    """
    missing = _TIMELINE_REQUIRED_KEYS - set(data.keys())
    if missing:
        raise ValueError(f"Timeline assembly output missing required keys: {missing}")

    # timelineItemId
    if not isinstance(data["timelineItemId"], str) or not data["timelineItemId"]:
        raise ValueError("timelineItemId must be a non-empty string")

    # summary
    summary = data["summary"]
    if not isinstance(summary, dict):
        raise ValueError("summary must be an object")
    missing_summary = _SUMMARY_REQUIRED_KEYS - set(summary.keys())
    if missing_summary:
        raise ValueError(f"summary missing required keys: {missing_summary}")

    # sequenceDetails
    seq = data["sequenceDetails"]
    if not isinstance(seq, dict) or "tracks" not in seq:
        raise ValueError("sequenceDetails must be an object with a tracks array")
    if not isinstance(seq["tracks"], list):
        raise ValueError("sequenceDetails.tracks must be an array")

    tracks = seq["tracks"]

    # Validate minimum 4 tracks (V1, V2, A1, A2)
    if len(tracks) < 4:
        raise ValueError(
            f"Timeline must have at least 4 tracks (2 video + 2 audio), "
            f"got {len(tracks)}"
        )

    # Validate at least 2 video and 2 audio tracks
    video_count = 0
    audio_count = 0

    for t_idx, track in enumerate(tracks):
        track_path = f"tracks[{t_idx}]"
        for key in ("id", "name", "mediaType", "clips"):
            if key not in track:
                raise ValueError(f"{track_path} missing required key: {key}")
        if track["mediaType"] not in ("video", "audio"):
            raise ValueError(f"{track_path}: mediaType must be 'video' or 'audio'")
        if not isinstance(track["clips"], list):
            raise ValueError(f"{track_path}.clips must be an array")

        if track["mediaType"] == "video":
            video_count += 1
        else:
            audio_count += 1

        # Validate clips — audio-only clips (sourceType "audio-only") get
        # lenient validation since they may not carry all video-clip fields.
        for c_idx, clip in enumerate(track["clips"]):
            clip_path = f"{track_path}.clips[{c_idx}]"
            is_audio_only = clip.get("sourceType") == "audio-only"

            if is_audio_only:
                # Lenient validation for audio-only clips: require start,
                # end, duration, and mimirItemId but tolerate missing
                # inPoint / outPoint.
                for key in ("start", "end", "duration", "mimirItemId"):
                    if key not in clip:
                        raise ValueError(f"{clip_path} missing required key: {key}")
                if clip["start"] < 0:
                    raise ValueError(f"{clip_path}: start ({clip['start']}) must be >= 0")
                if clip["end"] <= clip["start"]:
                    raise ValueError(
                        f"{clip_path}: end ({clip['end']}) must be > start ({clip['start']})"
                    )
                # Auto-correct duration
                correct_duration = clip["end"] - clip["start"]
                if clip["duration"] != correct_duration:
                    logger.warning(
                        f"{clip_path}: auto-correcting duration from "
                        f"{clip['duration']} to {correct_duration}"
                    )
                    clip["duration"] = correct_duration
            else:
                _validate_clip(clip, clip_path)

        _validate_no_overlapping_clips(track["clips"], track_path)

    if video_count < 2:
        raise ValueError(
            f"Timeline must have at least 2 video tracks, got {video_count}"
        )
    if audio_count < 2:
        raise ValueError(
            f"Timeline must have at least 2 audio tracks, got {audio_count}"
        )


def _detect_reporter_vo(script_analysis: dict, enriched_assets: list) -> dict:
    """Detect reporter-provided voice-over by checking word overlap in Python.

    For each pkg_vo section, reads generated transcripts from S3 and computes
    word overlap using a sliding sentence window. Only considers clips under
    3 minutes (reporter standups/tracks) — long interview clips are excluded
    to avoid false positives from topic-word overlap.

    Args:
        script_analysis: ScriptAnalysis dict with parsedSections.
        enriched_assets: List of enriched asset dicts.

    Returns:
        Dict mapping str(orderIndex) → {voiceoverSource, mimirItemId (if reporter)}
    """
    bucket = os.environ.get("TRANSCRIPT_STAGING_BUCKET", "")
    if not bucket:
        logger.warning("TRANSCRIPT_STAGING_BUCKET not set — skipping VO detection")
        return {}

    s3 = boto3.client("s3")
    vo_tags = {}

    # Cache transcripts (full parsed objects, not just text)
    transcript_cache = {}

    # Pre-load transcripts and filter to short clips (< 3 min = likely reporter tracks)
    MAX_REPORTER_CLIP_DURATION = 300  # seconds (5 min — standups with retakes)
    for asset in enriched_assets:
        item_id = asset.get("mimirItemId", "")
        if not item_id:
            continue
        if not asset.get("generatedTranscriptS3Uri") and not asset.get("hasTranscript"):
            continue
        key = f"transcripts/{item_id}/transcript.json"
        try:
            resp = s3.get_object(Bucket=bucket, Key=key)
            tx = json.loads(resp["Body"].read().decode("utf-8"))
            # Check clip duration from last sentence
            sentences = tx.get("sentences", [])
            if sentences:
                duration = sentences[-1].get("endTime", 0)
                if duration > MAX_REPORTER_CLIP_DURATION:
                    continue  # Skip long clips (interviews)
            transcript_cache[item_id] = tx
        except Exception:
            pass

    logger.info(f"VO detection: {len(transcript_cache)} candidate clips (< {MAX_REPORTER_CLIP_DURATION}s)")

    for section in script_analysis.get("parsedSections", []):
        if section.get("sectionType") != "pkg_vo":
            continue

        order_index = section.get("orderIndex", 0)
        vo_text = section.get("content", "").strip()
        if not vo_text:
            continue

        vo_words = set(vo_text.lower().split())
        if not vo_words:
            continue

        best_overlap = 0.0
        best_asset_id = None
        best_start = None
        best_end = None

        for item_id, tx in transcript_cache.items():
            sentences = tx.get("sentences", [])
            if not sentences:
                continue

            # Sliding sentence window to find the best matching segment
            for i, sent in enumerate(sentences):
                window_text = ""
                window_start = sent.get("startTime", 0)
                window_end = sent.get("endTime", 0)
                for j in range(i, min(i + 10, len(sentences))):
                    window_text += " " + sentences[j].get("text", "")
                    window_end = sentences[j].get("endTime", window_end)
                    w_words = set(window_text.lower().split())
                    score = len(vo_words & w_words) / len(vo_words)
                    if score > best_overlap:
                        best_overlap = score
                        best_asset_id = item_id
                        best_start = window_start
                        best_end = window_end
                    if score > 0.85:
                        break
                if best_overlap > 0.85:
                    break

        if best_overlap >= 0.70 and best_asset_id:
            vo_tags[str(order_index)] = {
                "voiceoverSource": "reporter_provided",
                "mimirItemId": best_asset_id,
                "overlapPercentage": round(best_overlap * 100, 1),
                "inPointSeconds": round(best_start, 2) if best_start else 0,
                "outPointSeconds": round(best_end, 2) if best_end else 0,
            }
            logger.info(
                f"VO section {order_index}: reporter_provided from {best_asset_id} "
                f"({best_overlap:.0%} overlap, {best_start:.1f}s-{best_end:.1f}s)"
            )
        else:
            vo_tags[str(order_index)] = {
                "voiceoverSource": "polly_generated",
            }
            logger.info(
                f"VO section {order_index}: polly_generated "
                f"(best overlap: {best_overlap:.0%})"
            )

    return vo_tags


def _synthesize_voiceovers(
    script_analysis: dict,
    source_material: dict,
    story_id: str,
    story_title: str,
    parent_item_ids: list,
    vo_tags: dict = None,
    folder_id: str = None,
) -> dict:
    """Synthesize Polly voice-overs for polly_generated VO sections in Python.

    Only synthesizes sections tagged polly_generated by _detect_reporter_vo.
    Sections tagged reporter_provided are skipped.

    Args:
        script_analysis: ScriptAnalysis dict with parsedSections.
        source_material: Source material dict with candidateSegments.
        story_id: Story ID for S3 key organisation.
        story_title: Story title for Mimir item naming.
        parent_item_ids: Parent Mimir item IDs for the audio items.
        vo_tags: Dict from _detect_reporter_vo mapping orderIndex → tag info.

    Returns:
        Dict mapping str(orderIndex) → {mimirItemId, durationMs, s3Uri, sectionIndex, voiceoverSource}
    """
    bucket = os.environ.get("TRANSCRIPT_STAGING_BUCKET", "")
    mimir_api_key = None

    if vo_tags is None:
        vo_tags = {}

    vo_clips = {}

    for section in script_analysis.get("parsedSections", []):
        if section.get("sectionType") != "pkg_vo":
            continue

        order_index = section.get("orderIndex", 0)
        section_key = f"pkg_vo_{order_index}"
        tag_info = vo_tags.get(str(order_index), {"voiceoverSource": "polly_generated"})

        # If reporter-provided, pass through the tag info without Polly synthesis
        if tag_info.get("voiceoverSource") == "reporter_provided":
            vo_clips[str(order_index)] = {
                "mimirItemId": tag_info.get("mimirItemId", ""),
                "durationMs": section.get("estimatedDurationMs", 5000),
                "sectionIndex": order_index,
                "sectionKey": section_key,
                "voiceoverSource": "reporter_provided",
            }
            logger.info(f"VO section {section_key}: using reporter-provided audio from {tag_info.get('mimirItemId')}")
            continue

        text = section.get("content", "").strip()
        if not text:
            continue

        # Strip newsroom production cues/slugs (e.g. "PKG VO:", "((nats))") from
        # the text sent to Polly ONLY. The full script — cues included — is
        # still written to the SAGA instance for producers/anchors to read.
        spoken_text = sanitize_for_tts(text)
        if not spoken_text:
            logger.info(f"VO section {section_key}: only production cues, nothing to synthesize — skipping")
            continue

        logger.info(f"Synthesizing Polly VO for section {section_key}")

        try:
            # 1. Call Polly (engine/voice from POLLY_ENGINE / POLLY_VOICE_ID)
            audio_bytes = synthesize_speech_mp3(spoken_text)

            # 2. Upload to S3
            if not bucket:
                logger.warning("TRANSCRIPT_STAGING_BUCKET not set — skipping VO upload")
                continue

            s3_key = f"voiceover/{story_id}/{order_index}.mp3"
            s3 = boto3.client("s3")
            s3.put_object(Bucket=bucket, Key=s3_key, Body=audio_bytes, ContentType="audio/mpeg")
            s3_uri = f"s3://{bucket}/{s3_key}"
            duration_ms = round(len(audio_bytes) / (48000 / 8) * 1000)

            # 3. Create Mimir audio item
            if mimir_api_key is None:
                from tools import _get_mimir_api_key
                mimir_api_key = _get_mimir_api_key()

            import requests as _requests
            mimir_base = os.environ.get("MIMIR_API_BASE", "https://us.mjoll.no")
            item_title = f"{story_title} - VO {order_index}"
            create_payload = {
                "title": item_title,
                "itemType": "audio",
                "parentItemIds": parent_item_ids,
            }
            if folder_id:
                create_payload["folderParents"] = [folder_id]
            resp = _requests.post(
                f"{mimir_base}/api/v1/items",
                headers={
                    "Accept": "application/json",
                    "Content-Type": "application/json",
                    "x-mimir-cognito-id-token": f"Bearer {mimir_api_key}",
                },
                json=create_payload,
                timeout=30,
            )
            resp.raise_for_status()
            mimir_item_id = resp.json()["id"]

            # 4. Upload the actual MP3 file to Mimir via signed URL
            import uuid as _uuid
            lock_owner_id = str(_uuid.uuid4())
            try:
                # Create upload lock and get signed URL
                upload_resp = _requests.put(
                    f"{mimir_base}/api/v1/items/{mimir_item_id}/upload",
                    headers={
                        "Accept": "application/json",
                        "Content-Type": "application/json",
                        "x-mimir-cognito-id-token": f"Bearer {mimir_api_key}",
                    },
                    json={
                        "lockOwnerInstanceId": lock_owner_id,
                        "fileName": f"vo_{order_index}.mp3",
                    },
                    timeout=30,
                )
                upload_resp.raise_for_status()
                upload_data = upload_resp.json()
                signed_url = upload_data.get("uploadSignedUrl", "")

                if signed_url:
                    # Upload the MP3 bytes to the signed URL
                    put_resp = _requests.put(
                        signed_url,
                        data=audio_bytes,
                        headers={"Content-Type": "audio/mpeg"},
                        timeout=60,
                    )
                    put_resp.raise_for_status()
                    logger.info(f"Uploaded VO audio to Mimir item {mimir_item_id}")

                    # Release the upload lock
                    _requests.delete(
                        f"{mimir_base}/api/v1/items/{mimir_item_id}/upload",
                        headers={
                            "Accept": "application/json",
                            "Content-Type": "application/json",
                            "x-mimir-cognito-id-token": f"Bearer {mimir_api_key}",
                        },
                        json={"lockOwnerInstanceId": lock_owner_id},
                        timeout=30,
                    )
                else:
                    logger.warning(f"No signed URL returned for VO item {mimir_item_id}")
            except Exception as upload_err:
                # requests' HTTPError text names the pre-signed upload URL.
                logger.warning(f"Failed to upload VO media to Mimir item {mimir_item_id}: {strip_url_queries(upload_err)}")

            vo_clips[str(order_index)] = {
                "mimirItemId": mimir_item_id,
                "durationMs": duration_ms,
                "s3Uri": s3_uri,
                "sectionIndex": order_index,
                "sectionKey": section_key,
                "voiceoverSource": "polly_generated",
            }
            logger.info(f"VO section {section_key}: synthesized {duration_ms}ms, Mimir item {mimir_item_id}")

        except Exception as e:
            logger.error(f"Failed to synthesize VO for section {section_key}: {e}")
            # Non-fatal — continue with remaining sections

    logger.info(f"Synthesized {len(vo_clips)} VO clips in Python")
    return vo_clips


def _save_artifact(story_id: str, stage: str, data: dict, run_id: str = "") -> None:
    """Save a pipeline artifact to S3 for debugging and analysis."""
    bucket = os.environ.get("TRANSCRIPT_STAGING_BUCKET", "")
    if not bucket:
        return
    try:
        s3 = boto3.client("s3")
        key = f"rough-cut-artifacts/{story_id}/{run_id}/{stage}.json"
        s3.put_object(
            Bucket=bucket, Key=key,
            Body=json.dumps(data, indent=2),
            ContentType="application/json",
        )
        logger.info(f"Saved artifact: s3://{bucket}/{key}")
    except Exception as e:
        logger.warning(f"Failed to save artifact {stage}: {e}")


def _normalize_primary_sequence(assembly: dict, script_analysis: dict,
                                source_material: dict, vo_clips: dict) -> None:
    """Deterministically re-layout the narrative clips (V1 A-roll + A1 VO).

    The assembly agent computes clip start/end positions with LLM arithmetic,
    which can drift mid-timeline — placing VO narration on top of interview
    soundbites (cross-track audio overlap) or even swapping section order.
    The narrative is strictly sequential (script sections in order, exactly one
    narrative clip per section), so positions are recomputed in Python:

    1. Build the expected section order from parsedSections.
    2. Match each placed V1/A1 clip to its section by identity (VO clips via
       vo_clips[orderIndex].mimirItemId; SOT/anchor clips via the section's
       source-material candidates).
    3. Walk sections in order, packing matched clips back-to-back; each clip
       keeps its own duration (outPoint - inPoint, or the VO durationMs).

    Unmatched clips (if any) are appended afterwards in their original start
    order. Modifies the assembly in place. V2 B-roll is rebuilt afterwards by
    _rebuild_v2_broll against the corrected V1/A1 range.
    """
    seq = assembly.get("sequenceDetails", {})
    tracks_by_id = {t.get("id"): t for t in seq.get("tracks", [])}
    v1_clips = (tracks_by_id.get(1) or {}).get("clips", [])
    a1_clips = (tracks_by_id.get(3) or {}).get("clips", [])
    primary = list(v1_clips) + list(a1_clips)
    if not primary:
        return

    def clip_duration(c):
        dur = c.get("duration") or 0
        if dur <= 0:
            dur = max(0, (c.get("outPoint") or 0) - (c.get("inPoint") or 0))
        return dur

    # Identity lookup: section key -> acceptable mimirItemIds
    vo_items = {}  # orderIndex(str) -> mimirItemId
    for k, v in (vo_clips or {}).items():
        if isinstance(v, dict) and v.get("mimirItemId"):
            vo_items[str(k)] = v["mimirItemId"]
    section_candidates = {}  # scriptSection key -> set of mimirItemIds
    for seg in (source_material or {}).get("candidateSegments", []):
        key = seg.get("scriptSection", "")
        ids = {c.get("mimirItemId") for c in seg.get("candidates", []) if c.get("mimirItemId")}
        if key and ids:
            section_candidates[key] = ids

    unplaced = sorted(primary, key=lambda c: (c.get("start", 0), c.get("end", 0)))

    def take(match_fn):
        for i, c in enumerate(unplaced):
            if match_fn(c):
                return unplaced.pop(i)
        return None

    ordered = []
    sections = sorted(script_analysis.get("parsedSections", []),
                      key=lambda s: s.get("orderIndex", 0))
    for section in sections:
        stype = section.get("sectionType", "")
        okey = str(section.get("orderIndex", ""))
        clip = None
        if stype == "pkg_vo" and okey in vo_items:
            clip = take(lambda c: c.get("mimirItemId") == vo_items[okey])
        elif stype in ("pkg_sot", "anchor_intro", "reporter_live", "live_tag", "anchor_qa"):
            ids = section_candidates.get(f"{stype}_{okey}", set())
            if ids:
                clip = take(lambda c: c.get("mimirItemId") in ids)
        if clip is not None:
            ordered.append(clip)

    if unplaced:
        logger.warning(f"Sequence normalization: {len(unplaced)} narrative clip(s) "
                       f"did not match a script section — appending in start order")
        ordered.extend(unplaced)

    # Re-pack back-to-back; positions no longer depend on LLM arithmetic.
    pos = 0
    moved = 0
    for c in ordered:
        dur = clip_duration(c)
        if c.get("start") != pos:
            moved += 1
        c["start"] = pos
        c["end"] = pos + dur
        c["duration"] = dur
        pos += dur
    logger.info(f"Sequence normalization: {len(ordered)} narrative clips packed, "
                f"{moved} repositioned, total {pos}ms")


def _track_clips(assembly: dict, track_id: int) -> list:
    """The clips on track *track_id* (1 = V1, 2 = V2, 3 = A1, 4 = A2), or []."""
    for track in assembly.get("sequenceDetails", {}).get("tracks", []):
        if track.get("id") == track_id:
            return track.get("clips") or []
    return []


def _v1_track(assembly: dict) -> dict:
    """The assembly's V1 track, created (empty) when the model left it out."""
    tracks = assembly.setdefault("sequenceDetails", {}).setdefault("tracks", [])
    v1 = next((t for t in tracks if t.get("id") == 1), None)
    if v1 is None:
        v1 = {"id": 1, "name": "V1 - A-roll", "mediaType": "video", "clips": []}
        tracks.insert(0, v1)
    return v1


def _short_form_target_ms(shot_config: dict = None) -> int:
    """Target TRT in ms for a short-form cut, else 0.

    Short-form (VO / VOSOT / AI-VO) means a ``target_video_duration_s`` of 30s
    or less, the same threshold _synthesize_script_from_context uses. Those
    profiles pad the narrative with a nats-only head and tail up to the target
    (issue #34). Package (~90s) and calls without a shot config return 0 and
    keep the narrative-length timeline.
    shortcut: the profile is inferred from the target length, so an operator
    who sets PACKAGE_TARGET_VIDEO_DURATION_S <= 30 also gets the padding; pass
    an explicit profile flag if that case matters.
    """
    target_s = (shot_config or {}).get("target_video_duration_s") or 0
    if 0 < target_s <= 30:
        return int(target_s * 1000)
    return 0


def _normalize_primary_sequence(assembly: dict, script_analysis: dict,
                                source_material: dict, vo_clips: dict,
                                shot_config: dict = None) -> None:
    """Deterministically re-layout the narrative clips (V1 A-roll + VO track).

    The assembly agent computes clip start/end positions with LLM arithmetic,
    which can drift mid-timeline — placing generated VO narration (rendered on
    A5) on top of interview soundbites (V1 audio, rendered on A1+A2), or even
    swapping section order. The narrative is strictly sequential (one narrative
    clip per script section, in section order), so positions are recomputed in
    Python:

    1. Build the expected section order from parsedSections.
    2. Match each placed V1/VO clip to its section by identity (VO clips via
       vo_clips[orderIndex].mimirItemId; SOT/anchor clips via the section's
       source-material candidates).
    3. Walk sections in order, packing matched clips back-to-back; each clip
       keeps its own duration (outPoint - inPoint, or the VO durationMs).

    Unmatched clips (if any) are appended afterwards in their original start
    order. Modifies the assembly in place. Runs BEFORE _rebuild_v2_broll so the
    B-roll rebuild sees the corrected V1/VO range.

    Short-form cuts (see _short_form_target_ms) start the narrative at a head
    offset of half the spare time, ``(target - narrative) // 2``, so the
    rebuild can fill a nats-only head and tail around it. When the narrative
    is already at or over the target, it starts at 0 as before. Positions stay
    in ms; the payload builder snaps every boundary to a 29.97fps frame.
    """
    seq = assembly.get("sequenceDetails", {})
    tracks_by_id = {t.get("id"): t for t in seq.get("tracks", [])}
    v1_clips = (tracks_by_id.get(1) or {}).get("clips", [])
    vo_track_clips = (tracks_by_id.get(3) or {}).get("clips", [])
    primary = list(v1_clips) + list(vo_track_clips)
    if not primary:
        return

    def clip_duration(c):
        dur = c.get("duration") or 0
        if dur <= 0:
            dur = max(0, (c.get("outPoint") or 0) - (c.get("inPoint") or 0))
        return dur

    # Identity lookups: which mimirItemIds belong to which script section
    vo_items = {}  # orderIndex(str) -> mimirItemId
    for k, v in (vo_clips or {}).items():
        if isinstance(v, dict) and v.get("mimirItemId"):
            vo_items[str(k)] = v["mimirItemId"]
    section_candidates = {}  # scriptSection key -> set of mimirItemIds
    for seg in (source_material or {}).get("candidateSegments", []):
        key = seg.get("scriptSection", "")
        ids = {c.get("mimirItemId") for c in seg.get("candidates", []) if c.get("mimirItemId")}
        if key and ids:
            section_candidates[key] = ids

    unplaced = sorted(primary, key=lambda c: (c.get("start", 0), c.get("end", 0)))

    def take(match_fn):
        for i, c in enumerate(unplaced):
            if match_fn(c):
                return unplaced.pop(i)
        return None

    ordered = []
    sections = sorted(script_analysis.get("parsedSections", []),
                      key=lambda s: s.get("orderIndex", 0))
    for section in sections:
        stype = section.get("sectionType", "")
        okey = str(section.get("orderIndex", ""))
        clip = None
        if stype == "pkg_vo" and okey in vo_items:
            vo_id = vo_items[okey]
            clip = take(lambda c: c.get("mimirItemId") == vo_id)
        elif stype in ("pkg_sot", "anchor_intro", "reporter_live", "live_tag", "anchor_qa"):
            ids = section_candidates.get(f"{stype}_{okey}", set())
            if ids:
                clip = take(lambda c: c.get("mimirItemId") in ids)
        if clip is not None:
            ordered.append(clip)

    if unplaced:
        logger.warning(f"Sequence normalization: {len(unplaced)} narrative clip(s) "
                       f"did not match a script section — appending in start order")
        ordered.extend(unplaced)

    # Short-form head pad: center the narrative in the target TRT (issue #34).
    narrative_ms = sum(clip_duration(c) for c in ordered)
    head = max(0, (_short_form_target_ms(shot_config) - narrative_ms) // 2)

    # Re-pack back-to-back; positions no longer depend on LLM arithmetic.
    pos = head
    moved = 0
    for c in ordered:
        dur = clip_duration(c)
        if c.get("start") != pos:
            moved += 1
        c["start"] = pos
        c["end"] = pos + dur
        c["duration"] = dur
        pos += dur
    logger.info(f"Sequence normalization: {len(ordered)} narrative clips packed, "
                f"{moved} repositioned, head {head}ms, narrative {narrative_ms}ms, "
                f"ends at {pos}ms")


def _stable_only_segments(stability_data: dict, min_span_ms: int = 3000,
                          max_mag: float = 0.3) -> list:
    """Derives strictly locked-off usable spans from per-second metrics.

    B-roll cover should be truly static shots. The 'stable' label alone is not
    strict enough: slow COHERENT handheld drift (mag 0.3-1.0 with consistent
    direction) is classified stable — it escapes both the "move" rule (needs
    mag >= 1.0) and the "jiggle" rule (needs incoherence) — yet reads as shaky
    cover on screen. So a second is B-roll-usable only when it is labeled
    'stable' AND its motion magnitude is below ``max_mag`` (near-zero motion).

    Consecutive usable seconds are merged; spans shorter than ``min_span_ms``
    are discarded (slivers make useless B-roll). Returns segments in the same
    {startMs, endMs, label} shape _stability_trim expects.
    """
    seconds = stability_data.get("seconds") or []
    if not seconds:
        return stability_data.get("segments") or []
    duration_ms = stability_data.get("durationMs") or 0
    segments = []
    for r in sorted(seconds, key=lambda r: r.get("sec", 0)):
        start = r["sec"] * 1000
        end = min((r["sec"] + 1) * 1000, duration_ms or (r["sec"] + 1) * 1000)
        locked = r.get("label") == "stable" and (r.get("mag") or 0) < max_mag
        label = "usable" if locked else "unusable"
        if segments and segments[-1]["label"] == label:
            segments[-1]["endMs"] = end
        else:
            segments.append({"startMs": start, "endMs": end, "label": label})
    return [s for s in segments
            if s["label"] == "unusable" or (s["endMs"] - s["startMs"]) >= min_span_ms]


def _fill_spans(spans: list, candidate_pool: list, used_segments: set,
                broll_cover: bool = False, min_clip_ms: int = 3000,
                target_clip_ms: int = 6000, max_clip_ms: int = None,
                prev_item_id: str = None) -> list:
    """Fills each (start, end) span with clips from the candidate pool.

    Picks unused candidates (deduped on itemId+segmentIndex across both video
    tracks via the shared ``used_segments`` set), targeting ``target_clip_ms``
    clips and avoiding clips shorter than ``min_clip_ms`` (short slivers read as
    jumpy) — except when a smaller remainder must be filled to keep a V1 span
    complete, since a V1 remainder would be an (unsupported) gap on a video
    track.

    ``max_clip_ms`` (when set) is a hard ceiling on any single shot's on-screen
    duration, so editorial "shots stay within N seconds" rules are enforced in
    code rather than left to the LLM. Defaults preserve the original ~6s target
    with no ceiling (legacy "full" behavior).

    When ``broll_cover`` is True the clips are flagged so the payload builder
    emits their audio at reduced gain (nat sound under voice-over).

    When every unused segment is spent, the span is not left with a gap (#78):
    the filler first takes the unused rest of a segment it already cut from
    (new in/out points in the same source window), then repeats windows,
    least-used first. Only an empty pool leaves a gap. Cuts the unused pool can
    fill come out as before.
    """
    TARGET_CLIP_MS = target_clip_ms
    filled = []
    # Source ms already cut from each segment, and how often each was used,
    # so a spent pool reuses the rest of a window before repeating one.
    consumed = {}
    uses = {}
    reused = []
    # Track the last placed source so two shots from the SAME source clip are
    # not placed back-to-back (reads as a jump cut) and coverage stays varied.
    last_item = prev_item_id
    for span_start, span_end in spans:
        position = span_start
        while position < span_end:
            remaining = span_end - position

            def window_ms(c):
                return int((c["endTimeSeconds"] - c["startTimeSeconds"]) * 1000)

            def unused(avoid):
                for c in candidate_pool:
                    if (c["itemId"], c["segmentIndex"]) in used_segments:
                        continue
                    if avoid is not None and c["itemId"] == avoid:
                        continue
                    yield c, window_ms(c)

            def rest_of_used(avoid):
                # Tier 2: the part of a used segment after its last cut.
                for c in candidate_pool:
                    key = (c["itemId"], c["segmentIndex"])
                    done = consumed.get(key)
                    if done is None or (avoid is not None and c["itemId"] == avoid):
                        continue
                    end_ms = int(c["endTimeSeconds"] * 1000)
                    if end_ms - done > 0:
                        yield dict(c, startTimeSeconds=done / 1000.0), end_ms - done

            def repeats(avoid):
                # Tier 3: whole windows again, least-used first (stable order).
                order = sorted(candidate_pool, key=lambda c: uses.get(
                    (c["itemId"], c["segmentIndex"]), 0))
                for c in order:
                    if avoid is not None and c["itemId"] == avoid:
                        continue
                    yield c, window_ms(c)

            def choose(avoid, candidates=unused):
                # Closing move: one clip finishes the span exactly (no tail),
                # unless the remainder would exceed the max shot ceiling.
                if remaining <= TARGET_CLIP_MS + min_clip_ms and (
                    max_clip_ms is None or remaining <= max_clip_ms
                ):
                    for c, cand_dur in candidates(avoid):
                        if cand_dur >= remaining:
                            return c, remaining
                # Normal pick: longest-viable candidate at target length, then
                # guard the span tail so we never leave a sub-minimum sliver
                # (1-second flash clips) — nor exceed the max ceiling.
                for c, cand_dur in candidates(avoid):
                    if cand_dur >= min(min_clip_ms, remaining):
                        source_dur = cand_dur
                        cd = min(TARGET_CLIP_MS, remaining, source_dur)
                        if max_clip_ms is not None:
                            cd = min(cd, max_clip_ms)
                        if 0 < remaining - cd < min_clip_ms:
                            if remaining >= 2 * min_clip_ms:
                                # Rebalance: shorten this shot so the leftover
                                # tail is itself >= min (both shots land within
                                # [min, max]) instead of a flash-frame remainder.
                                cd = remaining - min_clip_ms
                                if max_clip_ms is not None:
                                    cd = min(cd, max_clip_ms)
                                cd = min(cd, source_dur)
                            elif (source_dur >= remaining
                                  and (max_clip_ms is None
                                       or remaining <= max_clip_ms + min_clip_ms)):
                                # Span too short to split into two >= min shots —
                                # one slightly-long shot beats a flash frame.
                                cd = remaining
                        return c, cd
                return None, 0

            # Prefer a DIFFERENT source than the previous shot; fall back to
            # allowing the same source only when nothing else can fill the span.
            best, clip_dur = choose(last_item)
            if best is None:
                best, clip_dur = choose(None)
            if best is None:
                # Unused pool spent (#78): rest of a used window, then repeats.
                for tier in (rest_of_used, repeats):
                    best, clip_dur = choose(last_item, tier)
                    if best is None:
                        best, clip_dur = choose(None, tier)
                    if best is not None:
                        if not reused:
                            logger.info(f"B-roll pool spent at {position}ms; reusing "
                                        f"source windows ({tier.__name__} first)")
                        reused.append(tier.__name__)
                        break
            if best is None:
                # Last resort: any window with footage, even under the minimum
                # shot length, so V1 stays gapless.
                best = next((c for c, d in repeats(None) if d > 0), None)
                clip_dur = window_ms(best) if best else 0
            if not best:
                logger.warning(f"B-roll pool exhausted; span covered only to {position}ms of {span_end}ms")
                break
            key = (best["itemId"], best["segmentIndex"])
            used_segments.add(key)

            src_start_ms = int(best["startTimeSeconds"] * 1000)
            src_end_ms = int(best["endTimeSeconds"] * 1000)
            clip_dur = min(clip_dur, src_end_ms - src_start_ms, remaining)
            if clip_dur <= 0:
                continue
            consumed[key] = src_start_ms + clip_dur
            uses[key] = uses.get(key, 0) + 1

            clip = {
                "start": position,
                "end": position + clip_dur,
                "duration": clip_dur,
                "inPoint": src_start_ms,
                "outPoint": src_start_ms + clip_dur,
                "mimirItemId": best["itemId"],
            }
            if broll_cover:
                clip["brollCover"] = True
            filled.append(clip)
            last_item = best["itemId"]
            position += clip_dur
    if reused:
        logger.info(f"B-roll reuse: {reused.count('rest_of_used')} shot(s) from the rest "
                    f"of a used window, {reused.count('repeats')} repeated window(s)")
    return filled


def _broll_eligible_item_ids(enriched_assets, max_words=50):
    """Return the item IDs that are true B-roll cover — clips with little or no
    speech — excluding interview / standup / soundbite footage whose audio (and
    on-camera talking head) doesn't belong under a live-read voice-over.

    Classification uses the generated transcript word count in the staging
    bucket: a clip with fewer than *max_words* words (or no transcript at all)
    is cover-eligible; anything wordier is treated as a talking-head/interview
    clip and excluded. Returns None when transcripts can't be read (no staging
    bucket), signalling the caller to fall back to all clips.
    """
    if not os.environ.get("TRANSCRIPT_STAGING_BUCKET", ""):
        return None
    # No transcript on file (0 words) → almost certainly B-roll cover.
    return [a["mimirItemId"] for a in enriched_assets
            if a.get("mimirItemId") and a.get("hasEmbeddings")
            and (_transcript_word_count(a["mimirItemId"]) or 0) < max_words]


# A clip with at least this many transcript words is a talking clip (interview,
# standup, press conference). The same threshold as _broll_eligible_item_ids
# and the post-deploy smoke check.
_TALKING_MIN_WORDS = 50

# Generated transcripts read from the staging bucket, keyed by (bucket, item).
# run_timeline_assembly clears it at the start of each run.
_transcript_cache: dict = {}


def _reset_transcript_cache() -> None:
    _transcript_cache.clear()


# A clip embedded in this run (embeddedThisRun, set by invoke-rough-cut-agent)
# may not be returned by its first vector query. S3 Vectors documents writes as
# strongly consistent, so this is a guard, not an observed delay: a query whose
# filter names fresh clips and returns fewer hits than it must is retried
# briefly, within a per-run budget so a story with many sections stays fast.
# shortcut: fixed delays and budget; tune if a live run shows a real lag.
_FRESH_RETRY_DELAYS_S = (2, 4)
_FRESH_RETRY_BUDGET_S = 12.0
_fresh_retry_spent = [0.0]


def _reset_vector_retry_budget() -> None:
    _fresh_retry_spent[0] = 0.0


def _fresh_item_ids(enriched_assets) -> set:
    """Clips whose vectors were stored by EnsureEmbeddings in this run."""
    return {a["mimirItemId"] for a in (enriched_assets or [])
            if a.get("mimirItemId") and a.get("embeddedThisRun")}


def _query_vectors(client, fresh_ids=(), sleep=None, **kwargs):
    """``client.query_vectors(**kwargs)``, retried when it comes back short
    for a filter that names clips embedded in this run.

    Every clip in the filter has at least one vector, so a complete answer
    holds at least ``min(topK, clips in the filter)`` hits. A shorter answer
    is retried after each of _FRESH_RETRY_DELAYS_S while the run's budget
    lasts, keeping the fullest answer. Queries over warm clips only are never
    retried. Callers fall back to the story's clips when the answer stays
    short (see _rebuild_broll_tracks).
    """
    resp = client.query_vectors(**kwargs)
    ids = ((kwargs.get("filter") or {}).get("itemId") or {}).get("$in") or []
    fresh_in_filter = set(ids) & set(fresh_ids or ())
    if not fresh_in_filter:
        return resp
    expected = min(int(kwargs.get("topK") or 1), len(ids))
    sleep = sleep or time.sleep
    for delay in _FRESH_RETRY_DELAYS_S:
        if len(resp.get("vectors") or []) >= expected:
            return resp
        if _fresh_retry_spent[0] + delay > _FRESH_RETRY_BUDGET_S:
            break
        logger.warning(
            f"Vector query returned {len(resp.get('vectors') or [])} of at least {expected} "
            f"hits for {len(fresh_in_filter)} clip(s) embedded in this run; retrying in {delay}s")
        sleep(delay)
        _fresh_retry_spent[0] += delay
        again = client.query_vectors(**kwargs)
        if len(again.get("vectors") or []) > len(resp.get("vectors") or []):
            resp = again
    if len(resp.get("vectors") or []) < expected:
        logger.warning(
            f"Vector query still short ({len(resp.get('vectors') or [])} of {expected} hits) "
            f"after retries; the story's own clips fill the rest")
    return resp


def _staged_transcript(mimir_item_id: str):
    """The generated transcript for *mimir_item_id* from the staging bucket
    (``{fullTranscript, sentences: [{text, startTime, endTime, words}]}``,
    times in seconds), ``{}`` when there is none, or None when no staging
    bucket is configured."""
    staging = os.environ.get("TRANSCRIPT_STAGING_BUCKET", "")
    if not staging:
        return None
    key = (staging, mimir_item_id)
    if key not in _transcript_cache:
        try:
            resp = boto3.client("s3").get_object(
                Bucket=staging, Key=f"transcripts/{mimir_item_id}/transcript.json")
            data = json.loads(resp["Body"].read())
            _transcript_cache[key] = data if isinstance(data, dict) else {}
        except Exception:
            _transcript_cache[key] = {}
    return _transcript_cache[key]


def _transcript_word_count(mimir_item_id: str):
    """Words in the item's generated transcript; None without a staging bucket."""
    transcript = _staged_transcript(mimir_item_id)
    if transcript is None:
        return None
    return len(str(transcript.get("fullTranscript") or "").split())


def _transcript_sentences(mimir_item_id: str) -> list:
    """The item's transcript sentences as dicts with ``startMs``, ``endMs``,
    ``text`` and ``words`` (each ``{startMs, endMs, text}``), in time order.
    Entries without usable times are skipped; [] when there is no transcript."""
    out = []
    for s in (_staged_transcript(mimir_item_id) or {}).get("sentences") or []:
        try:
            start = int(round(float(s["startTime"]) * 1000))
            end = int(round(float(s["endTime"]) * 1000))
        except (KeyError, TypeError, ValueError):
            continue
        if end <= start:
            continue
        words = []
        for w in s.get("words") or []:
            try:
                ws, we = int(round(float(w["startTime"]) * 1000)), int(round(float(w["endTime"]) * 1000))
            except (KeyError, TypeError, ValueError):
                continue
            if we > ws:
                words.append({"startMs": ws, "endMs": we, "text": str(w.get("word") or "")})
        out.append({"startMs": start, "endMs": end, "text": str(s.get("text") or ""),
                    "words": words})
    return sorted(out, key=lambda s: s["startMs"])


# Common words of four or more letters that say nothing about a story.
_QUERY_STOPWORDS = frozenset(
    "about after again also back been before being from have here into just know "
    "like more much only over really said says some than that their them then "
    "there these they this those very want were what when where which while will "
    "with would your going think".split())


def _query_terms(text: str) -> set:
    """Lower-case content words (4+ letters, no stopwords) of *text*."""
    return {w for w in re.findall(r"[a-z']{4,}", (text or "").lower())
            if w not in _QUERY_STOPWORDS}


def _frame_floor_ms(ms: int) -> int:
    """*ms* rounded down to a whole 29.97 fps frame (1001/30 ms)."""
    return int(int(ms * 30 // 1001) * 1001 // 30)


def _pool_soundbite(enriched_assets: list, query_text: str, shot_config: dict = None):
    """VOSOT (#27): pick a soundbite from the story's own video when Source
    Material has no pkg_sot candidate (Script Analysis wrote no pkg_sot
    section, so nothing was matched).

    Talking clips are video items with at least _TALKING_MIN_WORDS transcript
    words. In each, the bite window is a run of whole transcript sentences, none
    of them a question (the interviewer's), lasting between the minimum shot
    length and the profile's soundbite cap (``max_soundbite_s``, else the time
    the live read leaves in the target). A window scores by the story-query
    terms it shares (title and script text), then by its clip's transcript
    words (the main talking clip), then by length, then input order.

    Returns a V1 clip dict, or None when no talking clip has a usable window.
    """
    shot = shot_config or {}
    target_ms = int(shot.get("target_video_duration_s", 30) * 1000)
    max_ms = int((shot.get("max_soundbite_s") or 0) * 1000) or max(
        1000, target_ms - int(shot.get("script_duration_s", 20) * 1000))
    min_ms = min(max_ms, int(shot.get("min_shot_duration_s", 3) * 1000))
    query = _query_terms(query_text)

    best, best_key = None, None
    for order, asset in enumerate(enriched_assets or []):
        mid = asset.get("mimirItemId")
        if not mid or asset.get("itemType") != "video":
            continue
        words = _transcript_word_count(mid) or 0
        if words < _TALKING_MIN_WORDS:
            continue
        sentences = _transcript_sentences(mid)
        for i, first in enumerate(sentences):
            if _is_question(first["text"]):
                continue
            terms = set()
            for last in sentences[i:]:
                if _is_question(last["text"]):
                    break
                dur = last["endMs"] - first["startMs"]
                if dur > max_ms and last is first:
                    # One sentence longer than the cap: end at the last word
                    # that fits.
                    ends = [w["endMs"] for w in first["words"]
                            if w["endMs"] <= first["startMs"] + max_ms]
                    dur = (max(ends) - first["startMs"]) if ends else 0
                    if dur < min_ms:
                        break
                    last = None  # no further sentence can join this window
                elif dur > max_ms:
                    break
                terms |= _query_terms((last or first)["text"])
                if dur < min_ms:
                    continue
                key = (len(terms & query), words, dur, -order, -i)
                if best_key is None or key > best_key:
                    best_key = key
                    best = {"mimirItemId": mid, "inPoint": first["startMs"],
                            "outPoint": first["startMs"] + _frame_floor_ms(dur)}
                if last is None:
                    break
    if best is None:
        return None
    dur = best["outPoint"] - best["inPoint"]
    best.update({"start": 0, "end": dur, "duration": dur})
    return best


def _query_broll_candidates(bedrock, s3vectors_client, vector_bucket, index_name,
                            item_ids, query_text, strict_cache, usable_cache,
                            min_shot_s, top_k=12, fresh_ids=()):
    """Embedding-query the vector index for *query_text* and return a
    stability-trimmed candidate pool sorted by relevance (nearest first).

    Tries the strict locked-off stability map first; if that yields nothing for
    this query, falls back to the looser usable-labeled map, then to no filter —
    so a section always gets *some* cover rather than a gap.
    Pool items: {itemId, segmentIndex, startTimeSeconds, endTimeSeconds, distance}.
    """
    text = (query_text or "").strip() or "B-roll cover footage"
    try:
        embed_resp = bedrock.invoke_model(
            modelId="amazon.nova-2-multimodal-embeddings-v1:0",
            contentType="application/json", accept="application/json",
            body=json.dumps({
                "taskType": "SINGLE_EMBEDDING",
                "singleEmbeddingParams": {
                    "embeddingPurpose": "VIDEO_RETRIEVAL",
                    "embeddingDimension": 1024,
                    "text": {"truncationMode": "END", "value": text[:2000]},
                },
            }),
        )
        qv = json.loads(embed_resp["body"].read())["embeddings"][0]["embedding"]
        resp = _query_vectors(
            s3vectors_client, fresh_ids,
            vectorBucketName=vector_bucket, indexName=index_name,
            queryVector={"float32": qv}, topK=top_k,
            returnMetadata=True, returnDistance=True,
            filter={"itemId": {"$in": item_ids}})
    except Exception as e:
        logger.warning(f"Per-section B-roll query failed: {e}")
        return []

    def _build(cache):
        pool = []
        for v in resp.get("vectors", []):
            m = v.get("metadata", {})
            cid = m.get("itemId")
            tr = _stability_trim(cid, m.get("startTimeSeconds", 0),
                                 m.get("endTimeSeconds", 15), cache,
                                 min_clip_s=float(min_shot_s))
            if tr is None:
                continue
            pool.append({
                "itemId": cid, "segmentIndex": m.get("segmentIndex"),
                "startTimeSeconds": tr[0], "endTimeSeconds": tr[1],
                "distance": v.get("distance", 1.0),
            })
        return pool

    return _build(strict_cache) or _build(usable_cache) or _build({})


def _fill_v1_per_section(script_analysis, total_ms, enriched_assets, shot_config):
    """Place B-roll cover ALIGNED to each VO section across *total_ms*.

    Each pkg_vo/pkg_nats section gets a time slice proportional to its estimated
    duration; that slice is filled with the section's OWN best-matching stable
    clips (a per-section embedding query), so cover footage tracks the script
    line-by-line instead of by whole-story relevance. A shared used-set prevents
    repeating a clip across sections (avoids repetitive coverage), and a
    global-relevance fallback pool keeps V1 gapless when a section's own matches
    run short.

    Returns a list of V1 clip dicts, or None to signal the caller to fall back
    to the global fill (missing vector config / assets / sections).
    """
    sections = [s for s in sorted(script_analysis.get("parsedSections", []),
                                  key=lambda x: x.get("orderIndex", 0))
                if s.get("sectionType") in ("pkg_vo", "pkg_nats")]
    if not sections:
        return None
    vector_bucket = os.environ.get("VECTOR_BUCKET_NAME", "")
    index_name = os.environ.get("VECTOR_INDEX_NAME", "")
    if not vector_bucket or not index_name:
        return None
    all_item_ids = [a["mimirItemId"] for a in enriched_assets if a.get("hasEmbeddings")]
    if not all_item_ids:
        return None

    # Restrict cover to true B-roll (low/no speech) so a live-read VO never gets
    # an interview/standup "talking head" as cover. Fall back to all clips when
    # classification is unavailable or leaves too few options.
    broll_ids = _broll_eligible_item_ids(enriched_assets)
    if broll_ids is not None and len(broll_ids) >= 3:
        item_ids = broll_ids
        logger.info(
            f"VO cover pool restricted to {len(item_ids)}/{len(all_item_ids)} "
            f"B-roll-eligible clips (excluding interview/standup footage)")
    else:
        item_ids = all_item_ids
        if broll_ids is not None:
            logger.info(
                f"Only {len(broll_ids)} B-roll-eligible clip(s) (<3) — using all "
                f"{len(all_item_ids)} clips for VO cover")

    bedrock = boto3.client("bedrock-runtime")
    s3vectors_client = boto3.client("s3vectors")
    fresh_ids = _fresh_item_ids(enriched_assets)

    raw_stab = _load_stability_cache(
        enriched_assets,
        os.environ.get("STABILITY_BUCKET") or os.environ.get("TRANSCRIPT_STAGING_BUCKET", ""),
        raw=True)
    strict_cache = {mid: _stable_only_segments(d) for mid, d in raw_stab.items()}
    usable_cache = {mid: (d.get("segments") or []) for mid, d in raw_stab.items()}

    shot = shot_config or {}
    min_shot_s = shot.get("min_shot_duration_s", 3)
    target_clip_ms = int(shot.get("target_shot_duration_s", 4) * 1000)
    min_clip_ms = int(min_shot_s * 1000)
    max_clip_ms = int(shot["max_shot_duration_s"] * 1000) if shot.get("max_shot_duration_s") else None

    # Whole-script relevance pool as a gap-filling fallback for any slice whose
    # own section matches run short.
    global_pool = _query_broll_candidates(
        bedrock, s3vectors_client, vector_bucket, index_name, item_ids,
        " ".join(s.get("content", "") for s in sections),
        strict_cache, usable_cache, min_shot_s, top_k=50, fresh_ids=fresh_ids)

    weights = [max(1, int(s.get("estimatedDurationMs", 4000) or 4000)) for s in sections]
    wsum = sum(weights) or 1

    used = set()
    fillers = []
    pos = 0
    prev_item = None  # threads the last source across slices to avoid a jump cut on the boundary
    for i, sec in enumerate(sections):
        # Last section absorbs any rounding remainder so V1 reaches total_ms.
        slice_end = total_ms if i == len(sections) - 1 else min(
            total_ms, pos + int(round(total_ms * weights[i] / wsum)))
        if slice_end <= pos:
            continue
        sec_pool = _query_broll_candidates(
            bedrock, s3vectors_client, vector_bucket, index_name, item_ids,
            sec.get("content", ""), strict_cache, usable_cache, min_shot_s, top_k=12,
            fresh_ids=fresh_ids)
        # Prefer this section's matches; append global candidates (deduped) so a
        # short section pool still fills its slice without leaving a V1 gap.
        sec_keys = {(c["itemId"], c["segmentIndex"]) for c in sec_pool}
        combined = sec_pool + [c for c in global_pool
                               if (c["itemId"], c["segmentIndex"]) not in sec_keys]
        seg = _fill_spans([(pos, slice_end)], combined, used, broll_cover=True,
                          min_clip_ms=min_clip_ms, target_clip_ms=target_clip_ms,
                          max_clip_ms=max_clip_ms, prev_item_id=prev_item)
        logger.info(
            f"Per-section cover: {sec.get('sectionType')}_{sec.get('orderIndex')} "
            f"[{pos}-{slice_end}ms] -> {len(seg)} clip(s) "
            f"({len(sec_pool)} section-specific matches)"
        )
        fillers.extend(seg)
        if seg:
            prev_item = seg[-1].get("mimirItemId")
        pos = slice_end
    if not fillers:
        # No query found cover: let the global fill cover V1 from the story's
        # own clips rather than leave it empty.
        logger.warning("Per-section cover found no clips; using the global fill")
        return None
    return fillers


_CONFIDENCE_RANK = {"high": 0, "medium": 1, "low": 2}


def _sot_section_candidates(source_material: dict):
    """Yield (index, section, candidate) for the pkg_sot candidates that are not
    B-roll. run_source_material also injects B-roll candidates into pkg_sot
    sections (``assetType: broll``, ``trackPlacement: v2_broll``); those are
    cover, not soundbites."""
    for order, seg in enumerate((source_material or {}).get("candidateSegments", [])):
        section = seg.get("scriptSection", "")
        if not section.startswith("pkg_sot"):
            continue
        for cand in seg.get("candidates", []):
            if cand.get("assetType") == "broll" or cand.get("trackPlacement") == "v2_broll":
                continue
            yield order, section, cand


def _sot_candidates(source_material: dict) -> list:
    """Soundbite candidates that can be placed: pkg_sot candidates with a Mimir
    item and usable in/out points. Returns dicts with ``section``, ``order``
    (position in candidateSegments), ``candidate``, ``inMs``, ``outMs``.
    """
    found = []
    for order, section, cand in _sot_section_candidates(source_material):
        try:
            in_ms = int(float(cand.get("inPointMs")))
            out_ms = int(float(cand.get("outPointMs")))
        except (TypeError, ValueError):
            continue
        if not cand.get("mimirItemId") or in_ms < 0 or out_ms <= in_ms:
            continue
        found.append({"section": section, "order": order, "candidate": cand,
                      "inMs": in_ms, "outMs": out_ms})
    return found


def _ensure_soundbite(assembly: dict, source_material: dict, shot_config: dict = None,
                      enriched_assets: list = None, query_text: str = ""):
    """VOSOT (#27): put a soundbite on V1 when the model placed none.

    Soundbite placement used to be left to the model. When it put no clip on
    V1, the rebuild took the live-read branch and the VOSOT came out as a plain
    VO. This inserts ONE soundbite, the VOSOT convention, picked
    deterministically from the Source Material candidates:

    1. Fit: a bite that leaves room for the live VO read
       (target video - script duration, 10 s by default) beats one that only
       fits the target video length, which beats a longer one (shortest first).
    2. Then ``matchConfidence`` (high, medium, low, unset), then
       ``relevanceScore`` (highest first), then script order.

    The clip goes on V1 at 0; _normalize_primary_sequence then places it by its
    pkg_sot section and centres it in the short-form target, and
    _rebuild_broll_tracks fills the cover head and tail, as for a soundbite the
    model placed.

    With no placeable candidate (Script Analysis wrote no pkg_sot section, or
    its candidates have no usable points), the bite comes from the story's own
    talking clips instead (_pool_soundbite).

    Returns the inserted clip, or None when V1 already holds a clip from a
    pkg_sot candidate (placed by the model, with or without usable points).
    Raises RoughCutNoSoundbite when neither Source Material nor the input pool
    has a soundbite to place.
    """
    sot_items = {cand["mimirItemId"] for _, _, cand in _sot_section_candidates(source_material)
                 if cand.get("mimirItemId")}
    if any(clip.get("mimirItemId") in sot_items for clip in _track_clips(assembly, 1)):
        return None
    candidates = _sot_candidates(source_material)
    if not candidates:
        clip = _pool_soundbite(enriched_assets, query_text, shot_config)
        if clip is None:
            raise RoughCutNoSoundbite(
                "VOSOT has no soundbite: the model placed none on V1, Source Material "
                "matched no pkg_sot clip, and no video item in the story has a talking "
                f"clip (>= {_TALKING_MIN_WORDS} transcript words with sentence timings)")
        _v1_track(assembly).setdefault("clips", []).append(clip)
        logger.warning(
            f"VOSOT: no soundbite on V1 and no pkg_sot candidate; placed a "
            f"{clip['duration']}ms bite from the story's talking clips (#27)")
        return clip

    shot = shot_config or {}
    target_ms = int(shot.get("target_video_duration_s", 30) * 1000)
    room_ms = max(0, target_ms - int(shot.get("script_duration_s", 20) * 1000))

    def rank(c):
        dur = c["outMs"] - c["inMs"]
        tier = 0 if dur <= room_ms else (1 if dur <= target_ms else 2)
        try:
            relevance = float(c["candidate"].get("relevanceScore") or 0)
        except (TypeError, ValueError):
            relevance = 0.0
        return (tier, dur if tier == 2 else 0,
                _CONFIDENCE_RANK.get(c["candidate"].get("matchConfidence"), 3),
                -relevance, c["order"])

    best = min(candidates, key=rank)
    dur = best["outMs"] - best["inMs"]
    clip = {"mimirItemId": best["candidate"]["mimirItemId"],
            "start": 0, "end": dur, "duration": dur,
            "inPoint": best["inMs"], "outPoint": best["outMs"]}

    _v1_track(assembly).setdefault("clips", []).append(clip)
    logger.warning(
        f"VOSOT: the model placed no soundbite on V1; inserted {best['section']} "
        f"({dur}ms, confidence {best['candidate'].get('matchConfidence') or 'unset'}) "
        f"from {len(candidates)} candidate(s) (#27)")
    return clip


def _is_talking_item(mimir_item_id: str) -> bool:
    """The item's transcript has at least _TALKING_MIN_WORDS words."""
    return (_transcript_word_count(mimir_item_id) or 0) >= _TALKING_MIN_WORDS


def _mute_talking_cover(assembly: dict) -> int:
    """#22: no second voice under the voice-over.

    After the rebuild, every V1 cover clip from a talking item gets
    ``muteAudio`` (the payload builder writes its audio at gain 0), and A2
    clips from talking items that are not a V1 soundbite are dropped. A2 is
    not written to Cutter (audio comes from V1/V2), so the A2 drop only keeps
    the saved sequence honest. Returns the number of muted cover clips.
    """
    v1 = _track_clips(assembly, 1)
    muted = 0
    for clip in v1:
        if clip.get("brollCover") and _is_talking_item(clip.get("mimirItemId", "")):
            clip["muteAudio"] = True
            muted += 1
    soundbite_items = {c.get("mimirItemId") for c in v1 if not c.get("brollCover")}
    for track in assembly.get("sequenceDetails", {}).get("tracks", []):
        if track.get("id") != 4 or not track.get("clips"):
            continue
        keep = [c for c in track["clips"]
                if c.get("mimirItemId") in soundbite_items
                or not _is_talking_item(c.get("mimirItemId", ""))]
        if len(keep) != len(track["clips"]):
            logger.info(f"Dropped {len(track['clips']) - len(keep)} A2 clip(s) from "
                        f"talking clips outside a soundbite (#22)")
            track["clips"] = keep
    if muted:
        logger.warning(f"{muted} V1 cover clip(s) come from talking clips; their audio "
                       f"is muted (#22)")
    return muted


def _clip_ms(clip: dict) -> int:
    """A clip's length: ``duration``, else outPoint - inPoint."""
    dur = clip.get("duration") or 0
    if dur <= 0:
        dur = max(0, (clip.get("outPoint") or 0) - (clip.get("inPoint") or 0))
    return int(dur)


def _trim_soundbite(clip: dict, max_ms: int, min_ms: int) -> bool:
    """Shorten *clip* to at most *max_ms*, keeping its in-point.

    The new out-point is the last transcript sentence end that fits, else the
    last word end, else ``in + max_ms``; ends earlier than ``in + min_ms`` are
    not used. The length is snapped down to a whole 29.97 fps frame. Returns
    True when the clip changed.
    """
    if _clip_ms(clip) <= max_ms:
        return False
    in_ms = int(clip.get("inPoint") or 0)
    lo, hi = in_ms + min_ms, in_ms + max_ms
    sentences = _transcript_sentences(clip.get("mimirItemId", ""))
    ends = [s["endMs"] for s in sentences if lo <= s["endMs"] <= hi]
    if not ends:
        ends = [w["endMs"] for s in sentences for w in s["words"] if lo <= w["endMs"] <= hi]
    dur = _frame_floor_ms((max(ends) if ends else hi) - in_ms)
    start = clip.get("start", 0) or 0
    clip.update({"outPoint": in_ms + dur, "duration": dur, "end": start + dur})
    return True


def _cap_soundbites(assembly: dict, source_material: dict, shot_config: dict = None):
    """Apply the profile's soundbite caps to the V1 clips (#13, #29).

    Runs before the re-layout, when every V1 clip is a soundbite (cover is
    added by the rebuild). Caps come from the shot config and are off when
    unset (VO, AI VO):

    - ``max_soundbite_s``: each bite is trimmed to this length (VOSOT 10 s).
    - ``max_soundbite_count``: only the best N bites stay (VOSOT 1).
    - ``max_soundbite_share``: soundbites fill at most this share of V1
      (Package 50%). V1 is the soundbites plus the A1 voice-over packed back
      to back, so the soundbite budget is ``VO * share / (1 - share)``, and
      also at most ``target * (1 + length_tolerance) - VO`` so V1 stays inside
      the target tolerance. With no VO on A1 only the length limit applies.
      Bites are kept best first; the first one over the budget is trimmed to
      what is left when that is at least the minimum shot length, and the
      rest are dropped. The best bite always stays.

    Best = the bite's Source Material pkg_sot candidate by ``matchConfidence``,
    then ``relevanceScore``, then script order; bites from no candidate rank
    last, in timeline order. Returns ``(before, after)`` as (count, ms) pairs,
    or None when no cap applies.
    """
    shot = shot_config or {}
    max_count = shot.get("max_soundbite_count")
    max_ms = int((shot.get("max_soundbite_s") or 0) * 1000)
    share = shot.get("max_soundbite_share")
    bites = _track_clips(assembly, 1)
    if not bites or not (max_count or max_ms or share):
        return None
    min_ms = int(shot.get("min_shot_duration_s", 3) * 1000)

    best_cand = {}
    for order, _section, cand in _sot_section_candidates(source_material):
        mid = cand.get("mimirItemId")
        try:
            relevance = float(cand.get("relevanceScore") or 0)
        except (TypeError, ValueError):
            relevance = 0.0
        key = (_CONFIDENCE_RANK.get(cand.get("matchConfidence"), 3), -relevance, order)
        if mid and (mid not in best_cand or key < best_cand[mid]):
            best_cand[mid] = key
    ranked = sorted(bites, key=lambda c: (best_cand.get(c.get("mimirItemId"), (4, 0, 0)),
                                          c.get("start", 0) or 0))
    before = (len(bites), sum(_clip_ms(c) for c in bites))

    if max_ms:
        for c in ranked:
            _trim_soundbite(c, max_ms, min_ms)
    if max_count:
        ranked = ranked[:max_count]
    if share:
        vo_ms = sum(_clip_ms(c) for c in _track_clips(assembly, 3))
        target_ms = int(shot.get("target_video_duration_s", 0) * 1000)
        budget = (target_ms * (1 + (shot.get("length_tolerance") or 0)) - vo_ms
                  if target_ms else float("inf"))
        if vo_ms > 0 and share < 1:
            budget = min(budget, vo_ms * share / (1 - share))
        kept, left = [], budget
        for c in ranked:
            if _clip_ms(c) <= left:
                kept.append(c)
                left -= _clip_ms(c)
            elif left >= min_ms:
                _trim_soundbite(c, int(left), min_ms)
                kept.append(c)
                left -= _clip_ms(c)
        if not kept:
            _trim_soundbite(ranked[0], max(min_ms, int(budget)), min_ms)
            kept = ranked[:1]
        ranked = kept

    keep = {id(c) for c in ranked}
    _v1_track(assembly)["clips"] = [c for c in bites if id(c) in keep]
    after = (len(ranked), sum(_clip_ms(c) for c in ranked))
    if after != before:
        logger.warning(
            f"Soundbite caps: V1 soundbites {before[0]} ({before[1]}ms) -> "
            f"{after[0]} ({after[1]}ms) (count cap {max_count}, length cap "
            f"{max_ms or None}ms, share cap {share})")
    return before, after


def _length_floor_ms(shot_config: dict = None) -> int:
    """Minimum V1 length in ms for a Package-style cut, else 0.

    Profiles over the short-form threshold with a ``length_tolerance`` (the
    Package) must reach ``target * (1 - tolerance)``, rounded up to a whole
    second so frame snapping never lands under it (90 s at 25% is 68 000 ms).
    Short-form cuts pad to their target instead (#34).
    """
    shot = shot_config or {}
    target_s = shot.get("target_video_duration_s") or 0
    tolerance = shot.get("length_tolerance") or 0
    if target_s <= 30 or not tolerance:
        return 0
    return int(math.ceil(target_s * (1 - tolerance))) * 1000


def _clip_windows(item_ids: list, raw_stability: dict, min_clip_ms: int) -> list:
    """Whole-clip cover windows for *item_ids*, in _fill_spans pool shape.

    Uses each clip's stability map: locked-off spans that reach *min_clip_ms*,
    else usable-labeled spans, else the whole clip (``durationMs``). Clips
    without a stability map are skipped: their length is unknown here.
    """
    pool = []
    for mid in item_ids:
        data = raw_stability.get(mid) or {}
        spans = []
        if data.get("seconds"):
            spans = [s for s in _stable_only_segments(data)
                     if s.get("label") == "usable"
                     and s["endMs"] - s["startMs"] >= min_clip_ms]
        if not spans:
            spans = [s for s in (data.get("segments") or [])
                     if s.get("label") == "usable"
                     and s["endMs"] - s["startMs"] >= min_clip_ms]
        if not spans and data.get("durationMs"):
            spans = [{"startMs": 0, "endMs": int(data["durationMs"])}]
        for n, sp in enumerate(spans):
            pool.append({
                "itemId": mid, "segmentIndex": f"clip-{n}",
                "startTimeSeconds": sp["startMs"] / 1000.0,
                "endTimeSeconds": sp["endMs"] / 1000.0,
                "distance": 2.0,
            })
    return pool


def _rebuild_broll_tracks(assembly: dict, enriched_assets: list, script_analysis: dict,
                          shot_config: dict = None) -> None:
    """Rebuild B-roll placement across V1 and V2 (broadcast track layout).

    Cutter constraint: V1 must be GAPLESS (a leading gap snaps the track to
    timeline 0; mid-track gaps written via the API cannot be adjusted in the
    editor). V2 may have gaps.

    Layout produced:
    - V1 = continuous program track: interview SOTs at their normalized
      positions, with every VO-led span (leading, between SOTs, and trailing
      through the end of the narrative) filled with B-roll cover. V1 B-roll
      audio plays at reduced gain (nat sound under the VO).
    - V2 = cutaway cover over the SOT ranges only ("cover to cut to" for the
      editor), with gaps elsewhere.

    Candidates come from the vector index (deduped on itemId+segmentIndex
    across both tracks, camera-stability trimmed). Modifies the assembly in
    place.
    """
    vector_bucket = os.environ.get("VECTOR_BUCKET_NAME", "")
    index_name = os.environ.get("VECTOR_INDEX_NAME", "")
    if not vector_bucket or not index_name:
        logger.warning("Vector bucket/index not configured — skipping B-roll rebuild")
        return

    seq = assembly.get("sequenceDetails", {})
    tracks_by_id = {t.get("id"): t for t in seq.get("tracks", [])}
    v1_track = tracks_by_id.get(1, {})
    v2_track = tracks_by_id.get(2, {})
    vo_track = tracks_by_id.get(3, {})

    if not v2_track:
        logger.warning("No V2 track in the assembly — skipping B-roll rebuild")
        return

    # Get item IDs with embeddings. Without any (every embed failed), cover
    # V1 from the story's own video clips, as whole-clip windows from their
    # stability maps, instead of leaving it to the model's clips: V1 empty
    # fails the run RoughCutNoVideo although the story has video.
    item_ids = [a["mimirItemId"] for a in enriched_assets if a.get("hasEmbeddings")]
    vector_search = bool(item_ids)
    if not item_ids:
        item_ids = [a["mimirItemId"] for a in enriched_assets
                    if a.get("mimirItemId") and a.get("itemType", "video") == "video"]
        if not item_ids:
            logger.warning("No video clips — skipping B-roll rebuild")
            return
        logger.warning(f"No assets with embeddings — covering V1 from the story's "
                       f"{len(item_ids)} video clip(s) without a vector search")
    fresh_ids = _fresh_item_ids(enriched_assets)

    s3vectors_client = boto3.client("s3vectors")
    bedrock = boto3.client("bedrock-runtime")

    # Narrative extent: V1 SOTs (normalized) + VO clips define the program span.
    sot_clips = sorted(v1_track.get("clips", []), key=lambda c: c.get("start", 0))
    vo_clips_placed = sorted(vo_track.get("clips", []), key=lambda c: c.get("start", 0))
    narrative_end = max(
        [c.get("end", 0) for c in sot_clips + vo_clips_placed] or [0])
    # Short-form: extend V1 to the target TRT so the leading and trailing gap
    # fill below covers the head and tail pads with nats-only cover (#34).
    pad_target_ms = _short_form_target_ms(shot_config)
    if 0 < narrative_end < pad_target_ms:
        logger.info(f"Short-form pad: V1 extended from {narrative_end}ms to the "
                    f"{pad_target_ms}ms target")
        narrative_end = pad_target_ms
    # Package: extend V1 to the length floor with trailing cover (#78), so a
    # short narrative never yields a cut under the floor.
    floor_ms = _length_floor_ms(shot_config)
    if 0 < narrative_end < floor_ms:
        logger.info(f"Length floor pad: V1 extended from {narrative_end}ms to the "
                    f"{floor_ms}ms floor")
        narrative_end = floor_ms
    if narrative_end <= 0:
        # Live-read VO cut: no SOT clips and no VO audio on the timeline (the
        # anchor reads the script live). Cover a FIXED target span with B-roll,
        # HARD-CAPPED to the profile's target video duration (~30s) so the cut
        # never runs long — even when the source script is a full package. This
        # keeps the video short and, because fewer cover clips are needed, lets
        # the strict locked-off stability pool suffice (avoiding the fallback to
        # shakier "usable" footage). Without this the rebuild would bail and
        # leave the program track empty.
        target_ms = int((shot_config or {}).get("target_video_duration_s", 30) * 1000)
        narrative_end = target_ms
        if narrative_end <= 0:
            return
        logger.info(
            f"Live-read VO cut (no anchor clips): filling {narrative_end}ms of "
            f"B-roll cover across V1 (hard-capped to the ~"
            f"{target_ms // 1000}s target video duration)"
        )

        # Per-section aligned B-roll: place each VO section's own best-matching
        # stable clips over its slice of the span, so cover tracks the script
        # line-by-line (rather than one whole-story relevance ranking). Falls
        # back to the global fill below if config/assets are missing.
        per_section = _fill_v1_per_section(
            script_analysis, narrative_end, enriched_assets, shot_config)
        if per_section is not None:
            v1_track["clips"] = sorted(per_section, key=lambda c: c.get("start", 0))
            v2_track["clips"] = []
            cursor = 0
            for c in v1_track["clips"]:
                if c.get("start", 0) > cursor:
                    logger.warning(
                        f"V1 gap remains at {cursor}-{c['start']}ms after per-section fill")
                cursor = max(cursor, c.get("end", 0))
            logger.info(
                f"Rebuilt B-roll (per-section aligned): V1 {len(v1_track['clips'])} "
                f"cover clips gapless to {narrative_end}ms, V2 empty")
            return

    # V1 gaps to fill with B-roll cover: leading, inter-SOT, and trailing.
    v1_gaps = []
    cursor = 0
    for c in sot_clips:
        if c.get("start", 0) > cursor:
            v1_gaps.append((cursor, c["start"]))
        cursor = max(cursor, c.get("end", 0))
    if narrative_end > cursor:
        v1_gaps.append((cursor, narrative_end))

    # V2 cutaway spans: the SOT ranges only.
    sot_spans = [(c.get("start", 0), c.get("end", 0)) for c in sot_clips]

    # Generate one embedding for the overall B-roll query (avoid per-clip calls)
    # Use a composite query from all VO + SOT section texts
    sections = script_analysis.get("parsedSections", [])
    broll_query_parts = []
    for s in sections:
        if s.get("sectionType") in ("pkg_vo", "pkg_sot", "pkg_nats"):
            broll_query_parts.append(s.get("content", ""))
    broll_query_text = " ".join(broll_query_parts)[:2000] or "B-roll cover footage"

    try:
        if not vector_search:
            raise RuntimeError("no clip has embeddings")
        embed_resp = bedrock.invoke_model(
            modelId="amazon.nova-2-multimodal-embeddings-v1:0",
            contentType="application/json",
            accept="application/json",
            body=json.dumps({
                "taskType": "SINGLE_EMBEDDING",
                "singleEmbeddingParams": {
                    "embeddingPurpose": "VIDEO_RETRIEVAL",
                    "embeddingDimension": 1024,
                    "text": {"truncationMode": "END", "value": broll_query_text},
                },
            }),
        )
        embed_body = json.loads(embed_resp["body"].read())
        query_vector = embed_body["embeddings"][0]["embedding"]
    except Exception as e:
        # Keep going: the pool top-up below can still cover V1 from the
        # story's own clips (#78).
        logger.warning(f"Failed to generate B-roll embedding: {e}")
        query_vector = None

    # Exclude V1 interview items from B-roll
    v1_item_ids = {c.get("mimirItemId") for c in v1_track.get("clips", [])}
    broll_ids = [i for i in item_ids if i not in v1_item_ids]
    if not broll_ids:
        broll_ids = item_ids
    # #22: cover plays under the voice-over (AI voice or live read), so keep
    # talking clips (interviews, standups, a pre-produced package) out of the
    # pool, as the per-section path does. With fewer than 3 low-speech clips
    # the pool stays whole, so V1 can still be gapless; _mute_talking_cover
    # then mutes any talking clip that lands in cover.
    quiet = _broll_eligible_item_ids(enriched_assets)
    if quiet is not None:
        quiet_set = set(quiet)
        quiet_ids = [i for i in broll_ids if i in quiet_set]
        if len(quiet_ids) >= 3:
            logger.info(f"Cover pool restricted to {len(quiet_ids)}/{len(broll_ids)} "
                        f"low-speech clips (talking clips excluded, #22)")
            broll_ids = quiet_ids
        else:
            logger.warning(f"Only {len(quiet_ids)} low-speech clip(s) (<3) for cover; "
                           f"using all {len(broll_ids)} clips, talking clips in cover "
                           f"will be muted (#22)")

    # Query for all B-roll candidates at once (top 50). On a large shared
    # index the itemId filter can return far fewer than topK (10 of ~60
    # segments in #78), so the pool is topped up below when it runs short.
    query_resp = {"vectors": []}
    if query_vector is not None:
        try:
            query_resp = _query_vectors(
                s3vectors_client, fresh_ids,
                vectorBucketName=vector_bucket,
                indexName=index_name,
                queryVector={"float32": query_vector},
                topK=50,
                returnMetadata=True,
                returnDistance=True,
                filter={"itemId": {"$in": broll_ids}},
            )
        except Exception as e:
            logger.warning(f"B-roll vector query failed: {e}")

    # Shot-duration config (editorial defaults) — drives min stable-span length
    # and the clip lengths in _fill_spans. Falls back to the legacy ~6s target
    # with a 3s floor and no ceiling when no profile config is supplied.
    shot = shot_config or {}
    min_shot_s = shot.get("min_shot_duration_s", 3)
    target_clip_ms = int(shot.get("target_shot_duration_s", 6) * 1000)
    min_clip_ms = int(min_shot_s * 1000)
    max_clip_ms = int(shot["max_shot_duration_s"] * 1000) if shot.get("max_shot_duration_s") else None

    # Camera-stability: prefer LOCKED-OFF footage. Build stable-only span maps
    # from the per-second metrics (pans/"move" seconds excluded — they read as
    # jerky in cover footage), discarding spans shorter than the min shot.
    raw_stability = _load_stability_cache(
        enriched_assets,
        os.environ.get("STABILITY_BUCKET") or os.environ.get("TRANSCRIPT_STAGING_BUCKET", ""),
        raw=True)

    def _build_pool(cache):
        """Build the candidate pool trimmed against *cache* (empty = no trim)."""
        pool = []
        for v in query_resp.get("vectors", []):
            meta = v.get("metadata", {})
            cand_item = meta.get("itemId")
            trimmed = _stability_trim(
                cand_item, meta.get("startTimeSeconds", 0), meta.get("endTimeSeconds", 15),
                cache, min_clip_s=float(min_shot_s))
            if trimmed is None:
                continue
            pool.append({
                "itemId": cand_item,
                "segmentIndex": meta.get("segmentIndex"),
                "startTimeSeconds": trimmed[0],
                "endTimeSeconds": trimmed[1],
                "distance": v.get("distance", 1.0),
            })
        return pool

    # How much B-roll cover do we actually need to fill (V1 VO-led gaps)?
    needed_ms = sum(max(0, hi - lo) for lo, hi in v1_gaps)
    needed_clips = max(1, needed_ms // max(1, target_clip_ms))

    # Tier 1: strict locked-off footage.
    strict_cache = {mid: _stable_only_segments(data) for mid, data in raw_stability.items()}
    candidate_pool = _build_pool(strict_cache)

    # Graceful degradation: breaking-news/handheld stories may have little or no
    # truly locked-off footage. Rather than reject everything (which leaves the
    # program track with gaps), relax progressively so mildly unstable footage
    # is used — only genuinely unusable frames are ever excluded.
    if len(candidate_pool) < needed_clips:
        logger.warning(
            f"Strict locked-off B-roll pool too small "
            f"({len(candidate_pool)} < ~{needed_clips} needed) — relaxing to "
            f"usable-labeled footage (handheld/breaking-news tolerant)")
        usable_cache = {mid: (data.get("segments") or []) for mid, data in raw_stability.items()}
        candidate_pool = _build_pool(usable_cache)
    if len(candidate_pool) < needed_clips:
        logger.warning(
            f"Relaxed B-roll pool still small ({len(candidate_pool)} < "
            f"~{needed_clips} needed) — using unfiltered candidates so shots are "
            f"not dropped for lack of stability data")
        candidate_pool = _build_pool({})

    logger.info(f"B-roll candidate pool: {len(candidate_pool)} segments from vector index "
                f"(need ~{needed_clips} clips for {needed_ms}ms of cover)")

    # Top-up (#78): each pool window gives one shot before _fill_spans has to
    # reuse it, so when the query returned fewer windows than the cover needs
    # shots, add the eligible clips it did not return, as whole-clip windows
    # from their stability maps, after the ranked hits.
    if len(candidate_pool) < needed_clips:
        in_pool = {c["itemId"] for c in candidate_pool}
        extra = _clip_windows([i for i in broll_ids if i not in in_pool],
                              raw_stability, min_clip_ms)
        if extra:
            logger.info(f"B-roll pool topped up: {len(extra)} clip window(s) from "
                        f"{len({c['itemId'] for c in extra})} clip(s) the query missed "
                        f"({len(candidate_pool)} windows for ~{needed_clips} shots)")
            candidate_pool = candidate_pool + extra

    # Shared dedup set across both tracks: never place the same segment twice.
    used_segments = set()

    # V1: fill the VO-led gaps with B-roll cover (nat sound at reduced gain).
    v1_fillers = _fill_spans(v1_gaps, candidate_pool, used_segments, broll_cover=True,
                             min_clip_ms=min_clip_ms, target_clip_ms=target_clip_ms,
                             max_clip_ms=max_clip_ms)
    v1_track["clips"] = sorted(sot_clips + v1_fillers, key=lambda c: c.get("start", 0))

    # V2: cutaways ONLY over jump cuts (joins between adjacent soundbite clips)
    # — never blanket coverage, which would hide the interviewee (V2 renders
    # above V1). With single-clip soundbites V2 stays empty and the interview
    # is fully visible; the editor cuts to B-roll manually where they choose.
    old_v2_count = len(v2_track.get("clips", []))
    jump_cut_spans = []
    for prev, nxt in zip(sot_clips, sot_clips[1:]):
        if prev.get("end") == nxt.get("start"):  # hard SOT-to-SOT join
            join = prev["end"]
            lo = max(prev.get("start", 0), join - 1500)
            hi = min(nxt.get("end", join), join + 1500)
            if hi > lo:
                jump_cut_spans.append((lo, hi))
    v2_track["clips"] = _fill_spans(jump_cut_spans, candidate_pool, used_segments,
                                    min_clip_ms=min_clip_ms, target_clip_ms=target_clip_ms,
                                    max_clip_ms=max_clip_ms)

    # Sanity: warn if V1 still has a gap (pool exhaustion) — Cutter can't edit it.
    cursor = 0
    for c in v1_track["clips"]:
        if c.get("start", 0) > cursor:
            logger.warning(f"V1 gap remains at {cursor}-{c['start']}ms after B-roll fill")
        cursor = max(cursor, c.get("end", 0))

    logger.info(
        f"Rebuilt B-roll tracks: V1 {len(sot_clips)} SOTs + {len(v1_fillers)} cover clips "
        f"(gapless to {narrative_end}ms), V2 {old_v2_count} -> {len(v2_track['clips'])} cutaways "
        f"over {len(jump_cut_spans)} jump cut(s), {len(used_segments)} unique segments")


# Same limits as the post-deploy smoke check: V1 within ±15% of a short-form
# target or ±25% of a Package target, soundbites at most half of V1, and the
# summary length within 1 s of V1.
_SHORT_FORM_LENGTH_TOLERANCE = SHORT_FORM_LENGTH_TOLERANCE
_PACKAGE_LENGTH_TOLERANCE = PACKAGE_LENGTH_TOLERANCE
_MAX_SOUNDBITE_SHARE = 0.5
_MAX_PAST_V1_MS = 1000

# Tracks the Cutter payload renders: V1, V2 and A1. A2 (id 4) is never
# written (its audio comes from the V1/V2 clips), see tools.py.
_RENDERED_TRACK_IDS = (1, 2, 3)


def _rendered_end_ms(assembly: dict) -> int:
    """End of the last clip on a rendered track (V1, V2, A1), in ms."""
    return max((c.get("end", 0) or 0
                for t in assembly.get("sequenceDetails", {}).get("tracks", [])
                if t.get("id") in _RENDERED_TRACK_IDS
                for c in t.get("clips", [])), default=0)


def _fit_a2(assembly: dict) -> int:
    """Keep the model's A2 clips inside V1 and drop stale soundbite audio (#78).

    The model puts soundbite audio on A2 at its own positions; the soundbite
    cap and the re-layout then move or shorten the V1 soundbites, so that
    audio no longer lines up (it ran to 217 s on a 92 s cut). It already plays
    from the V1 clip, so A2 clips of a V1 soundbite item are dropped. Other A2
    clips (nats, #22 keeps the quiet ones) are trimmed to the end of V1, and
    dropped when they start at or after it. A2 is not rendered by the Cutter
    payload either way. Returns the number of clips dropped or trimmed.
    """
    v1 = _track_clips(assembly, 1)
    v1_end = max((c.get("end", 0) or 0 for c in v1), default=0)
    soundbite_items = {c.get("mimirItemId") for c in v1 if not c.get("brollCover")}
    changed = 0
    for track in assembly.get("sequenceDetails", {}).get("tracks", []):
        if track.get("id") != 4 or not track.get("clips"):
            continue
        keep = []
        for c in track["clips"]:
            start, end = c.get("start", 0) or 0, c.get("end", 0) or 0
            if c.get("mimirItemId") in soundbite_items or start >= v1_end:
                changed += 1
                continue
            if end > v1_end:
                dur = v1_end - start
                c.update({"end": v1_end, "duration": dur,
                          "outPoint": (c.get("inPoint", 0) or 0) + dur})
                changed += 1
            keep.append(c)
        track["clips"] = keep
    if changed:
        logger.info(f"A2 fitted to V1: {changed} model-placed clip(s) dropped or trimmed "
                    f"(soundbite audio plays from V1; V1 ends at {v1_end}ms)")
    return changed


def _quality_summary(assembly: dict, shot_config: dict = None, include_sot: bool = False,
                     synthesize_voiceover: bool = False) -> dict:
    """Quality fields for the run output, computed from the built tracks.

    A soundbite is a V1 clip without ``brollCover`` (the rebuild flags every
    cover clip). ``warnings`` lists the checks the cut misses:

    - ``v1-not-gapless``: V1 does not run from 0 without a gap.
    - ``v1-length-off-target``: V1 is outside the profile target ±15%
      (short-form) or ±25% (Package).
    - ``no-soundbite``: a profile with SOT has none on V1.
    - ``soundbite-share-high``: soundbites fill more than half of V1.
    - ``no-ai-voice``: an AI-voice profile has no clip on A1.
    - ``audio-past-v1``: a track runs more than 1 s past the end of V1.
    - ``cover-from-talking-clip``: a V1 cover clip comes from a talking clip
      (#22; its audio is muted, but the picture is a talking head).

    ``coverFromTalkingClips`` counts those cover clips; it is None when no
    transcript staging bucket is configured, so talking clips are unknown.
    """
    tracks = assembly.get("sequenceDetails", {}).get("tracks", [])
    v1 = sorted(_track_clips(assembly, 1), key=lambda c: c.get("start", 0) or 0)
    a1 = _track_clips(assembly, 3)

    def span(c):
        return max(0, (c.get("end", 0) or 0) - (c.get("start", 0) or 0))

    v1_end = 0
    gapless = True
    for c in v1:
        if (c.get("start", 0) or 0) > v1_end:
            gapless = False
        v1_end = max(v1_end, c.get("end", 0) or 0)
    total_end = _rendered_end_ms(assembly)
    soundbites = [c for c in v1 if not c.get("brollCover")]
    sot_ms = sum(span(c) for c in soundbites)
    share = round(sot_ms / v1_end, 3) if v1_end else 0
    target_ms = int((shot_config or {}).get("target_video_duration_s", 0) * 1000)
    tolerance = (shot_config or {}).get("length_tolerance") or (
        _SHORT_FORM_LENGTH_TOLERANCE if _short_form_target_ms(shot_config)
        else _PACKAGE_LENGTH_TOLERANCE)

    warnings = []
    if v1 and not gapless:
        warnings.append("v1-not-gapless")
    if target_ms and abs(v1_end - target_ms) > target_ms * tolerance:
        warnings.append("v1-length-off-target")
    if include_sot and not soundbites:
        warnings.append("no-soundbite")
    if share > _MAX_SOUNDBITE_SHARE:
        warnings.append("soundbite-share-high")
    if synthesize_voiceover and not a1:
        warnings.append("no-ai-voice")
    if total_end - v1_end > _MAX_PAST_V1_MS:
        warnings.append("audio-past-v1")
    cover_talking = None
    if os.environ.get("TRANSCRIPT_STAGING_BUCKET", ""):
        cover_talking = sum(1 for c in v1 if c.get("brollCover")
                            and _is_talking_item(c.get("mimirItemId", "")))
        if cover_talking:
            warnings.append("cover-from-talking-clip")

    return {
        "clipCount": sum(len(t.get("clips", [])) for t in tracks),
        "v1DurationMs": v1_end,
        "soundbiteCount": len(soundbites),
        "soundbiteShare": share,
        "a1ClipCount": len(a1),
        "targetMs": target_ms,
        "coverFromTalkingClips": cover_talking,
        "warnings": warnings,
    }


def run_timeline_assembly(
    script_analysis: dict,
    source_material: dict,
    enriched_assets: list,
    story_id: str,
    story_title: str,
    task_token: str,
    vo_clips: dict = None,
    run_id: str = "",
    folder_id: str = None,
    profile_directive: str = "",
    shot_config: dict = None,
    synthesize_voiceover: bool = True,
    timeline_label: str = "Rough Cut",
    require_soundbite: bool = False,
    include_sot: bool = False,
    source_warnings: tuple = (),
) -> dict:
    """Assemble a rough cut timeline and create it in Mimir.

    The agent produces ONLY the sequenceDetails JSON — no tools. Python
    then calls create_timeline and update_story_status deterministically.

    Args:
        script_analysis: The structured ScriptAnalysis dict.
        source_material: The source material dict with candidateSegments and gaps.
        story_id: The Saga story ID.
        story_title: The story title (used in the timeline title).
        task_token: The Step Functions task token for callbacks.
        vo_clips: Dict mapping str(orderIndex) → {mimirItemId, durationMs, ...}
                  pre-synthesized by _synthesize_voiceovers. If None, no VO clips.
        require_soundbite: VOSOT. Place a soundbite on V1 when the model
                  placed none, or fail with RoughCutNoSoundbite (#27).
        include_sot: The profile includes soundbites; a cut without one gets
                  a ``no-soundbite`` warning in the summary.
        source_warnings: Warning codes from the Stage 1 source checks
                  (``sot-not-in-media``, ``sources-disagree``), added to the
                  summary's ``warnings``.

    Returns:
        A dict with ``timelineItemId``, ``summary``, and ``sequenceDetails``.

    Raises:
        ValueError: If the agent output cannot be parsed or fails validation.
    """
    # Transcripts are read once per run (soundbite pick, cover filter, summary).
    _reset_transcript_cache()

    # Build the VO clips section for the user message
    vo_clips_section = ""
    if vo_clips:
        vo_clips_section = (
            f"\n\n## Pre-Synthesized Voice-Over Clips\n"
            f"These VO clips have already been synthesized via Polly and uploaded to Mimir. "
            f"Use the `mimirItemId` and `durationMs` directly when placing clips on A1. "
            f"Set `sourceType: \"audio-only\"` on each A1 clip.\n"
            f"```json\n{json.dumps(vo_clips, indent=2)}\n```"
        )

    user_message = (
        f"## Story Information\n"
        f"- Story ID: {story_id}\n"
        f"- Story Title: {story_title}\n\n"
        f"## Script Analysis (parsedSections)\n```json\n{json.dumps(script_analysis.get('parsedSections', []), indent=2)}\n```\n\n"
        f"## Source Material (Ranked Candidates)\n```json\n{json.dumps(source_material, indent=2)}\n```"
        f"{vo_clips_section}"
    )

    logger.info(f"Running Timeline Assembly Agent for story: {story_title}")

    bedrock_model = _get_bedrock_model()

    # Zero-tool agent — only produces sequenceDetails JSON
    def make_agent():
        return Agent(
            model=bedrock_model,
            system_prompt=TIMELINE_ASSEMBLY_PROMPT + (profile_directive or ""),
            tools=[],
        )

    def parse(response_text: str) -> dict:
        # Parse JSON — try all json blocks, prefer the last valid one
        json_blocks = re.findall(r"```(?:json)?\s*([\s\S]*?)```", response_text)
        if not json_blocks:
            json_match = re.search(r"<json>\s*([\s\S]*?)</json>", response_text)
            if json_match:
                json_blocks = [json_match.group(1)]
            else:
                brace_match = re.search(r"\{[\s\S]*\}", response_text)
                json_blocks = [brace_match.group(0)] if brace_match else [response_text]

        assembly = None
        last_error = None
        for block in reversed(json_blocks):
            try:
                candidate = json.loads(block.strip())
                if isinstance(candidate, dict) and "sequenceDetails" in candidate:
                    assembly = candidate
                    break
            except json.JSONDecodeError as exc:
                last_error = exc
                continue

        if assembly is None:
            try:
                assembly = json.loads(json_blocks[-1].strip())
            except json.JSONDecodeError as exc:
                raise ValueError(
                    f"Timeline Assembly Agent returned invalid JSON: {last_error or exc}"
                ) from exc

        # Validate the assembly has sequenceDetails
        if not isinstance(assembly, dict) or not isinstance(assembly.get("sequenceDetails"), dict):
            raise ValueError("Timeline Assembly Agent output missing 'sequenceDetails' object")
        return assembly

    try:
        assembly = _run_json_agent(make_agent, user_message, parse, "Timeline Assembly")

        # Save the agent's raw output as an artifact
        _save_artifact(story_id, "timeline-assembly-agent-output", assembly, run_id)

        # No-AI-voice profiles (Generate VO / VOSOT): the anchor reads the
        # script live, so there must be NO voice-over audio on A1 (track id 3).
        # The assembly agent can hallucinate placeholder VO items (e.g.
        # "vo_section_0") when no real synthesized clips are supplied; those
        # items don't exist in Mimir and 404 in Cutter ("getPlayableItem").
        # Clear the VO track deterministically when synthesis is off.
        if not synthesize_voiceover:
            for track in assembly.get("sequenceDetails", {}).get("tracks", []):
                is_vo_track = track.get("id") == 3 or (
                    track.get("mediaType") == "audio"
                    and "voice" in str(track.get("name", "")).lower()
                )
                if is_vo_track and track.get("clips"):
                    logger.info(
                        f"Clearing {len(track['clips'])} VO audio clip(s) from A1 — "
                        f"profile reads the script live (no AI voice)"
                    )
                    track["clips"] = []

        # Audio channel mapping is now handled in _build_multitrack_timeline_payload:
        # V1 clips → audioTracks[0,1], V2 clips → audioTracks[2,3], VO → audioTracks[4]
        # No need to rebuild A2 from V1 in post-processing.

        # --- Python: VOSOT always carries a soundbite (#27) ---
        # Before the re-layout, so the inserted bite is placed like one the
        # model placed. Raises RoughCutNoSoundbite when there is none to place.
        if require_soundbite:
            _ensure_soundbite(
                assembly, source_material, shot_config, enriched_assets,
                " ".join([story_title] + [s.get("content", "") for s in
                                          script_analysis.get("parsedSections", [])]))

        # --- Python: soundbite caps (#13, #29) ---
        # VOSOT: one bite of at most 10 s. Package: soundbites at most half of
        # V1 and V1 within the target tolerance. Off for VO and AI VO.
        _cap_soundbites(assembly, source_material, shot_config)

        # --- Python: deterministic narrative re-layout (V1 + VO positions) ---
        # Fixes LLM arithmetic drift that overlapped VO narration (A5) with
        # interview soundbite audio (A1/A2). Must run before the V2 rebuild.
        try:
            _normalize_primary_sequence(assembly, script_analysis, source_material,
                                        vo_clips or {}, shot_config)
        except Exception as e:
            logger.warning(f"Sequence normalization failed, using agent's positions: {e}")

        # --- Python: rebuild B-roll across V1/V2 (broadcast layout) ---
        # V1 becomes a gapless program track (SOTs + B-roll cover under VO) —
        # Cutter doesn't support video-track gaps on V1 (leading gap snaps the
        # track to 0; mid-track gaps aren't editable). V2 carries cutaway cover
        # over the SOT ranges only; V2 gaps are fine.
        try:
            _rebuild_broll_tracks(assembly, enriched_assets, script_analysis, shot_config)
        except Exception as e:
            logger.warning(f"B-roll rebuild failed, using agent's original tracks: {e}")

        # --- Python: no talking clip audible under the voice-over (#22) ---
        _mute_talking_cover(assembly)

        # A2 stays inside V1 and carries no stale soundbite audio (#78).
        _fit_a2(assembly)
        # An empty program track is not a cut (V1 holds every picture clip).
        # Fail before create_timeline writes a VO-audio-only timeline.
        if not _track_clips(assembly, 1):
            raise RoughCutNoVideo(
                "V1 is empty after assembly: no soundbite and no B-roll cover could be "
                "placed, so no timeline was created")

        # --- Python: create timeline deterministically ---
        logger.info("Creating timeline in Mimir (Python)")
        # Collect all item IDs from all tracks (including rebuilt V2)
        parent_ids = set()
        for seg in source_material.get("candidateSegments", []):
            for c in seg.get("candidates", []):
                if c.get("mimirItemId"):
                    parent_ids.add(c["mimirItemId"])
        # Add any new items from the V2 rebuild
        for track in assembly.get("sequenceDetails", {}).get("tracks", []):
            for clip in track.get("clips", []):
                if clip.get("mimirItemId"):
                    parent_ids.add(clip["mimirItemId"])
        parent_ids = list(parent_ids)
        # Don't include VO audio items as parent IDs — they're empty shells
        # that the Cutter API can't look up. They're referenced in the
        # sequenceDetails itemRefs directly.

        timeline_result_json = create_timeline(
            title=f"{story_title} - {timeline_label}",
            sequence_details_json=json.dumps(assembly.get("sequenceDetails", {})),
            parent_item_ids=parent_ids,
            folder_id=folder_id,
        )

        timeline_data = json.loads(timeline_result_json) if isinstance(timeline_result_json, str) else timeline_result_json
        timeline_item_id = timeline_data.get("id", "")
        logger.info(f"Timeline created: {timeline_item_id}")

        # --- Python: update story status ---
        try:
            update_story_status(
                story_id=story_id,
                timeline_item_id=timeline_item_id,
            )
            logger.info(f"Story status updated for {story_id}")
        except Exception as e:
            logger.warning(f"Failed to update story status: {e}")

        # Build final result
        summary = assembly.get("summary", {})
        summary.setdefault("totalDurationMs", 0)
        summary.setdefault("trackCount", 4)
        # Report the built length, not the model's estimate (#34): the end of
        # the last clip on a rendered track (V1 is gapless, so normally its
        # extent; A2 is not rendered, #78).
        built_end = _rendered_end_ms(assembly)
        if built_end > 0:
            summary["totalDurationMs"] = built_end
        # Quality fields from the built tracks; clipCount replaces the model's count.
        summary.update(_quality_summary(assembly, shot_config, include_sot=include_sot,
                                        synthesize_voiceover=synthesize_voiceover))
        summary["warnings"] += [w for w in source_warnings if w not in summary["warnings"]]
        if summary["warnings"]:
            logger.warning(
                f"Rough cut off-spec: {', '.join(summary['warnings'])} (V1 "
                f"{summary['v1DurationMs']}ms vs target {summary['targetMs']}ms, "
                f"{summary['soundbiteCount']} soundbite(s), share {summary['soundbiteShare']}, "
                f"{summary['a1ClipCount']} A1 clip(s), {summary['coverFromTalkingClips']} "
                f"cover clip(s) from talking clips, total {summary['totalDurationMs']}ms)")

        final_result = {
            "timelineItemId": timeline_item_id,
            "summary": summary,
            "sequenceDetails": assembly.get("sequenceDetails", {}),
        }

        # Save final result artifact
        _save_artifact(story_id, "final-result", final_result, run_id)

        # Send success callback
        send_task_success(
            task_token=task_token,
            timeline_item_id=timeline_item_id,
            summary=summary,
        )

        logger.info(
            f"Timeline assembly complete: {summary.get('clipCount', 0)} clips, "
            f"{summary.get('totalDurationMs', 0)}ms total"
        )
        return final_result

    except Exception as exc:
        logger.error(f"Timeline assembly failed: {exc}")
        send_task_failure(
            task_token=task_token,
            error=exc.error_name if isinstance(exc, RoughCutQualityError) else "TimelineAssemblyError",
            cause=str(exc),
        )
        raise


def _gather_model_knowledge(
    story_title: str,
    story_description: str,
) -> str:
    """Ask the foundation model what it knows about the story topic.

    Uses the model's parametric knowledge to surface background context —
    people, organisations, events, locations — that may not be in the
    transcripts or script. The result is injected into Script Analysis as
    additional context so the agent can produce richer section breakdowns
    and better clip matching.

    Returns an empty string if the model has nothing useful to add or if
    the call fails.
    """
    query = story_title.strip()
    if story_description:
        query += f" — {story_description.strip()[:300]}"

    prompt = (
        f"A broadcast news story is being produced with the title: \"{story_title}\"\n"
        + (f"Description: {story_description}\n\n" if story_description else "\n")
        + "In 3-5 concise paragraphs, summarise any relevant background knowledge you have "
        "about the people, organisations, locations, or events referenced in this story title. "
        "Focus on factual context that would help a news producer understand the story. "
        "If you have no relevant knowledge, respond with exactly: NO_KNOWLEDGE"
    )

    try:
        bedrock_model = _get_bedrock_model()
        agent = Agent(
            model=bedrock_model,
            system_prompt=(
                "You are a knowledgeable research assistant for broadcast journalists. "
                "Provide concise, factual background on news topics. "
                "Never fabricate facts. If you are uncertain, say so."
            ),
        )
        result = str(agent(prompt)).strip()

        if not result or result.upper().startswith("NO_KNOWLEDGE"):
            logger.info("Model has no background knowledge for this story topic")
            return ""

        logger.info(f"Model background knowledge gathered: {len(result)} chars")
        return result

    except Exception as e:
        logger.warning(f"Model knowledge gathering failed (non-fatal): {e}")
        return ""


# Approximate broadcast reading speed. 150 wpm is the long-standing US
# broadcast norm — slower than conversational speech so the audience can
# follow a complex story. Used to translate a target read-duration into a
# word budget for the script-synthesis prompt.
_BROADCAST_WORDS_PER_SECOND = 2.5


def _build_script_length_directive(shot_config: dict) -> tuple[str, str]:
    """Return (preface, closing_scope) prompt strings describing the target
    read length for the synthesized script.

    The preface replaces the opening "write a complete broadcast news
    package script" sentence with wording that matches the profile's
    target TRT. The closing_scope is appended near the editorial
    constraints to reinforce the length constraint from a second angle
    (prompts repeat key constraints to raise compliance).

    Falls back to the legacy "complete broadcast news package" wording
    when no shot_config is supplied (keeps backward-compat for callers
    that haven't been updated yet).
    """
    if not shot_config:
        preface = (
            "You are a broadcast news producer. Using the material below, "
            "write a complete broadcast news package script. Include an "
            "anchor introduction, voice-over narration sections (PKG VO) "
            "that tell the story, sound-on-tape sections (SOT) using "
            "direct quotes from the transcripts (attributed to the "
            "speaker, only when the transcripts contain usable quotes), "
            "and a live tag or wrap."
        )
        return preface, ""

    trt_s = int(shot_config.get("target_video_duration_s", 30))
    script_s = int(shot_config.get("script_duration_s", trt_s))
    words = max(1, round(script_s * _BROADCAST_WORDS_PER_SECOND))

    if trt_s <= 30:
        # Short-form: VO-only, no SOTs, no anchor intro. Matches the
        # VO / VOSOT / AI-VO profiles' timeline-level directives.
        preface = (
            "You are a broadcast news producer. Using the material below, "
            f"write a SHORT-FORM broadcast voice-over read of ABOUT "
            f"{script_s} SECONDS (~{words} words). Produce 1-3 CONCISE "
            "PKG VO narration sections. Do NOT include an anchor "
            "introduction, SOT soundbites, or a live tag — this is a "
            "stripped-down voice-over cut, not a full package."
        )
        closing_scope = (
            f"- Total voice-over read MUST be about {script_s} seconds "
            f"(~{words} words). Scripts significantly longer than this "
            "will be truncated at render time; prefer concision over "
            "completeness.\n"
        )
    else:
        # Full package: anchor intro + PKG VOs + SOTs + wrap, totalling
        # roughly the profile's target TRT. The script_duration_s is the
        # voice-over narration budget specifically (the remainder is intro,
        # SOTs, and wrap).
        preface = (
            "You are a broadcast news producer. Using the material below, "
            "write a broadcast news package script with a TARGET TOTAL "
            f"RUNTIME of ABOUT {trt_s} SECONDS. The voice-over narration "
            f"portion (PKG VO sections combined) should total ABOUT "
            f"{script_s} SECONDS (~{words} words). Include:\n"
            "- A brief anchor introduction\n"
            "- 2-4 PKG VO narration sections that tell the story\n"
            "- 1-2 SOT soundbite segments using direct quotes from the "
            "transcripts, attributed to the speaker (only when the "
            "transcripts contain usable quotes)\n"
            "- A brief live tag or wrap"
        )
        closing_scope = (
            f"- Target total runtime is {trt_s} seconds; voice-over "
            f"narration itself should be about {script_s} seconds "
            f"(~{words} words). The remainder is anchor intro, SOT "
            "soundbites, and wrap. Scripts significantly longer than this "
            "will be truncated at render time; prefer concision over "
            "completeness.\n"
        )
    return preface, closing_scope


def _synthesize_script_from_transcripts(
    story_title: str,
    story_description: str,
    enriched_assets: list,
    story_content_text: str = "",
    research_text: str = "",
    model_knowledge: str = "",
    shot_config: dict = None,
) -> str:
    """Synthesize a broadcast script from all available context.

    Called when there is no trusted reporter script (the story has no usable
    instance, has multiple ambiguous instances, or only a thin placeholder).
    Combines whatever context exists — asset transcripts (from S3 or the
    per-asset timed-transcript URL), the story Content field, the Research
    section/notes, and model background knowledge — and asks the model to
    write a broadcast script from that material.

    The script's TARGET LENGTH is derived from *shot_config*:
      - When *shot_config.target_video_duration_s* is <= 30s, the prompt
        asks for a short-form voice-over read (~20s / ~50 words, no SOTs,
        no anchor intro).
      - When it is > 30s, the prompt asks for a full package script with
        the voice-over narration totalling ~*script_duration_s* seconds
        and a target TRT of ~*target_video_duration_s* seconds.
      - When *shot_config* is None, the legacy "complete broadcast news
        package script" wording is used (unconstrained).

    Args:
        story_title: The story title.
        story_description: The story description (may be empty).
        enriched_assets: Enriched asset list from story-context-handler.
        story_content_text: Plain text of the story Content field (context).
        research_text: Research/notes text gathered for the story (context).
        model_knowledge: Model background knowledge on the topic (context).
        shot_config: The active profile's shot/duration config
            (e.g. ``profile["shot"]``). Shapes the target script length —
            see function body for the branching.

    Returns:
        A synthesized script string, or empty string if no material at all.
    """
    bucket = os.environ.get("TRANSCRIPT_STAGING_BUCKET", "")
    s3 = boto3.client("s3") if bucket else None
    transcript_blocks = []

    import urllib.request

    for asset in enriched_assets:
        item_id = asset.get("mimirItemId", "")
        if not item_id:
            continue
        if not asset.get("hasTranscript") and not asset.get("generatedTranscriptS3Uri") and not asset.get("timedTranscriptUrl"):
            continue

        full_text = ""

        # 1. Try staging bucket first (fastest, already processed)
        if bucket:
            key = f"transcripts/{item_id}/transcript.json"
            try:
                resp = s3.get_object(Bucket=bucket, Key=key)
                tx = json.loads(resp["Body"].read().decode("utf-8"))
                full_text = tx.get("fullTranscript", "").strip()
            except Exception as e:
                logger.debug(f"Staging bucket miss for {item_id}: {e}")

        # 2. Fall back to timedTranscriptUrl on the asset (pre-signed Mimir URL)
        if not full_text:
            timed_url = asset.get("timedTranscriptUrl", "")
            if timed_url:
                try:
                    with urllib.request.urlopen(timed_url, timeout=10) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                    # Mimir timed transcript format: numeric keys, each {content, startTime, endTime}
                    if isinstance(data, dict) and data.get("0", {}).get("content") is not None:
                        full_text = " ".join(w["content"] for w in data.values() if isinstance(w, dict) and "content" in w)
                    elif isinstance(data, dict):
                        full_text = (data.get("fullTranscript") or
                                     (data.get("results", {}).get("transcripts") or [{}])[0].get("transcript") or
                                     data.get("transcript") or "")
                    full_text = full_text.strip()
                    if full_text:
                        logger.debug(f"Got transcript from timedTranscriptUrl for {item_id}: {len(full_text)} chars")
                except Exception as e:
                    logger.debug(f"timedTranscriptUrl fetch failed for {item_id}: {e}")

        if full_text:
            title = asset.get("title", item_id)
            transcript_blocks.append(f"### {title}\n{full_text}")

    combined = "\n\n".join(transcript_blocks)

    # Synthesize from ANY available material — not just transcripts. If the
    # story has content or research but no transcripts, still write a script.
    if not (combined or story_content_text.strip() or research_text.strip()):
        logger.info(
            "No transcripts, content, or research available — cannot synthesize script"
        )
        return ""

    logger.info(
        f"Synthesizing script from context: {len(transcript_blocks)} transcript(s), "
        f"content={len(story_content_text)} chars, research={len(research_text)} chars, "
        f"knowledge={len(model_knowledge)} chars"
    )

    # Build the context block from whatever we have (caps avoid token overflow).
    context_sections = [
        f"## Story Title\n{story_title}",
        f"## Story Description\n{story_description or '(none provided)'}",
    ]
    if story_content_text.strip():
        context_sections.append(f"## Story Content\n{story_content_text[:4000]}")
    if research_text.strip():
        context_sections.append(f"## Research\n{research_text[:4000]}")
    if model_knowledge.strip():
        context_sections.append(f"## Background Knowledge\n{model_knowledge[:2000]}")
    if combined:
        context_sections.append(f"## Transcripts\n{combined[:12000]}")

    preface, length_closing = _build_script_length_directive(shot_config)
    prompt = (
        preface + "\n\n"
        "Format the script clearly with section labels. Base the script on "
        "the provided material and do not invent facts that contradict it.\n\n"
        "Editorial constraints:\n"
        "- Station, network, and channel identifiers (e.g. a call sign, "
        "'Channel 7 News', 'NRK', 'BBC', 'Al Jazeera') appear AT "
        "MOST ONCE across the entire script, placed only in the sign-off "
        "/ tag / wrap at the end. Do NOT open the script, or any PKG VO "
        "narration section, with a station or network name.\n"
        "- If a source transcript contains a reporter identifier (e.g. a "
        "stand-up with 'I'm Jane Doe for X News'), paraphrase without the "
        "identifier when quoting in VO narration. Only the sign-off may "
        "use it.\n"
        "- Do not invent a station identifier that is not present in the "
        "source material or story metadata.\n"
        + length_closing
        + "\n"
        + "\n\n".join(context_sections)
    )

    try:
        bedrock_model = _get_bedrock_model()
        agent = Agent(
            model=bedrock_model,
            system_prompt="You are a broadcast news script writer. Output only the script text with no preamble.",
        )
        result = agent(prompt)
        synthesized = str(result).strip()
        logger.info(f"Synthesized script: {len(synthesized)} chars")
        return synthesized
    except Exception as e:
        logger.warning(f"Script synthesis from transcripts failed: {e}")
        return ""


# Minimum word count for a reporter linear-instance script to be TRUSTED
# verbatim as the source. A real broadcast VO read easily clears this;
# titles, stubs, and placeholders ("Car Racing", "INSUFFICIENT SCRIPT CONTENT
# PROVIDED") fall below it, so we regenerate from context instead. Tunable
# via the MIN_SCRIPT_WORDS env var. (story.content is never trusted verbatim
# regardless of length — see the comment next to Script source selection.)
MIN_SCRIPT_WORDS = int(os.environ.get("MIN_SCRIPT_WORDS", "15"))

# Substrings that mark a placeholder / non-script even if long enough.
_PLACEHOLDER_MARKERS = (
    "insufficient script",
    "no script content",
    "placeholder",
    "lorem ipsum",
)


def _is_substantive_script(text: str) -> bool:
    """True when *text* looks like a real script worth trusting as the source.

    Rejects empty/tiny content (titles, stubs) below ``MIN_SCRIPT_WORDS`` and
    any text containing a placeholder marker. Non-substantive scripts route to
    context-based generation (transcripts + content + research) instead of being
    used verbatim.
    """
    if not text or not text.strip():
        return False
    lowered = text.lower()
    if any(marker in lowered for marker in _PLACEHOLDER_MARKERS):
        return False
    return len(text.split()) >= MIN_SCRIPT_WORDS


def _generated_instance_suffixes() -> set:
    """Lowercased title suffixes for instances THIS agent creates (e.g.
    ``" - vo"``, ``" - vosot sot"``), derived from the rough-cut profiles.

    Read-side script selection uses these to skip our own generated instances so
    a prior rough cut's script never becomes the next run's input (feedback loop).
    """
    suffixes = set()
    for prof in ROUGH_CUT_PROFILES.values():
        sfx = prof.get("timeline_suffix")
        if not sfx:
            continue
        suffixes.add(f" - {sfx}".lower())
        if prof.get("split_vo_sot"):
            suffixes.add(f" - {sfx} vo".lower())
            suffixes.add(f" - {sfx} sot".lower())
    return suffixes


def _is_agent_generated_instance(inst: dict, generated_suffixes: set) -> bool:
    """True when the instance's title matches one this agent produces."""
    title = (inst.get("title") or inst.get("mTitle") or "").strip().lower()
    return any(title.endswith(sfx) for sfx in generated_suffixes)


# Section-type groups for splitting a VOSOT script into two instances.
# VO family = spoken-by-anchor lines + natural sound; SOT = interview soundbites.
_VO_SECTION_TYPES = {"pkg_vo", "pkg_nats", "anchor_intro", "reporter_live", "live_tag", "anchor_qa"}
_SOT_SECTION_TYPES = {"pkg_sot", "super"}


def _sections_subset(script_analysis: dict, keep_types: set) -> dict:
    """Return a shallow copy of *script_analysis* whose parsedSections is
    filtered to only the given sectionTypes (used to split VOSOT into a VO
    instance and a SOT instance)."""
    subset = dict(script_analysis)
    subset["parsedSections"] = [
        s for s in script_analysis.get("parsedSections", [])
        if s.get("sectionType") in keep_types
    ]
    return subset


def _build_script_sections_from_analysis(script_analysis: dict) -> list:
    """Convert a ScriptAnalysis parsedSections array into linear instance script sections.

    Maps each parsed section to a dict with:
      - ``type``: ``"vo"`` for anchor/reporter reads, ``"pkg"`` for package script
      - ``label``: Human-readable label (e.g. "ANCHOR:", "PKG VO:", "SOT:")
      - ``text``: The script text

    VO sections (anchor_intro, reporter_live, live_tag, anchor_qa, pkg_vo) are
    written as white ALL CAPS text. Package script sections (pkg_sot, pkg_nats,
    super) are written in green.

    Args:
        script_analysis: ScriptAnalysis dict with parsedSections.

    Returns:
        List of section dicts for use with create_or_update_linear_instance.
    """
    # Map section types to (display_type, label)
    # "vo" → white ALL CAPS (anchor/talent reads)
    # "pkg" → green (package script elements)
    SECTION_MAP = {
        "anchor_intro":   ("vo",  "ANCHOR:"),
        "reporter_live":  ("vo",  "ON CAM:"),
        "pkg_vo":         ("vo",  "PKG VO:"),
        "live_tag":       ("vo",  "LIVE TAG:"),
        "anchor_qa":      ("vo",  "ANCHOR Q&A:"),
        "pkg_sot":        ("pkg", "SOT:"),
        "pkg_nats":       ("pkg", "NATS:"),
        "super":          ("pkg", "SUPER:"),
    }

    sections = []
    for parsed in script_analysis.get("parsedSections", []):
        section_type = parsed.get("sectionType", "")
        content = parsed.get("content", "").strip()
        if not content:
            continue

        display_type, label = SECTION_MAP.get(section_type, ("vo", section_type.upper() + ":"))

        # For SOT sections, prefer the quotedText if available
        if section_type == "pkg_sot":
            speaker = parsed.get("speaker", "")
            quoted = parsed.get("quotedText", content)
            if speaker:
                label = f"SOT ({speaker}):"
            content = quoted

        sections.append({
            "type": display_type,
            "label": label,
            "text": content,
        })

    return sections


def _mmss(ms: int) -> str:
    s = max(0, int(ms)) // 1000
    return f"{s // 60}:{s % 60:02d}"


def _sot_sections_from_timeline(sequence_details: dict) -> list:
    """VOSOT: SOT script sections for the soundbites on the built V1.

    Used when Script Analysis wrote no pkg_sot section (Claude 5.x models
    parse a VO-only script into VO sections only) but the timeline still has a
    soundbite, which _ensure_soundbite guarantees. Each V1 clip without
    ``brollCover`` gives one ``SOT:`` section, in timeline order. Its text is
    what the clip plays: each transcript sentence inside the clip (100 ms
    slack), and of a sentence the clip cuts, the words whose middle is inside
    (the whole sentence when it has no word text and at least half of it, or
    500 ms, is inside). With no transcript the text names the in/out points.
    """
    v1 = []
    for track in (sequence_details or {}).get("tracks", []):
        if track.get("id") == 1:
            v1 = track.get("clips") or []
    sections = []
    for clip in sorted(v1, key=lambda c: c.get("start", 0) or 0):
        if clip.get("brollCover") or not clip.get("mimirItemId"):
            continue
        in_ms = int(clip.get("inPoint") or 0)
        out_ms = int(clip.get("outPoint") or 0) or in_ms + _clip_ms(clip)
        parts = []
        for s in _transcript_sentences(clip["mimirItemId"]):
            inside = min(s["endMs"], out_ms) - max(s["startMs"], in_ms)
            if inside <= 0 or not s["text"].strip():
                continue
            if s["startMs"] >= in_ms - 100 and s["endMs"] <= out_ms + 100:
                parts.append(s["text"].strip())
            elif s["words"] and all(w["text"] for w in s["words"]):
                parts.extend(w["text"] for w in s["words"]
                             if in_ms <= (w["startMs"] + w["endMs"]) / 2 < out_ms)
            elif inside >= min(500, (s["endMs"] - s["startMs"]) / 2):
                parts.append(s["text"].strip())
        quote = " ".join(parts)
        sections.append({
            "type": "pkg",
            "label": "SOT:",
            "text": quote or f"Soundbite {_mmss(in_ms)}-{_mmss(out_ms)} of the source clip",
        })
    return sections


# --- Stage 1 source checks ---------------------------------------------------
# A pkg_sot quote is written to the Saga script as words someone says on tape,
# so it must be in a transcript of one of the story's clips or in the story's
# script. Research notes are a fine route to it: story-research-handler writes
# them from those same transcripts. Measured on the 2026-12-11 dry runs (4
# stories, 3 models): grounded quotes share 0.75-1.0 of their word pairs with
# their source; checked against another story's transcripts, at most 0.27.
_QUOTE_MIN_WORDS = 4
_QUOTE_MATCH_MIN = 0.5
# Capitalised words that start a two-word "First Last" pair without being a
# name (titles, days, months, greetings, script labels).
_NOT_NAMES = frozenset("""
    The And But For From With This That These Those Then There Here When What Where Who
    Why How Our Your Their His Her Its Mr Mrs Ms Dr Sheriff Deputy Deputies Officer Police
    Chief Detective Sgt Capt County City State Office Department News Monday Tuesday
    Wednesday Thursday Friday Saturday Sunday January February March April May June July
    August September October November December Yeah Okay Well Yes Not Now All One Two Hey
    Hello Thank Thanks Good Evening Tonight Today Back Anchor Reporter Live Sign Pkg Sot
""".split())
# shortcut: capitalised "First Last" pairs in Latin script only; move to a
# named-entity pass if producers see false sources-disagree warnings.
_NAME_PAIR = re.compile(r"\b([A-Z][a-z]{2,})(?:['\u2019]s)?\s+([A-Z][a-z]{2,})\b")


def _words(text: str) -> list:
    return re.findall(r"[a-z0-9]+", str(text or "").lower().replace("'", "").replace("\u2019", ""))


def _word_pairs(text: str) -> set:
    w = _words(text)
    return set(zip(w, w[1:]))


def _quote_share(quote: str, pairs: set) -> float:
    """Share of the quote's adjacent word pairs found in *pairs*."""
    w = _words(quote)
    qp = list(zip(w, w[1:]))
    return sum(p in pairs for p in qp) / len(qp) if qp else 1.0


def _story_transcripts(enriched_assets: list) -> list:
    """The staged fullTranscript of each story clip that has a transcript."""
    out = []
    for a in enriched_assets or []:
        mid = a.get("mimirItemId")
        if not mid or not (a.get("hasTranscript") or a.get("generatedTranscriptS3Uri")
                           or a.get("timedTranscriptUrl")):
            continue
        text = str((_staged_transcript(mid) or {}).get("fullTranscript") or "").strip()
        if text:
            out.append(text)
    return out


def _drop_ungrounded_sots(script_analysis: dict, script_text: str, transcripts: list) -> int:
    """Drop pkg_sot sections whose ``quotedText`` is in no story transcript and
    not in the script; returns how many were dropped. Quotes under
    _QUOTE_MIN_WORDS words and sections without ``quotedText`` (a story
    overview's speaker/topic SOT) are kept. With no transcript to check
    against, nothing is dropped."""
    if not transcripts:
        return 0
    sources = [_word_pairs(t) for t in transcripts] + [_word_pairs(script_text)]
    kept, dropped = [], 0
    for s in script_analysis.get("parsedSections") or []:
        quote = str(s.get("quotedText") or "") if s.get("sectionType") == "pkg_sot" else ""
        if len(_words(quote)) >= _QUOTE_MIN_WORDS and max(
                _quote_share(quote, p) for p in sources) < _QUOTE_MATCH_MIN:
            dropped += 1
            continue
        kept.append(s)
    if dropped:
        for i, s in enumerate(kept):
            s["orderIndex"] = i
        script_analysis["parsedSections"] = kept
    return dropped


def _name_pairs(text: str) -> set:
    return {(a, b) for a, b in _NAME_PAIR.findall(str(text or ""))
            if a not in _NOT_NAMES and b not in _NOT_NAMES}


def _sources_disagree(story_text: str, transcripts: list) -> bool:
    """True when the story text and the story's transcripts name different
    people: each side has a "First Last" name and no name word of either
    side appears anywhere in the other. Either side without a name gives
    False, so a story whose media has no transcript is never flagged."""
    media = "\n".join(transcripts or [])
    story_pairs, media_pairs = _name_pairs(story_text), _name_pairs(media)
    if not story_pairs or not media_pairs:
        return False
    story_caps = set(re.findall(r"[A-Z][a-z]{2,}", story_text))
    media_caps = set(re.findall(r"[A-Z][a-z]{2,}", media))
    return (not any(a in media_caps or b in media_caps for a, b in story_pairs)
            and not any(a in story_caps or b in story_caps for a, b in media_pairs))


def _check_sources(script_analysis: dict, script_text: str, story_content_text: str,
                   enriched_assets: list, check_sots: bool) -> list:
    """Stage 1 source checks. Drops ungrounded SOT quotes (when *check_sots*)
    and returns the warning codes for the run summary."""
    transcripts = _story_transcripts(enriched_assets)
    warnings = []
    if check_sots:
        dropped = _drop_ungrounded_sots(script_analysis, script_text, transcripts)
        if dropped:
            logger.warning(f"Stage 1: dropped {dropped} SOT section(s) whose quote is in no "
                           f"story transcript and not in the script")
            warnings.append("sot-not-in-media")
    if _sources_disagree(f"{script_text}\n{story_content_text}", transcripts):
        logger.warning("Stage 1: the story text and the story's transcripts name different "
                       "people; the producer should check they are the same story")
        warnings.append("sources-disagree")
    return warnings


@app.entrypoint
def invoke(payload):
    """Main entrypoint for the Rough Cut Agent.

    Receives story context, enriched assets, and a Step Functions task token.
    Orchestrates the multi-agent graph: Script Analysis → Source Material → Timeline Assembly.
    Sends SendTaskSuccess/SendTaskFailure callbacks when complete.
    """
    task_token = payload.get("task_token")

    try:
        logger.info(f"Rough Cut Agent invoked with payload keys: {list(payload.keys())}")

        # Select the rough-cut profile (prompt/constraint overrides) by type.
        rough_cut_type = payload.get("roughCutType") or DEFAULT_ROUGH_CUT_TYPE
        profile = get_profile(rough_cut_type)
        logger.info(f"Rough cut type: {rough_cut_type} ({profile['label']})")

        # Extract payload fields — storyContext comes from the story-context-handler Lambda
        # which fetches and enriches the story data from Saga API
        story_context_data = payload.get("storyContext", {})
        story = story_context_data.get("story", payload.get("story", {}))
        assets = story_context_data.get("assets", payload.get("assets", []))
        instances = story_context_data.get("instances", payload.get("instances", []))
        notes = story_context_data.get("notes", payload.get("notes", []))

        if not story:
            error_msg = "No story context provided in payload"
            if task_token:
                send_task_failure(
                    task_token=task_token,
                    error="PayloadValidationError",
                    cause=error_msg,
                )
            raise ValueError(error_msg)

        story_id = story.get("mId", story.get("id", ""))
        story_title = story.get("mTitle", story.get("title", "Untitled Story"))

        # A cut needs video. With only audio or timeline items the run used to
        # succeed with a timeline of VO audio and an empty V1. Fail before any
        # model call or Polly synthesis instead.
        if not any(a.get("itemType") == "video" and a.get("mimirItemId") for a in assets):
            item_types = sorted({str(a.get("itemType")) for a in assets})
            cause = (f"Story has no video assets ({len(assets)} assets, item types: "
                     f"{', '.join(item_types) or 'none'}); a rough cut needs at least one video item")
            logger.error(cause)
            if task_token:
                send_task_failure(task_token=task_token, error=RoughCutNoVideo.error_name, cause=cause)
            raise RoughCutNoVideo(cause)

        # Generate a run ID for artifact storage
        import time as _time
        run_id = str(int(_time.time()))
        _reset_vector_retry_budget()

        # Extract Mimir folder ID from Saga sync providers
        mimir_folder_id = None
        for provider in story.get("mSyncProviders", []):
            for meta in provider.get("mMetaData", []):
                if meta.get("key") == "folderId":
                    mimir_folder_id = meta.get("value")
                    break
        if mimir_folder_id:
            logger.info(f"Mimir folder ID: {mimir_folder_id}")
        else:
            logger.warning("No Mimir folder ID found in story sync providers")

        # Extract plain text from Slate document format (content.document[].children[].text)
        # Priority: 1) assigned linear instance content, 2) story.content field
        def _slate_to_text(content) -> str:
            if isinstance(content, dict) and "document" in content:
                lines = []
                for block in content["document"]:
                    children = block.get("children", [])
                    line = "".join(child.get("text", "") for child in children)
                    if line.strip():
                        lines.append(line)
                return "\n".join(lines)
            elif isinstance(content, str):
                return content
            return ""

        # First: look for a linear instance that has content (assigned or unassigned)
        # Prefer assigned instances (a producer has claimed it and written a script)
        # over unassigned ones. Skip instances with no content.
        script_text = ""
        script_source = "none"

        def _is_linear(inst: dict) -> bool:
            platform = (
                (inst.get("platformInfo") or {}).get("platform")
                or inst.get("platformType")
                or ""
            ).lower()
            return platform == "linear"

        def _is_assigned(inst: dict) -> bool:
            # Real Saga API: an instance is "assigned" when its platformInfo
            # account has a rundown accountId. Fall back to legacy fields.
            account = (inst.get("platformInfo") or {}).get("account") or {}
            return bool(
                account.get("accountId")
                or inst.get("assignedUserId")
                or inst.get("assignedUser")
            )

        # Candidate reporter scripts: LINEAR instances we did NOT generate,
        # whose content is SUBSTANTIVE (a real written read — not a title, stub,
        # or placeholder). We skip our own generated instances (" - VO",
        # " - VOSOT SOT", ...) so a prior rough cut's script never becomes this
        # run's input (feedback loop).
        generated_suffixes = _generated_instance_suffixes()
        reporter_candidates = []
        for inst in instances:
            if not _is_linear(inst):
                continue
            if _is_agent_generated_instance(inst, generated_suffixes):
                continue
            inst_text = _slate_to_text(inst.get("content", {}))
            if _is_substantive_script(inst_text):
                # Prefer assigned candidates first for tie-break logging.
                reporter_candidates.append((0 if _is_assigned(inst) else 1, inst, inst_text))
        reporter_candidates.sort(key=lambda c: c[0])

        # Trust a reporter's script ONLY when exactly one substantive candidate
        # exists. Zero (all thin / placeholder / our own generated) OR more than
        # one (ambiguous — which instance is authoritative?) both fall through to
        # generating a script from context (transcripts + content + research).
        story_content_text = _slate_to_text(story.get("content", {}))
        if len(reporter_candidates) == 1:
            _, inst, inst_text = reporter_candidates[0]
            script_text = inst_text
            script_source = f"linear instance {inst.get('id', '')}"
            logger.info(
                f"Using script from linear instance {inst.get('id', '')} "
                f"({len(script_text)} chars)"
            )
        elif len(reporter_candidates) > 1:
            logger.info(
                f"{len(reporter_candidates)} substantive reporter instances found — "
                f"ambiguous; generating a script from context instead"
            )
        else:
            logger.info(
                "No substantive reporter instance found (thin/placeholder or "
                "agent-generated only)"
            )

        # story.content is NEVER used as a verbatim broadcast script, even
        # when the field is long and well-written. It is a free-form
        # notes/reference field in Saga — users paste pasted web articles,
        # source material, raw transcripts, bullet points, and other context
        # into it. Treating any of that as broadcast copy produces off-brand
        # output (a pasted web article has the publisher's name baked in
        # throughout — on-air that reads as the AI voice crediting someone
        # else's newsroom). Instead, story.content always feeds
        # context-based generation below, where the model writes a broadcast
        # script FROM it with the editorial constraints applied (identifiers
        # at most once, at sign-off).

        logger.info(f"Script source: {script_source}")

        # Extract Research section text from instances.
        # A "research" instance is identified by instanceType containing "research"
        # (case-insensitive). If multiple exist, concatenate them.
        research_text = ""
        research_lines = []
        for inst in instances:
            inst_type = inst.get("instanceType", inst.get("type", "")).lower()
            if "research" in inst_type:
                inst_content = inst.get("content", {})
                if isinstance(inst_content, dict) and "document" in inst_content:
                    for block in inst_content["document"]:
                        children = block.get("children", [])
                        line = "".join(child.get("text", "") for child in children)
                        if line.strip():
                            research_lines.append(line)
                elif isinstance(inst_content, str) and inst_content.strip():
                    research_lines.append(inst_content)
        if research_lines:
            research_text = "\n".join(research_lines)
            logger.info(f"Extracted research section: {len(research_text)} chars from {len(research_lines)} lines")
        else:
            logger.info("No research instance found — proceeding with content section only")

        # Also build research text from notes (written by story-research-handler).
        # Notes have title + description fields populated by the Research Story action.
        if notes:
            note_blocks = []
            for note in notes:
                note_title = note.get("title", "")
                note_description = note.get("description", "")
                if note_title and note_description:
                    note_blocks.append(f"### {note_title}\n{note_description}")
                elif note_description:
                    note_blocks.append(note_description)
            if note_blocks:
                notes_research = "\n\n".join(note_blocks)
                research_text = (research_text + "\n\n" + notes_research).strip()
                logger.info(f"Appended {len(note_blocks)} research notes to research_text ({len(research_text)} total chars)")

        logger.info(
            f"Processing story '{story_title}' "
            f"with {len(assets)} assets, {len(instances)} instances, {len(notes)} notes"
        )

        # --- Stage 0: Gather background context (only when script is absent) ---
        # When a producer has written a script, trust it and go straight to
        # Script Analysis. Only gather additional context when the script is
        # missing so the model has enough material to work with.
        story_description = story.get("mDescription", story.get("description", ""))
        model_knowledge = ""

        if not script_text.strip():
            # Stage 0a: Ask the model what it knows about the story topic.
            # Surfaces background on people, organisations, and events that
            # may not be in the transcripts/content.
            logger.info("Stage 0a: No trusted script — gathering model background knowledge")
            model_knowledge = _gather_model_knowledge(
                story_title=story_title,
                story_description=story_description,
            )
            if model_knowledge:
                _save_artifact(story_id, "00a-model-knowledge", {"knowledge": model_knowledge}, run_id)

            # Stage 0b: Generate a script from ALL available context — the story
            # transcripts, the Content field, the Research section/notes, and
            # the model knowledge above. This is the path for stories whose
            # instance is a thin placeholder or that have multiple ambiguous
            # instances (per the editorial rule: don't trust a stub, build the
            # script from context).
            logger.info(
                "Stage 0b: Generating a script from context "
                "(transcripts + content + research)"
            )
            synthesized = _synthesize_script_from_transcripts(
                story_title=story_title,
                story_description=story_description,
                enriched_assets=assets,
                story_content_text=story_content_text,
                research_text=research_text,
                model_knowledge=model_knowledge,
                # Shape the synthesized script's TRT to the active profile.
                # Without this, the LLM writes a long-form "complete package"
                # that the downstream timeline-assembly then truncates — the
                # result is a cut that drops the back half of the story.
                shot_config=profile.get("shot"),
            )
            if synthesized:
                script_text = synthesized
                script_source = "synthesized from context"
                _save_artifact(story_id, "00b-synthesized-script", {"script": synthesized}, run_id)
                logger.info("Stage 0b: Script synthesized from context")
            else:
                logger.warning(
                    "Stage 0b: No transcripts/content/research to synthesize from — "
                    "Script Analysis will proceed with model knowledge and title only"
                )
        else:
            logger.info("Stage 0: Trusted script present — skipping context generation")

        # --- Stage 1: Script Analysis ---
        try:
            story_context = {
                "title": story_title,
                "description": story_description,
                "script": script_text,
                "research": research_text,
                "model_knowledge": model_knowledge,
                "notes": notes,
            }
            logger.info("Stage 1: Running Script Analysis Agent")
            script_analysis = run_script_analysis(
                story_context, profile_directive=profile["script_directive"]
            )
            _save_artifact(story_id, "01-script-analysis", script_analysis, run_id)
            logger.info("Stage 1: Script Analysis complete")

            # Enforce VO-only structure deterministically for profiles that
            # exclude SOT (Generate VO / AI VO). The script-analysis directive
            # asks for VO-only, but when the SOURCE script already contains
            # soundbites the model can still (non-deterministically) emit
            # pkg_sot / interview sections. If those slip through they become V1
            # anchor clips, which makes the cut run to the full script length
            # and defeats the ~30s VO target. Strip them here so a VO cut is
            # always VO/nats only, regardless of model variance or source-script
            # content.
            if not profile.get("include_sot", True):
                _VO_KEEP = {"pkg_vo", "pkg_nats"}
                _orig_sections = script_analysis.get("parsedSections", [])
                _kept = [s for s in _orig_sections if s.get("sectionType") in _VO_KEEP]
                if len(_kept) != len(_orig_sections):
                    logger.info(
                        f"VO-only profile '{rough_cut_type}': dropped "
                        f"{len(_orig_sections) - len(_kept)} non-VO section(s) "
                        f"(e.g. SOT/interview) — keeping {len(_kept)} VO/nats sections"
                    )
                # Re-index so section order keys stay contiguous downstream.
                for _i, _s in enumerate(_kept):
                    _s["orderIndex"] = _i
                script_analysis["parsedSections"] = _kept
                script_analysis["soundbites"] = []
                script_analysis["interviewSegments"] = []

            # SOT quotes must be in the story's transcripts or script, and a
            # story whose text and media name different people is flagged.
            try:
                source_warnings = _check_sources(
                    script_analysis, script_text, story_content_text, assets,
                    check_sots=bool(profile.get("include_sot", True)))
            except Exception as check_exc:
                logger.warning(f"Stage 1 source checks skipped: {check_exc}")
                source_warnings = []
        except Exception as e:
            logger.error(f"Stage 1 (Script Analysis) failed: {e}")
            if task_token:
                send_task_failure(
                    task_token=task_token,
                    error="ScriptAnalysisError",
                    cause=str(e),
                )
            raise

        # --- Stage 2: Source Material Search ---
        try:
            logger.info("Stage 2: Running Source Material Agent")
            source_material = run_source_material(script_analysis, assets)
            _save_artifact(story_id, "02-source-material", source_material, run_id)

            # Log coverage and VO sections tagged for Polly generation
            coverage_pct = source_material.get("coveragePercentage", 0)
            polly_vo_count = sum(
                1
                for seg in source_material.get("candidateSegments", [])
                for cand in seg.get("candidates", [])
                if cand.get("voiceoverSource") == "polly_generated"
            )
            logger.info(
                f"Stage 2: Source Material search complete — "
                f"coverage: {coverage_pct}%, "
                f"VO sections tagged for Polly generation: {polly_vo_count}"
            )
        except Exception as e:
            logger.error(f"Stage 2 (Source Material) failed: {e}")
            if task_token:
                send_task_failure(
                    task_token=task_token,
                    error="SourceMaterialError",
                    cause=str(e),
                )
            raise

        # --- Stage 2.5: Detect Reporter VO + Synthesize Voice-Overs ---
        # GATED on the profile's synthesize_voiceover flag. This is the single
        # switch that separates "Generate VO"/"Generate VOSOT" (anchor reads the
        # script live on linear TV — NO AI voice is ever created) from "Generate
        # AI VO" (reporter-driven digital/social, which does synthesize
        # narration). When off, no VO audio is produced and A1 stays empty.
        if not profile.get("synthesize_voiceover", True):
            logger.info(
                f"Stage 2.5: SKIPPED — profile '{rough_cut_type}' ({profile['label']}) "
                f"does not synthesize an AI voice-over (script is read live). "
                f"No Polly narration will be created."
            )
            vo_clips = {}
        else:
          try:
            all_item_ids = [a.get("mimirItemId") for a in assets if a.get("mimirItemId")]

            # Detect reporter-provided VO by checking transcript word overlap
            logger.info("Stage 2.5a: Detecting reporter-provided voice-overs")
            vo_tags = _detect_reporter_vo(script_analysis, assets)
            reporter_count = sum(1 for v in vo_tags.values() if v.get("voiceoverSource") == "reporter_provided")
            polly_count = sum(1 for v in vo_tags.values() if v.get("voiceoverSource") == "polly_generated")
            logger.info(f"Stage 2.5a: VO detection complete — {reporter_count} reporter-provided, {polly_count} polly_generated")
            _save_artifact(story_id, "03-vo-detection", vo_tags, run_id)

            # Synthesize Polly audio for polly_generated sections
            logger.info("Stage 2.5b: Synthesizing Polly voice-overs")
            vo_clips = _synthesize_voiceovers(
                script_analysis=script_analysis,
                source_material=source_material,
                story_id=story_id,
                story_title=story_title,
                parent_item_ids=all_item_ids,
                vo_tags=vo_tags,
                folder_id=mimir_folder_id,
            )
            logger.info(f"Stage 2.5b: Synthesized {len(vo_clips)} VO clips")
            _save_artifact(story_id, "04-vo-clips", vo_clips, run_id)
          except Exception as e:
            logger.warning(f"Stage 2.5 (VO Detection/Synthesis) failed non-fatally: {e} — continuing without VO clips")
            vo_clips = {}

        # --- Stage 3: Timeline Assembly ---
        # run_timeline_assembly handles SendTaskSuccess/SendTaskFailure internally
        logger.info("Stage 3: Running Timeline Assembly Agent")
        result = run_timeline_assembly(
            script_analysis=script_analysis,
            source_material=source_material,
            enriched_assets=assets,
            story_id=story_id,
            story_title=story_title,
            task_token=task_token or "",
            vo_clips=vo_clips,
            run_id=run_id,
            folder_id=mimir_folder_id,
            profile_directive=profile["timeline_directive"],
            shot_config=profile["shot"],
            synthesize_voiceover=profile.get("synthesize_voiceover", True),
            timeline_label=profile.get("timeline_suffix", profile["label"]),
            # VOSOT only: Package also includes SOT but keeps model placement.
            require_soundbite=bool(profile.get("include_sot") and profile.get("split_vo_sot")),
            include_sot=bool(profile.get("include_sot")),
            source_warnings=tuple(source_warnings),
        )

        # --- Stage 4: Write script to a new unassigned Saga linear instance ---
        # The script is written to a fresh unassigned linear instance for human
        # review — NOT back into the story's Content or Research fields (those
        # are only read as context). The selected rendered clips are associated
        # so a producer sees the media backing the script.
        #
        # Failure handling is explicit: creating the instance and associating
        # clips are distinct steps. If the instance is created but clip
        # association fails, we surface a partial-failure status rather than
        # silently reporting success.
        try:
            logger.info("Stage 4: Writing script to unassigned Saga linear instance(s)")
            import json as _json
            suffix = profile.get("timeline_suffix", "VO")

            # Build the instance plan: (title, sections). VOSOT splits into two
            # instances so the anchor can start the SOT on their own timing —
            # "<story> - VOSOT VO" (VO + nat sound) and "<story> - VOSOT SOT"
            # (the soundbite(s)). Everything else is a single "<story> - <suffix>"
            # instance. Instances are SCRIPT ONLY — no clips are associated; the
            # media deliverable is the Cutter sequence (timeline), not rendered
            # assets.
            if profile.get("split_vo_sot"):
                sot_sections = _build_script_sections_from_analysis(
                    _sections_subset(script_analysis, _SOT_SECTION_TYPES))
                if not any(s["label"].startswith("SOT") for s in sot_sections):
                    # No pkg_sot section parsed: script the soundbite(s) the
                    # timeline actually plays, so the SOT instance is written.
                    derived = _sot_sections_from_timeline(result.get("sequenceDetails"))
                    if derived:
                        logger.warning(
                            f"Stage 4: Script Analysis wrote no pkg_sot section; "
                            f"scripted {len(derived)} SOT section(s) from the timeline's soundbite(s)")
                    sot_sections = derived + sot_sections
                plan = [
                    (f"{story_title} - {suffix} VO",
                     _build_script_sections_from_analysis(
                         _sections_subset(script_analysis, _VO_SECTION_TYPES))),
                    (f"{story_title} - {suffix} SOT", sot_sections),
                ]
            else:
                plan = [(f"{story_title} - {suffix}",
                         _build_script_sections_from_analysis(script_analysis))]

            instances_summary = []
            for title, sections in plan:
                if not sections:
                    logger.info(f"Stage 4: no sections for '{suffix}' instance variant — skipping")
                    continue
                # Idempotent, title-aware find-or-create; re-running the same
                # action updates its own instance and never collides with others.
                res = json.loads(create_or_update_linear_instance(
                    story_id=story_id,
                    script_sections_json=_json.dumps(sections),
                    instance_title=title,
                ))
                instances_summary.append({
                    "instanceId": res.get("instanceId"),
                    "status": res.get("status"),
                    "sectionsWritten": res.get("sectionsWritten"),
                })
                logger.info(
                    f"Stage 4: wrote {len(sections)} script sections to a "
                    f"'{suffix}' instance for story {story_id}"
                )

            _save_artifact(story_id, "05-instances", instances_summary, run_id)
            result.setdefault("summary", {})["instances"] = instances_summary
        except Exception as e:
            logger.warning(f"Stage 4 (Write Script to Linear Instance) failed non-fatally: {e}")
            result.setdefault("summary", {})["instances"] = [{"status": "error", "error": str(e)}]

        return result

    except Exception as e:
        logger.error(f"Error in Rough Cut Agent: {e}")
        # Stages 1/2 send their own SendTaskFailure before re-raising, and
        # Stage 3 handles callbacks internally. An error anywhere else (story
        # parsing, Stage 0, the model check before Stage 3's try) sent nothing,
        # so the execution waited out InvokeRoughCutAgent's 30-minute timeout.
        if task_token and task_token not in _callback_sent:
            send_task_failure(
                task_token=task_token,
                error="RoughCutAgentError",
                cause=f"{type(e).__name__}: {e}"[:4000],
            )
        # This outer handler returns an error dict so the entrypoint always
        # produces a response.
        return {
            "error": str(e),
            "status": "error",
            "agent": "rough-cut-agent",
        }


# Note: no custom @app.ping handler — the BedrockAgentCoreApp default reports
# PingStatus.HEALTHY_BUSY while a task is running and PingStatus.HEALTHY otherwise.
# A custom handler must return a PingStatus enum (not a dict), or the SDK's
# _handle_ping crashes on status.value; the default already does the right thing.


if __name__ == "__main__":
    app.run()
