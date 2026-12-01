from backend.app.pipeline import (
    add_chat_message,
    chunk_notes,
    extract_notes_upload,
    generate_grounded_mcqs,
    grounding_check,
    summarize_notes,
)


def test_text_and_image_upload_extraction():
    text, kind = extract_notes_upload(b"Photosynthesis makes glucose.", "text/plain", "notes.txt", None)
    assert text == "Photosynthesis makes glucose."
    assert kind == "text"

    class Vision:
        def extract_media_text(self, data, mime_type):
            return "handwritten biology notes"

    text, kind = extract_notes_upload(b"image", "image/png", "notes.png", Vision())
    assert text == "handwritten biology notes"
    assert kind == "image"


def test_scanned_pdf_and_typed_pdf_share_pdf_extraction(monkeypatch):
    monkeypatch.setattr("backend.app.pipeline.extract_pdf_text", lambda data: "")

    class Vision:
        def extract_media_text(self, data, mime_type):
            return "scanned transcription"

    text, kind = extract_notes_upload(b"pdf", "application/pdf", "notes.pdf", Vision())
    assert text == "scanned transcription"
    assert kind == "scanned_pdf"


def test_summary_has_short_summary_and_key_points():
    class Provider:
        def summarize(self, text):
            return {"overview": "A short revision summary.", "key_concepts": ["Mitosis", "DNA"], "takeaways": ["Review phases"]}

    result = summarize_notes(Provider(), "Mitosis and DNA")
    assert result == {"summary": "A short revision summary.", "key_points": ["Mitosis", "DNA", "Review phases"]}


def test_chunking_and_grounding_check():
    text = "A" * 4000
    chunks = chunk_notes(text, max_chars=3500)
    assert len(chunks) == 2
    assert all(chunk for chunk in chunks)
    assert grounding_check("A" * 100, text)[0]
    assert not grounding_check("completely unrelated planets", text)[0]


def test_mcq_grounding_and_second_pass_validation():
    notes = "Ethernet uses CSMA/CD on shared segments. Wi-Fi uses CSMA/CA for radio."

    class Provider:
        def generate_grounded_mcqs(self, chunk, count):
            return {"questions": [{
                "question": "Which method does Ethernet use?",
                "options": ["CSMA/CD", "CSMA/CA", "polling", "token passing"],
                "correct_index": 0,
                "explanation": "Ethernet is stated to use CSMA/CD.",
                "source_quote": "Ethernet uses CSMA/CD on shared segments.",
            }, {
                "question": "Invented question?",
                "options": ["Mars", "Venus", "Earth", "Jupiter"],
                "correct_index": 1,
                "explanation": "Not supported.",
                "source_quote": "This quote is not in the notes.",
            }]}

        def answer_question_from_notes(self, question, text):
            return "0"

    result = generate_grounded_mcqs(Provider(), notes, 2)
    assert len(result["questions"]) == 1
    assert result["questions"][0]["correct_index"] == 0
    assert result["dropped_count"] == 1


def test_chat_history_is_per_question():
    add_chat_message("q1", "user", "Why?")
    add_chat_message("q1", "assistant", "Because the notes say so.")
    add_chat_message("q2", "user", "Different question")

    class Provider:
        def answer_doubt_grounded(self, question, excerpt, history, message):
            return {"answer": "Step 1: read the excerpt. Step 2: answer from it.", "evidence": [excerpt]}

    from backend.app.pipeline import answer_doubt
    result = answer_doubt(Provider(), {"question": "Test"}, "Ethernet uses CSMA/CD.", "q1", "Explain")
    assert len(result["history"]) == 4
    assert result["history"][-1]["role"] == "assistant"
