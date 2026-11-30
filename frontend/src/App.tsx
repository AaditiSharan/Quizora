import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  ArrowLeft, ArrowUpRight, Check, Clock3, FileText, History, LoaderCircle, Moon, Plus,
  Settings2, Sparkles, Sun, X,
} from 'lucide-react'
import StaggeredMenu, { type MenuItem } from './StaggeredMenu'
import AnimatedContent from './components/AnimatedContent'
import GradientText from './components/GradientText'
import SplitText from './components/SplitText'
import StarBorder from './components/StarBorder'
import QuizResults from './QuizResults'
import type { Difficulty, DocumentPage, DocumentSummary, Job, JobPage } from './types'
import './results.css'

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'
const OWNER_HEADERS = { 'X-User-ID': 'local-user' }
const DIFFICULTIES = ['mixed', 'easy', 'medium', 'hard'] as const
const QUESTION_COUNTS = [5, 10, 15, 20]
type View = 'home' | 'documents' | 'recent' | 'history' | 'settings' | 'results'
type Theme = 'light' | 'dark'

const HERO_GRADIENT_COLORS = {
  light: ['#FF5722', '#131B2B', '#DFF1F1', '#FF5722'],
  dark: ['#FF5722', '#FFFFFF', '#DFF1F1', '#FF5722'],
} satisfies Record<Theme, string[]>

const navigation: MenuItem[] = [
  { label: 'Home', value: 'home', icon: Sparkles },
  { label: 'My PDFs', value: 'documents', icon: FileText },
  { label: 'Recent Quizzes', value: 'recent', icon: Clock3 },
  { label: 'Quiz History', value: 'history', icon: History },
  { label: 'Settings', value: 'settings', icon: Settings2 },
]

class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'ApiError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function detailMessage(body: unknown, fallback: string): string {
  if (!isRecord(body)) return fallback
  const detail = body.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const messages = detail.flatMap(item =>
      isRecord(item) && typeof item.msg === 'string' ? [item.msg] : [],
    )
    if (messages.length) return messages.join('; ')
  }
  return fallback
}

async function responseJson<T>(response: Response): Promise<T> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    const message = response.ok
      ? 'The API returned an invalid response.'
      : response.statusText || 'The API request failed.'
    throw new ApiError(response.status, message)
  }
  if (!response.ok) {
    throw new ApiError(response.status, detailMessage(body, response.statusText || 'The API request failed.'))
  }
  return body as T
}

function parseDifficulty(prompt: string): Difficulty | undefined {
  const match = prompt.match(/\b(mixed|easy|medium|hard|difficult|challenging)\b/i)
  if (!match) return undefined
  const value = match[1].toLowerCase()
  if (value === 'difficult' || value === 'challenging') return 'hard'
  return value as Difficulty
}

function parseQuestionCount(prompt: string): number | undefined {
  const match = prompt.match(/\b(\d{1,3})\s*(?:mcqs?|multiple.choice.questions?|questions?|items)\b/i)
  return match ? Number(match[1]) : undefined
}

function isNonQuizRequest(prompt: string): boolean {
  if (/\b(quizzes?|mcqs?|multiple.choice|questions?|practice|tests?)\b/i.test(prompt)) return false
  return /\b(summar(?:y|ize|ise)|explain|translate|outline|flashcards?|rewrite|proofread)\b/i.test(prompt)
}

function isView(value: string): value is View {
  return value === 'home'
    || value === 'documents'
    || value === 'recent'
    || value === 'history'
    || value === 'settings'
    || value === 'results'
}

async function getJob(jobId: string, signal: AbortSignal): Promise<Job> {
  const response = await fetch(`${API}/jobs/${encodeURIComponent(jobId)}`, {
    headers: OWNER_HEADERS,
    signal,
  })
  const job = await responseJson<Job>(response)
  if (
    !job
    || typeof job.id !== 'string'
    || !['queued', 'running', 'succeeded', 'failed'].includes(job.status)
  ) {
    throw new Error('The API returned an invalid job status.')
  }
  return job
}

function isTerminalClientError(reason: unknown): reason is ApiError {
  return reason instanceof ApiError
    && reason.status >= 400
    && reason.status < 500
    && reason.status !== 429
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  )
  const [view, setView] = useState<View>('home')
  const [prompt, setPrompt] = useState('')
  const [itemCount, setItemCount] = useState(10)
  const [difficulty, setDifficulty] = useState<Difficulty>('mixed')

  const [jobs, setJobs] = useState<Job[]>([])
  const [documents, setDocuments] = useState<DocumentSummary[]>([])
  const [documentsLoading, setDocumentsLoading] = useState(true)
  const [selectedDocumentId, setSelectedDocumentId] = useState('')
  const [refreshError, setRefreshError] = useState('')

  const [uploading, setUploading] = useState(false)
  const [uploadJobId, setUploadJobId] = useState('')
  const [uploadJob, setUploadJob] = useState<Job | null>(null)
  const [uploadError, setUploadError] = useState('')
  const [notice, setNotice] = useState('')
  const uploadInProgress = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const [generationSubmitting, setGenerationSubmitting] = useState(false)
  const [activeJobId, setActiveJobId] = useState('')
  const [activeJob, setActiveJob] = useState<Job | null>(null)
  const [activeDocumentName, setActiveDocumentName] = useState('')
  const [generationError, setGenerationError] = useState('')
  const workspaceRequestId = useRef(0)

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme
    root.style.colorScheme = theme
    try {
      window.localStorage.setItem('quizora-theme', theme)
    } catch (reason) {
      console.error('Quizora theme preference could not be saved.', reason)
    }
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#131B2B' : '#f7f9fa')
  }, [theme])

  const loadWorkspace = useCallback(async (preferredDocumentId?: string) => {
    const requestId = ++workspaceRequestId.current
    try {
      const [jobResponse, documentResponse] = await Promise.all([
        fetch(`${API}/jobs?limit=100`, { headers: OWNER_HEADERS }),
        fetch(`${API}/documents`, { headers: OWNER_HEADERS }),
      ])
      const [jobPage, documentPage] = await Promise.all([
        responseJson<JobPage>(jobResponse),
        responseJson<DocumentPage>(documentResponse),
      ])
      if (!Array.isArray(jobPage.items) || !Array.isArray(documentPage.items)) {
        throw new Error('Quizora received an invalid workspace response.')
      }
      if (requestId !== workspaceRequestId.current) return
      setJobs(jobPage.items)
      setDocuments(documentPage.items)
      setSelectedDocumentId(current => {
        if (preferredDocumentId && documentPage.items.some(item => item.id === preferredDocumentId)) {
          return preferredDocumentId
        }
        return documentPage.items.some(item => item.id === current)
          ? current
          : documentPage.items[0]?.id ?? ''
      })
      setRefreshError('')
    } catch (reason) {
      if (requestId !== workspaceRequestId.current) return
      setRefreshError(reason instanceof Error ? reason.message : 'Quizora could not refresh your workspace.')
    } finally {
      if (requestId === workspaceRequestId.current) setDocumentsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadWorkspace()
    const timer = window.setInterval(() => void loadWorkspace(), 3000)
    return () => {
      window.clearInterval(timer)
      workspaceRequestId.current += 1
    }
  }, [loadWorkspace])

  useEffect(() => {
    if (!uploadJobId) return
    let active = true
    let timer: number | undefined
    const controller = new AbortController()

    function finishUploadError(message: string) {
      setUploadError(message)
      setUploadJob(null)
      setUploadJobId('')
      uploadInProgress.current = false
    }

    function schedulePoll(delay = 900) {
      timer = window.setTimeout(() => void poll(), delay)
    }

    async function poll() {
      try {
        const job = await getJob(uploadJobId, controller.signal)
        if (!active) return
        setUploadJob(job)
        if (job.status === 'succeeded') {
          const documentId = job.result?.document_id
          if (typeof documentId !== 'string' || !documentId) {
            finishUploadError('PDF processing finished without returning a document ID.')
            return
          }
          setUploadJobId('')
          setUploadJob(null)
          uploadInProgress.current = false
          setUploadError('')
          setNotice('PDF processed and selected.')
          await loadWorkspace(documentId)
          return
        }
        if (job.status === 'failed') {
          finishUploadError(job.error || 'PDF processing failed.')
          return
        }
        schedulePoll()
      } catch (reason) {
        if (!active || controller.signal.aborted) return
        if (isTerminalClientError(reason)) {
          finishUploadError(reason.message)
          return
        }
        setUploadError('Connection interrupted while checking PDF processing. Retrying…')
        schedulePoll(1500)
      }
    }

    void poll()
    return () => {
      active = false
      if (timer !== undefined) window.clearTimeout(timer)
      controller.abort()
    }
  }, [uploadJobId, loadWorkspace])

  useEffect(() => {
    if (!activeJobId) return
    let active = true
    let timer: number | undefined
    const controller = new AbortController()

    function schedulePoll(delay = 900) {
      timer = window.setTimeout(() => void poll(), delay)
    }

    async function poll() {
      try {
        const job = await getJob(activeJobId, controller.signal)
        if (!active) return
        setActiveJob(job)
        setGenerationError('')
        if (job.status === 'succeeded' || job.status === 'failed') {
          setJobs(current => [job, ...current.filter(existing => existing.id !== job.id)])
          setActiveJobId('')
          setView('results')
          void loadWorkspace()
          return
        }
        schedulePoll()
      } catch (reason) {
        if (!active || controller.signal.aborted) return
        if (isTerminalClientError(reason)) {
          setActiveJob(null)
          setGenerationError(reason.message)
          setActiveJobId('')
          setView('results')
          return
        }
        setGenerationError('Connection interrupted while checking quiz progress. Retrying…')
        schedulePoll(1500)
      }
    }

    void poll()
    return () => {
      active = false
      if (timer !== undefined) window.clearTimeout(timer)
      controller.abort()
    }
  }, [activeJobId, loadWorkspace])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const selectedDocument = documents.find(document => document.id === selectedDocumentId)
  const menuDocuments = documents.map(document => ({
    ...document,
    name: document.name || 'Untitled PDF',
  }))
  const uploadStatus = uploading
    ? 'Uploading PDF…'
    : uploadJobId
      ? `${uploadJob?.status === 'queued' ? 'Queued' : 'Processing'} PDF${typeof uploadJob?.progress === 'number' ? ` · ${uploadJob.progress}%` : '…'}`
      : ''

  function navigate(value: string) {
    const nextView = navigation.find(item => item.value === value)?.value
    if (nextView && isView(nextView)) {
      setView(nextView)
      setGenerationError('')
    }
  }

  function selectDocument(documentId: string) {
    if (documentId && !documents.some(document => document.id === documentId)) return
    setSelectedDocumentId(documentId)
    setView('home')
    setNotice(documentId ? 'PDF selected. Your next quiz will use this document only.' : '')
  }

  async function uploadPdf(file?: File) {
    if (!file || uploadInProgress.current) return
    uploadInProgress.current = true
    setUploadError('')
    setGenerationError('')
    setNotice('')

    const hasPdfExtension = file.name.toLowerCase().endsWith('.pdf')
    if (!hasPdfExtension || (file.type && file.type !== 'application/pdf')) {
      setUploadError('Choose a valid PDF file.')
      uploadInProgress.current = false
      return
    }
    if (file.size === 0) {
      setUploadError('The selected PDF is empty.')
      uploadInProgress.current = false
      return
    }
    if (file.size > 25 * 1024 * 1024) {
      setUploadError('PDF files must be 25 MB or smaller.')
      uploadInProgress.current = false
      return
    }

    setUploading(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const response = await fetch(`${API}/jobs/ingestion/upload`, {
        method: 'POST',
        headers: OWNER_HEADERS,
        body: form,
      })
      const job = await responseJson<Job>(response)
      if (typeof job.id !== 'string' || !job.id) {
        throw new Error('The upload service did not return a job ID.')
      }
      setUploadJob(job)
      setUploadJobId(job.id)
      setView('home')
      setNotice('PDF received. Preparing it for quizzes…')
    } catch (reason) {
      setUploadError(reason instanceof Error ? reason.message : 'Could not upload this PDF.')
      uploadInProgress.current = false
    } finally {
      setUploading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  async function submitPrompt(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (generationSubmitting || activeJobId) return
    setGenerationError('')
    setNotice('')

    const trimmedPrompt = prompt.trim()
    if (isNonQuizRequest(trimmedPrompt)) {
      setGenerationError('Quizora currently creates quizzes. Try asking for MCQs, questions, or a revision quiz.')
      return
    }
    if (!selectedDocument) {
      setGenerationError('Upload a PDF or select one from your library before generating a quiz.')
      return
    }
    if (trimmedPrompt.length > 4000) {
      setGenerationError('Keep your prompt to 4,000 characters or fewer.')
      return
    }

    const promptDifficulty = parseDifficulty(trimmedPrompt)
    const promptCount = parseQuestionCount(trimmedPrompt)
    const requestedCount = promptCount ?? itemCount
    if (!Number.isInteger(requestedCount) || requestedCount < 1 || requestedCount > 100) {
      setGenerationError('Choose a question count from 1 to 100.')
      return
    }
    const requestedDifficulty = promptDifficulty ?? difficulty
    const requestPrompt = trimmedPrompt
      || `Generate ${requestedCount} ${requestedDifficulty} MCQs from the selected PDF.`
    setGenerationSubmitting(true)
    try {
      const response = await fetch(`${API}/jobs/generation`, {
        method: 'POST',
        headers: { ...OWNER_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          document_id: selectedDocument.id,
          prompt: requestPrompt,
          item_count: requestedCount,
          difficulty: requestedDifficulty,
        }),
      })
      const job = await responseJson<Job>(response)
      if (typeof job.id !== 'string' || !job.id) {
        throw new Error('The generation service did not return a job ID.')
      }
      setItemCount(requestedCount)
      setDifficulty(requestedDifficulty)
      setActiveJob(null)
      setActiveDocumentName(selectedDocument.name || 'Selected PDF')
      setActiveJobId(job.id)
      setView('results')
    } catch (reason) {
      setGenerationError(reason instanceof Error ? reason.message : 'Could not start quiz generation.')
    } finally {
      setGenerationSubmitting(false)
    }
  }

  function handlePromptKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submitPrompt()
    }
  }

  function openQuiz(job: Job) {
    setActiveJob(job)
    setActiveJobId(job.status === 'queued' || job.status === 'running' ? job.id : '')
    setActiveDocumentName(job.result?.document_name || 'Selected PDF')
    setGenerationError('')
    setView('results')
  }

  return (
    <div className="app-shell">
      <StaggeredMenu
        position="left"
        items={navigation}
        activeValue={view}
        onNavigate={navigate}
        documents={menuDocuments}
        documentsLoading={documentsLoading}
        documentsError={refreshError}
        selectedDocumentId={selectedDocumentId}
        uploadStatus={uploadStatus}
        uploadError={uploadError}
        onSelectDocument={selectDocument}
        onUploadPdf={() => {
          setView('home')
          fileInput.current?.click()
        }}
      />
      <main className="main">
        <header className="topbar">
          <a
            className="brand"
            href="#"
            onClick={event => {
              event.preventDefault()
              setView('home')
            }}
            aria-label="Quizora home"
          >
            <span className="brand-mark"><Sparkles size={16} aria-hidden="true" /></span>
            <span>Quizora</span>
          </a>
          <div className="topbar-actions">
            <span className="topbar-caption">Your AI study workspace</span>
            <button
              className="theme-toggle"
              type="button"
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-pressed={theme === 'dark'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={() => setTheme(current => current === 'dark' ? 'light' : 'dark')}
            >
              {theme === 'dark'
                ? <Sun size={17} aria-hidden="true" />
                : <Moon size={17} aria-hidden="true" />}
            </button>
          </div>
        </header>

        {view === 'home' && (
          <section className="home-workspace" aria-labelledby="home-title">
            <AnimatedContent className="home-intro">
              <span className="eyebrow">YOUR STUDY WORKSPACE</span>
              <h1 className="hero-title" id="home-title">
                <GradientText
                  className="hero-gradient"
                  colors={HERO_GRADIENT_COLORS[theme]}
                  animationSpeed={8}
                  variant="linear"
                  angle={90}
                  scale={3}
                  yoyo
                  glow={0}
                  pauseOnHover={false}
                >
                  <SplitText
                    tag="span"
                    text="What would you like to learn today?"
                    className="hero-title-split"
                    effect="rise"
                    splitType="chars"
                    delay={35}
                    duration={0.9}
                    staggerFrom="start"
                    trigger="load"
                    hoverEffect="none"
                    loop={false}
                    mask={false}
                    textAlign="center"
                  />
                </GradientText>
              </h1>
            </AnimatedContent>

            <AnimatedContent className="prompt-reveal" delay={0.06}>
              <StarBorder className="prompt-border" color="var(--color-orange)" accent="var(--color-cyan)">
                <form className="prompt-composer" onSubmit={event => void submitPrompt(event)}>
                  <label className="sr-only" htmlFor="quiz-prompt">Describe the quiz you want to generate</label>
                  <textarea
                    id="quiz-prompt"
                    value={prompt}
                    onChange={event => setPrompt(event.target.value.slice(0, 4000))}
                    onKeyDown={handlePromptKeyDown}
                    placeholder="Ask anything"
                    rows={2}
                    maxLength={4000}
                    aria-describedby={!selectedDocument ? 'pdf-required-hint' : undefined}
                  />
                  <div className="composer-actions">
                    <div className="composer-leading">
                      <button
                        className="attach-action"
                        type="button"
                        onClick={() => fileInput.current?.click()}
                        disabled={uploading || Boolean(uploadJobId)}
                        aria-label="Attach or upload a PDF"
                      >
                        {uploading ? <LoaderCircle className="spin" size={17} /> : <Plus size={18} />}
                        <span>Attach or upload PDF</span>
                      </button>
                      <input
                        ref={fileInput}
                        className="sr-only"
                        type="file"
                        accept=".pdf,application/pdf"
                        onChange={event => {
                          const file = event.currentTarget.files?.[0]
                          event.currentTarget.value = ''
                          void uploadPdf(file)
                        }}
                        aria-label="Choose a PDF file"
                      />
                      <div className="selected-document-control">
                        <FileText size={15} aria-hidden="true" />
                        <select
                          aria-label="PDF for this quiz"
                          value={selectedDocumentId}
                          onChange={event => setSelectedDocumentId(event.target.value)}
                          disabled={documentsLoading || uploading || Boolean(uploadJobId)}
                        >
                          <option value="">Select a PDF</option>
                          {documents.map(document => (
                            <option key={document.id} value={document.id}>
                              {document.name || 'Untitled PDF'}
                            </option>
                          ))}
                        </select>
                        {selectedDocument && (
                          <button
                            className="remove-document"
                            type="button"
                            onClick={() => selectDocument('')}
                            disabled={uploading || Boolean(uploadJobId)}
                            aria-label="Remove selected PDF"
                            title="Remove selected PDF"
                          >
                            <X size={15} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      {selectedDocument && (
                        <span className="selected-document-name" title={selectedDocument.name || 'Untitled PDF'}>
                          Using: {selectedDocument.name || 'Untitled PDF'}
                        </span>
                      )}
                      {!selectedDocument && (
                        <span className="pdf-required" id="pdf-required-hint">Select a PDF to generate</span>
                      )}
                      {uploadStatus && (
                        <span className="upload-state" role="status" aria-live="polite">
                          <LoaderCircle className="spin" size={14} />
                          {uploadStatus}
                        </span>
                      )}
                    </div>
                    <button
                      className="generate-button"
                      type="submit"
                      disabled={!selectedDocument || uploading || Boolean(uploadJobId) || generationSubmitting || Boolean(activeJobId)}
                    >
                      {generationSubmitting || activeJobId
                        ? <LoaderCircle className="spin" size={16} />
                        : <Sparkles size={16} />}
                      <span>{generationSubmitting || activeJobId ? 'Generating' : 'Generate'}</span>
                      {!generationSubmitting && !activeJobId && <ArrowUpRight size={15} />}
                    </button>
                  </div>
                </form>
              </StarBorder>
            </AnimatedContent>

            {notice && <p className="inline-notice" role="status">{notice}</p>}
            {uploadError && <p className="inline-error" role="alert">{uploadError}</p>}
            {generationError && <p className="inline-error" role="alert">{generationError}</p>}
            {refreshError && !uploadError && !generationError && (
              <p className="connection-note" role="status">{refreshError}</p>
            )}
          </section>
        )}

        {view === 'results' && (
          <section className="workspace-view results-view" aria-labelledby="results-title">
            <button className="back-button" type="button" onClick={() => setView('home')}>
              <ArrowLeft size={16} /> Back to prompt
            </button>
            {activeJobId ? (
              <div className="processing-state" role="status" aria-live="polite">
                <LoaderCircle className="spin" size={24} />
                <h1 id="results-title">Building your quiz</h1>
                <p>Using {activeDocumentName || 'your selected PDF'} only. This may take a moment.</p>
                {activeJob && <p>Job progress: {activeJob.progress}%</p>}
                {generationError && <p className="inline-error">{generationError}</p>}
              </div>
            ) : activeJob ? (
              <>
                <div className="results-heading">
                  <span className="eyebrow">QUIZ WORKSPACE</span>
                  <h1 id="results-title">{activeJob.status === 'failed' ? 'Quiz generation failed' : 'Your quiz is ready'}</h1>
                  <p>
                    {activeJob.result?.document_name || activeDocumentName || 'Selected PDF'}
                    {activeJob.result?.verification === 'local_rule_based_entailment_not_NLI'
                      ? ' · Rule-based verifier (not NLI)'
                      : ' · Verification method not reported'}
                  </p>
                </div>
                <QuizResults job={activeJob} />
              </>
            ) : generationError ? (
              <>
                <h1 id="results-title">Could not load quiz</h1>
                <div className="result-error" role="alert">{generationError}</div>
              </>
            ) : (
              <div className="empty-state">
                <h1 id="results-title">No quiz selected</h1>
                <p>Start a quiz from the home prompt or open one from your history.</p>
              </div>
            )}
          </section>
        )}

        {view === 'documents' && (
          <section className="workspace-view" aria-labelledby="documents-title">
            <div className="view-heading">
              <span className="eyebrow">YOUR LIBRARY</span>
              <h1 id="documents-title">My PDFs</h1>
              <p>Select exactly one PDF for your next quiz.</p>
            </div>
            {documentsLoading && !documents.length ? (
              <div className="empty-state"><p>Loading your PDFs…</p></div>
            ) : documents.length ? (
              <div className="document-list">
                {documents.map(document => (
                  <button
                    key={document.id}
                    className={`document-row ${selectedDocumentId === document.id ? 'selected' : ''}`}
                    type="button"
                    onClick={() => selectDocument(document.id)}
                  >
                    <FileText size={18} aria-hidden="true" />
                    <span>
                      <strong>{document.name || 'Untitled PDF'}</strong>
                      <small>Added {new Date(document.created_at).toLocaleDateString()}</small>
                      {document.preview && <small>{document.preview}</small>}
                    </span>
                    {selectedDocumentId === document.id && <Check size={17} aria-label="Selected PDF" />}
                  </button>
                ))}
              </div>
            ) : (
              <div className="empty-state">
                <p>{refreshError || 'No PDFs yet. Upload one from the Home prompt.'}</p>
              </div>
            )}
          </section>
        )}

        {view === 'recent' && (
          <QuizListView
            title="Recent Quizzes"
            jobs={jobs.filter(job => job.kind === 'generation').slice(0, 5)}
            onOpen={openQuiz}
          />
        )}
        {view === 'history' && (
          <QuizListView
            title="Quiz History"
            jobs={jobs.filter(job => job.kind === 'generation')}
            onOpen={openQuiz}
          />
        )}
        {view === 'settings' && (
          <section className="workspace-view" aria-labelledby="settings-title">
            <div className="view-heading">
              <span className="eyebrow">PREFERENCES</span>
              <h1 id="settings-title">Settings</h1>
              <p>Choose defaults for new quizzes. You can override them in the prompt.</p>
            </div>
            <div className="settings-panel">
              <label className="settings-row">
                <span><strong>Default question count</strong><small>Used when a prompt does not specify a number.</small></span>
                <select value={itemCount} onChange={event => setItemCount(Number(event.target.value))}>
                  {!QUESTION_COUNTS.includes(itemCount) && <option value={itemCount}>{itemCount}</option>}
                  {QUESTION_COUNTS.map(count => <option key={count} value={count}>{count}</option>)}
                </select>
              </label>
              <label className="settings-row">
                <span><strong>Default difficulty</strong><small>Used unless your prompt asks for a specific level.</small></span>
                <select value={difficulty} onChange={event => setDifficulty(event.target.value as Difficulty)}>
                  {DIFFICULTIES.map(option => (
                    <option key={option} value={option}>{option[0].toUpperCase() + option.slice(1)}</option>
                  ))}
                </select>
              </label>
              <p className="settings-note">PDFs and quizzes are scoped to your current workspace identity.</p>
            </div>
          </section>
        )}
      </main>
    </div>
  )
}

function QuizListView({ title, jobs, onOpen }: { title: string; jobs: Job[]; onOpen: (job: Job) => void }) {
  return (
    <section className="workspace-view" aria-labelledby="quiz-list-title">
      <div className="view-heading">
        <span className="eyebrow">YOUR WORKSPACE</span>
        <h1 id="quiz-list-title">{title}</h1>
        <p>Open a quiz to review its questions and source evidence.</p>
      </div>
      {jobs.length ? (
        <div className="quiz-history-list">
          {jobs.map(job => (
            <button className="history-row" key={job.id} type="button" onClick={() => onOpen(job)}>
              <span className="history-icon"><Sparkles size={17} aria-hidden="true" /></span>
              <span className="history-info">
                <strong>{job.result?.document_name || 'Quiz'}</strong>
                <small>
                  {new Date(job.created_at).toLocaleString()}
                  {' · '}
                  {job.result?.questions?.length ?? 0} questions
                </small>
              </span>
              <span className={`status ${job.status}`}>{job.status}</span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : (
        <div className="empty-state"><p>No quizzes yet. Your generated quizzes will appear here.</p></div>
      )}
    </section>
  )
}
