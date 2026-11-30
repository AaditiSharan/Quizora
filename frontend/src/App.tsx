import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowUpRight, BookOpen, Check, ChevronDown, CircleHelp, FileText, LoaderCircle, Plus, Sparkles, UploadCloud } from 'lucide-react'
import './results.css'

const PdfViewer = lazy(() => import('./PdfViewer'))
const API = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'
type Job = { id: string; kind: string; status: string; progress: number; result?: Record<string, unknown> | null; error?: string | null; created_at: string }

export default function App() {
  const [text, setText] = useState('')
  const [prompt, setPrompt] = useState('')
  const [jobs, setJobs] = useState<Job[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'create' | 'library'>('create')

  async function refresh() {
    try {
      const response = await fetch(`${API}/jobs?limit=8`, { headers: { 'X-User-ID': 'local-user' } })
      if (response.ok) setJobs((await response.json()).items)
    } catch { /* The dashboard remains usable while the API starts. */ }
  }
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), 2500); return () => clearInterval(timer) }, [])

  async function submit(kind: 'ingestion' | 'generation') {
    setBusy(true); setError('')
    try {
      const body = kind === 'ingestion' ? { text, document_name: 'Study notes' } : { prompt: prompt || 'Create a short quiz from my study notes', item_count: 5 }
      const response = await fetch(`${API}/jobs/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-User-ID': 'local-user' }, body: JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail ?? 'Could not start your job.')
      if (kind === 'ingestion') setText('')
      setPrompt('')
      await refresh()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'API unavailable. Start the Quizora API and try again.') }
    finally { setBusy(false) }
  }
  async function readFile(file?: File) {
    if (!file) return
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      setBusy(true)
      setError('')
      try {
        const form = new FormData()
        form.append('file', file)
        const response = await fetch(`${API}/jobs/ingestion/upload`, {
          method: 'POST',
          headers: { 'X-User-ID': 'local-user' },
          body: form,
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data.detail ?? 'Could not ingest the PDF.')
        await refresh()
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Could not ingest the PDF.')
      } finally {
        setBusy(false)
      }
      return
    }
    setText(await file.text())
  }
  const completed = jobs.filter(j => j.status === 'succeeded').length
  const active = jobs.filter(j => j.status === 'running' || j.status === 'queued').length
  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#"><span className="brand-mark"><Sparkles size={17}/></span>quizora<span className="brand-dot">.</span></a>
      <div className="workspace-label">WORKSPACE</div>
      <button className={`nav-item ${tab === 'create' ? 'selected' : ''}`} onClick={() => setTab('create')}><Sparkles size={17}/> Study studio</button>
      <button className={`nav-item ${tab === 'library' ? 'selected' : ''}`} onClick={() => setTab('library')}><BookOpen size={17}/> My library</button>
      <div className="side-bottom"><div className="help-icon"><CircleHelp size={17}/></div><div><strong>Need a hand?</strong><small>Explore your study workflow</small></div><ArrowUpRight size={14}/></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="crumb">Workspace <span>/</span> {tab === 'create' ? 'Study studio' : 'My library'}</div><div className="profile"><span className="avatar">S</span><span>Student</span><ChevronDown size={14}/></div></header>
      <div className="content">
        <section className="welcome"><div><div className="eyebrow"><span className="sparkle-small">✳</span> YOUR PERSONAL STUDY SPACE</div><h1>{tab === 'create' ? <>Make learning<br/><em>stick.</em></> : <>Your study<br/><em>library.</em></>}</h1><p>Turn your notes into understanding. Add a source, and Quizora will help you make it count.</p></div><div className="welcome-art"><div className="art-ring ring-one"></div><div className="art-ring ring-two"></div><div className="art-card"><Sparkles size={26}/><b>Learn<br/>something<br/><i>today.</i></b><small>One step at a time</small></div><span className="art-star">✳</span><span className="art-dot"></span></div></section>
        <section className="stats"><div><span className="stat-icon violet"><FileText size={17}/></span><div><strong>{jobs.length}</strong><small>Recent activities</small></div></div><div><span className="stat-icon green"><Check size={17}/></span><div><strong>{completed}</strong><small>Ready to review</small></div></div><div><span className="stat-icon amber"><LoaderCircle size={17}/></span><div><strong>{active}</strong><small>In progress</small></div></div></section>
        {tab === 'create' ? <section className="create-grid">
          <div className="panel source-panel"><div className="panel-heading"><div><span className="step">01</span><h2>Add your material</h2></div><span className="optional">SOURCE</span></div><p className="muted">Paste your notes or upload a text document to get started.</p>
            <label className="dropzone"><UploadCloud size={21}/><strong>Drop a file or <u>browse</u></strong><span>TXT, MD, PDF · PDF preview placeholder</span><input type="file" accept=".txt,.md,.pdf,text/plain,text/markdown" onChange={e => void readFile(e.target.files?.[0])}/></label>
            <textarea value={text} onChange={e => setText(e.target.value)} placeholder="Or paste your study notes here…" rows={5}/>
            <Suspense fallback={<div className="pdf-placeholder">Loading viewer…</div>}><PdfViewer/></Suspense>
            <button className="button secondary" disabled={!text.trim() || busy} onClick={() => void submit('ingestion')}><Plus size={16}/> Add to your library</button>
          </div>
          <div className="panel quiz-panel"><div className="panel-heading"><div><span className="step">02</span><h2>Create a quiz</h2></div><span className="label-pill"><Sparkles size={12}/> AI ASSISTED</span></div><p className="muted">Generate a quiz from your material with a prompt.</p><div className="prompt-box"><label htmlFor="prompt">WHAT WOULD YOU LIKE TO PRACTICE?</label><textarea id="prompt" value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="e.g. Make a quick quiz on the key concepts…" rows={5}/><div className="prompt-foot"><span>Try: “Focus on important terms”</span><span>{prompt.length}/4000</span></div></div><button className="button primary" disabled={busy} onClick={() => void submit('generation')}>{busy ? <LoaderCircle className="spin" size={16}/> : <Sparkles size={16}/>} Generate quiz <ArrowUpRight size={15}/></button><div className="privacy"><Check size={13}/> Your documents stay private to your workspace.</div></div>
        </section> : <section className="panel library-panel"><div className="panel-heading"><div><span className="step">◉</span><h2>Recent activity</h2></div></div><JobList jobs={jobs}/></section>}
        {error && <div className="error">{error}</div>}
        <section className="activity"><div className="activity-heading"><div><span className="step">03</span><h2>Recent activity</h2></div><button onClick={() => void refresh()}>View all <ArrowUpRight size={14}/></button></div><JobList jobs={jobs.slice(0, 4)}/></section>
        <footer>Made for curious minds <span>✳</span> Quizora · local preview</footer>
      </div>
    </main>
  </div>
}
function JobList({ jobs }: { jobs: Job[] }) {
  if (!jobs.length) return <div className="empty"><div className="empty-icon"><FileText size={19}/></div><div><strong>Your study journey starts here</strong><small>Add material or create a quiz to see your recent activity.</small></div></div>
  return <div className="job-list">{jobs.map(job => {
    const questions = job.result?.questions
    const rejected = job.result?.rejected_by_verifier
    return <div key={job.id}><div className="job-row"><div className={`job-icon ${job.kind}`}><FileText size={16}/></div><div className="job-info"><strong>{job.kind === 'ingestion' ? 'Study material added' : job.kind === 'generation' ? 'Quiz generation' : `${job.kind} job`}</strong><small>{new Date(job.created_at).toLocaleString()}</small></div><span className={`status ${job.status}`}>{job.status === 'succeeded' ? 'Ready' : job.status}</span>{job.error && <small className="job-error">{job.error}</small>}</div>{Array.isArray(questions) && questions.length > 0 && <div className="quiz-results">{questions.map((item, index) => {
      const question = item as { question?: string; options?: string[]; answer?: string; explanation?: string; difficulty?: string; evidence?: { page_number?: number; start_char?: number; end_char?: number; text?: string } }
      return <details key={`${job.id}-${index}`}><summary>{index + 1}. {question.question}</summary>
        {Array.isArray(question.options) && <ol>{question.options.map((option, optionIndex) => <li key={`${job.id}-${index}-${optionIndex}`}>{option}</li>)}</ol>}
        <p><strong>Answer:</strong> {question.answer}</p>
        {question.explanation && <p>{question.explanation}</p>}
        {question.evidence && <><small>Page {question.evidence.page_number}, characters {question.evidence.start_char}-{question.evidence.end_char} · {question.difficulty} · rule-checked against source</small>{question.evidence.text && <blockquote className="source-evidence">{question.evidence.text}</blockquote>}</>}
      </details>
    })}</div>}
    {Array.isArray(rejected) && rejected.length > 0 && <div className="rejected-results"><strong>Rejected by Verifier</strong>{rejected.map((item, index) => {
      const entry = item as { question?: string; reason?: string; attempts?: number }
      return <p key={`${job.id}-rejected-${index}`}>{entry.question || 'Question withheld'} — {entry.reason} ({entry.attempts} attempts)</p>
    })}</div>}</div>
  })}</div>
}
