import json
import sqlite3
from pathlib import Path

import pytest
from pydantic import ValidationError

from backend.app.contracts import (
    GenerationInput,
    MultipleChoiceQuestion,
    SourcePassage,
    VerificationInput,
    VerificationOutput,
)
from backend.app.inference import LocalProvider, clean_pdf_pages, source_passages
from backend.app.services import _generate_verified


DATA_COMMUNICATIONS_PASSAGE = (
    "Ethernet uses CSMA/CD to detect collisions on shared Ethernet segments. "
    "Wi-Fi uses CSMA/CA to reduce simultaneous transmissions over radio. "
    "Token Ring uses token passing to decide which station transmits next. "
    "A network controller uses polling to decide which station may transmit next. "
    "ALOHA uses random access to send frames over a shared channel."
)
NETWORK_ELEMENTS_ANSWER = (
    "Transmit time, Response Time, Number of users, type of transmission medium, hardware, software"
)


def test_pdf_cleaning_removes_headers_footers_and_fragments_and_keeps_pages():
    cleaned = clean_pdf_pages([
        "Data Communications\n1\nEthernet uses CSMA/CD to detect collisions on shared Ethernet segments.\nA network controller uses polling to decide which station transmits next.\nA repeated principle remains useful.\nA protocol sets agreed rules for communication between network devices.\nThis closing sentence explains the section.\nThe End",
        "Data Communications\n2\nWi-Fi uses CSMA/CA to reduce simultaneous transmissions over radio.\nA network controller uses polling to decide which station transmits next.\nA repeated principle remains useful.\nA protocol sets agreed rules for communication between network devices.\nThis closing sentence explains the section.\nPage 2 of 12",
    ])
    assert "Data Communications" not in cleaned
    assert "The End" not in cleaned
    assert cleaned.count("A repeated principle remains useful.") == 2
    assert "\f" in cleaned
    passages = source_passages(cleaned)
    assert passages[0].page_number == 1
    assert passages[0].text == "Ethernet uses CSMA/CD to detect collisions on shared Ethernet segments."
    wifi = next(passage for passage in passages if passage.text.startswith("Wi-Fi"))
    assert wifi.page_number == 2
    pages = cleaned.split("\f")
    for passage in passages:
        page = pages[passage.page_number - 1]
        assert page[passage.start_char:passage.end_char] == passage.text


def test_incomplete_sentences_headings_and_previous_template_output_are_not_passages():
    text = (
        "Chapter 4: Data Communications\n"
        "What is the key idea in: raw copied paragraph\n"
        "The End\n"
        "A sentence that stops without finishing"
    )
    assert source_passages(text) == []


def test_saved_data_communications_pdf_and_legacy_bad_questions():
    database = Path(__file__).resolve().parents[1] / "quizora.db"
    if not database.exists():
        pytest.skip("local regression PDF is stored in the developer database, not the repository")
    connection = sqlite3.connect(database)
    try:
        document = connection.execute(
            "select text from documents where lower(name) like '%lecture1cn%' limit 1"
        ).fetchone()
        if not document:
            pytest.skip("saved Data Communications PDF is unavailable")
        legacy_results = connection.execute(
            "select result from jobs where kind='generation' and result is not null"
        ).fetchall()
    finally:
        connection.close()

    text = clean_pdf_pages(document[0].split("\f"))
    passages = source_passages(text)
    assert passages
    assert all("the end" not in passage.text.casefold() for passage in passages)
    provider = LocalProvider()
    generated = [
        item
        for passage in passages
        for item in provider.generate(GenerationInput(
            prompt="Create data communications questions",
            context=[passage],
            distractor_context=passages,
            item_count=10,
        ))["questions"]
    ]
    legacy_questions = {
        question.get("question", "")
        for (result,) in legacy_results
        for question in json.loads(result).get("questions", [])
        if isinstance(question, dict)
    }
    assert any(question.startswith("What is the key idea in:") for question in legacy_questions)
    assert len(generated) >= 5
    legacy_bad_questions = {
        question for question in legacy_questions
        if question.startswith("What is the key idea in:")
    }
    assert not any(question["question"] in legacy_bad_questions for question in generated)
    assert not any(question["question"].startswith("What is the key idea in:") for question in generated)
    provider = LocalProvider()
    pages = text.split("\f")
    for item in generated:
        question = MultipleChoiceQuestion.model_validate(item)
        assert question.evidence.text in text
        assert "what is the key idea in:" not in question.question.casefold()
        page = pages[question.evidence.page_number - 1]
        assert page[question.evidence.start_char:question.evidence.end_char] == question.evidence.text
        assert provider.verify(VerificationInput(
            question=question.question,
            answer=question.answer,
            options=question.options,
            evidence=[question.evidence.text],
            source=question.evidence,
        )).verified


def test_network_elements_depends_on_generates_three_distinct_grounded_distractors():
    source_texts = [
        "Depends on Network Elements- " + NETWORK_ELEMENTS_ANSWER + ".",
        "The term telecommunication means communication at a distance.",
        "The word data refers to information presented in whatever form is agreed upon by the parties creating and using the data.",
        "A protocol is synonymous with rule. It consists of a set of rules that govern data communications.",
    ]
    passages = []
    start_char = 0
    for text in source_texts:
        passages.append(SourcePassage(
            document_id="doc-1",
            page_number=1,
            start_char=start_char,
            end_char=start_char + len(text),
            text=text,
        ))
        start_char += len(text) + 1

    provider = LocalProvider()
    result = provider.generate(GenerationInput(
        prompt="Create a question about Network Elements",
        context=[passages[0]],
        distractor_context=passages,
        item_count=1,
    ))

    assert len(result["questions"]) == 1
    question = MultipleChoiceQuestion.model_validate(result["questions"][0])
    assert "Network Elements" in question.question
    assert "complete set" in question.question
    assert question.answer == NETWORK_ELEMENTS_ANSWER
    assert len(question.options) == 4
    assert len({option.casefold() for option in question.options}) == 4
    assert question.options.count(question.answer) == 1

    distractors = [option for option in question.options if option != question.answer]
    assert len(distractors) == 3
    assert all(option.strip() for option in distractors)
    assert all(option != question.answer for option in distractors)
    assert all(len(option.split(", ")) == len(NETWORK_ELEMENTS_ANSWER.split(", ")) for option in distractors)
    correct_items = set(NETWORK_ELEMENTS_ANSWER.split(", "))
    source_alternatives = {
        "communication at a distance",
        "information presented in an agreed form",
        "rule",
        "a set of rules",
    }
    for distractor in distractors:
        distractor_items = set(distractor.split(", "))
        assert len(correct_items - distractor_items) == 1
        assert len(distractor_items - correct_items) == 1
        assert distractor_items - correct_items <= source_alternatives

    verification_results = [
        provider.verify(VerificationInput(
            question=question.question,
            answer=option,
            options=question.options,
            evidence=[passage.text for passage in passages],
            source=question.evidence,
        ))
        for option in question.options
    ]
    assert sum(result.verified for result in verification_results) == 1
    assert verification_results[question.options.index(question.answer)].verified


def test_local_generation_produces_four_option_source_verified_mcqs():
    passage = SourcePassage(
        document_id="doc-1",
        page_number=3,
        start_char=20,
        end_char=20 + len(DATA_COMMUNICATIONS_PASSAGE),
        text=DATA_COMMUNICATIONS_PASSAGE,
    )
    provider = LocalProvider()
    result = provider.generate(GenerationInput(
        prompt="Generate data communications MCQs",
        context=[passage],
        item_count=5,
    ))
    questions = result["questions"]
    assert len(questions) == 5
    for item in questions:
        question = MultipleChoiceQuestion.model_validate(item)
        assert len(question.options) == 4
        assert sum(option == question.answer for option in question.options) == 1
        assert question.evidence.page_number == 3
        assert question.evidence.start_char == 20
        verified = provider.verify(VerificationInput(
            question=question.question,
            answer=question.answer,
            options=question.options,
            evidence=[passage.text],
            source=question.evidence,
        ))
        assert verified.verified, verified.explanation


def test_local_provider_repairs_by_replacing_a_rejected_candidate():
    passage = SourcePassage(
        document_id="doc-1",
        page_number=1,
        start_char=0,
        end_char=len(DATA_COMMUNICATIONS_PASSAGE),
        text=DATA_COMMUNICATIONS_PASSAGE,
    )
    provider = LocalProvider()
    initial = provider.generate(GenerationInput(
        prompt="Create data communications questions",
        context=[passage],
        item_count=5,
    ))["questions"]
    rejected_question = initial[0]["question"]
    repaired = provider.generate(GenerationInput(
        prompt="Create data communications questions",
        context=[passage],
        item_count=1,
        repair_feedback=f"Rejected question: {rejected_question}",
    ))["questions"]
    assert repaired
    assert repaired[0]["question"] != rejected_question


def test_mcq_contract_rejects_bad_option_count_and_source_span():
    passage = SourcePassage(
        document_id="doc-1",
        page_number=1,
        start_char=0,
        end_char=len(DATA_COMMUNICATIONS_PASSAGE),
        text=DATA_COMMUNICATIONS_PASSAGE,
    )
    item = LocalProvider().generate(GenerationInput(
        prompt="Create data communications questions",
        context=[passage],
        item_count=1,
    ))["questions"][0]
    invalid_options = {**item, "options": item["options"][:3]}
    with pytest.raises(ValidationError):
        MultipleChoiceQuestion.model_validate(invalid_options)
    invalid_evidence = {**item, "evidence": {**item["evidence"], "end_char": item["evidence"]["end_char"] + 1}}
    with pytest.raises(ValidationError):
        MultipleChoiceQuestion.model_validate(invalid_evidence)


def test_local_verifier_rejects_multiple_source_supported_answers():
    text = "Ethernet uses CSMA/CD for shared Ethernet links. Ethernet uses CSMA/CA for wireless operation."
    evidence = SourcePassage(
        document_id="doc-1", page_number=1, start_char=0,
        end_char=len(text), text=text,
    )
    result = LocalProvider().verify(VerificationInput(
        question="Which access or operating method does Ethernet use?",
        answer="CSMA/CD",
        options=["CSMA/CD", "CSMA/CA", "token passing", "polling"],
        evidence=[text],
        source=evidence,
    ))
    assert not result.verified
    assert "multiple options" in result.explanation


def test_legacy_verification_without_mcq_options_still_checks_retrieved_evidence():
    result = LocalProvider().verify(VerificationInput(
        question="Which access method does Ethernet use?",
        answer="CSMA/CD",
        evidence=["Ethernet uses CSMA/CD for shared Ethernet links."],
    ))
    assert result.verified
    assert "not NLI" in result.explanation


def test_multiple_source_supported_answers_are_rejected_after_two_repairs(monkeypatch):
    class AmbiguousProvider:
        calls = 0

        def generate(self, request):
            self.calls += 1
            return {"questions": [{
                "question": "Which access or operating method does Ethernet use?",
                "options": ["CSMA/CD", "CSMA/CA", "token passing", "polling"],
                "answer": "CSMA/CD",
                "explanation": "The passage states that Ethernet uses CSMA/CD.",
                "difficulty": "medium",
                "evidence": {
                    "document_id": "doc-1",
                    "page_number": 1,
                    "start_char": 0,
                    "end_char": len(text),
                    "text": text,
                },
            }]}

        def verify(self, request):
            return VerificationOutput(verified=False, confidence=0, explanation="Multiple options are supported.")

    text = "Ethernet uses CSMA/CD for shared links. Ethernet uses CSMA/CA in another mode."
    provider = AmbiguousProvider()
    monkeypatch.setattr("backend.app.services.PROVIDER", provider)
    source = SourcePassage(
        document_id="doc-1", page_number=1, start_char=0,
        end_char=len(text), text=text,
    )
    result = _generate_verified("Ethernet", [source], 1)
    assert result["questions"] == []
    assert result["rejected_by_verifier"][0]["count"] == 1
    assert result["rejected_by_verifier"][0]["reason"] == "Multiple options are supported."
    assert provider.calls <= 3
