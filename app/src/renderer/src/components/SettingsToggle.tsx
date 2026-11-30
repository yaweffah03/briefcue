import { useRef, useState, type ComponentProps } from 'react'

/** Keep a pending choice visible without locking or fading neighboring settings. */
export function SettingsToggle({ onClick, ...props }: Omit<ComponentProps<'button'>, 'onClick'> & { onClick(): void | Promise<void> }) {
  const [choice, setChoice] = useState<boolean>()
  const saving = useRef(false)
  return <button {...props} aria-checked={choice ?? props['aria-checked']} aria-busy={choice !== undefined || undefined}
    disabled={props.disabled || choice !== undefined} onClick={async () => {
      if (saving.current || props.disabled || props['aria-disabled'] === true) return
      saving.current = true
      setChoice(props['aria-checked'] !== true)
      try { await onClick() } finally { saving.current = false; setChoice(undefined) }
    }} />
}
