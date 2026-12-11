"""Log lines never carry a pre-signed URL's query (X-Amz-*).

Mimir's timedTranscriptUrl and the VO upload URL are pre-signed: the query
grants read or write access, so the agent logs host and path only. What is
fetched or uploaded stays the full URL.

No AWS or Mimir calls: requests and the Polly/S3/Mimir helpers are stubbed.
"""
import logging
import os
import sys
from unittest.mock import MagicMock

import pytest
import requests

os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")
sys.modules.setdefault("prompts", MagicMock())

import rough_cut_agent as rca  # noqa: E402
import tools  # noqa: E402

QUERY = "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc"
TRANSCRIPT_URL = f"https://mimir-transcripts.s3.us-east-1.amazonaws.com/item-1/timed.json?{QUERY}"
UPLOAD_URL = f"https://example-upload.s3.amazonaws.com/item-2/vo_0.mp3?{QUERY}"


class _Resp:
    def __init__(self, body, error=None):
        self._body = body
        self._error = error

    def raise_for_status(self):
        if self._error:
            raise self._error

    def json(self):
        return self._body


def test_strip_url_queries():
    line = tools.strip_url_queries(f"from: {TRANSCRIPT_URL} and http://h/p?a=1#f, s3://b/k")
    assert line == ("from: https://mimir-transcripts.s3.us-east-1.amazonaws.com/item-1/timed.json?<query omitted>"
                    " and http://h/p?<query omitted>#f, s3://b/k")
    assert tools.strip_url_queries(ValueError(f"for url: {UPLOAD_URL}")) == (
        "for url: https://example-upload.s3.amazonaws.com/item-2/vo_0.mp3?<query omitted>")


def test_get_transcript_logs_no_signed_query(monkeypatch, caplog):
    fetched = []

    def fake_get(url, **kwargs):
        fetched.append(url)
        if url == TRANSCRIPT_URL:
            return _Resp({"0": {"content": "hello"}})
        return _Resp({"id": "item-1", "timedTranscriptUrl": TRANSCRIPT_URL})

    monkeypatch.setattr(tools, "_mimir_auth_headers", lambda: {})
    monkeypatch.setattr(tools.requests, "get", fake_get)
    caplog.set_level(logging.DEBUG)

    out = tools.get_transcript("item-1")

    assert '"hello"' in out
    assert fetched[-1] == TRANSCRIPT_URL  # the full URL is still fetched
    assert "timed.json?<query omitted>" in caplog.text
    assert "X-Amz-" not in caplog.text


def test_vo_upload_failure_logs_no_signed_query(monkeypatch, caplog):
    put_urls = []

    def fake_put(url, **kwargs):
        put_urls.append(url)
        if url == UPLOAD_URL:
            return _Resp({}, requests.HTTPError(f"403 Client Error: Forbidden for url: {UPLOAD_URL}"))
        return _Resp({"uploadSignedUrl": UPLOAD_URL})

    monkeypatch.setenv("TRANSCRIPT_STAGING_BUCKET", "staging-bucket")
    monkeypatch.setattr(rca, "synthesize_speech_mp3", lambda text: b"\0" * 6000)
    monkeypatch.setattr(rca, "boto3", MagicMock())
    monkeypatch.setattr(tools, "_get_mimir_api_key", lambda: "FAKE-KEY")
    monkeypatch.setattr(requests, "post", lambda url, **kw: _Resp({"id": "item-2"}))
    monkeypatch.setattr(requests, "put", fake_put)
    monkeypatch.setattr(requests, "delete", lambda url, **kw: _Resp({}))
    caplog.set_level(logging.DEBUG)

    clips = rca._synthesize_voiceovers(
        {"parsedSections": [{"sectionType": "pkg_vo", "orderIndex": 0, "content": "Reporter track."}]},
        {}, "STR-1", "Story", ["item-1"],
    )

    assert clips["0"]["mimirItemId"] == "item-2"  # failure stays non-fatal, as before
    assert put_urls[-1] == UPLOAD_URL
    assert "Failed to upload VO media to Mimir item item-2" in caplog.text
    assert "vo_0.mp3?<query omitted>" in caplog.text
    assert "X-Amz-" not in caplog.text


def test_get_transcript_http_error_has_no_signed_query(monkeypatch):
    error_resp = requests.Response()
    error_resp.status_code = 403
    error_resp.reason = "Forbidden"
    error_resp.url = TRANSCRIPT_URL
    signed_error = requests.HTTPError(f"403 Client Error: Forbidden for url: {TRANSCRIPT_URL}", response=error_resp)

    def fake_get(url, **kwargs):
        if url == TRANSCRIPT_URL:
            return _Resp(None, error=signed_error)
        return _Resp({"id": "item-1", "timedTranscriptUrl": TRANSCRIPT_URL})

    monkeypatch.setattr(tools, "_mimir_auth_headers", lambda: {})
    monkeypatch.setattr(tools.requests, "get", fake_get)

    with pytest.raises(requests.HTTPError) as caught:
        tools.get_transcript("item-1")

    assert "X-Amz-" not in str(caught.value)
    assert "timed.json?<query omitted>" in str(caught.value)
    assert caught.value.response is error_resp  # status stays available to callers
    assert caught.value.__cause__ is None and caught.value.__suppress_context__
