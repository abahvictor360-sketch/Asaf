import { registerPlugin } from '@capacitor/core'
import { desk, isNative, platform } from './platform'

/** Phone abilities: android/…/Device.java and ios/…/Device.swift. */
export interface DevicePlugin {
  /** Keep the app running while work goes on, even when it is not on screen. */
  work(o: { on: boolean }): Promise<void>
  notify(o: { title: string; text: string }): Promise<void>
  open(o: { url: string }): Promise<void>
  openApp(o: { name: string }): Promise<{ name: string }>
  setAlarm(o: { hour: number; minute: number; label: string; days: number[] }): Promise<void>
  setTimer(o: { seconds: number; label: string }): Promise<void>
  addEvent(o: { title: string; start: number; end: number; location: string; notes: string; allDay: boolean }): Promise<{ saved?: boolean }>
  addReminder(o: { title: string; due?: number; notes: string }): Promise<void>
}
export const Device = registerPlugin<DevicePlugin>('Device')

let count = 0
let timer: ReturnType<typeof setTimeout> | undefined
const tell = (on: boolean) => {
  const quiet = () => {}
  if (platform === 'desktop') void desk('working', on).catch(quiet)
  else if (isNative) void Device.work({ on }).catch(quiet)
}
export const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

/** Call when work starts, and the returned function when it ends. */
export function working(): () => void {
  if (!count++) {
    if (timer) clearTimeout(timer)
    else tell(true)
    timer = undefined
  }
  let ended = false
  return () => {
    if (ended) return
    ended = true
    if (--count) return
    notifyAway('Asaf has finished', 'Open the app to see the result.')
    // One piece of work often leads straight to the next.
    timer = setTimeout(() => ((timer = undefined), tell(false)), 1500)
  }
}

/** A notification, only if the person is not looking at the app. */
export function notifyAway(title: string, text: string) {
  if (platform === 'desktop') void desk('notify', title, text).catch(() => {})
  else if (isNative && hidden()) void Device.notify({ title, text }).catch(() => {})
}

/** Phones only let the app on screen open other apps, so wait for the person to come back. */
export async function whenVisible(signal?: AbortSignal): Promise<void> {
  if (!hidden()) return
  await new Promise<void>((ok, no) => {
    const end = () => {
      document.removeEventListener('visibilitychange', look)
      signal?.removeEventListener('abort', stop)
    }
    const look = () => !hidden() && (end(), ok())
    const stop = () => (end(), no(signal!.reason))
    document.addEventListener('visibilitychange', look)
    signal?.addEventListener('abort', stop)
  })
}
