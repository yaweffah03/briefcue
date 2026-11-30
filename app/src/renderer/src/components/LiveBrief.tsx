import { useEffect, useId, useState } from 'react'
import { MAX_BRIEF_QUESTION, sourceLabel, sourceParts, type BriefSettings, type BriefUpload, type BriefUploadResult, type CopilotSources, type CopilotState } from '../../../shared/liveBrief'
import { language, t } from '../../../shared/i18n'

const zones = [...new Set(['Africa/Accra', 'UTC', ...Intl.supportedValuesOf('timeZone')])].sort()
const zoneLabel = (zone: string) => zone.replaceAll('_', ' ')
const uploadErrors: Partial<Record<BriefUpload, string>> = {
  unsupported: "can't be read (use a text, Markdown, PDF or Word .docx file)",
  empty: 'is empty',
  'no-text': 'has no text to read (a scanned PDF?)',
  protected: 'is password protected',
  'too-large': 'is too large (25 MB or about 100 pages at most)',
  'too-many': 'was not added: a meeting takes up to 10 documents',
  failed: 'could not be added. Try again',
}
/** "launch.pdf is password protected. notes.txt is empty." */
const uploadProblems = (result: BriefUploadResult) =>
  result.failed.map(f => `${f.name} ${uploadErrors[f.error] ?? uploadErrors.failed}.`).join(' ')

function MeetingClocks({ zone }: { zone: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const clock = (timeZone?: string) => new Intl.DateTimeFormat(language(), {
    weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone,
  }).format(now)
  return <div className="live-brief-clocks" data-testid="meeting-clocks">
    <span>{'Your time'} <strong>{clock()}</strong></span>
    <span>{zone === 'Africa/Accra' ? 'Ghana (Accra)' : zoneLabel(zone)} <strong>{clock(zone)}</strong></span>
  </div>
}

export function LiveBrief({ id, recording, paused }: { id: string; recording: boolean; paused: boolean }) {
  const panel = useId()
  const [open, setOpen] = useState<boolean | undefined>(undefined)
  const [settings, setSettings] = useState<BriefSettings | null>(null)
  const [copilot, setCopilot] = useState<CopilotState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [question, setQuestion] = useState('')

  useEffect(() => {
    let active = true
    void window.yogurt.liveBrief.get(id).then(value => { if (active) setSettings(value) }, () => { if (active) setError('Could not load the meeting documents.') })
    // questions are heard and answered in the background; this shows the latest
    void window.yogurt.liveBrief.state(id).then(value => { if (active && value) setCopilot(value) })
    const off = window.yogurt.liveBrief.onState(value => { if (value.meetingId === id) setCopilot(value) })
    return () => { active = false; off() }
  }, [id])

  const auto = copilot?.auto ?? true
  const result = copilot?.answer ?? null
  const detected = copilot?.detected ?? ''
  const ask = async (raw: string) => {
    const text = raw.trim()
    if (!text || !recording || paused || busy) return
    setError('')
    try {
      if (!await window.yogurt.liveBrief.ask(id, text) && !settings?.docs.length && !sources.transcript && !sources.meetings) setError('Add a document, or let the copilot use this meeting or past meetings, to ask a question.')
    } catch { setError('Could not look up the documents. Try again.') }
  }
  const setAuto = (on: boolean) => { void window.yogurt.liveBrief.setAuto(id, on) }
  const sources: CopilotSources = copilot?.sources ?? { transcript: true, meetings: true }
  const setSources = (change: Partial<CopilotSources>) => { void window.yogurt.liveBrief.setSources(id, { ...sources, ...change }) }

  const addDocuments = async () => {
    setBusy(true); setError('')
    try {
      const result = await window.yogurt.liveBrief.upload(id)
      if (result.saved.length) setSettings(await window.yogurt.liveBrief.get(id))
      if (result.failed.length) setError(uploadProblems(result))
      else if (result.status === 'failed') setError('Could not add documents. Try again.')
    } catch { setError('Could not add documents. Try again.') }
    finally { setBusy(false) }
  }
  const removeDocument = async (docId: number) => {
    setBusy(true); setError('')
    try {
      if (!await window.yogurt.liveBrief.remove(id, docId)) throw new Error('not removed')
      setSettings(current => current && { ...current, docs: current.docs.filter(doc => doc.id !== docId) })
    } catch { setError('Could not remove the document. Try again.') }
    finally { setBusy(false) }
  }

  const changeZone = async (zone: string) => {
    setBusy(true); setError('')
    try {
      if (!await window.yogurt.liveBrief.setZone(id, zone || null)) throw new Error('Zone unavailable')
      setSettings(current => current && { ...current, zone: zone || null })
    } catch { setError('Could not save the time zone. Try again.') }
    finally { setBusy(false) }
  }

  const docs = settings?.docs ?? []
  const shown = open ?? ((recording && !!docs.length) || !!result)
  return <section className="live-brief" aria-label={'Meeting copilot'}>
    <div className="live-brief-bar">
      <button type="button" className="workspace-button" aria-expanded={shown} aria-controls={panel}
        onClick={() => setOpen(!shown)}>
        {'Meeting copilot'}
      </button>
      {settings?.zone && <MeetingClocks zone={settings.zone} />}
    </div>
    <div id={panel} hidden={!shown} className="live-brief-panel">
      <div className="live-brief-bar">
        <div className="live-brief-file">
          <button className="workspace-button" type="button" disabled={busy || docs.length >= 10} onClick={() => void addDocuments()}>
            {'Add documents'}
          </button>
          {!docs.length && <span>{'Text, Markdown, PDF or Word'}</span>}
        </div>
        <label>{'Guest time zone'}
          <select value={settings?.zone ?? ''} disabled={busy || !settings} onChange={event => void changeZone(event.currentTarget.value)}>
            <option value="">{'Select time zone'}</option>
            {settings?.zone && !zones.includes(settings.zone) && <option value={settings.zone}>{zoneLabel(settings.zone)}</option>}
            {zones.map(zone => <option key={zone} value={zone}>{zone === 'Africa/Accra' ? 'Ghana (Accra)' : zoneLabel(zone)}</option>)}
          </select>
        </label>
      </div>
      {docs.length > 0 && <ul className="live-brief-docs" aria-label={'Meeting documents'}>
        {docs.map(doc => <li key={doc.id}>
          <span title={doc.name}>{doc.name}</span>
          <button className="workspace-button" type="button" disabled={busy} aria-label={`Remove ${doc.name}`} onClick={() => void removeDocument(doc.id)}>{'Remove'}</button>
        </li>)}
      </ul>}
      <fieldset className="live-brief-sources">
        <legend>{'Also answer from'}</legend>
        <label><input type="checkbox" checked={sources.transcript} onChange={event => setSources({ transcript: event.currentTarget.checked })} />{'This meeting so far'}</label>
        <label><input type="checkbox" checked={sources.meetings} onChange={event => setSources({ meetings: event.currentTarget.checked })} />{'Past meetings'}</label>
      </fieldset>
      {recording && <>
        <label className="live-brief-auto"><input type="checkbox" checked={auto} onChange={event => setAuto(event.currentTarget.checked)} />{'Answer detected questions'}</label>
        <form className="live-brief-query" onSubmit={event => { event.preventDefault(); void ask(question); setQuestion('') }}>
          <input aria-label={'Ask the copilot'} placeholder={'Ask about the documents or what was said…'} maxLength={MAX_BRIEF_QUESTION}
            value={question} onChange={event => setQuestion(event.currentTarget.value)} />
          <button type="submit" className="workspace-button" disabled={!question.trim() || busy}>{t('Ask')}</button>
          <button type="button" className="workspace-button" disabled={!detected || busy} onClick={() => void ask(detected)}>{'Answer latest question'}</button>
        </form>
      </>}
      {error && <p role="alert">{error}</p>}
      {result && <div className="live-brief-answer" aria-live="polite" data-testid="live-brief-answer">
        <p><strong>{result.question}</strong></p>
        {result.draft ? <p>{result.draft.text}</p> : result.writing ? <p data-testid="live-brief-writing">{result.writing}</p>
          : result.status === 'drafting' && <p className="text-muted">{'Drafting a short answer…'}</p>}
        {result.sources.length ? result.sources.map((source, i) => {
          const { heading, text } = sourceParts(source)
          return <details key={source.id} open={i === 0 || result.draft?.citations.includes(source.id)}>
            <summary>{sourceLabel(source, result.name, language())} [{source.id}]{heading && <> · <span className="live-brief-heading">{heading}</span></>}</summary>
            <blockquote>{text}</blockquote>
          </details>
        }) : <p>{'Nothing found for this question.'}</p>}
      </div>}
    </div>
  </section>
}
