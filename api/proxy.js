// Optional relay for the hosted web version. Some AI providers refuse calls made
// straight from a browser page; this forwards those calls. The desktop and phone
// apps never use it. Keys pass through in memory only.
import { isRelayTarget, relay } from '../shared/relay-hosts.js'

export const config = { runtime: 'edge' }

export default async function handler(request) {
  const target = new URL(request.url).searchParams.get('url') ?? ''
  // A custom header can't be sent cross-site without a CORS preflight, which we never grant.
  if (request.headers.get('x-asaf-relay') !== '1') return new Response('Forbidden', { status: 403 })
  if (!isRelayTarget(target)) return Response.json({ error: { message: 'This address is not on the relay list.' } }, { status: 403 })
  return relay(request, target)
}
