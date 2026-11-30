import { useEffect, useId, useState } from 'react'
import { MAX_BRIEF_QUESTION, sourceParts, type BriefSettings, type BriefUpload, type CopilotState } from '../../../shared/liveBrief'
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
  const [copilot, setCopilot] = useState<CopilotState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [question, setQuestion] = useState('')

  useEffect(() => {
    let active = true
    void window.yogurt.liveBrief.get(id).then(value => { if (active) setSettings(value) }, () => { if (active) setError('Could not load the meeting brief.') })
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
      if (!await window.yogurt.liveBrief.ask(id, text) && !settings?.name) setError('Start recording and attach a brief to ask a live question.')
    } catch { setError('Could not look up the brief. Try again.') }
  }
  const setAuto = (on: boolean) => { void window.yogurt.liveBrief.setAuto(id, on) }

  const changeBrief = async (remove = false) => {
    setBusy(true); setError('')
    try {
      const status = remove ? await window.yogurt.liveBrief.remove(id) ? 'saved' : 'failed' : await window.yogurt.liveBrief.upload(id)
      if (status === 'saved') {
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
        {result.draft ? <p>{result.draft.text}</p> : result.writing ? <p data-testid="live-brief-writing">{result.writing}</p>
          : result.status === 'drafting' && <p className="text-muted">{'Drafting a short answer…'}</p>}
        {result.sources.length ? result.sources.map((source, i) => {
          const { heading, text } = sourceParts(source)
          return <details key={source.id} open={i === 0 || result.draft?.citations.includes(source.id)}>
            <summary>{result.name} [{source.id}]{heading && <> · <span className="live-brief-heading">{heading}</span></>}</summary>
            <blockquote>{text}</blockquote>
          </details>
        }) : <p>{'No matching passage in the brief.'}</p>}
      </div>}
    </div>
  </section>
}
