import type { Field, MediaAdapter, MediaModel, MediaTask } from '../types'
import { elevenlabsMedia } from './elevenlabs'
import { falMedia } from './fal'
import { googleMedia } from './google'
import { openaiMedia } from './openai'
import { openrouterMedia } from './openrouter'
import { replicateMedia } from './replicate'
import { runwayMedia } from './runway'
import { xaiMedia } from './xai'

export const MEDIA: Record<string, MediaAdapter> = {
  openai: openaiMedia,
  google: googleMedia,
  openrouter: openrouterMedia,
  xai: xaiMedia,
  elevenlabs: elevenlabsMedia,
  runway: runwayMedia,
  fal: falMedia,
  replicate: replicateMedia,
}

export const fieldsFor = (m: MediaModel, task: MediaTask): Field[] => (Array.isArray(m.fields) ? m.fields : (m.fields?.[task] ?? []))

/** Providers where people can type any model ID for any task. */
export const OPEN_CATALOG = ['fal', 'replicate']
