import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const app = join(import.meta.dirname, '..')
const read = (path: string) => readFileSync(join(app, path), 'utf8')
const size = (path: string) => execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', join(app, path)], { encoding: 'utf8' })
  .match(/pixelWidth: (\d+)[\s\S]*pixelHeight: (\d+)/)!.slice(1).map(Number)

it("Briefcue's colours apply only to Briefcue builds, so Yogurt's palette is untouched", () => {
  const css = read('src/renderer/src/briefcue.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*--[\w-]+\s*:/g)].map(m => m[1].trim()).flatMap(s => s.split(','))
  expect(selectors.length).toBeGreaterThan(4)
  for (const s of selectors) expect(s.trim()).toMatch(/^(:root|html)\[data-brand=briefcue\]/)
  expect(read('src/renderer/src/main.tsx')).toMatch(/if \(briefcueBuild\) document\.documentElement\.dataset\.brand = 'briefcue'/)
})

it.skipIf(process.platform !== 'darwin')('ships the Briefcue icon in every size, and menu bar icons the size of the ones they stand in for', () => {
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) expect(size(`build/briefcue/icons/${s}x${s}.png`)).toEqual([s, s])
  expect(existsSync(join(app, 'build/briefcue/icon.icns'))).toBe(true)
  for (const name of ['tray', 'tray@2x', 'tray-titled', 'tray-titled@2x']) expect(size(`resources/briefcue-${name}.png`)).toEqual(size(`resources/${name}.png`))
  // Windows and Linux: the colour ones, light and dark, recording or not
  for (const kind of ['color', 'recording']) for (const look of ['', '-dark']) for (const scale of ['', '@2x'])
    expect(size(`resources/briefcue-tray-${kind}${look}${scale}.png`)).toEqual(size(`resources/tray-${kind}${look}${scale}.png`))
  expect(read('electron-builder.yml')).toContain('"briefcue-tray-color*.png", "briefcue-tray-recording*.png"')
  // the packaged app carries them next to Yogurt's, where tray.ts looks
  expect(read('electron-builder.yml')).toContain('"briefcue-tray*.png"')
})
