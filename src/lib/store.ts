import { create } from 'zustand'
import { listen } from '@tauri-apps/api/event'
import { api, pickFolder, toJob } from './api'
import { complete, presetById, type SavedPreset } from './presets'
import type { Capabilities, MediaInfo, PostAction, PresetConfig, Progress, QueueItem, Result, Short } from './types'
import { photoApi } from '../photo/store'

interface Settings {
  mode: 'video' | 'photo'
  engine: 'gpu' | 'cpu'
  animations: boolean
  notify: boolean
  /** Accent colours follow the background picture or colour. */
  matchColors: boolean
  /** "Convert for Premiere" in Explorer's right-click menu. */
  explorerMenu: boolean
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
  mode: 'video', engine: 'gpu', animations: true, notify: true, matchColors: true, explorerMenu: true, nameTemplate: '', theme: 'dark', background: { dark: '#080b14', light: '#e9eef8' }, dim: 55,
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
  studioId: string | null
  /** Queues pieces of a video (lossless) or a vertical layout of it, and starts them. */
  addParts: (itemId: string, ranges: [number, number][], options: { short?: Short; convert?: boolean }) => void
  convertForPremiere: (paths: string[]) => Promise<void>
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
  /** Converts only what Premiere Pro cannot open. */
  premiereReady: () => Promise<void>
  /** Puts one item where another is, both on screen and in the waiting queue. */
  move: (id: string, over: string) => void
}

export const editable = (i: QueueItem) => i.status !== 'queued' && i.status !== 'running'
export const ready = (i: QueueItem) =>
  i.included && (i.status === 'idle' || i.status === 'error' || i.status === 'cancelled') && !i.analysis?.warnings.some((w) => w.blocking)

const UNFRIENDLY_CODECS = ['av1', 'vp9', 'vp8']
const UNFRIENDLY_FILES = /\.(mkv|webm|flv)$/i
export const needsPremiere = (i: QueueItem) =>
  i.clips.some((c) => UNFRIENDLY_CODECS.includes(c.media.videoCodec) || UNFRIENDLY_FILES.test(c.media.path))

/** Marks videos that were converted before, and leaves them out of the next run. */
async function markConverted(added: QueueItem[]) {
  const check = added.filter((i) => i.clips[0].media.videoCodec !== 'h264')
  if (!check.length) return
  const sources = check.map((i) => ({ path: i.clips[0].media.path, duration: i.clips[0].media.duration }))
  const found = await api.findConverted(sources, useStore.getState().settings.outputDir)
  const hits = new Map(check.flatMap((i, n) => (found[n] ? [[i.id, found[n]!] as const] : [])))
  if (!hits.size) return
  useStore.setState({
    items: useStore.getState().items.map((i) =>
      hits.has(i.id) && i.status === 'idle' ? { ...i, converted: hits.get(i.id), included: false } : i),
  })
}

/** Thumbnails load one at a time so they do not compete with encodes. */
async function loadThumbs(items: QueueItem[]) {
  for (const item of items) {
    const { path, duration } = item.clips[0].media
    try {
      useStore.getState().update(item.id, { thumb: await api.thumbnail(path, duration * 0.1) })
    } catch {
      /* the card shows a placeholder */
    }
  }
}

/** Editing a finished or failed item makes it runnable again. */
const reset = { score: undefined, converted: undefined, status: 'idle' as const, log: undefined, result: undefined, error: undefined, progress: undefined, analysis: undefined, analysisError: undefined }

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
  studioId: null,

  addParts: (itemId, ranges, { short, convert }) => {
    const source = get().items.find((i) => i.id === itemId)
    if (!source) return
    const { media } = source.clips[0]
    const preset = presetById(short || convert ? 'premiere' : 'remux')
    const added: QueueItem[] = ranges.map(([from, to]) => {
      const whole = from <= 0.05 && to >= media.duration - 0.05
      return {
        id: crypto.randomUUID(), clips: [{ media, trimStart: whole ? null : from, trimEnd: whole ? null : to }], preset,
        audioTracks: null, subtitles: {}, audioSettings: {}, included: true, selected: false, status: 'idle', part: true, short,
        thumb: source.thumb,
      }
    })
    set({ items: [...get().items, ...added] })
    void get().start(added.map((i) => i.id))
  },

  convertForPremiere: async (paths) => {
    get().saveSettings({ mode: 'video' })
    set({ loading: get().loading + 1, error: null })
    try {
      const videos: string[] = []
      for (const path of paths) videos.push(...(await photoApi.sortPaths([path])).videos)
      const media = await api.probeFiles(videos)
      get().addMedia(media, presetById('premiere'))
      const asked = new Set(media.map((m) => m.path))
      const items = get().items.filter((i) => !i.part && i.clips.length === 1 && asked.has(i.clips[0].media.path) && editable(i))
      const wanted = items.filter(needsPremiere)
      const found = await api.findConverted(
        wanted.map((i) => ({ path: i.clips[0].media.path, duration: i.clips[0].media.duration })), get().settings.outputDir)
      const run = new Set(wanted.filter((_, n) => !found[n]).map((i) => i.id))
      set({
        items: get().items.map((i) => {
          const n = wanted.findIndex((w) => w.id === i.id)
          if (n < 0) return i
          if (!run.has(i.id)) return { ...i, converted: found[n]!, included: false }
          return { ...i, ...reset, preset: presetById('premiere'), included: true }
        }),
        error: run.size ? null : 'Nothing to convert: Premiere Pro can already open that, or an H.264 copy exists.',
      })
      if (run.size) await get().start([...run])
    } catch (e) {
      set({ error: String(e) })
    } finally {
      set({ loading: get().loading - 1 })
    }
  },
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
    void loadThumbs(added)
    // The watch folder decides for itself what to run.
    if (!preset) void markConverted(added).catch(() => {})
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

  premiereReady: async () => {
    if (!get().items.length) {
      const folder = await pickFolder()
      if (!folder) return
      await get().addPaths([folder])
    }
    const items = get().items
    await markConverted(items.filter((i) => i.status === 'idle' && !i.converted))
    const preset = presetById('premiere')
    let count = 0
    set({
      items: get().items.map((i) => {
        // Clips and Shorts were asked for as they are.
        if (!editable(i) || i.part) return i
        if (!needsPremiere(i)) return { ...i, included: false, selected: false }
        if (i.converted) return { ...i, included: false, selected: false }
        count += 1
        return { ...i, ...reset, preset, included: true, selected: false }
      }),
    })
    if (!count) set({ error: 'Nothing here needs converting. Premiere Pro can use these files, or they already have an H.264 copy.' })
  },

  move: (id, over) => {
    const items = [...get().items]
    const from = items.findIndex((i) => i.id === id)
    const to = items.findIndex((i) => i.id === over)
    if (from < 0 || to < 0 || from === to) return
    items.splice(to, 0, ...items.splice(from, 1))
    set({ items })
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
  if (settings.notify) {
    const failed = useStore.getState().items.filter((i) => i.status === 'error').length
    void api.notify('GlassBrake: queue finished', `${completedThisRun} video${completedThisRun === 1 ? '' : 's'} done${failed ? `, ${failed} failed` : ''}`).catch(() => {})
  }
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

const QUEUE_KEY = 'glassbrake.queue'

/** Brings back the list from last time, then keeps saving it. */
export async function keepQueue() {
  let saved: QueueItem[] = []
  try {
    saved = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')
  } catch {
    /* start empty */
  }
  if (saved.length) {
    const paths = saved.flatMap((i) => [...i.clips.map((c) => c.media.path), i.result?.outputPath ?? ''])
    const there = new Set((await api.existingFiles(paths)).flatMap((ok, n) => (ok ? [paths[n]] : [])))
    const kept = saved.filter((i) =>
      i.clips.every((c) => there.has(c.media.path)) || (i.status === 'done' && there.has(i.result?.outputPath ?? '')))
    const restored = kept.map((i) => ({ ...i, preset: complete(i.preset), selected: false }))
    useStore.setState({ items: [...restored, ...useStore.getState().items] })
    const gone = saved.length - kept.length
    if (gone) useStore.getState().set({ error: `${gone} file${gone === 1 ? ' from last time is' : 's from last time are'} no longer there.` })
    void loadThumbs(restored)
  }
  let timer: number | undefined
  useStore.subscribe((state, before) => {
    if (state.items === before.items || timer !== undefined) return
    timer = window.setTimeout(() => {
      timer = undefined
      // Anything interrupted by closing the app starts again from the beginning.
      const items = useStore.getState().items.map((i) => ({
        ...i, status: i.status === 'running' || i.status === 'queued' ? 'idle' : i.status, score: i.score === 'checking' ? undefined : i.score,
        thumb: undefined, log: undefined, progress: undefined, analysis: undefined, analysisError: undefined,
        result: i.result && { ...i.result, log: '' },
      }))
      try {
        localStorage.setItem(QUEUE_KEY, JSON.stringify(items))
      } catch {
        /* too large to keep */
      }
    }, 400)
  })
}
