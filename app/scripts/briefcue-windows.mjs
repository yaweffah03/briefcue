// Briefcue's Windows installer, built on a Mac.
//
//   node scripts/briefcue-windows.mjs <Yogurt-windows-x64.exe> [work folder]
//
// Briefcue's Windows helpers (the recorder, whisper-server, parakeet-server, the system helper) and the Windows builds
// of its native Node modules can't be compiled on a Mac. Briefcue doesn't change them, so they come from Yogurt's
// official Windows installer of the same version (github.com/FrigadeHQ/yogurt/releases, checked against its
// latest.yml): its Electron, its resources/bin, dict, vad, speed and licenses, and its win32 node-llama-cpp and reflink
// packages. Everything else is this Briefcue: its built code (BRIEFCUE_BUILD=1 electron-vite build first), its
// name, icons and Briefcue's own profile folder, with no update feed.
//
// Not included: Briefcue's own build of the AI apps relay (yogurt-mcp.exe). Yogurt's looks for Yogurt, so linking
// Briefcue to AI apps on Windows waits for a build on Windows.
// Needs 7-Zip (brew install sevenzip). electron-builder fetches NSIS the first time.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const installer = process.argv[2] && resolve(process.argv[2])
if (!installer || !existsSync(installer)) { console.error('usage: node scripts/briefcue-windows.mjs <Yogurt-windows-x64.exe> [work folder]'); process.exit(1) }
const work = resolve(process.argv[3] ?? join(tmpdir(), 'briefcue-windows'))
const run = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...o })
  if (r.status !== 0) { console.error(`${cmd} ${args.join(' ')} failed`); process.exit(1) }
}
const require = createRequire(join(app, 'package.json'))
const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
if (!existsSync(join(app, 'out/main/index.js'))) { console.error('build first: BRIEFCUE_BUILD=1 npx electron-vite build'); process.exit(1) }

// 1. Yogurt's installer, unpacked: NSIS, then its app archive
rmSync(work, { recursive: true, force: true })
const nsis = join(work, 'nsis'), shell = join(work, 'yogurt')
run('7zz', ['x', '-y', `-o${nsis}`, installer], { stdio: 'ignore' })
run('7zz', ['x', '-y', `-o${shell}`, join(nsis, '$PLUGINSDIR', 'app-64.7z')], { stdio: 'ignore' })
const upstream = JSON.parse(spawnSync('npx', ['-y', '@electron/asar', 'extract-file', join(shell, 'resources/app.asar'), 'package.json'], { cwd: work }).status === 0
  ? readFileSync(join(work, 'package.json'), 'utf8') : '{}')
if (upstream.version !== pkg.version) { console.error(`Yogurt's installer is ${upstream.version}, Briefcue is ${pkg.version}: use the same version`); process.exit(1) }

// 2. its Electron, as electron-builder expects it (electron.exe and its files, no app)
const electron = join(work, 'electron')
mkdirSync(join(electron, 'resources'), { recursive: true })
for (const f of readdirSync(shell)) if (f !== 'resources') cpSync(join(shell, f), join(electron, f === 'Yogurt.exe' ? 'electron.exe' : f), { recursive: true })
// it still carries Electron's own signature, which the name and icon editing refuses to touch: dropped, as an
// unsigned build has none anyway
{
  const { NtExecutable } = require(require.resolve('resedit', { paths: [dirname(require.resolve('electron-builder/package.json'))] }))
  const exe = join(electron, 'electron.exe')
  writeFileSync(exe, Buffer.from(NtExecutable.from(readFileSync(exe), { ignoreCert: true }).generate()))
}

// 3. its Windows helpers and data, next to Briefcue's tray icons
const res = join(work, 'resources')
for (const d of ['bin', 'dict', 'vad', 'speed', 'licenses']) cpSync(join(shell, 'resources', d), join(res, d), { recursive: true })
for (const f of readdirSync(join(app, 'resources'))) if (/^(briefcue-)?tray-(color|recording)/.test(f)) cpSync(join(app, 'resources', f), join(res, f))

// 4. electron-builder's settings for Windows: the project's, made Briefcue's
const yaml = require(require.resolve('js-yaml', { paths: [dirname(require.resolve('electron-builder/package.json'))] }))
const base = yaml.load(readFileSync(join(app, 'electron-builder.yml'), 'utf8'))
const config = {
  ...base,
  mac: undefined, dmg: undefined, linux: undefined, appImage: undefined, deb: undefined,
  productName: 'Briefcue', appId: 'so.yogurt.meeting-copilot', extraMetadata: { name: 'briefcue' }, publish: null,
  electronDist: electron, electronVersion: pkg.devDependencies?.electron ?? pkg.dependencies?.electron,
  // the native modules are Yogurt's win32 builds (step 6): nothing is rebuilt here
  npmRebuild: false, nodeGypRebuild: false,
  extraResources: [{ from: res, to: '.', filter: ['**/*'] }],
  directories: { ...base.directories, output: join(work, 'dist') },
  win: { ...base.win, extraResources: [], icon: join(app, 'build/briefcue/icon.png'), artifactName: 'Briefcue-windows-${arch}-setup.${ext}', target: [{ target: 'dir', arch: ['x64'] }] },
  nsis: { ...base.nsis, include: join(app, base.nsis.include) },
}
const configFile = join(work, 'builder.json')
writeFileSync(configFile, JSON.stringify(config, null, 2))
const env = { ...process.env, BRIEFCUE_BUILD: '1', CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
run('npx', ['electron-builder', '--win', '--x64', '--publish', 'never', '--config', configFile], { cwd: app, env })

// 5. no update feed: Yogurt's would replace Briefcue with Yogurt
const unpacked = join(work, 'dist', 'win-unpacked')
rmSync(join(unpacked, 'resources', 'app-update.yml'), { force: true })

// 6. the app archive with Yogurt's win32 native modules in place of this Mac's
const asar = join(unpacked, 'resources', 'app.asar'), tree = join(work, 'asar')
run('npx', ['-y', '@electron/asar', 'extract', asar, tree])
const theirs = join(work, 'yogurt-asar')
run('npx', ['-y', '@electron/asar', 'extract', join(shell, 'resources/app.asar'), theirs])
for (const scope of ['@node-llama-cpp', '@reflink']) {
  const mine = join(tree, 'node_modules', scope)
  if (existsSync(mine)) for (const p of readdirSync(mine)) if (/(mac|darwin|linux)/.test(p)) rmSync(join(mine, p), { recursive: true, force: true })
  const from = join(theirs, 'node_modules', scope)
  if (existsSync(from)) for (const p of readdirSync(from)) if (/win/.test(p)) cpSync(join(from, p), join(mine, p), { recursive: true })
}
rmSync(asar, { force: true }); rmSync(`${asar}.unpacked`, { recursive: true, force: true })
run('npx', ['-y', '@electron/asar', 'pack', tree, asar, '--unpack', '*.{node,dll,exe}', '--unpack-dir', '{node_modules/node-llama-cpp,node_modules/@node-llama-cpp}'])

// 7. the installer, from that folder
config.win.target = [{ target: 'nsis', arch: ['x64'] }]
writeFileSync(configFile, JSON.stringify(config, null, 2))
run('npx', ['electron-builder', '--win', 'nsis', '--x64', '--publish', 'never', '--prepackaged', unpacked, '--config', configFile], { cwd: app, env })
const out = readdirSync(join(work, 'dist')).find(f => f.endsWith('-setup.exe'))
console.log(`\nBriefcue for Windows: ${join(work, 'dist', out)}`)
