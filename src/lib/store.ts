import { create } from 'zustand'
import { listen } from '@tauri-apps/api/event'
import { api, toJob } from './api'
import { complete, presetById, type SavedPreset } from './presets'
import type { Capabilities, MediaInfo, PostAction, PresetConfig, Progress, QueueItem, Result } from './types'

interface Settings {
  mode: 'video' | 'photo'
  engine: 'gpu' | 'cpu'
  animations: boolean
  nameTemplate: string
  theme: 'dark' | 'light'
  /** Background colour per theme. */
  background: { dark: string; light: string }
  dim: number
  customPresets: SavedPreset[]
  concurrency: number
  outputDir: string | null
  replaceOriginal: boolean
  preset: PresetConfig
  watchFolder: string | null
  watchPreset: string
}

const SETTINGS_KEY = 'glassbrake.settings'
const defaults: Settings = {
  mode: 'video', engine: 'gpu', animations: true, nameTemplate: '', theme: 'dark', background: { dark: '#080b14', light: '#e9eef8' }, dim: 55,
  customPresets: [],
  concurrency: 1, outputDir: null, replaceOriginal: false, preset: presetById('balanced'),
  watchFolder: null, watchPreset: 'balanced',
}
function loadSettings(): Settings {
  try {
    const saved = { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') } as Settings
    saved.preset = complete(saved.preset)
    saved.customPresets = saved.customPresets.map((p) => ({ ...p, config: complete(p.config) }))
    return saved
  } catch {
    return defaults
  }
}

interface State {
  items: QueueItem[]
  settings: Settings
  caps: Capabilities | null
  loading: number
  paused: boolean
  /** Never persisted, so a restart cannot surprise anyone with a shutdown. */
  postAction: PostAction
  countdown: 'sleep' | 'shutdown' | null
  previewId: string | null
  closeAsked: boolean
  error: string | null
  /** The loading screen has finished, so the interface can make its entrance. */
  booted: boolean
  settingsTab: 'performance' | 'appearance' | 'watch' | null
  logId: string | null
  set: (patch: Partial<State>) => void
  saveSettings: (patch: Partial<Settings>) => void
  addPaths: (paths: string[]) => Promise<void>
  addMedia: (media: MediaInfo[], preset?: PresetConfig) => QueueItem[]
  update: (id: string, patch: Partial<QueueItem>) => void
  /** Selected editable items, or every editable item when nothing is selected. */
  targets: () => QueueItem[]
  edit: (patch: (item: QueueItem) => Partial<QueueItem>) => void
  editPreset: (patch: Partial<PresetConfig>, replace?: boolean) => void
  remove: (id: string) => void
  merge: () => void
  unmerge: (id: string) => void
  start: (only?: string[]) => Promise<void>
  cancelAll: () => Promise<void>
  togglePause: () => Promise<void>
}

export const editable = (i: QueueItem) => i.status !== 'queued' && i.status !== 'running'
export const ready = (i: QueueItem) =>
  i.included && (i.status === 'idle' || i.status === 'error' || i.status === 'cancelled') && !i.analysis?.warnings.some((w) => w.blocking)

/** Editing a finished or failed item makes it runnable again. */
const reset = { status: 'idle' as const, log: undefined, result: undefined, error: undefined, progress: undefined, analysis: undefined, analysisError: undefined }

let completedThisRun = 0
let cancelledByUser = false
let lastOutput: string | null = null

export const useStore = create<State>((set, get) => ({
  items: [],
  settings: loadSettings(),
  caps: null,
  loading: 0,
  paused: false,
  postAction: 'none',
  countdown: null,
  previewId: null,
  closeAsked: false,
  error: null,
  booted: false,
  settingsTab: null,
  logId: null,
  set: (patch) => set(patch),

  saveSettings: (patch) => {
    const settings = { ...get().settings, ...patch }
    set({ settings })
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    } catch {
      /* settings just will not persist */
    }
    if (patch.concurrency) void api.setConcurrency(patch.concurrency)
    // The planner depends on the engine, so waiting items are planned again.
    if (patch.engine) set({ items: get().items.map((i) => (i.status === 'idle' ? { ...i, analysis: undefined, analysisError: undefined } : i)) })
  },

  addMedia: (media, preset) => {
    const known = new Set(get().items.flatMap((i) => i.clips.map((c) => c.media.path)))
    const added: QueueItem[] = media
      .filter((m) => !known.has(m.path))
      .map((m) => ({
        id: crypto.randomUUID(),
        clips: [{ media: m, trimStart: null, trimEnd: null }],
        preset: preset ?? get().settings.preset,
        audioTracks: null,
        subtitles: {},
        audioSettings: {},
        included: true,
        selected: false,
        status: 'idle',
      }))
    set({ items: [...get().items, ...added] })
    // Thumbnails load one at a time so they do not compete with encodes.
    void (async () => {
      for (const item of added) {
        const { path, duration } = item.clips[0].media
        try {
          get().update(item.id, { thumb: await api.thumbnail(path, duration * 0.1) })
        } catch {
          /* the card shows a placeholder */
        }
      }
    })()
    return added
  },

  addPaths: async (paths) => {
    if (!paths.length) return
    set({ loading: get().loading + 1, error: null })
    try {
      const media = await api.probeFiles(paths)
      if (!media.length) set({ error: 'No readable video files were found.' })
      get().addMedia(media)
    } catch (e) {
      set({ error: String(e) })
    } finally {
      set({ loading: get().loading - 1 })
    }
  },

  update: (id, patch) => set({ items: get().items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }),

  targets: () => {
    const items = get().items
    const selected = items.filter((i) => i.selected)
    // Finished items are only touched when explicitly selected, so they never silently re-run.
    if (selected.length) return selected.filter(editable)
    const unfinished = items.filter((i) => i.status !== 'done')
    // When everything is finished, a new choice means "do it again this way".
    return (unfinished.length ? unfinished : items.filter((i) => !i.result?.replaced)).filter(editable)
  },

  edit: (patch) => {
    const ids = new Set(get().targets().map((i) => i.id))
    set({ items: get().items.map((i) => (ids.has(i.id) ? { ...i, ...reset, ...patch(i) } : i)) })
  },

  editPreset: (patch, replace) => {
    const apply = (p: PresetConfig): PresetConfig => (replace ? (patch as PresetConfig) : { ...p, ...patch })
    const nothingSelected = !get().items.some((i) => i.selected)
    // With no selection the change is also the default for files added later.
    if (nothingSelected) get().saveSettings({ preset: apply(get().settings.preset) })
    get().edit((i) => ({ preset: apply(i.preset) }))
  },

  remove: (id) => set({ items: get().items.filter((i) => i.id !== id) }),

  merge: () => {
    const picked = get().items.filter((i) => i.selected && editable(i))
    if (picked.length < 2) return
    const merged: QueueItem = {
      ...picked[0], ...reset, id: crypto.randomUUID(),
      clips: picked.flatMap((i) => i.clips), audioTracks: null, subtitles: {}, audioSettings: {}, selected: true, included: true,
    }
    const ids = new Set(picked.map((i) => i.id))
    const items = get().items.flatMap((i) => (i.id === picked[0].id ? [merged] : ids.has(i.id) ? [] : [i]))
    set({ items })
  },

  unmerge: (id) => {
    const items = get().items.flatMap((i) =>
      i.id === id
        ? i.clips.map((c, n) => ({ ...i, ...reset, id: crypto.randomUUID(), clips: [c], selected: false, thumb: n === 0 ? i.thumb : undefined }))
        : [i],
    )
    set({ items })
  },

  start: async (only) => {
    const { settings, items } = get()
    const list = items.filter((i) => ready(i) && (!only || only.includes(i.id)))
    if (!list.length) return
    // Adding to a queue that is already running must not forget what happened in it.
    if (!items.some((i) => i.status === 'running' || i.status === 'queued')) {
      completedThisRun = 0
      cancelledByUser = false
      lastOutput = null
    }
    const ids = new Set(list.map((i) => i.id))
    set({
      paused: false, error: null,
      items: items.map((i) => (ids.has(i.id) ? { ...i, status: 'queued', error: undefined, result: undefined, progress: undefined } : i)),
    })
    try {
      await api.startQueue(list.map((i) => toJob(i, settings)), settings.concurrency)
    } catch (e) {
      set({ error: String(e), items: get().items.map((i) => (ids.has(i.id) ? { ...i, status: 'idle' } : i)) })
    }
  },

  cancelAll: async () => {
    cancelledByUser = true
    set({ paused: false })
    await api.cancelAll()
  },

  togglePause: async () => {
    const paused = !get().paused
    set({ paused })
    await api.setPaused(paused)
  },
}))

export const cancelOne = (id: string) => {
  cancelledByUser = true
  return api.cancelJob(id)
}

function beep() {
  const audio = new AudioContext()
  ;[660, 880, 1320].forEach((freq, n) => {
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    const at = audio.currentTime + n * 0.16
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.18, at)
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.4)
    osc.connect(gain).connect(audio.destination)
    osc.start(at)
    osc.stop(at + 0.4)
  })
}

function onIdle() {
  const { postAction, settings, set } = useStore.getState()
  set({ paused: false })
  // Cancelling is a sign someone is at the keyboard, so never power off then.
  if (!completedThisRun || cancelledByUser) return
  completedThisRun = 0
  if (postAction === 'sound') beep()
  if (postAction === 'open') void api.reveal(settings.outputDir ?? lastOutput ?? '')
  if (postAction === 'sleep' || postAction === 'shutdown') set({ countdown: postAction })
}

/** Subscribes to backend events. Returns an unsubscribe function. */
export function connectEvents(): () => void {
  const s = () => useStore.getState()
  const subs = [
    listen<{ jobId: string }>('job:started', ({ payload }) => s().update(payload.jobId, { status: 'running' })),
    listen<Progress & { jobId: string }>('job:progress', ({ payload }) => s().update(payload.jobId, { progress: payload })),
    listen<Result & { jobId: string }>('job:complete', ({ payload }) => {
      completedThisRun += 1
      lastOutput = payload.outputPath
      s().update(payload.jobId, { status: 'done', result: payload, log: payload.log })
    }),
    listen<{ jobId: string; message: string; log: string }>('job:error', ({ payload }) =>
      s().update(payload.jobId, { status: 'error', error: payload.message, log: payload.log })),
    listen<{ jobId: string }>('job:cancelled', ({ payload }) => s().update(payload.jobId, { status: 'cancelled', progress: undefined })),
    listen('queue:idle', onIdle),
    listen('app:close-requested', () => s().set({ closeAsked: true })),
    listen<MediaInfo>('watch:file', async ({ payload }) => {
      const added = s().addMedia([payload], presetById(s().settings.watchPreset, s().settings.customPresets))
      // Analyze first so blocked jobs (incompatible remux) are not started blindly.
      for (const item of added) {
        try {
          const analysis = await api.analyzeJob(toJob(item, s().settings))
          s().update(item.id, { analysis })
        } catch (e) {
          s().update(item.id, { analysisError: String(e) })
          return
        }
      }
      if (added.length && !s().paused) await s().start(added.map((i) => i.id))
    }),
  ]
  return () => subs.forEach((p) => void p.then((off) => off()))
}
