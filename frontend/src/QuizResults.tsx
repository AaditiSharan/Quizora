import { Check } from 'lucide-react'
import type { Job } from './types'

export default function QuizResults({ job }: { job: Job }) {
  const result = job.result
  const questions = Array.isArray(result?.questions) ? result.questions : []
  const rejected = Array.isArray(result?.rejected_by_verifier) ? result.rejected_by_verifier : []
  const rejectedCount = rejected.reduce(
    (total, item) => total + (typeof item.count === 'number' ? item.count : 0),
    0,
  )

  if (job.status === 'failed') {
    return <div className="result-error" role="alert">{job.error || 'Quiz generation failed.'}</div>
  }

  return (
    <div className="quiz-results">
      {questions.length > 0 ? questions.map((question, index) => (
        <article className="question-result" key={`${job.id}-${index}`}>
          <div className="question-number">
            <span>Question {index + 1}</span>
            {question.difficulty && <span>{question.difficulty}</span>}
          </div>
          <h2>{question.question}</h2>
          <ol className="option-list">
            {question.options.map((option, optionIndex) => (
              <li className={option === question.answer ? 'correct-option' : ''} key={`${index}-${optionIndex}`}>
                <span className="option-marker">{String.fromCharCode(65 + optionIndex)}</span>
                <span>{option}</span>
                {option === question.answer && <Check size={15} aria-label="Correct answer" />}
              </li>
            ))}
          </ol>
          <p className="answer-line"><strong>Correct answer</strong><span>{question.answer}</span></p>
          {question.explanation && <p className="explanation-line">{question.explanation}</p>}
          {question.evidence && (
            <div className="citation">
              {(typeof question.evidence.page_number === 'number'
                || (typeof question.evidence.start_char === 'number' && typeof question.evidence.end_char === 'number')) && (
                <div>
                  {typeof question.evidence.page_number === 'number'
                    && <strong>Source · Page {question.evidence.page_number}</strong>}
                  {typeof question.evidence.start_char === 'number'
                    && typeof question.evidence.end_char === 'number'
                    && <span>Characters {question.evidence.start_char}–{question.evidence.end_char}</span>}
                </div>
              )}
              {question.evidence.text && <blockquote>{question.evidence.text}</blockquote>}
            </div>
          )}
        </article>
      )) : (
        <div className="empty-state"><p>No questions passed verification for this PDF and prompt.</p></div>
      )}

      {rejected.length > 0 && (
        <section className="rejected-summary" aria-labelledby={`rejected-title-${job.id}`}>
          <h2 id={`rejected-title-${job.id}`}>
            Rejected by Verifier
            {rejected.some(item => typeof item.count === 'number') && <span>{rejectedCount} rejected</span>}
          </h2>
          <p>These candidates were withheld by the rule-based verifier. This is not NLI verification.</p>
          {rejected.map((item, index) => (
            <div className="rejected-item" key={`${job.id}-rejection-${index}`}>
              <div className="rejected-reason">
                <strong>{item.reason}</strong>
                {typeof item.count === 'number' && <span>{item.count} withheld</span>}
              </div>
              {item.examples && item.examples.length > 0 && (
                <ul>
                  {item.examples.map((example, exampleIndex) => (
                    <li key={`${job.id}-rejection-${index}-example-${exampleIndex}`}>{example}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
