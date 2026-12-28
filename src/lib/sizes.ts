import type { toJob } from './api'

const KEY = 'glassbrake.sizes'
const KEEP = 500

/** Everything that changes how big the result is. A replaced file has a different size, so it is measured again. */
export function sizeKey(job: ReturnType<typeof toJob>, sourceBytes: number) {
  const text = JSON.stringify([job.inputs, job.preset, job.short, job.audioTracks, job.audioSettings, job.subtitles, sourceBytes])
  // FNV-1a: the settings themselves would be far too long to keep hundreds of.
  let hash = 0x811c9dc5
  for (let n = 0; n < text.length; n++) hash = Math.imul(hash ^ text.charCodeAt(n), 0x01000193)
  return `${(hash >>> 0).toString(36)}-${text.length}-${sourceBytes}`
}

function load(): [string, number][] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}

export const knownSize = (key: string) => load().find(([k]) => k === key)?.[1]

export function rememberSize(key: string, bytes: number) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...load().filter(([k]) => k !== key), [key, bytes]].slice(-KEEP)))
  } catch {
    /* full storage only means measuring again */
  }
}
