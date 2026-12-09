"""End-to-end API tests. These hit the real bible-api.com, so they need network."""
import os
import tempfile

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("DB_PATH", os.path.join(tempfile.mkdtemp(), "test.db"))

from app.main import app  # noqa: E402


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as test_client:
        yield test_client


def test_health(client):
    body = client.get("/api/health").json()
    assert body["ok"] is True


def test_detect_endpoint(client):
    body = client.post("/api/detect", json={"text": "Turn with me to John three sixteen"}).json()
    assert [r["reference"] for r in body["references"]] == ["John 3:16"]


def test_session_pipeline_and_recap(client):
    created = client.post("/api/sessions", json={
        "provider": "demo", "title": "Test service", "start": False}).json()
    session_id = created["session"]["id"]

    result = client.post(f"/api/sessions/{session_id}/transcript", json={
        "speaker": "Pastor", "text": "Open to Romans eight twenty eight and John three sixteen"}).json()
    assert [v["reference"] for v in result["verses"]] == ["Romans 8:28", "John 3:16"]
    assert "all things work together" in result["verses"][0]["text"]

    detail = client.get(f"/api/sessions/{session_id}").json()
    assert len(detail["segments"]) == 1
    assert len(detail["verses"]) == 2

    recap = client.get(f"/api/sessions/{session_id}/recap.md").text
    assert "Romans 8:28" in recap and "Test service" in recap
    assert "Pastor:" in recap


def test_cooldown_suppresses_repeat(client):
    created = client.post("/api/sessions", json={
        "provider": "demo", "title": "Repeat", "start": False}).json()
    session_id = created["session"]["id"]
    first = client.post(f"/api/sessions/{session_id}/transcript",
                        json={"text": "John 3:16"}).json()
    second = client.post(f"/api/sessions/{session_id}/transcript",
                         json={"text": "John 3:16 again"}).json()
    assert len(first["verses"]) == 1
    assert second["verses"] == []


def test_reference_split_across_segments(client):
    created = client.post("/api/sessions", json={
        "provider": "demo", "title": "Split", "start": False}).json()
    session_id = created["session"]["id"]
    first = client.post(f"/api/sessions/{session_id}/transcript",
                        json={"speaker": "Pastor", "text": "Turn with me to John three"}).json()
    assert first["verses"] == []
    second = client.post(f"/api/sessions/{session_id}/transcript",
                         json={"speaker": "Pastor", "text": "sixteen, for God so loved the world"}).json()
    assert [v["reference"] for v in second["verses"]] == ["John 3:16"]


def test_recall_requires_key(client):
    response = client.post("/api/sessions", json={
        "provider": "recall", "meeting_url": "https://zoom.us/j/123", "start": True})
    assert response.status_code == 400
    assert "RECALL_API_KEY" in response.text


def test_recall_webhook_transcript(client):
    created = client.post("/api/sessions", json={
        "provider": "demo", "title": "Webhook", "start": False}).json()
    session_id = created["session"]["id"]
    client.app.state.db.update_session(session_id, bot_id="bot_test_1")

    payload = {
        "event": "transcript.data",
        "data": {
            "bot": {"id": "bot_test_1"},
            "data": {
                "words": [{"text": "Let"}, {"text": " us"}, {"text": " read"},
                          {"text": " Romans"}, {"text": " eight"}, {"text": " twenty"},
                          {"text": " eight"}],
                "participant": {"name": "Elder Mark"},
            },
        },
    }
    assert client.post("/webhooks/recall", json=payload).json() == {"ok": True}

    verses = client.get(f"/api/sessions/{session_id}").json()["verses"]
    assert [v["reference"] for v in verses] == ["Romans 8:28"]
    assert verses[0]["speaker"] == "Elder Mark"


def test_verse_lookup_and_missing(client):
    assert "shepherd" in client.get("/api/verse", params={"ref": "Psalm 23"}).json()["text"]
    assert client.get("/api/verse", params={"ref": "Genesis 51:1"}).status_code == 404
