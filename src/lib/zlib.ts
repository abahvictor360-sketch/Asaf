import { gunzipSync as un, gzipSync as zip } from 'fflate'

/** Stands in for Node's zlib inside the on-device terminal's gzip and tar commands. */
export const gunzipSync = (d: Uint8Array) => un(d)
export const gzipSync = (d: Uint8Array, o?: { level?: number }) => zip(d, { level: Math.max(0, Math.min(9, o?.level ?? 6)) as 6 })
export const constants = { Z_BEST_COMPRESSION: 9, Z_BEST_SPEED: 1, Z_DEFAULT_COMPRESSION: 6 }
