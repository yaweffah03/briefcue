import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { MAX_BRIEF_QUESTION, sourceParts, spokenQuestion, type BriefAnswer, type BriefDraft, type BriefSettings, type BriefUpload } from '../../../shared/liveBrief'
import { language, t } from '../../../shared/i18n'

const zones = [...new Set(['Africa/Accra', 'UTC', ...Intl.supportedValuesOf('timeZone')])].sort()
const zoneLabel = (zone: string) => zone.replaceAll('_', ' ')
const uploadErrors: Partial<Record<BriefUpload, string>> = {
  unsupported: 'Choose a UTF-8 text or Markdown file.',
  empty: 'This brief is empty.',
  'too-large': 'Choose a brief under 256 KB.',
  failed: 'Could not attach this brief. Try again.',
}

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
  const [auto, setAuto] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [question, setQuestion] = useState('')
  const [detected, setDetected] = useState('')
  const [result, setResult] = useState<BriefAnswer | null>(null)
  const [draft, setDraft] = useState<BriefDraft | null>(null)
  const [drafting, setDrafting] = useState(false)
  const live = useRef('')
  const requested = useRef(0)
  const previous = useRef({ question: '', at: 0 })
  const recentQuestion = useRef({ text: '', at: 0 })
  const currentSegment = useRef<{ track: string; endMs: number; text: string } | null>(null)

  useEffect(() => {
    let active = true
    void window.yogurt.liveBrief.get(id).then(value => { if (active) setSettings(value) }, () => { if (active) setError('Could not load the meeting brief.') })
    return () => { active = false; requested.current++ }
  }, [id])

  const clearAnswer = () => {
    requested.current++
    previous.current = { question: '', at: 0 }
    recentQuestion.current = { text: '', at: 0 }
    setDetected(''); setResult(null); setDraft(null); setDrafting(false)
  }
  const ask = useCallback(async (raw: string) => {
    const text = raw.trim()
    if (!text || !recording || busy) return
    const request = ++requested.current
    const context = live.current
    setDraft(null); setDrafting(false); setError('')
    try {
      const answer = await window.yogurt.liveBrief.ask(id, text, context)
      if (request !== requested.current) return
      setResult(answer)
      if (!answer) { setError('Start recording and attach a brief to ask a live question.'); return }
      if (!answer.canDraft || answer.entryId == null) return
      setDrafting(true)
      const value = await window.yogurt.liveBrief.draft(id, answer.entryId, context)
      if (request === requested.current) setDraft(value)
    } catch {
      if (request === requested.current) setError('Could not look up the brief. Try again.')
    } finally {
      if (request === requested.current) setDrafting(false)
    }
  }, [id, recording, busy])

  useEffect(() => {
    if (!recording || paused || !settings?.name || busy) return
    const take = (text: string) => {
      const next = spokenQuestion(text)
      const now = Date.now()
      if (!next || (recentQuestion.current.text === next && now - recentQuestion.current.at < 15_000)) return
      recentQuestion.current = { text: next, at: now }
      setDetected(next)
      const normalized = next.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
      if (!auto || (normalized === previous.current.question && now - previous.current.at < 15_000) || now - previous.current.at < 2200) return
      previous.current = { question: normalized, at: now }
      void ask(next)
    }
    const offPartial = window.yogurt.transcript.onPartial(part => {
      if (part.meetingId !== id || !part.text.trim()) return
      live.current = part.text.slice(-700)
      take(live.current)
    })
    const offSegment = window.yogurt.transcript.onSegment(line => {
      if (line.meetingId !== id || line.hidden) return
      const before = currentSegment.current
      currentSegment.current = line
      live.current = line.text.slice(-700)
      if (before?.track === line.track && line.startMs - before.endMs < 1500 && line.startMs >= before.endMs - 500 && !/[.!?。！？]\s*$/u.test(before.text)) {
        take(before.text.slice(-500) + ' ' + line.text)
      } else take(line.text)
    })
    return () => { offPartial(); offSegment() }
  }, [id, recording, paused, settings?.name, auto, busy, ask])

  const changeBrief = async (remove = false) => {
    setBusy(true); setError('')
    try {
      const status = remove ? await window.yogurt.liveBrief.remove(id) ? 'saved' : 'failed' : await window.yogurt.liveBrief.upload(id)
      if (status === 'saved') {
        clearAnswer()
        setSettings(await window.yogurt.liveBrief.get(id))
      } else if (uploadErrors[status]) setError(uploadErrors[status]!)
    } catch { setError('Could not update the meeting brief. Try again.') }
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

  const shown = open ?? ((recording && !!settings?.name) || !!result)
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
          <button className="workspace-button" type="button" disabled={busy} onClick={() => void changeBrief()}>
            {settings?.name ? 'Replace brief' : 'Attach brief'}
          </button>
          {settings?.name ? <>
            <span title={settings.name}>{settings.name}</span>
            <button className="workspace-button" type="button" disabled={busy} onClick={() => void changeBrief(true)}>{'Remove brief'}</button>
          </> : <span>{'Text or Markdown'}</span>}
        </div>
        <label>{'Guest time zone'}
          <select value={settings?.zone ?? ''} disabled={busy || !settings} onChange={event => void changeZone(event.currentTarget.value)}>
            <option value="">{'Select time zone'}</option>
            {settings?.zone && !zones.includes(settings.zone) && <option value={settings.zone}>{zoneLabel(settings.zone)}</option>}
            {zones.map(zone => <option key={zone} value={zone}>{zone === 'Africa/Accra' ? 'Ghana (Accra)' : zoneLabel(zone)}</option>)}
          </select>
        </label>
      </div>
      {recording && settings?.name && <>
        <label className="live-brief-auto"><input type="checkbox" checked={auto} onChange={event => setAuto(event.currentTarget.checked)} />{'Answer detected questions'}</label>
        <form className="live-brief-query" onSubmit={event => { event.preventDefault(); void ask(question); setQuestion('') }}>
          <input aria-label={'Ask the brief'} placeholder={'Ask the brief…'} maxLength={MAX_BRIEF_QUESTION}
            value={question} onChange={event => setQuestion(event.currentTarget.value)} />
          <button type="submit" className="workspace-button" disabled={!question.trim() || busy}>{t('Ask')}</button>
          <button type="button" className="workspace-button" disabled={!detected || busy} onClick={() => void ask(detected)}>{'Answer latest question'}</button>
        </form>
      </>}
      {error && <p role="alert">{error}</p>}
      {result && <div className="live-brief-answer" aria-live="polite" data-testid="live-brief-answer">
        <p><strong>{result.question}</strong></p>
        {draft && <p>{draft.text}</p>}
        {drafting && <p className="text-muted">{'Drafting a short answer…'}</p>}
        {result.sources.length ? result.sources.map((source, i) => {
          const { heading, text } = sourceParts(source)
          return <details key={source.id} open={i === 0 || draft?.citations.includes(source.id)}>
            <summary>{result.name} [{source.id}]{heading && <> · <span className="live-brief-heading">{heading}</span></>}</summary>
            <blockquote>{text}</blockquote>
          </details>
        },
        ) : <p>{'No matching passage in the brief.'}</p>}
      </div>}
    </div>
  </section>
}
