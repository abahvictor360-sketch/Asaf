import { openDB, type DBSchema } from 'idb'
import type { Conversation } from './chats'
import type { Project } from './projects'
import type { Asset, Job } from './media'

interface Schema extends DBSchema {
  chats: { key: string; value: Conversation }
  projects: { key: string; value: Project }
  assets: { key: string; value: Asset }
  blobs: { key: string; value: Blob }
  jobs: { key: string; value: Job }
  kv: { key: string; value: unknown }
}

export const db = openDB<Schema>('asaf', 1, {
  upgrade(d) {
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
