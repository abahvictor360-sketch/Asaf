import { App } from '@capacitor/app'
import type { OAuthClientProvider, OAuthClientMetadata, StoredOAuthClientInformation, StoredOAuthTokens } from '@modelcontextprotocol/client'
import { desk, isNative, platform } from '../lib/platform'
import { useSettings } from '../store/settings'

/** Where a browser goes after someone signs in on a phone. The page hands over to the app; see public/signed-in.html. */
const BRIDGE = 'https://abahvictor360-sketch.github.io/Asaf/app/signed-in.html'

/** Something that hears the browser come back after signing in. */
export interface Return {
  url: string
  state: string
  answer: Promise<URLSearchParams>
  stop(): void
}
export async function listen(): Promise<Return> {
  const state = `${isNative ? 'app' : 'web'}.${crypto.randomUUID()}`
  let settle!: (p: URLSearchParams) => void
  const answer = new Promise<URLSearchParams>((ok) => (settle = ok))
  // Only the reply to this very request counts.
  const hear = (query: string) => {
    const p = new URLSearchParams(query)
    if (p.get('state') === state) settle(p)
  }
  if (platform === 'desktop') {
    const port = await desk<number>('signInStart')
    void desk<string>('signInWait').then(hear, () => {})
    return { url: `http://127.0.0.1:${port}/callback`, state, answer, stop: () => void desk('signInStop') }
  }
  if (isNative) {
    const sub = await App.addListener('appUrlOpen', ({ url }) => url.startsWith('com.asaf.app://signed-in') && hear(url.split('?')[1] ?? ''))
    return { url: BRIDGE, state, answer, stop: () => void sub.remove() }
  }
  const channel = new BroadcastChannel('asaf-signin')
  channel.onmessage = (e) => hear(String(e.data))
  return { url: new URL('signed-in.html', document.baseURI).href, state, answer, stop: () => channel.close() }
}

export const loginId = (id: string) => `ext:${id}:login`
interface Saved {
  client?: StoredOAuthClientInformation
  tokens?: StoredOAuthTokens
}

/** Keeps one extension signed in. Without a Return it can renew a sign-in, but not start one. */
export class Login implements OAuthClientProvider {
  private saved: Saved = {}
  private verifier = ''
  /** The page to sign in on, once the server has said where. */
  page?: string
  constructor(private id: string, private back?: Return) {
    // A new sign-in starts clean, because the address to come back to may have changed.
    if (!back) this.saved = JSON.parse(useSettings.getState().keys[loginId(id)] ?? '{}')
  }
  get redirectUrl() {
    return this.back?.url ?? 'http://127.0.0.1/callback'
  }
  get clientMetadata(): OAuthClientMetadata {
    return { client_name: 'Asaf', redirect_uris: [this.redirectUrl], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }
  }
  state = () => this.back?.state ?? ''
  clientInformation = () => this.saved.client
  saveClientInformation = (client: StoredOAuthClientInformation) => void (this.saved.client = client)
  tokens = () => this.saved.tokens
  async saveTokens(tokens: StoredOAuthTokens) {
    this.saved.tokens = tokens
    await useSettings.getState().setKey(loginId(this.id), JSON.stringify(this.saved))
  }
  redirectToAuthorization = (url: URL) => {
    if (!/^https:$|^http:$/.test(url.protocol)) throw new Error('This server gave an unsafe sign-in address.')
    this.page = url.href
  }
  saveCodeVerifier = (v: string) => void (this.verifier = v)
  codeVerifier = () => this.verifier
}
