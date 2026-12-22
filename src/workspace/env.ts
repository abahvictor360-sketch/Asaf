import { useSettings } from '../store/settings'

/**
 * Environment variables for the person's projects, kept with their API keys in this
 * device's protected storage. Commands and the terminal receive them. Models only see names.
 */
export type Vars = Record<string, string>
/** Variables every project gets. */
export const EVERYWHERE = 'all'
const slot = (where: string) => `env:${where}`

export function varsOf(where: string, keys = useSettings.getState().keys): Vars {
  try {
    return JSON.parse(keys[slot(where)] ?? '{}')
  } catch {
    return {}
  }
}
export const saveVars = (where: string, v: Vars) => useSettings.getState().setKey(slot(where), Object.keys(v).length ? JSON.stringify(v) : null)
/** What a project's commands get: its own variables win over the shared ones. */
export const envFor = (project: string): Vars => ({ ...varsOf(EVERYWHERE), ...varsOf(project) })
