import { blobToDataUrl } from '../../lib/util'
import { JobFailed, type Ctx, type Field, type MediaAdapter, type MediaModel, type MediaTask } from '../types'
import { postJson, select } from './common'

const auth = (ctx: Ctx) => ({ Authorization: `Bearer ${ctx.key}`, 'X-Runway-Version': '2024-11-06' })
const PATHS: Record<string, MediaTask> = { text_to_image: 'image', text_to_video: 'video', image_to_video: 'image-to-video', video_to_video: 'video-edit' }
const pathFor = (task: MediaTask) => Object.keys(PATHS).find((k) => PATHS[k] === task)!

export const runwayMedia: MediaAdapter = {
  // Runway publishes every model with its accepted settings, so new ones appear without an app update.
  async models(ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/v1/model_catalog`, { headers: auth(ctx) })).json()
    const out: MediaModel[] = []
    for (const m of j.models as any[]) {
      const byName = new Map<string, MediaModel & { fields: Partial<Record<MediaTask, Field[]>> }>()
      for (const e of m.entries) {
        const task = PATHS[String(e.path).replace(/^.*\//, '')]
        if (!task || e.state !== 'available') continue
        const entry: MediaModel & { fields: Partial<Record<MediaTask, Field[]>> } = byName.get(e.requestName) ?? { id: e.requestName, name: m.name, provider: ctx.id, tasks: [], fields: {} }
        entry.tasks.push(task)
        entry.fields[task] = fieldsFrom(e.inputSchema, task)
        byName.set(e.requestName, entry)
      }
      out.push(...byName.values())
    }
    return out
  },
  async start({ task, model, prompt, inputs, options, signal }, ctx) {
    const body: Record<string, unknown> = { model: model.id }
    if (prompt) body.promptText = prompt
    if (options.ratio) body.ratio = options.ratio
    if (options.duration) body.duration = Number(options.duration)
    if (task === 'image-to-video') body.promptImage = await blobToDataUrl(inputs[0])
    if (task === 'video-edit') body[/^aleph/.test(model.id) ? 'videoUri' : 'promptVideo'] = await uploadVideo(ctx, inputs[0], signal)
    const j = await (await postJson(ctx, `${ctx.baseUrl}/v1/${pathFor(task)}`, auth(ctx), body, signal)).json()
    return { ref: { id: j.id, kind: task === 'image' ? 'image' : 'video' } }
  },
  async poll(ref, ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/v1/tasks/${ref.id}`, { headers: auth(ctx) })).json()
    if (j.status === 'SUCCEEDED') return { outputs: j.output.map((url: string) => ({ kind: ref.kind, url })) }
    if (j.status === 'FAILED' || j.status === 'CANCELLED') throw new JobFailed(j.failure ?? 'Runway cancelled this job.')
    return { progress: j.progress != null ? j.progress * 100 : undefined }
  },
}

function fieldsFrom(schema: any, task: MediaTask): Field[] {
  const p = schema?.properties ?? {}
  const out: Field[] = []
  const ratios: string[] = p.ratio?.enum ?? (task === 'video-edit' ? [] : ['1280:720', '720:1280'])
  if (ratios.length) out.push(select('ratio', 'Size', ratios.map((r) => [r, r.replace(':', ' × ')]), p.ratio?.default))
  const d = p.duration
  if (d || !schema) {
    if (task !== 'image' && task !== 'video-edit') {
      const min = Math.max(d?.minimum ?? 5, 1)
      const values: number[] = d?.enum ?? (d?.anyOf?.map((x: any) => x.const).filter(Boolean) as number[] | undefined) ?? Array.from({ length: Math.min((d?.maximum ?? 10) - min, 30) + 1 }, (_, i) => min + i)
      if (values.length) out.push(select('duration', 'Length', values.map((v) => [String(v), `${v} seconds`]), values.includes(5) ? '5' : undefined))
    }
  }
  return out
}

/** Data links are capped at 5 MB, so larger clips use Runway's temporary upload. */
async function uploadVideo(ctx: Ctx, file: File, signal: AbortSignal): Promise<string> {
  if (file.size < 3_500_000) return blobToDataUrl(file)
  const j = await (await postJson(ctx, `${ctx.baseUrl}/v1/uploads`, auth(ctx), { filename: file.name, type: 'ephemeral' }, signal)).json()
  const form = new FormData()
  for (const [k, v] of Object.entries(j.fields as Record<string, string>)) form.set(k, v)
  form.set('file', file)
  await ctx.fetch(j.uploadUrl, { method: 'POST', body: form, signal })
  return j.runwayUri
}
