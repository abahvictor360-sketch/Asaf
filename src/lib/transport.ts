import { CapacitorHttp } from '@capacitor/core'
import { isNative, platform } from './platform'
import { base64ToBytes, blobToBase64 } from './util'

/**
 * How a request reaches a provider:
 *  - desktop: through the Electron main process, so browser cross-site rules never apply
 *  - phone/tablet: straight from the web view when the provider allows it (this streams),
 *    otherwise through the phone's native networking (the reply arrives in one piece)
 *  - web: straight from the page when the provider allows it, otherwise via /api/proxy
 */
export type Route = { browserOk: boolean }

/** A copy on plain web hosting, such as GitHub Pages, lives in a sub-folder and has nothing to pass calls along. */
export const hasRelay = platform !== 'web' || import.meta.env.BASE_URL === '/'
const noRelay = (url: string) => new Error(`${hostOf(url)} does not accept calls from web pages, and this copy of Asaf has no relay for it. Use the desktop or phone app instead.`)

export async function send(url: string, init: RequestInit, route: Route): Promise<Response> {
  if (platform === 'desktop') return viaRelay('/__relay', url, init)
  if (isNative) return route.browserOk ? direct(url, init) : nativeFetch(url, init)
  if (route.browserOk) return direct(url, init)
  // Stop here, or the key would be sent to the web host.
  if (!hasRelay) throw noRelay(url)
  return viaRelay('/api/proxy', url, init)
}

async function direct(url: string, init: RequestInit) {
  try {
    return await fetch(url, init)
  } catch (e) {
    if (init.signal?.aborted) throw e
    throw new Error(`Could not reach ${hostOf(url)}. Check your internet connection${platform === 'web' ? ', or use the desktop or phone app if this provider blocks web pages' : ''}.`)
  }
}

async function viaRelay(path: string, url: string, init: RequestInit) {
  const headers = new Headers(init.headers)
  headers.set('x-asaf-relay', '1')
  let res: Response
  try {
    res = await fetch(`${path}?url=${encodeURIComponent(url)}`, { ...init, headers })
  } catch (e) {
    if (init.signal?.aborted) throw e
    throw new Error(`Could not reach ${hostOf(url)}. Check your internet connection.`)
  }
  if (!res.headers.has('x-asaf-relay')) {
    throw noRelay(url)
  }
  return res
}

async function nativeFetch(url: string, init: RequestInit): Promise<Response> {
  init.signal?.throwIfAborted()
  const headers: Record<string, string> = {}
  new Headers(init.headers).forEach((v, k) => (headers[k] = v))
  let data: unknown
  let dataType: 'file' | undefined
  if (init.body != null) {
    if (typeof init.body === 'string') {
      const type = headers['content-type'] ?? 'text/plain'
      data = type.includes('json') ? JSON.parse(init.body) : init.body
    } else {
      // Let the browser encode multipart bodies, then hand the bytes over unchanged.
      const encoded = new Response(init.body)
      const type = encoded.headers.get('content-type')
      if (type) headers['content-type'] = type
      data = await blobToBase64(await encoded.blob())
      dataType = 'file'
    }
    headers['content-type'] ??= 'application/octet-stream'
  }
  // Android's bridge matches this header name case-sensitively in places.
  if (headers['content-type']) {
    headers['Content-Type'] = headers['content-type']
    delete headers['content-type']
  }
  const call = CapacitorHttp.request({ url, method: init.method ?? 'GET', headers, data, dataType, responseType: 'blob', connectTimeout: 30_000, readTimeout: 600_000 })
  const aborted = new Promise<never>((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }))
  let res
  try {
    res = await Promise.race([call, aborted])
  } catch (e) {
    if (init.signal?.aborted) throw e
    throw new Error(`Could not reach ${hostOf(url)}. Check your internet connection.`)
  }
  return new Response(decodeNative(res.data, res.status, header(res.headers, 'content-type')), { status: res.status >= 200 && res.status <= 599 ? res.status : 502, headers: res.headers })
}

/** The bridge gives parsed objects for JSON, text for errors, and base64 for everything else. */
export function decodeNative(data: unknown, status: number, type = ''): BodyInit | null {
  if (status === 204 || status === 304) return null
  if (data == null) return ''
  if (typeof data !== 'string') return JSON.stringify(data)
  if (status >= 400 || type.includes('json')) return data
  try {
    return base64ToBytes(data)
  } catch {
    return data
  }
}

const header = (h: Record<string, string>, name: string) => Object.entries(h ?? {}).find(([k]) => k.toLowerCase() === name)?.[1]
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname
  } catch {
    return 'the provider'
  }
}

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function ensureOk(res: Response, provider: string): Promise<Response> {
  if (res.ok) return res
  const body = await res.text().catch(() => '')
  throw new HttpError(describeHttpError(provider, res.status, body), res.status)
}

export function describeHttpError(provider: string, status: number, body: string): string {
  let detail = body
  try {
    const j = JSON.parse(body)
    const first = Array.isArray(j) ? j[0] : j
    const e = first?.error ?? first?.detail ?? first?.message ?? first
    detail = typeof e === 'string' ? e : (e?.metadata?.raw ?? e?.message ?? JSON.stringify(e))
    if (typeof detail !== 'string') detail = JSON.stringify(detail)
  } catch {
    if (/^\s*</.test(body)) detail = ''
  }
  detail = detail.slice(0, 600)
  const lead =
    status === 401 || status === 403
      ? `${provider} rejected this API key or its permissions.`
      : status === 402
        ? `Your ${provider} account is out of credit.`
        : status === 429
          ? `${provider} is limiting requests, or your account is out of credit.`
          : `${provider} returned an error (${status}).`
  return detail ? `${lead} ${detail}` : lead
}
