import tile from '../../../../build/icons/128x128.png'
import briefcueTile from '../../../../build/briefcue/icons/128x128.png'
import { MARK, MARK_FIT, WORD } from '../../../shared/logo'
import { appName, briefcueBuild } from '../../../shared/brand'

/** Briefcue's cue green: the cursor of its mark, the same on every background. */
export const CUE_GREEN = '#3DDC97'

/** The Yogurt mark; in Briefcue, a line of text (in the text colour) and the green cue after it. */
export function Logo({ size = 28, className }: { size?: number; className?: string }) {
  if (briefcueBuild) return (
    <svg data-testid="logo" role="img" aria-label={appName} width={size} height={size} viewBox="0 0 100 100" className={`shrink-0 ${className ?? 'text-ink'}`}>
      <rect x="10" y="44" width="58" height="12" rx="6" fill="currentColor" />
      <rect x="78" y="29" width="10" height="42" rx="5" fill={CUE_GREEN} />
    </svg>
  )
  className ??= 'text-accent'
  return (
    <svg data-testid="logo" role="img" aria-label={appName} width={size} height={size} viewBox="0 0 100 100" className={`shrink-0 ${className}`}>
      <path fill="currentColor" fillRule="evenodd" transform={MARK_FIT} d={MARK} />
    </svg>
  )
}

/** The mark with the name next to it, as on the website. Sized by its height. */
export function Wordmark({ height = 32 }: { height?: number }) {
  if (briefcueBuild) return <span data-testid="wordmark" className="inline-flex shrink-0 items-center gap-2 font-semibold text-ink" style={{ fontSize: height * .7 }}>
    <Logo size={height} />{appName}
  </span>
  return (
    <svg data-testid="wordmark" role="img" aria-label="Yogurt" height={height} width={height * 786.465752994 / 177.905} viewBox="0 0 786.465752994 177.905" fillRule="evenodd" className="shrink-0">
      <path fill="var(--accent)" transform="translate(-24.470906765 -0.0254777349527) scale(0.470594360865)" d={MARK} />
      <path className="fill-[#1C1C1E] dark:fill-[#F2F2F3]" transform="translate(209.465752994 0.905) scale(1)" d={WORD} />
    </svg>
  )
}

/** The app tile used by the call prompt and its onboarding illustration. */
export function AppIcon({ className }: { className: string }) {
  // Briefcue's tile is dark in both appearances
  if (briefcueBuild) return <picture className={className}><img src={briefcueTile} alt="" className="size-full" /></picture>
  return <picture className={className}>
    <source media="(prefers-color-scheme: dark)" srcSet="./prompt-icon-dark.png" />
    <img src={tile} alt="" className="size-full" />
  </picture>
}
