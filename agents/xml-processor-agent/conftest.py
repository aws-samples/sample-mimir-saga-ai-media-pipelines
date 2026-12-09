"""Stub the external SDKs so the agent module imports offline.

``strands.tool`` and ``BedrockAgentCoreApp.entrypoint`` become passthrough
decorators, so the tool and ``invoke()`` stay plain callables in tests.
"""
import os
import sys
from unittest.mock import MagicMock

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")


def _passthrough(fn):
    return fn


_strands = MagicMock()
_strands.tool = _passthrough
sys.modules["strands"] = _strands
sys.modules["strands.models"] = MagicMock()


class _FakeAgentCoreApp:
    def entrypoint(self, fn):
        return fn

    def run(self, *args, **kwargs):
        pass


_runtime = MagicMock()
_runtime.BedrockAgentCoreApp = lambda *a, **k: _FakeAgentCoreApp()
sys.modules["bedrock_agentcore"] = MagicMock()
sys.modules["bedrock_agentcore.runtime"] = _runtime
