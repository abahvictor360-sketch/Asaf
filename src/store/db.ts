import { openDB, type DBSchema } from 'idb'
import type { Conversation } from './chats'
import type { Project } from './projects'
import type { Asset, Job } from './media'
import type { VideoEdit } from './edits'

interface Schema extends DBSchema {
  chats: { key: string; value: Conversation }
  projects: { key: string; value: Project }
  assets: { key: string; value: Asset }
  blobs: { key: string; value: Blob }
  jobs: { key: string; value: Job }
  kv: { key: string; value: unknown }
  /** .git data for projects kept inside the app, keyed by [project, path]. */
  gitdata: { key: [string, string]; value: Uint8Array }
  edits: { key: string; value: VideoEdit }
}

export const db = openDB<Schema>('asaf', 2, {
  upgrade(d, from) {
    if (from < 2) {
      d.createObjectStore('gitdata')
      d.createObjectStore('edits', { keyPath: 'id' })
    }
    if (from >= 1) return
    d.createObjectStore('chats', { keyPath: 'id' })
    d.createObjectStore('projects', { keyPath: 'id' })
    d.createObjectStore('assets', { keyPath: 'id' })
    d.createObjectStore('blobs')
    d.createObjectStore('jobs', { keyPath: 'id' })
    d.createObjectStore('kv')
  },
})

/** Ask the browser not to clear our data when the device runs low on space. */
export const keepData = () => void navigator.storage?.persist?.().catch(() => {})
