import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import type { Attachment } from '../providers/types'
import { isNative } from './platform'
import { base64ToBlob, blobToBase64, uid } from './util'

/** Save to the device: a download on computers, the share sheet on phones and tablets. */
export async function saveFile(name: string, blob: Blob): Promise<void> {
  if (isNative) {
    // In pieces, because a long video does not fit through the bridge at once.
    const STEP = 3_000_000
    const at = { path: name, directory: Directory.Cache }
    await Filesystem.writeFile({ ...at, data: await blobToBase64(blob.slice(0, STEP)) })
    for (let i = STEP; i < blob.size; i += STEP) await Filesystem.appendFile({ ...at, data: await blobToBase64(blob.slice(i, i + STEP)) })
    const { uri } = await Filesystem.getUri(at)
    await Share.share({ files: [uri] }).catch((e) => {
      if (!/cancel/i.test(String(e?.message))) throw e
    })
    return
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

const MAX_SIDE = 2048

export async function toAttachment(file: File): Promise<Attachment> {
  const base = { id: uid(), name: file.name }
  if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') {
    const blob = await shrink(file)
    return { ...base, type: blob.type, data: await blobToBase64(blob) }
  }
  if (file.type === 'application/pdf') {
    if (file.size > 20e6) throw new Error(`${file.name} is larger than 20 MB.`)
    return { ...base, type: file.type, data: await blobToBase64(file) }
  }
  if (file.size > 1e6) throw new Error(`${file.name} is too large to read as text (1 MB limit).`)
  const text = await file.text()
  if (text.includes('\0') || text.includes('\ufffd')) throw new Error(`Asaf can attach pictures, PDFs and text files. ${file.name} is something else.`)
  return { ...base, type: 'text/plain', data: text }
}

/** Phone photos are far bigger than models use, so scale them down before sending. */
async function shrink(file: File): Promise<Blob> {
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(file)
  } catch {
    throw new Error(`This device cannot open ${file.name}.`)
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height))
  if (scale === 1 && file.size < 1.5e6 && /png|jpeg|webp|gif/.test(file.type)) return file
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * scale)
  c.height = Math.round(bmp.height * scale)
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'
  g.fillRect(0, 0, c.width, c.height)
  g.drawImage(bmp, 0, 0, c.width, c.height)
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Could not read the picture.'))), 'image/jpeg', 0.88))
}

export async function zipProject(files: Record<string, string>): Promise<Blob> {
  const { zip, strToU8 } = await import('fflate')
  const entries: Record<string, Uint8Array> = {}
  for (const [p, c] of Object.entries(files)) {
    const bin = /^data:[^,]*;base64,(.*)$/s.exec(c)
    entries[p] = bin ? new Uint8Array(await base64ToBlob(bin[1], '').arrayBuffer()) : strToU8(c)
  }
  return new Promise((ok, no) => zip(entries, (e, d) => (e ? no(e) : ok(new Blob([d as Uint8Array<ArrayBuffer>], { type: 'application/zip' })))))
}

export const safeName = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40).toLowerCase() || 'asaf'
