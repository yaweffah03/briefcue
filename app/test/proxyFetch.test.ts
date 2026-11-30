import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { describeFailure, downloadDeps, ensureFile } from '../src/main/downloader'
import { proxyAwareFetch, proxySwitches, usesProxy } from '../src/main/proxyFetch'
import { friendly } from '../src/main/setup'

// Node's own fetch never looks at the system proxy, so behind Clash or v2rayN in "system proxy" mode the model
// downloads went straight out and were cut (#199). Behind a proxy they go through the system's network instead.
const dir = () => mkdtempSync(join(tmpdir(), 'yogurt-proxy-'))
const ok = () => new Response('x')

describe('usesProxy', () => {
  it('reads what the system answers for an address', () => {
    expect(usesProxy('DIRECT')).toBe(false)
    expect(usesProxy('')).toBe(false)
    expect(usesProxy('PROXY 127.0.0.1:7890')).toBe(true)
    expect(usesProxy('PROXY 127.0.0.1:7890; DIRECT')).toBe(true)
    expect(usesProxy('SOCKS5 127.0.0.1:1080')).toBe(true)
    expect(usesProxy('HTTPS proxy.corp:443')).toBe(true)
  })
})

describe('proxyAwareFetch', () => {
  it('goes through the system network when a proxy is set, never caching the file', async () => {
    const system = vi.fn(async () => ok()); const node = vi.fn(async () => ok())
    const f = proxyAwareFetch({ resolveProxy: async () => 'PROXY 127.0.0.1:7890', systemFetch: system, nodeFetch: node, log: () => {} })
    await f('https://huggingface.co/a/b.gguf', { headers: { Range: 'bytes=5-' } })
    expect(node).not.toHaveBeenCalled()
    expect(system).toHaveBeenCalledWith('https://huggingface.co/a/b.gguf', { headers: { Range: 'bytes=5-' }, cache: 'no-store' })
  })
  it('stays on the plain connection when there is no proxy', async () => {
    const system = vi.fn(async () => ok()); const node = vi.fn(async () => ok())
    const init = { headers: {} }
    await proxyAwareFetch({ resolveProxy: async () => 'DIRECT', systemFetch: system, nodeFetch: node, log: () => {} })('https://x.test/f.bin', init)
    expect(system).not.toHaveBeenCalled()
    expect(node).toHaveBeenCalledWith('https://x.test/f.bin', init)
  })
  it('stays on the plain connection when the system cannot say, or never answers', async () => {
    const system = vi.fn(async () => ok()); const node = vi.fn(async () => ok())
    await proxyAwareFetch({ resolveProxy: async () => { throw new Error('not ready') }, systemFetch: system, nodeFetch: node, log: () => {} })('https://x.test/f.bin')
    await proxyAwareFetch({ resolveProxy: () => new Promise(() => {}), systemFetch: system, nodeFetch: node, log: () => {}, waitMs: 10 })('https://x.test/f.bin')
    expect(system).not.toHaveBeenCalled()
    expect(node).toHaveBeenCalledTimes(2)
  })
  it('goes straight out when the proxy itself is not there (a proxy app that was closed, an old HTTPS_PROXY)', async () => {
    for (const code of ['net::ERR_PROXY_CONNECTION_FAILED', 'net::ERR_TUNNEL_CONNECTION_FAILED', 'net::ERR_SOCKS_CONNECTION_FAILED']) {
      const node = vi.fn(async () => ok()); const log = vi.fn(); const init = { headers: { Range: 'bytes=5-' } }
      const f = proxyAwareFetch({ resolveProxy: async () => 'PROXY 127.0.0.1:9', systemFetch: async () => { throw new Error(code) }, nodeFetch: node, log })
      await f('https://x.test/f.bin', init); await f('https://x.test/f.bin', init)
      expect(node).toHaveBeenCalledTimes(2)
      expect(node).toHaveBeenCalledWith('https://x.test/f.bin', init)
      // the route, then once that the proxy did not answer
      expect(log.mock.calls.map((c) => c[0]).filter((l) => l.includes(code))).toHaveLength(1)
    }
  })
  it('does not go around a proxy that works: other errors, and a cancelled download, stay errors', async () => {
    const node = vi.fn(async () => ok())
    const reset = proxyAwareFetch({ resolveProxy: async () => 'PROXY 127.0.0.1:7890', systemFetch: async () => { throw new Error('net::ERR_CONNECTION_RESET') }, nodeFetch: node, log: () => {} })
    await expect(reset('https://x.test/f.bin')).rejects.toThrow('ERR_CONNECTION_RESET')
    const ac = new AbortController(); ac.abort()
    const cancelled = proxyAwareFetch({ resolveProxy: async () => 'PROXY 127.0.0.1:9', systemFetch: async () => { throw new Error('net::ERR_PROXY_CONNECTION_FAILED') }, nodeFetch: node, log: () => {} })
    await expect(cancelled('https://x.test/f.bin', { signal: ac.signal })).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED')
    expect(node).not.toHaveBeenCalled()
  })
  it('logs the route once, and again only when it changes', async () => {
    const log = vi.fn(); let answer = 'PROXY 127.0.0.1:7890'
    const f = proxyAwareFetch({ resolveProxy: async () => answer, systemFetch: async () => ok(), nodeFetch: async () => ok(), log })
    await f('https://x.test/a'); await f('https://x.test/b')
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toContain('PROXY 127.0.0.1:7890')
    answer = 'DIRECT'
    await f('https://x.test/c')
    expect(log).toHaveBeenCalledTimes(2)
  })
})

describe('model downloads through the proxy-aware fetch', () => {
  const body = Buffer.from('0123456789'.repeat(1000))
  const sha256 = createHash('sha256').update(body).digest('hex')
  /** stands in for the system's network: the same file, served by a local server, with the requests it saw */
  async function serve<T>(fn: (url: string, ranges: (string | undefined)[]) => Promise<T>) {
    const ranges: (string | undefined)[] = []
    const server = createServer((req, res) => {
      ranges.push(req.headers.range)
      const m = /bytes=(\d+)-/.exec(req.headers.range ?? '')
      const from = m ? Number(m[1]) : 0
      if (from >= body.length) { res.writeHead(416).end(); return }
      res.writeHead(m ? 206 : 200, { 'content-length': body.length - from })
      res.end(body.subarray(from))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try { return await fn(`http://127.0.0.1:${(server.address() as { port: number }).port}/f.bin`, ranges) } finally { server.close() }
  }
  const viaProxy = () => {
    const system = vi.fn((url: string, init?: RequestInit) => fetch(url, init))
    const node = vi.fn(async () => { throw new TypeError('fetch failed') })
    return { system, node, deps: downloadDeps(proxyAwareFetch({ resolveProxy: async () => 'PROXY 127.0.0.1:7890', systemFetch: system, nodeFetch: node, log: () => {} })) }
  }

  it('downloads, checks the sha256 and marks the file, all through the system network', async () => {
    await serve(async (url) => {
      const d = dir(); const { system, node, deps } = viaProxy(); const seen: number[] = []
      const p = await ensureFile({ url, sha256, sizeGB: 0.00001, dir: d, onProgress: (x) => seen.push(x.fraction) }, { ...deps, freeDiskGB: async () => 500 })
      expect(readFileSync(p).equals(body)).toBe(true)
      expect(readFileSync(p + '.ok', 'utf8')).toBe(sha256)
      expect(seen.at(-1)).toBe(1)
      expect(system).toHaveBeenCalledTimes(1)
      expect(node).not.toHaveBeenCalled()
    })
  })
  it('continues a partial file with a Range request through the system network', async () => {
    await serve(async (url, ranges) => {
      const d = dir(); const { deps } = viaProxy()
      writeFileSync(join(d, 'f.bin.part'), body.subarray(0, 4000))
      const p = await ensureFile({ url, sha256, sizeGB: 0.00001, dir: d }, { ...deps, freeDiskGB: async () => 500 })
      expect(ranges).toEqual(['bytes=4000-'])
      expect(readFileSync(p).equals(body)).toBe(true)
    })
  })
  it('stops when cancelled, keeping the part for next time', async () => {
    await serve(async (url) => {
      const d = dir(); const ac = new AbortController()
      const deps = downloadDeps(proxyAwareFetch({ resolveProxy: async () => 'PROXY 127.0.0.1:7890', systemFetch: async (u, init) => { ac.abort(); return fetch(u, init) }, nodeFetch: fetch, log: () => {} }))
      await expect(deps.download(url, d, 'f.bin', () => {}, ac.signal)).rejects.toThrow()
      expect(existsSync(join(d, 'f.bin'))).toBe(false)
    })
  })
  it('every file the downloader fetches goes through the one fetch it was given', async () => {
    await serve(async (url) => {
      const d = dir(); const seen: string[] = []
      const deps = downloadDeps(async (u, init) => { seen.push(u); return fetch(u, init) })
      await deps.download(url, d, 'speech.bin', () => {})
      await deps.download(url, d, 'notes/model.gguf', () => {})
      expect(seen).toEqual([url, url])
    })
  })
  it('logs why a download failed: the host, the error code and how it went out, never the address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const failing = async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) }) }
      await expect(downloadDeps(failing).download('https://huggingface.co/x/y/resolve/main/m.gguf?token=secret', dir(), 'm.gguf', () => {})).rejects.toThrow('fetch failed')
      const line = warn.mock.calls.map((c) => c.join(' ')).join('\n')
      expect(line).toContain('huggingface.co')
      expect(line).toContain('ECONNRESET')
      expect(line).not.toContain('secret')
      expect(line).not.toContain('/resolve/')
    } finally { warn.mockRestore() }
  })
})

describe('describeFailure', () => {
  it('names the host and the HTTP status', () => {
    expect(describeFailure('https://huggingface.co/a/b.gguf', new Error('Download failed: HTTP 403'))).toBe('huggingface.co: Download failed: HTTP 403')
  })
  it('follows the causes down to the code, and drops any address in a message', () => {
    const err = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND huggingface.co'), { code: 'ENOTFOUND' }) })
    expect(describeFailure('https://huggingface.co/a/b.gguf', err)).toBe('huggingface.co: fetch failed <- getaddrinfo ENOTFOUND huggingface.co')
    expect(describeFailure('https://x.test/f', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))).toBe('x.test: socket hang up [ECONNRESET]')
    expect(describeFailure('https://huggingface.co/a/b.gguf', new Error('bad https://cdn.test/x?sig=abc here'))).toBe('huggingface.co: bad cdn.test here')
  })
})

describe('proxySwitches', () => {
  it('turns the proxy variables into what the system network understands', () => {
    expect(proxySwitches({})).toEqual({})
    expect(proxySwitches({ HTTPS_PROXY: 'http://127.0.0.1:7890' })).toEqual({ 'proxy-server': 'http://127.0.0.1:7890' })
    expect(proxySwitches({ https_proxy: '127.0.0.1:7890' })).toEqual({ 'proxy-server': 'http://127.0.0.1:7890' })
    expect(proxySwitches({ ALL_PROXY: 'socks5://127.0.0.1:1080', NO_PROXY: 'localhost, .corp.test' })).toEqual({ 'proxy-server': 'socks5://127.0.0.1:1080', 'proxy-bypass-list': 'localhost;.corp.test' })
    expect(proxySwitches({ HTTP_PROXY: 'http://a:1', HTTPS_PROXY: 'http://b:2' })).toEqual({ 'proxy-server': 'http://b:2' })
  })
  it('leaves a name and password out, and skips what it cannot read', () => {
    expect(proxySwitches({ HTTPS_PROXY: 'http://me:secret@proxy.corp:8080/' })).toEqual({ 'proxy-server': 'http://proxy.corp:8080' })
    expect(proxySwitches({ HTTPS_PROXY: 'not a proxy' })).toEqual({})
  })
})

describe('friendly', () => {
  it("calls the system network's errors a connection problem too", () => {
    expect(friendly(new TypeError('fetch failed'))).toBe(friendly(new Error('net::ERR_PROXY_CONNECTION_FAILED')))
    expect(friendly(new Error('net::ERR_CONNECTION_RESET'))).toContain('Download interrupted')
  })
})
