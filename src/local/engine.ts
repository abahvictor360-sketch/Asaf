import { CacheManager, LoggerWithoutDebug, Wllama } from '@wllama/wllama'
import wasm from '@wllama/wllama/esm/wasm/wllama.wasm?url'
import older from '@wllama/wllama-compat/wasm/wllama.wasm?url'
import { errorText } from '../lib/util'
import { roomFor, type LocalModel } from './models'

/** llama.cpp in WebAssembly. It uses the graphics chip when the device lets apps do so. */
class Cache extends CacheManager {
  /** Also clears what an unfinished download left behind. */
  async drop(name: string) {
    await this.deleteMany((f) => f.name === name)
  }
}
export const cache = new Cache()

const make = () => {
  const w = new Wllama({ default: wasm }, { cacheManager: cache, allowOffline: true, logger: LoggerWithoutDebug })
  // Safari needs a second build. Both come with the app, never from another website.
  w.setCompat({ wasm: older })
  return w
}
/** Fetch the engine this device will use, so that it is there without the internet. */
export async function warm() {
  const res = await fetch(make().getWorkerResources().wasmPath)
  if (!res.ok) throw new Error('The offline engine could not be downloaded.')
  await res.arrayBuffer()
}

let now: { id: string; w: Wllama; room: number } | undefined
let line: Promise<unknown> = Promise.resolve()
let idle: ReturnType<typeof setTimeout> | undefined
/** One thing at a time: the engine holds a single model and answers one request. */
export function inLine<T>(fn: () => Promise<T>): Promise<T> {
  clearTimeout(idle)
  const next = line.then(fn, fn).finally(() => {
    clearTimeout(idle)
    // Give the memory back when nobody has used the model for a while.
    idle = setTimeout(() => void inLine(async () => close()), 10 * 60_000)
  })
  line = next.catch(() => {})
  return next
}
async function close() {
  clearTimeout(idle)
  const w = now?.w
  now = undefined
  await w?.exit().catch(() => {})
}
export const unload = (id: string) => inLine(async () => (now?.id === id ? close() : undefined))
/** After a crash inside the engine the next request must start it again. */
export const reset = close

export async function load(m: LocalModel): Promise<{ w: Wllama; room: number }> {
  if (now?.id === m.id && now.w.isModelLoaded()) return now
  await close()
  const blobs: Blob[] = []
  for (const f of m.files) {
    const b = await cache.open(f)
    if (!b) throw new Error(`${m.name} is no longer on this device. Remove it in Settings and download it again.`)
    blobs.push(b)
  }
  const full = roomFor()
  const tries = [{ n_ctx: full }, { n_ctx: 4096 }, { n_ctx: 4096, n_gpu_layers: 0 }]
  let why = ''
  for (const t of tries) {
    const w = make()
    try {
      await w.loadModel(blobs, { ...t, n_parallel: 1, jinja: true })
      const info = w.getLoadedContextInfo()
      now = { id: m.id, w, room: Math.min(info.n_ctx, info.n_ctx_train || info.n_ctx) }
      return now
    } catch (e) {
      why = errorText(e)
      await w.exit().catch(() => {})
      if (/architecture|not support/i.test(why)) break
    }
  }
  throw new Error(`${m.name} could not start on this device. It may need more memory than is free, or be a kind Asaf does not know yet. Close other apps, or try a smaller model. (${why})`)
}
