import { useEffect, useRef, useState } from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import TopBar from './components/TopBar'
import Queue from './components/Queue'
import Inspector from './components/Inspector'
import BottomBar from './components/BottomBar'
import Splash from './components/Splash'
import Backdrop from './components/Backdrop'
import SettingsModal from './components/SettingsModal'
import PhotoQueue from './photo/PhotoQueue'
import PhotoInspector from './photo/PhotoInspector'
import PhotoBottomBar from './photo/PhotoBottomBar'
import PhotoPreview from './photo/PhotoPreview'
import { addAny } from './lib/drop'
import LogModal from './components/LogModal'
import { useRipple } from './lib/appearance'
import UpdateBanner from './components/UpdateBanner'
import PreviewModal from './components/PreviewModal'
import { knownSize, rememberSize, sizeKey } from './lib/sizes'
import Studio from './components/Studio'
import { listen } from '@tauri-apps/api/event'
import { CloseDialog, PowerDialog } from './components/Dialogs'
import { api, toJob } from './lib/api'
import { connectEvents, keepQueue, useStore } from './lib/store'
import { keepPhotos } from './photo/store'

/** Re-runs the backend planner whenever an item's settings change. */
function useAnalysis() {
  const items = useStore((s) => s.items)
  const settings = useStore((s) => s.settings)
  const { outputDir, engine, replaceOriginal, nameTemplate } = settings
  useEffect(() => {
    const timer = setTimeout(async () => {
      for (const item of useStore.getState().items) {
        if (item.analysis || item.analysisError || item.status !== 'idle') continue
        const stale = () => {
          const now = useStore.getState().items.find((i) => i.id === item.id)
          return !now || now.preset !== item.preset || now.clips !== item.clips || now.subtitles !== item.subtitles || now.audioTracks !== item.audioTracks || now.audioSettings !== item.audioSettings
        }
        try {
          const analysis = await api.analyzeJob(toJob(item, { outputDir, engine, replaceOriginal, nameTemplate }))
          if (!stale()) useStore.getState().update(item.id, { analysis })
        } catch (e) {
          if (!stale()) useStore.getState().update(item.id, { analysisError: String(e) })
        }
      }
    }, 150)
    return () => clearTimeout(timer)
  }, [items, outputDir, engine, replaceOriginal, nameTemplate])
}

// Once per launch, not once per mount.
let restored = false

/** Replaces rough size guesses with measured ones, one video at a time, while nothing is encoding. */
function useMeasurement() {
  const items = useStore((s) => s.items)
  const mode = useStore((s) => s.settings.mode)
  const [turn, setTurn] = useState(0)
  const busy = useRef(false)
  useEffect(() => {
    if (mode !== 'video') return
    const { settings, update } = useStore.getState()
    const waiting = items.filter((i) => i.status === 'idle' && i.included && i.preset.mode === 'quality' && i.analysis && !i.analysis.measured
      && !i.analysis.warnings.some((w) => w.blocking))
    const keyOf = (i: (typeof items)[number]) => sizeKey(toJob(i, settings), i.clips.reduce((n, c) => n + c.media.sizeBytes, 0))
    // Sizes measured before are filled in at once, even while something is encoding.
    for (const i of waiting) {
      const known = knownSize(keyOf(i))
      if (known !== undefined) return update(i.id, { analysis: { ...i.analysis!, estimatedBytes: known, measured: true, rough: false } })
    }
    if (busy.current || items.some((i) => i.status === 'running' || i.status === 'queued')) return
    const item = waiting[0]
    if (!item) return
    busy.current = true
    const key = keyOf(item)
    void api.measure(toJob(item, settings))
      .catch(() => null)
      .then((bytes) => {
        busy.current = false
        if (bytes !== null) rememberSize(key, bytes)
        const now = useStore.getState().items.find((i) => i.id === item.id)
        // Settings may have changed while the sample was encoding.
        if (now?.analysis === item.analysis) {
          useStore.getState().update(item.id, { analysis: { ...item.analysis!, estimatedBytes: bytes ?? item.analysis!.estimatedBytes, measured: true, rough: bytes === null } })
        }
        setTurn((n) => n + 1)
      })
  }, [items, mode, turn])
}

// Selecting several files makes Explorer launch once per file, so wait for the burst to end.
let collecting: number | undefined
const collect = async () => {
  const paths = await api.takeConvertPaths()
  if (paths.length) await useStore.getState().convertForPremiere(paths)
}
function collectSoon() {
  window.clearTimeout(collecting)
  collecting = window.setTimeout(() => void collect(), 800)
}

export default function App() {
  const [dragging, setDragging] = useState(false)
  useAnalysis()
  useMeasurement()
  useRipple()
  const mode = useStore((s) => s.settings.mode)
  const booted = useStore((s) => s.booted)
  const animations = useStore((s) => s.settings.animations)
  useEffect(() => void (document.documentElement.dataset.motion = animations ? 'on' : 'off'), [animations])

  useEffect(() => {
    const off = connectEvents()
    if (!restored) {
      restored = true
      // Files sent from Explorer are added after last time's list has come back.
      void keepQueue().then(collect)
      void keepPhotos()
    }
    const { settings, set } = useStore.getState()
    api.detectEncoders().then((caps) => set({ caps })).catch((e) => set({ error: String(e) }))
    if (settings.watchFolder) api.watch(settings.watchFolder).catch((e) => set({ error: String(e) }))
    const sent = listen('app:convert', () => collectSoon())
    void api.explorerMenu(useStore.getState().settings.explorerMenu).catch((e) => set({ error: String(e) }))
    const drop = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter') setDragging(true)
      if (payload.type === 'leave') setDragging(false)
      if (payload.type === 'drop') {
        setDragging(false)
        void addAny(payload.paths)
      }
    })
    return () => {
      off()
      void drop.then((f) => f())
      void sent.then((f) => f())
    }
  }, [])

  return (
    <div className="relative flex h-full flex-col gap-3 p-3 pt-0">
      <Backdrop />
      {/* Mounted only after the loading screen, so the entrance is actually seen. */}
      {booted && (
        <>
          <div className="enter-top relative z-20"><TopBar /></div>
          <UpdateBanner />
          {/* Keyed by mode so switching replays the entrance. */}
          <div key={mode} className="flex min-h-0 flex-1 gap-3">
            <div className="enter-left flex min-h-0 min-w-0 flex-1 flex-col">{mode === 'photo' ? <PhotoQueue dragging={dragging} /> : <Queue dragging={dragging} />}</div>
            <div className="enter-right flex min-h-0">{mode === 'photo' ? <PhotoInspector /> : <Inspector />}</div>
          </div>
          <div className="enter-bottom">{mode === 'photo' ? <PhotoBottomBar /> : <BottomBar />}</div>
        </>
      )}
      <PreviewModal />
      <Studio />
      <PhotoPreview />
      <CloseDialog />
      <PowerDialog />
      <SettingsModal />
      <LogModal />
      <Splash />
    </div>
  )
}
