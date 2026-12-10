"""Cost allocation helper: route a Bedrock call through its workflow's tagged
application inference profile.

The same file is in every agent directory that needs it (each is its own
container image); test/cost-allocation.test.js checks that the copies match.

BEDROCK_INFERENCE_PROFILES (set by lib/cost-allocation.ts and
terraform/modules/pipeline) is {"<workflow>": {"<model id>": "<profile ARN>"}};
COST_WORKFLOW is this agent's workflow. Both are absent when profiles are
turned off, and the model id is then used as before.
"""
import json
import logging
import os

logger = logging.getLogger(__name__)


def _profiles() -> dict:
    raw = os.environ.get("BEDROCK_INFERENCE_PROFILES", "")
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except ValueError:
        logger.warning("BEDROCK_INFERENCE_PROFILES is not valid JSON; calling model ids directly")
        return {}
    return value if isinstance(value, dict) else {}


def bedrock_model_id(model_id: str, workflow: str = "") -> str:
    """The modelId to send to Bedrock for ``model_id``: the workflow's
    application inference profile ARN when one is configured, else ``model_id``."""
    by_model = _profiles().get(workflow or os.environ.get("COST_WORKFLOW", ""))
    arn = by_model.get(model_id) if isinstance(by_model, dict) else None
    return arn if isinstance(arn, str) and arn.startswith("arn:") else model_id
