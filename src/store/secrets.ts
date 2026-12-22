import { SecureStorage } from '@aparajita/capacitor-secure-storage'
import { isNative, platform } from '../lib/platform'
import { db } from './db'

/**
 * API keys stay on this device.
 *  iPhone/iPad: Keychain · Android: encrypted with a Keystore key
 *  Desktop: encrypted with a key held by the operating system
 *  Web: this browser's own storage, which is NOT encrypted. Settings says so.
 */
const NAME = 'asaf-keys'
export type Keys = Record<string, string>
export let keysEncrypted = platform !== 'web'

export async function loadKeys(): Promise<Keys> {
  if (window.asafDesktop) {
    const { data, encrypted } = await window.asafDesktop.loadSecrets()
    keysEncrypted = encrypted
    return data ? JSON.parse(data) : {}
  }
  if (isNative) return ((await SecureStorage.get(NAME)) as Keys | null) ?? {}
  return ((await (await db).get('kv', NAME)) as Keys) ?? {}
}

export async function saveKeys(keys: Keys): Promise<void> {
  if (window.asafDesktop) keysEncrypted = (await window.asafDesktop.saveSecrets(JSON.stringify(keys))).encrypted
  else if (isNative) await SecureStorage.set(NAME, keys)
  else await (await db).put('kv', keys, NAME)
}
