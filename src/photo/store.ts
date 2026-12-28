import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { create } from 'zustand'
import { DEFAULTS } from './presets'
import type { PhotoInfo, PhotoItem, PhotoPlan, PhotoPreview, PhotoResult, PhotoSettings, Skip } from './types'

/** The backend's view of the settings for one image. */
const forBackend = (s: PhotoSettings, force: boolean) => ({ ...s, force })

export const photoApi = {
  sortPaths: (paths: string[]) => invoke<{ videos: string[]; photos: string[] }>('sort_paths', { paths }),
  scan: (paths: string[]) => invoke<PhotoInfo[]>('scan_photos', { paths }),
  thumbnail: (path: string) => invoke<string>('photo_thumbnail', { path }),
  plan: (infos: PhotoInfo[], s: PhotoSettings) => invoke<PhotoPlan[]>('plan_photos', { infos, settings: forBackend(s, false) }),
  process: (path: string, s: PhotoSettings, force: boolean) => invoke<PhotoResult>('process_photo', { path, settings: forBackend(s, force) }),
  preview: (path: string, s: PhotoSettings) => invoke<PhotoPreview>('preview_photo', { path, settings: forBackend(s, true) }),
}

export async function pickPhotos(): Promise<string[]> {
  const picked = await open({ multiple: true, filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp', 'tif', 'tiff'] }] })
  return picked ?? []
}

export type Filter = 'all' | 'bloated' | 'large'

export const isOversized = (i: PhotoInfo, s: PhotoSettings) =>
  i.sizeBytes > s.largeMb * 1e6 || Math.max(i.width, i.height) > 3840
export const isHeavyFormat = (i: PhotoInfo) => ['png', 'bmp', 'tiff'].includes(i.format) && i.sizeBytes > 500_000
export const matches = (item: PhotoItem, filter: Filter, s: PhotoSettings) =>
  filter === 'all' || (filter === 'large' ? item.info.sizeBytes > s.largeMb * 1e6 : isOversized(item.info, s) || isHeavyFormat(item.info))

/** Ids of files whose content already appeared earlier in the list. */
export function duplicates(items: PhotoItem[]): Set<string> {
  const seen = new Set<string>()
  const extra = new Set<string>()
  for (const { id, info } of items) {
    if (!info.hash) continue
    if (seen.has(info.hash)) extra.add(id)
    else seen.add(info.hash)
  }
  return extra
}

/** Why this item will be left alone, if it will. */
export function skipReason(item: PhotoItem, s: PhotoSettings, dupes: Set<string>): Skip | null {
  if (item.force) return null
  if (s.skipDuplicates && dupes.has(item.id)) return 'duplicate'
  return item.plan?.skip ?? null
}

export const runnable = (item: PhotoItem, s: PhotoSettings, dupes: Set<string>) =>
  item.included && !item.info.error && (item.status === 'idle' || item.status === 'error') && !skipReason(item, s, dupes)

interface Summary { savedBytes: number; images: number; skipped: Partial<Record<Skip, number>>; failed: number }

interface PhotoStore {
  items: PhotoItem[]
  settings: PhotoSettings
  filter: Filter
  loading: number
  running: boolean
  progress: { done: number; total: number }
  summary: Summary | null
  previewId: string | null
  error: string | null
  set: (patch: Partial<PhotoStore>) => void
  change: (patch: Partial<PhotoSettings>) => void
  add: (paths: string[]) => Promise<void>
  replan: () => Promise<void>
  update: (id: string, patch: Partial<PhotoItem>) => void
  start: () => Promise<void>
  stop: () => void
}

const KEY = 'glassbrake.photo'
function load(): PhotoSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

const workers = () => Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 4) - 1))

/** Runs `task` over `list`, a few at a time. */
async function pool<T>(list: T[], size: number, task: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (next < list.length) await task(list[next++])
  }))
}

let cancelled = false
let planned = 0

export const usePhotos = create<PhotoStore>((set, get) => ({
  items: [],
  settings: load(),
  filter: 'all',
  loading: 0,
  running: false,
  progress: { done: 0, total: 0 },
  summary: null,
  previewId: null,
  error: null,

  set: (patch) => set(patch),
  update: (id, patch) => set({ items: get().items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }),

  change: (patch) => {
    const settings = { ...get().settings, ...patch }
    localStorage.setItem(KEY, JSON.stringify(settings))
    // New settings make finished results stale, so those items can be run again.
    const rerun = !get().running
    set({
      settings, summary: null,
      items: rerun ? get().items.map((i) => (i.status === 'idle' ? i : { ...i, status: 'idle', result: undefined, error: undefined })) : get().items,
    })
    void get().replan()
  },

  replan: async () => {
    const ticket = ++planned
    const { items, settings } = get()
    const readable = items.filter((i) => !i.info.error)
    if (!readable.length) return
    const plans = await photoApi.plan(readable.map((i) => i.info), settings)
    if (ticket !== planned) return
    const byId = new Map(readable.map((i, n) => [i.id, plans[n]]))
    set({ items: get().items.map((i) => ({ ...i, plan: byId.get(i.id) ?? i.plan })) })
  },

  add: async (paths) => {
    const known = new Set(get().items.map((i) => i.info.path))
    const fresh = paths.filter((p) => !known.has(p))
    if (!fresh.length) return
    set({ loading: get().loading + 1, error: null, summary: null })
    const added: PhotoItem[] = []
    try {
      // In slices, so a big folder fills the list as it goes.
      for (let at = 0; at < fresh.length; at += 24) {
        const infos = await photoApi.scan(fresh.slice(at, at + 24))
        const present = new Set(get().items.map((i) => i.info.path))
        const batch: PhotoItem[] = infos
          .filter((info) => !present.has(info.path))
          .map((info) => ({ id: crypto.randomUUID(), info, status: info.error ? 'error' : 'idle', error: info.error ?? undefined, included: true, force: false }))
        added.push(...batch)
        set({ items: [...get().items, ...batch] })
        await get().replan()
      }
    } catch (e) {
      set({ error: String(e) })
    } finally {
      set({ loading: get().loading - 1, items: [...get().items] })
    }
    void pool(added.filter((i) => !i.info.error), 2, async (item) => {
      try {
        get().update(item.id, { thumb: await photoApi.thumbnail(item.info.path) })
      } catch {
        /* the card shows a placeholder */
      }
    })
  },

  start: async () => {
    if (get().running) return
    const { items, settings } = get()
    if (settings.output === 'folder' && !settings.folder) return set({ error: 'Choose an output folder first.' })
    const dupes = duplicates(items)
    const list = items.filter((i) => runnable(i, settings, dupes))
    const skipped: Summary['skipped'] = {}
    for (const item of items) {
      const why = item.included && !item.info.error && item.status === 'idle' ? skipReason(item, settings, dupes) : null
      if (why) skipped[why] = (skipped[why] ?? 0) + 1
    }
    if (!list.length) return
    cancelled = false
    const summary: Summary = { savedBytes: 0, images: 0, skipped, failed: 0 }
    const ids = new Set(list.map((i) => i.id))
    set({
      running: true, summary: null, error: null, progress: { done: 0, total: list.length },
      items: items.map((i) => (ids.has(i.id) ? { ...i, status: 'queued', error: undefined, result: undefined } : i)),
    })
    await pool(list, workers(), async (item) => {
      if (cancelled) return
      get().update(item.id, { status: 'running' })
      try {
        const result = await photoApi.process(item.info.path, settings, item.force)
        if (result.skipped) {
          summary.skipped[result.skipped] = (summary.skipped[result.skipped] ?? 0) + 1
        } else {
          summary.images += 1
          summary.savedBytes += result.sourceBytes - result.outputBytes
        }
        get().update(item.id, { status: result.skipped ? 'skipped' : 'done', result })
      } catch (e) {
        summary.failed += 1
        get().update(item.id, { status: 'error', error: String(e) })
      }
      set({ progress: { done: get().progress.done + 1, total: list.length } })
    })
    void invoke('notify_user', { title: 'GlassBrake: photos finished', body: `${summary.images} image${summary.images === 1 ? '' : 's'} compressed` }).catch(() => {})
    set({
      running: false, summary,
      items: get().items.map((i) => (i.status === 'queued' ? { ...i, status: 'idle' } : i)),
    })
  },

  stop: () => {
    cancelled = true
  },
}))

const LIST_KEY = 'glassbrake.photos'

/** Remembers which photos were still waiting, so a restart does not lose them. */
export async function keepPhotos() {
  let paths: string[] = []
  try {
    paths = JSON.parse(localStorage.getItem(LIST_KEY) ?? '[]')
  } catch {
    /* start empty */
  }
  usePhotos.subscribe((state, before) => {
    if (state.items === before.items || state.loading) return
    const waiting = state.items.filter((i) => i.status !== 'done' && i.status !== 'skipped').map((i) => i.info.path)
    try {
      localStorage.setItem(LIST_KEY, JSON.stringify(waiting))
    } catch {
      /* too large to keep */
    }
  })
  if (!paths.length) return
  const there = await invoke<boolean[]>('existing_files', { paths })
  await usePhotos.getState().add(paths.filter((_, n) => there[n]))
}
