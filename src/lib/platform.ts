import { Capacitor } from '@capacitor/core'

interface DesktopBridge {
  loadSecrets(): Promise<{ data: string | null; encrypted: boolean }>
  saveSecrets(json: string): Promise<{ encrypted: boolean }>
  ws(method: string, ...args: unknown[]): Promise<{ ok?: any; error?: string }>
  onWs(fn: (e: { type: 'data' | 'exit' | 'line' | 'noise'; key: string; data?: string }) => void): () => void
}
declare global {
  interface Window {
    asafDesktop?: DesktopBridge
  }
}

export type Platform = 'desktop' | 'ios' | 'android' | 'web'
export const platform: Platform = globalThis.window?.asafDesktop ? 'desktop' : (Capacitor.getPlatform() as Platform)
export const isNative = platform === 'ios' || platform === 'android'

/** Call the desktop workspace. */
export async function desk<T>(method: string, ...args: unknown[]): Promise<T> {
  const r = await window.asafDesktop!.ws(method, ...args)
  if (r.error !== undefined) throw new Error(r.error)
  return r.ok as T
}
