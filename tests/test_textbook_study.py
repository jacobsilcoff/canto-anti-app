"""Study pack uploads, isolation, and review-card reuse."""

import asyncio
import base64
from io import BytesIO
import json
import time

from httpx import ASGITransport, AsyncClient
from pypdf import PdfWriter
import pytest

import auth
import db
import main


@pytest.mark.asyncio
async def test_prepared_pack_from_upload_to_flashcards(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "cards.db"))
    monkeypatch.setattr(main, "MEDIA_DIR", tmp_path)
    monkeypatch.setattr(main.limiter, "enabled", False)
    monkeypatch.setattr(main.extract, "extract_pdf_pages", lambda *_: {
        "pages": ["Unit 1: Lunch vocabulary", "Unit 1: Story and exercises"], "visuals": [],
    })
    await db.init()
    learner = await db.create_user("study-learner", auth.hash_password("password1"))
    other = await db.create_user("other-learner", auth.hash_password("password2"))
    for uid in (learner, other):
        await db.create_session(f"study-session-{uid}", uid, time.time() + 3600)
    course_id = await db.create_course(learner, "yue", "A2")
    existing = await db.create_card(learner, "to eat a meal", "食飯", "sik6 faan6")
    audio_data = b"ID3 prepared audio"
    pack = {
        "version": 1, "title": "My tutor's book", "lang": "yue",
        "units": [{
            "title": "Lunch", "start": 1, "end": 2,
            "vocab": [
                {"target_text": "食飯", "source_text": "have a meal"},
                {"target_text": "早餐", "source_text": "breakfast", "romanization": "zou2 caan1"},
                {"target_text": "食飯", "source_text": "eat rice"},
            ],
            "listening": [
                {"text": "我哋食飯。", "translation": "We're eating.",
                 "audio_mp3": base64.b64encode(audio_data).decode()},
                {"text": "我飽喇。", "translation": "I'm full."},
            ],
        }],
    }
    writer = PdfWriter()
    writer.add_blank_page(300, 300)
    writer.add_blank_page(300, 300)
    pdf = BytesIO()
    writer.write(pdf)

    transport = ASGITransport(app=main.app)
    async with AsyncClient(transport=transport, base_url="https://test") as client:
        client.cookies.set("session", f"study-session-{learner}")
        uploaded = await client.post(f"/api/courses/{course_id}/textbooks", files={
            "file": ("book.pdf", pdf.getvalue(), "application/pdf"),
            "study_pack": ("study.json", json.dumps(pack), "application/json"),
        })
        assert uploaded.status_code == 200, uploaded.text
        book = uploaded.json()
        assert book["title"] == pack["title"]
        assert book["needs_analysis"] is False
        assert book["chapters"][0]["title"] == "Lunch"
        path = f"/api/textbooks/{book['id']}/study"
        study = (await client.get(path)).json()["pack"]["units"][0]
        assert study["title"] == "Lunch"
        assert "audio_mp3" not in study["listening"][0]
        assert (await client.get(f"/api/courses/{course_id}/textbooks")).json()["textbooks"][0]["has_study_pack"]

        bad_pack = {**pack, "lang": "fr"}
        result = await client.put(path, files={"file": ("bad.json", json.dumps(bad_pack))})
        assert result.status_code == 422
        assert (await client.get(path)).json()["pack"]["lang"] == "yue"

        saves = await asyncio.gather(*(client.post(f"{path}/1/cards") for _ in range(2)))
        assert all(res.status_code == 200 for res in saves)
        assert sorted(res.json()["created"] for res in saves) == [0, 1]
        label = saves[0].json()["label_id"]
        faces = await db.get_all_faces(learner, label_ids=[label], target_lang="yue")
        assert {face["target_text"] for face in faces} == {"食飯", "早餐"}
        assert {face["card_id"] for face in faces if face["target_text"] == "食飯"} == {existing}

        async def audio_stub(text, lang):
            assert (text, lang) == ("我哋食飯。\n我飽喇。", "yue")
            return b"test mp3"

        monkeypatch.setattr(main.audio, "generate", audio_stub)
        assert (await client.get(f"{path}/1/audio/1.mp3")).content == audio_data
        clip = f"{path}/1/audio/0.mp3"
        response = await client.get(clip)
        assert response.content == b"test mp3"
        assert response.headers["content-type"] == "audio/mpeg"
        assert (await client.get(clip, headers={"If-None-Match": response.headers["etag"]})).status_code == 304

        client.cookies.set("session", f"study-session-{other}")
        assert (await client.get(path)).status_code == 404
        assert (await client.put(path, files={"file": ("study.json", json.dumps(pack))})).status_code == 404
        assert (await client.post(f"{path}/1/cards")).status_code == 404
        assert (await client.get(clip)).status_code == 404
