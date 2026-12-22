// Hosts the web version's relay (/api/proxy) may forward to. Keeping this to a
// fixed list stops a deployed copy of Asaf from being used as an open proxy.
export const RELAY_HOSTS = [
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'openrouter.ai',
  'api.deepseek.com',
  'api.mistral.ai',
  'api.groq.com',
  'api.together.xyz',
  'api.fireworks.ai',
  'api.perplexity.ai',
  'api.moonshot.ai',
  'api.z.ai',
  'dashscope-intl.aliyuncs.com',
  'api.cerebras.ai',
  'api.cohere.ai',
  'api.elevenlabs.io',
  'api.dev.runwayml.com',
  'api.replicate.com',
]
// Any subdomain of these is allowed too (result files are served from CDNs).
export const RELAY_SUFFIXES = ['.x.ai', '.fal.run', '.fal.ai', '.fal.media', 'fal.media', 'replicate.delivery', '.replicate.delivery']

export function isRelayTarget(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
  // Git itself, but nothing else on github.com.
  if (url.hostname === 'github.com') return /^\/[\w-]+\/[\w.-]+\/(info\/refs|git-upload-pack|git-receive-pack)$/.test(url.pathname)
  return RELAY_HOSTS.includes(url.hostname) || RELAY_SUFFIXES.some((s) => (s.startsWith('.') ? url.hostname.endsWith(s) : url.hostname === s))
}

const DROP_REQUEST = /^(host|origin|referer|cookie|connection|content-length|accept-encoding|x-asaf-relay|x-forwarded-.*|x-real-ip|x-vercel-.*|forwarded|via|sec-.*)$/i
const DROP_RESPONSE = /^(content-encoding|content-length|transfer-encoding|connection|set-cookie|access-control-.*|content-security-policy|strict-transport-security)$/i

/** Forward a request upstream and stream the answer back. Nothing is logged or stored. */
export async function relay(request, target, fetchImpl = fetch) {
  const headers = new Headers()
  request.headers.forEach((v, k) => {
    if (!DROP_REQUEST.test(k)) headers.set(k, v)
  })
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
  try {
    const upstream = await fetchImpl(target, {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      signal: request.signal,
    })
    const out = new Headers()
    upstream.headers.forEach((v, k) => {
      if (!DROP_RESPONSE.test(k)) out.set(k, v)
    })
    out.set('x-asaf-relay', '1')
    out.set('cache-control', 'no-store')
    return new Response(upstream.body, { status: upstream.status, headers: out })
  } catch (e) {
    return Response.json({ error: { message: `Could not reach ${new URL(target).hostname}: ${e?.message ?? e}` } }, { status: 502, headers: { 'x-asaf-relay': '1' } })
  }
}
