import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8')

it('stops decorative orb rotation under Reduce Motion (the call card has no countdown to stop)', () => {
  const reduced = css.lastIndexOf('@media (prefers-reduced-motion:reduce) { .orb-material::before')
  const full = css.indexOf('animation:orb-turn')
  expect(reduced).toBeGreaterThan(full)
  const prompt = readFileSync(new URL('../src/renderer/src/setup.css', import.meta.url), 'utf8')
  expect(prompt).not.toMatch(/call-prompt-countdown|call-countdown/)
})
