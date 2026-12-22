export const uid = () => crypto.randomUUID()

export function blobToBase64(blob: Blob): Promise<string> {
  return blobToDataUrl(blob).then((u) => u.slice(u.indexOf(',') + 1))
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export const base64ToBlob = (b64: string, type: string) => new Blob([base64ToBytes(b64)], { type })

/** Wrap raw 16-bit mono PCM in a WAV header so browsers can play it. */
export function pcmToWav(pcm: Uint8Array<ArrayBuffer>, sampleRate: number): Blob {
  const h = new DataView(new ArrayBuffer(44))
  const str = (o: number, s: string) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  h.setUint32(4, 36 + pcm.length, true)
  str(8, 'WAVEfmt ')
  h.setUint32(16, 16, true)
  h.setUint16(20, 1, true)
  h.setUint16(22, 1, true)
  h.setUint32(24, sampleRate, true)
  h.setUint32(28, sampleRate * 2, true)
  h.setUint16(32, 2, true)
  h.setUint16(34, 16, true)
  str(36, 'data')
  h.setUint32(40, pcm.length, true)
  return new Blob([h.buffer as ArrayBuffer, pcm], { type: 'audio/wav' })
}

export const extForType = (type: string) => {
  const t = type.split(';')[0]
  const known: Record<string, string> = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'audio/mpeg': 'mp3', 'audio/x-wav': 'wav', 'audio/mp4': 'm4a', 'video/quicktime': 'mov', 'text/plain': 'txt' }
  return known[t] ?? t.split('/')[1] ?? 'bin'
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    const stop = () => {
      clearTimeout(t)
      reject(signal!.reason)
    }
    signal?.addEventListener('abort', stop, { once: true })
  })

export const isAbort = (e: unknown) => e instanceof Error && (e.name === 'AbortError' || e.name === 'APIUserAbortError')
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
