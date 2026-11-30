/** The part of fetch the downloads use */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export type ProxyDeps = {
  /** what the system answers for an address: "DIRECT", "PROXY 127.0.0.1:7890", "SOCKS5 …" (Electron's session.resolveProxy) */
  resolveProxy(url: string): Promise<string>
  /** the system's network, which goes through that proxy (Electron's net.fetch) */
  systemFetch: Fetch
  nodeFetch?: Fetch
  log?: (line: string) => void
  /** how long the system may take to answer before the plain connection is used */
  waitMs?: number
}

export const usesProxy = (answer: string): boolean => !!answer.trim() && !/^\s*DIRECT\b/i.test(answer)

/** the proxy could not be reached or would not carry the request; never an error from the site itself */
const PROXY_DOWN = /net::ERR_(PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|SOCKS_CONNECTION_FAILED|SOCKS_CONNECTION_HOST_UNREACHABLE|NO_SUPPORTED_PROXIES|MANDATORY_PROXY_CONFIGURATION_FAILED|PROXY_AUTH_UNSUPPORTED|PROXY_AUTH_REQUESTED|PROXY_CERTIFICATE_INVALID)/

/**
 * Node's own fetch never looks at the system proxy. Behind Clash, v2rayN or a company proxy in "system proxy" mode the
 * browser worked while the model downloads went straight out and were cut (#199). So each request asks the system
 * first: with a proxy it goes through the system's network, without one it stays on Node's fetch exactly as before.
 * A proxy that isn't there falls back to Node's fetch too, so a stale setting never breaks what worked without it.
 */
export function proxyAwareFetch(deps: ProxyDeps): Fetch {
  const log = deps.log ?? ((line) => console.info('NET', line))
  let last: string | undefined
  let lastDown: string | undefined
  return async (url, init) => {
    let answer = 'DIRECT'
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      answer = await Promise.race([deps.resolveProxy(url), new Promise<string>((ok) => { timer = setTimeout(() => ok('DIRECT'), deps.waitMs ?? 5000) })])
    } catch { /* the system can't say: the plain connection, as before */ } finally { clearTimeout(timer) }
    const proxied = usesProxy(answer)
    const route = proxied ? `downloads go through the system proxy (${answer.trim()})` : 'downloads go straight out: the system has no proxy set'
    if (route !== last) { last = route; log(route) }
    // no-store: the system's network would otherwise keep its own copy of what it downloads
    const node = deps.nodeFetch ?? fetch
    if (!proxied) return node(url, init)
    try {
      return await deps.systemFetch(url, { ...init, cache: 'no-store' })
    } catch (err) {
      const down = PROXY_DOWN.exec(err instanceof Error ? err.message : String(err))
      if (!down || init?.signal?.aborted) throw err
      // the proxy itself isn't there (its app was closed, an old HTTPS_PROXY): what worked without it still does
      if (down[0] !== lastDown) { lastDown = down[0]; log(`the system proxy did not answer (${down[0]}): downloads go straight out`) }
      return node(url, init)
    }
  }
}

/**
 * HTTPS_PROXY, ALL_PROXY and HTTP_PROXY (and NO_PROXY) as command-line switches for the system's network, which only
 * reads them itself on Linux. A name and password are left out: the switch doesn't take them, and they never reach the log.
 */
export function proxySwitches(env: Record<string, string | undefined>): Record<string, string> {
  const get = (name: string) => env[name]?.trim() || env[name.toLowerCase()]?.trim()
  const raw = get('HTTPS_PROXY') || get('ALL_PROXY') || get('HTTP_PROXY')
  if (!raw) return {}
  let server: string
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`)
    if (!u.hostname || !/^(https?|socks[45]?[ah]?):$/.test(u.protocol)) return {}
    server = `${u.protocol}//${u.host}`
  } catch { return {} }
  const bypass = get('NO_PROXY')?.split(',').map((s) => s.trim()).filter(Boolean).join(';')
  return { 'proxy-server': server, ...(bypass ? { 'proxy-bypass-list': bypass } : {}) }
}
