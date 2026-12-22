import { ALL_FORMATS, AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, canEncodeAudio, CanvasSource, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec, Input, Mp4OutputFormat, Output, QUALITY_HIGH, VideoSampleSink, WebMOutputFormat, type InputAudioTrack, type InputVideoTrack, type VideoSample } from 'mediabunny'
import { registerAacEncoder } from '@mediabunny/aac-encoder'
import type { Attachment } from '../providers/types'
import { blobToBase64, pcmToWav, uid } from '../lib/util'
import { clipLength, frameSize, planLength, type Caption, type Clip, type Plan, type SourceInfo } from './plan'

/** Reads, looks at, listens to and renders video on this device, with its own video hardware. */
export interface Opened {
  info: SourceInfo
  video: InputVideoTrack | null
  audio: InputAudioTrack | null
  close(): void
}

export async function openMedia(file: Blob, name: string): Promise<Opened> {
  if (typeof VideoDecoder === 'undefined') throw new Error('This device is too old to edit video. It needs iOS 17, Android 10 with an up-to-date WebView, or a recent browser.')
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()])
    if (!video && !audio) throw new Error('no tracks')
    if (video && !(await video.canDecode())) throw new Error(`This device cannot read the video format of ${name}. On an iPhone, set Camera > Formats to Most Compatible, or export it as MP4 first.`)
    const hears = !!audio && (await audio.canDecode())
    return {
      info: { name, kind: video ? 'video' : 'audio', duration: await input.computeDuration(), width: video ? await video.getDisplayWidth() : 0, height: video ? await video.getDisplayHeight() : 0, sound: hears },
      video,
      audio: hears ? audio : null,
      close: () => input.dispose(),
    }
  } catch (e) {
    input.dispose()
    if (/cannot read/.test((e as Error).message)) throw e
    throw new Error(`${name} could not be opened as a video or sound file.`)
  }
}

const canvas = (w: number, h: number) => {
  const c = new OffscreenCanvas(w, h)
  return { c, g: c.getContext('2d', { alpha: false })! }
}
export const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`

/** Frames laid out in a grid with their times written on, so a model can see a lot in one picture. */
export async function contactSheets(m: Opened, times: number[]): Promise<Attachment[]> {
  if (!m.video) throw new Error('This file has no picture.')
  const cols = 3
  const per = 9
  const tall = m.info.height > m.info.width
  const w = tall ? 300 : 460
  const h = Math.round((w * m.info.height) / m.info.width)
  const sorted = [...new Set(times.map((t) => Math.min(Math.max(0, t), Math.max(0, m.info.duration - 0.05))))].sort((a, b) => a - b).slice(0, 36)
  const out: Attachment[] = []
  let sheet = canvas(1, 1)
  let i = 0
  for await (const s of new VideoSampleSink(m.video).samplesAtTimestamps(sorted)) {
    const at = i % per
    if (!at) {
      const n = Math.min(per, sorted.length - i)
      sheet = canvas(w * Math.min(cols, n), h * Math.ceil(n / cols))
    }
    const x = (at % cols) * w
    const y = Math.floor(at / cols) * h
    s?.draw(sheet.g, x, y, w, h)
    s?.close()
    const label = clock(sorted[i])
    sheet.g.font = '600 22px system-ui, sans-serif'
    sheet.g.fillStyle = 'rgb(0 0 0 / 0.75)'
    sheet.g.fillRect(x, y, sheet.g.measureText(label).width + 16, 32)
    sheet.g.fillStyle = '#fff'
    sheet.g.fillText(label, x + 8, y + 23)
    i++
    if (i % per === 0 || i === sorted.length) out.push({ id: uid(), name: `frames ${clock(sorted[i - 1 - at])} to ${label}.jpg`, type: 'image/jpeg', data: await blobToBase64(await sheet.c.convertToBlob({ type: 'image/jpeg', quality: 0.8 })) })
  }
  return out
}

/** Loudness every tenth of a second, in decibels. */
export async function loudness(m: Opened, signal?: AbortSignal): Promise<number[]> {
  if (!m.audio) throw new Error('This file has no sound that can be read.')
  const sum: number[] = []
  const count: number[] = []
  for await (const { buffer, timestamp } of new AudioBufferSink(m.audio).buffers()) {
    signal?.throwIfAborted()
    const d = buffer.getChannelData(0)
    for (let i = 0; i < d.length; i++) {
      const k = Math.floor((timestamp + i / buffer.sampleRate) * 10)
      if (k < 0) continue
      sum[k] = (sum[k] ?? 0) + d[i] * d[i]
      count[k] = (count[k] ?? 0) + 1
    }
  }
  return Array.from(sum, (v, i) => (count[i] ? Math.max(-90, 10 * Math.log10(v / count[i] + 1e-9)) : -90))
}

/** Stretches with no speech or other clear sound, judged against how loud this recording is. */
export function quietParts(db: number[], min = 0.5): { start: number; end: number }[] {
  const sorted = [...db].sort((a, b) => a - b)
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? -90
  const floor = sorted[Math.floor(sorted.length * 0.1)] ?? -90
  const limit = Math.max(-60, Math.min(loud - 14, floor + (loud - floor) * 0.35))
  const out: { start: number; end: number }[] = []
  let from = -1
  for (let i = 0; i <= db.length; i++) {
    const quiet = i < db.length && db[i] < limit
    if (quiet && from < 0) from = i
    if (!quiet && from >= 0) {
      if ((i - from) / 10 >= min) out.push({ start: from / 10, end: i / 10 })
      from = -1
    }
  }
  return out
}

/** 16 kHz mono sound for speech recognition, in pieces small enough to upload. */
export async function* speechPieces(m: Opened, seconds = 600): AsyncGenerator<{ at: number; wav: Blob }> {
  if (!m.audio) throw new Error('This file has no sound that can be read.')
  for (let at = 0; at < m.info.duration; at += seconds) {
    const len = Math.min(seconds, m.info.duration - at)
    const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(len * 16000)), 16000)
    for await (const b of new AudioBufferSink(m.audio).buffers(at, at + len)) place(ctx, ctx.destination, b.buffer, b.timestamp - at, 1)
    const d = (await ctx.startRendering()).getChannelData(0)
    const pcm = new Int16Array(d.length)
    for (let i = 0; i < d.length; i++) pcm[i] = Math.max(-1, Math.min(1, d[i])) * 32767
    yield { at, wav: pcmToWav(new Uint8Array(pcm.buffer), 16000) }
  }
}

function place(ctx: OfflineAudioContext, to: AudioNode, buffer: AudioBuffer, when: number, speed: number) {
  const n = ctx.createBufferSource()
  n.buffer = buffer
  n.playbackRate.value = speed
  n.connect(to)
  // A piece that began before this window starts part of the way in.
  if (when >= 0) n.start(when)
  else if (-when * speed < buffer.duration) n.start(0, -when * speed)
}

const RATE = 48000
const STEP = 5

export async function render(plan: Plan, media: Opened[], o: { signal: AbortSignal; onProgress(part: number): void }): Promise<Blob> {
  const infos = media.map((m) => m.info)
  const { w, h } = frameSize(plan, infos)
  const total = planLength(plan)
  const fps = await pickFps(plan, media)
  const sound = plan.clips.some((c) => media[c.source - 1].audio && c.volume! > 0) || !!plan.music

  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1', 'vp8'], { width: w, height: h, quality: QUALITY_HIGH })
  if (!codec) throw new Error('This device cannot make video at this size. Try 720.')
  const mp4 = codec !== 'vp8' && codec !== 'vp9'
  if (mp4 && sound && !(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: RATE }))) {
    ;(globalThis as any)[Symbol.for('@mediabunny/aac-encoder:workerUrl')] = new URL(`${import.meta.env.BASE_URL}aac-worker.js`, location.href).href
    registerAacEncoder()
  }
  const audioCodec = sound ? await getFirstEncodableAudioCodec(mp4 ? ['aac', 'mp3', 'opus'] : ['opus'], { numberOfChannels: 2, sampleRate: RATE }) : null
  const target = new BufferTarget()
  const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(), target })
  const { c, g } = canvas(w, h)
  const video = new CanvasSource(c, { codec, quality: QUALITY_HIGH })
  output.addVideoTrack(video, { frameRate: fps })
  const audio = audioCodec ? new AudioBufferSource({ codec: audioCodec, quality: QUALITY_HIGH }) : null
  if (audio) output.addAudioTrack(audio)
  await output.start()
  try {
    let heard = 0
    let frame = 0
    let at = 0
    for (const clip of plan.clips) {
      const len = clipLength(clip)
      const until = Math.max(frame + 1, Math.round((at + len) * fps))
      const first = frame
      const times = Array.from({ length: until - first }, (_, i) => clip.start + Math.min(clip.end - clip.start - 0.001, Math.max(0, (first + i) / fps - at) * clip.speed!))
      let last: VideoSample | null = null
      for await (const s of new VideoSampleSink(media[clip.source - 1].video!).samplesAtTimestamps(times)) {
        if (o.signal.aborted) {
          s?.close()
          throw o.signal.reason
        }
        const t = frame / fps
        // Sound goes in a little ahead so the file is well woven together.
        while (audio && heard < total && heard <= t) {
          await audio.add(await soundAt(plan, media, heard, Math.min(STEP, total - heard)))
          heard += STEP
        }
        if (s) {
          last?.close()
          last = s
        }
        g.fillStyle = '#000'
        g.fillRect(0, 0, w, h)
        const into = t - at
        const fade = Math.min(1, clip.fade_in ? into / clip.fade_in : 1, clip.fade_out ? (len - into) / clip.fade_out : 1)
        if (last) drawClip(g, last, clip, w, h, Math.max(0, fade))
        for (const cap of plan.captions ?? []) if (t >= cap.start && t < cap.end) drawCaption(g, cap, w, h)
        await video.add(t, 1 / fps)
        frame++
        if (frame % 10 === 0) o.onProgress(Math.min(0.99, frame / fps / total))
      }
      last?.close()
      at += len
    }
    while (audio && heard < total) {
      await audio.add(await soundAt(plan, media, heard, Math.min(STEP, total - heard)))
      heard += STEP
    }
    await output.finalize()
  } catch (e) {
    await output.cancel().catch(() => {})
    throw e
  }
  return new Blob([target.buffer!], { type: mp4 ? 'video/mp4' : 'video/webm' })
}

async function pickFps(plan: Plan, media: Opened[]) {
  const stats = await media[plan.clips[0].source - 1].video!.computePacketStats(120)
  const f = stats.averagePacketRate
  return f > 45 ? 60 : f > 27 ? 30 : f > 24.5 ? 25 : f > 20 ? 24 : 30
}

function drawClip(g: OffscreenCanvasRenderingContext2D, s: VideoSample, c: Clip, w: number, h: number, alpha: number) {
  const turned = c.rotate! % 180 !== 0
  const sw = turned ? s.displayHeight : s.displayWidth
  const sh = turned ? s.displayWidth : s.displayHeight
  const paint = (scale: number, extra = '') => {
    const dw = sw * scale
    const dh = sh * scale
    // Keep the focus point as close to the middle as the edges allow.
    const place = (size: number, box: number, focus: number) => (size <= box ? (box - size) / 2 : Math.min(0, Math.max(box - size, box / 2 - focus * size)))
    g.save()
    g.globalAlpha = alpha
    g.translate(place(dw, w, c.focus_x!) + dw / 2, place(dh, h, c.focus_y!) + dh / 2)
    g.rotate((c.rotate! * Math.PI) / 180)
    if ('filter' in g) g.filter = `${css(c)} ${extra}`.trim() || 'none'
    s.draw(g, -(turned ? dh : dw) / 2, -(turned ? dw : dh) / 2, turned ? dh : dw, turned ? dw : dh)
    g.restore()
  }
  const cover = Math.max(w / sw, h / sh)
  const contain = Math.min(w / sw, h / sh)
  if (c.fit === 'blur' && cover > contain * 1.01) {
    paint(cover * 1.1, `blur(${Math.round(w / 40)}px)`)
    g.fillStyle = 'rgb(0 0 0 / 0.35)'
    g.fillRect(0, 0, w, h)
  }
  paint((c.fit === 'fill' ? cover : contain) * c.zoom!)
  tint(g, c, w, h, alpha)
}

const css = (c: Clip) => {
  const l = c.look!
  return [l.brightness !== 1 && `brightness(${l.brightness})`, l.contrast !== 1 && `contrast(${l.contrast})`, l.saturation !== 1 && `saturate(${l.saturation})`].filter(Boolean).join(' ')
}

/** Warmth, plus stand-ins for the filters Safari's canvas lacks. */
function tint(g: OffscreenCanvasRenderingContext2D, c: Clip, w: number, h: number, alpha: number) {
  const l = c.look!
  const wash = (mode: GlobalCompositeOperation, colour: string, a: number) => {
    if (a <= 0.004) return
    g.save()
    g.globalCompositeOperation = mode
    g.globalAlpha = Math.min(1, a) * alpha
    g.fillStyle = colour
    g.fillRect(0, 0, w, h)
    g.restore()
  }
  if (l.warmth) wash('soft-light', l.warmth > 0 ? '#ff8a1f' : '#1f7bff', Math.abs(l.warmth) * 0.6)
  if ('filter' in g) return
  if (l.brightness! > 1) wash('color-dodge', '#fff', (l.brightness! - 1) * 0.35)
  if (l.brightness! < 1) wash('multiply', '#000', 1 - l.brightness!)
  if (l.contrast! > 1) wash('overlay', '#808080', (l.contrast! - 1) * 0.8)
  if (l.contrast! < 1) wash('source-over', '#808080', 1 - l.contrast!)
  if (l.saturation! < 1) wash('saturation', '#808080', 1 - l.saturation!)
  if (l.saturation! > 1) wash('saturation', '#f00', (l.saturation! - 1) * 0.35)
}

function drawCaption(g: OffscreenCanvasRenderingContext2D, c: Caption, w: number, h: number) {
  const size = Math.round(Math.min(w, h) * { small: 0.042, medium: 0.058, large: 0.085 }[c.size!])
  g.save()
  g.font = `700 ${size}px "Hanken Grotesk Variable", system-ui, sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const lines: string[] = []
  for (const para of c.text.split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word
      if (line && g.measureText(next).width > w * 0.86) {
        lines.push(line)
        line = word
      } else line = next
    }
    lines.push(line)
  }
  const lh = size * 1.25
  const block = lines.length * lh
  // Phone apps cover the bottom of tall videos with buttons, so sit higher there.
  const edge = h * (h > w ? 0.16 : 0.07)
  let y = (c.position === 'top' ? edge : c.position === 'middle' ? (h - block) / 2 : h - edge - block) + lh / 2
  for (const line of lines) {
    if (c.box !== 'none') {
      const tw = g.measureText(line).width + size * 0.8
      g.fillStyle = c.box!
      g.beginPath()
      g.roundRect((w - tw) / 2, y - lh / 2, tw, lh + 1, size * 0.2)
      g.fill()
    } else {
      g.lineJoin = 'round'
      g.lineWidth = size * 0.16
      g.strokeStyle = 'rgb(0 0 0 / 0.85)'
      g.strokeText(line, w / 2, y)
    }
    g.fillStyle = c.color!
    g.fillText(line, w / 2, y)
    y += lh
  }
  g.restore()
}

/** The mixed sound for one stretch of the result. */
async function soundAt(plan: Plan, media: Opened[], from: number, len: number): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.round(len * RATE)), RATE)
  let at = 0
  for (const c of plan.clips) {
    const dur = clipLength(c)
    const start = at
    at += dur
    const track = media[c.source - 1].audio
    if (!track || !c.volume || start >= from + len || at <= from) continue
    const gain = ctx.createGain()
    gain.connect(ctx.destination)
    // Tiny ramps at each cut stop clicks.
    const up = Math.max(0.008, c.fade_in!)
    const down = Math.max(0.008, c.fade_out!)
    const level = (t: number) => c.volume! * Math.max(0, Math.min(1, (t - start) / up, (at - t) / down))
    gain.gain.setValueAtTime(level(from), 0)
    for (const t of [start, start + up, at - down, at].filter((t) => t > from && t < from + len).sort((a, b) => a - b)) gain.gain.linearRampToValueAtTime(level(t), t - from)
    gain.gain.linearRampToValueAtTime(level(from + len), len)
    const a = c.start + Math.max(0, from - start) * c.speed!
    const b = Math.min(c.end, c.start + (from + len - start) * c.speed!)
    for await (const piece of new AudioBufferSink(track).buffers(a, b)) place(ctx, gain, piece.buffer, start - from + (piece.timestamp - c.start) / c.speed!, c.speed!)
  }
  if (plan.music) {
    const m = media[plan.music.source - 1]
    const total = planLength(plan)
    const loop = Math.max(0.5, m.info.duration - plan.music.start!)
    const gain = ctx.createGain()
    gain.connect(ctx.destination)
    const level = (t: number) => plan.music!.volume! * Math.max(0, Math.min(1, (total - t) / Math.min(2, total / 4)))
    gain.gain.setValueAtTime(level(from), 0)
    gain.gain.linearRampToValueAtTime(level(from + len), len)
    for (let n = Math.floor(from / loop); n * loop < from + len; n++) {
      const base = n * loop
      const a = plan.music.start! + Math.max(0, from - base)
      for await (const p of new AudioBufferSink(m.audio!).buffers(a, plan.music.start! + Math.min(loop, from + len - base))) place(ctx, gain, p.buffer, base - from + p.timestamp - plan.music.start!, 1)
    }
  }
  return ctx.startRendering()
}
