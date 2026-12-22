import { Capacitor } from '@capacitor/core'

interface DesktopBridge {
  loadSecrets(): Promise<{ data: string | null; encrypted: boolean }>
  saveSecrets(json: string): Promise<{ encrypted: boolean }>
}
declare global {
  interface Window {
    asafDesktop?: DesktopBridge
  }
}

export type Platform = 'desktop' | 'ios' | 'android' | 'web'
export const platform: Platform = globalThis.window?.asafDesktop ? 'desktop' : (Capacitor.getPlatform() as Platform)
export const isNative = platform === 'ios' || platform === 'android'
