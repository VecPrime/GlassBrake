import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ImageDown, Loader2, Plus, Sparkles, X } from 'lucide-react'
import Modal from './Modal'
import { Segmented, Switch } from './controls'
import { api } from '../lib/api'
import { time } from '../lib/format'
import { needsPremiere, useStore } from '../lib/store'
import { PHOTO_PRESETS } from '../photo/presets'
import { usePhotos } from '../photo/store'
import type { Box, QueueItem } from '../lib/types'

/** The same sizing the encoder uses, as fractions of the frame, so the outline shows what you get. */
function layout(width: number, height: number, x: number, cam: Box | null) {
  const top = cam ? Math.min(960, Math.max(384, (1080 * cam.h * height) / (cam.w * width))) : 0
  const tall = 1920 - top
  const w = Math.min((height * 1080) / tall, width)
  const h = Math.min((w * tall) / 1080, height)
  return { left: ((width - w) * x) / width, top: (height - h) / 2 / height, w: w / width, h: h / height }
}

const pct = (n: number) => `${n * 100}%`

function Body({ item }: { item: QueueItem }) {
  const { set, addParts, saveSettings } = useStore()
  const { media, trimStart, trimEnd } = item.clips[0]
  const last = media.duration
  const [at, setAt] = useState(trimStart ?? Math.min(last * 0.1, last))
  const [frame, setFrame] = useState<string | null>(null)
  const [from, setFrom] = useState(trimStart ?? 0)
  const [to, setTo] = useState(trimEnd ?? last)
  const [clips, setClips] = useState<[number, number][]>([])
  const [loud, setLoud] = useState<number[] | null>(null)
  const [busy, setBusy] = useState<'loud' | 'still' | null>(null)
  const [tab, setTab] = useState<'clips' | 'short'>('clips')
  const [x, setX] = useState(0.5)
  const [facecam, setFacecam] = useState(false)
  const [cam, setCam] = useState<Box>({ x: 0.02, y: 0.66, w: 0.22, h: 0.3 })
  const box = useRef<HTMLDivElement>(null)
  const unfriendly = needsPremiere(item)
  const [convert, setConvert] = useState(unfriendly)

  const close = () => set({ studioId: null })
  const seek = (t: number) => setAt(Math.min(Math.max(0, t), Math.max(0, last - 0.1)))
  const fail = (e: unknown) => set({ error: String(e) })

  useEffect(() => {
    let stop = false
    // Dragging the slider must not start a decode for every pixel.
    const timer = window.setTimeout(() => {
      void api.thumbnail(media.path, at, 960).then((url) => !stop && setFrame(url)).catch(() => {})
    }, 150)
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [at, media.path])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && set({ studioId: null })
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [set])

  const drag = (move: (dx: number, dy: number) => void) => (e: ReactPointerEvent) => {
    e.preventDefault()
    const size = box.current!.getBoundingClientRect()
    const start = { x: e.clientX, y: e.clientY }
    const onMove = (m: PointerEvent) => move((m.clientX - start.x) / size.width, (m.clientY - start.y) / size.height)
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  const clamp = (n: number, max: number) => Math.min(Math.max(0, n), max)

  const findLoud = async () => {
    setBusy('loud')
    try {
      setLoud(await api.highlights(media.path))
    } catch (e) {
      fail(e)
    }
    setBusy(null)
  }
  // A highlight is mostly what led up to the noise.
  const around = (t: number): [number, number] => [Math.max(0, +(t - 10).toFixed(1)), Math.min(last, +(t + 5).toFixed(1))]

  const thumbnail = async () => {
    setBusy('still')
    try {
      const path = await api.saveFrame(media.path, at)
      const preset = PHOTO_PRESETS.find((p) => p.id === 'yt-thumb')!
      usePhotos.getState().change({ ...preset.set, preset: preset.id })
      saveSettings({ mode: 'photo' })
      close()
      await usePhotos.getState().add([path])
    } catch (e) {
      fail(e)
      setBusy(null)
    }
  }

  const window916 = layout(media.width, media.height, x, facecam ? cam : null)
  const valid = to - from >= 0.5

  return (
    <Modal wide>
      <div className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{media.fileName}</h2>
        <div className="w-52"><Segmented value={tab} options={[['clips', 'Clips'], ['short', 'Short 9:16']] as const} onChange={setTab} /></div>
        <button className="btn !p-1.5" aria-label="Close studio" onClick={close}><X className="size-4" /></button>
      </div>

      <div ref={box} className="relative mx-auto mt-3 touch-none overflow-hidden rounded-xl bg-black select-none"
        style={{ aspectRatio: `${media.width} / ${media.height}`, maxWidth: `${(48 * media.width) / media.height}vh` }}>
        {frame ? <img src={frame} alt="Current frame" draggable={false} className="h-full w-full object-contain" /> : <span className="shimmer block h-full w-full" />}
        {tab === 'short' && (
          <>
            <div title="Drag to choose what the Short shows" className="absolute cursor-ew-resize border-2 border-sky-400 shadow-[0_0_0_9999px_rgb(0_0_0/0.45)]"
              style={{ left: pct(window916.left), top: pct(window916.top), width: pct(window916.w), height: pct(window916.h) }}
              onPointerDown={drag((dx) => setX(clamp(x + dx / Math.max(0.001, 1 - window916.w), 1)))} />
            {facecam && (
              <div title="Drag over your facecam" className="absolute cursor-move border-2 border-violet-400 bg-violet-500/20 text-[11px] text-[#fff]"
                style={{ left: pct(cam.x), top: pct(cam.y), width: pct(cam.w), height: pct(cam.h) }}
                onPointerDown={drag((dx, dy) => setCam({ ...cam, x: clamp(cam.x + dx, 1 - cam.w), y: clamp(cam.y + dy, 1 - cam.h) }))}>Facecam</div>
            )}
          </>
        )}
      </div>

      <div className="mt-2 flex items-center gap-2">
        <span className="w-16 text-slate-400">{time(at)}</span>
        <input type="range" className="flex-1" aria-label="Position" min={0} max={last} step={0.1} value={at} onChange={(e) => seek(+e.target.value)} />
        {[-5, -1, 1, 5].map((s) => <button key={s} className="btn !px-2 !py-1" onClick={() => seek(at + s)}>{s > 0 ? `+${s}` : s}s</button>)}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button className="btn" onClick={() => { setFrom(+at.toFixed(1)); if (to <= at) setTo(last) }}>Mark start</button>
        <button className="btn" onClick={() => { setTo(+at.toFixed(1)); if (from >= at) setFrom(0) }}>Mark end</button>
        <span className="text-slate-300">{time(from)} → {time(to)}</span>
        <div className="flex-1" />
        <button className="btn" disabled={busy !== null} onClick={() => void thumbnail()} title="Save this frame and open it in Photo mode">
          {busy === 'still' ? <Loader2 className="size-3.5 animate-spin" /> : <ImageDown className="size-3.5" />} Make thumbnail
        </button>
      </div>

      {tab === 'clips' ? (
        <div className="mt-3 border-t border-white/10 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn" disabled={!valid} onClick={() => setClips([...clips, [from, to]])}><Plus className="size-3.5" /> Add clip</button>
            <button className="btn" disabled={busy !== null || !media.audio.length} onClick={() => void findLoud()}>
              {busy === 'loud' ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} Find loud moments
            </button>
            {loud?.map((t) => (
              <button key={t} className="btn !py-0.5" title="Jump here and mark a clip around it" onClick={() => { seek(t); const [a, b] = around(t); setFrom(a); setTo(b) }}>{time(t)}</button>
            ))}
            {loud && loud.length > 0 && <button className="btn !py-0.5" onClick={() => setClips([...clips, ...loud.map(around)])}>Add all</button>}
            {loud?.length === 0 && <span className="text-slate-400">Nothing stands out in the sound.</span>}
          </div>
          {clips.length > 0 && (
            <ul className="mt-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
              {clips.map(([a, b], n) => (
                <li key={n} className="flex items-center gap-1 rounded-full bg-sky-500/15 py-0.5 pr-1 pl-2.5">
                  <button className="cursor-pointer" onClick={() => seek(a)}>{time(a)} → {time(b)}</button>
                  <button className="cursor-pointer" aria-label="Remove clip" onClick={() => setClips(clips.filter((_, i) => i !== n))}><X className="size-3.5" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2">
            <Switch label="Convert to H.264 for Premiere" hint={unfriendly ? 'This recording is in a format Premiere Pro may not open' : 'Re-encodes each clip'} on={convert} onChange={setConvert} />
          </div>
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-400">{convert ? 'Each clip is re-encoded, so the cuts are exact.' : 'Clips are cut without re-encoding, so a start can land a few seconds early, on the nearest keyframe.'}</span>
            <button className="btn btn-primary shrink-0" disabled={!clips.length} onClick={() => { addParts(item.id, clips, { convert }); close() }}>
              Export {clips.length || ''} clip{clips.length === 1 ? '' : 's'}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 border-t border-white/10 pt-3">
          <Switch label="Facecam on top" hint="Drag the smaller box over your camera" on={facecam} onChange={setFacecam} />
          {facecam && (
            <div className="grid grid-cols-2 gap-3 text-slate-400">
              <label>Box width<input type="range" className="w-full" min={0.08} max={0.6} step={0.01} value={cam.w}
                onChange={(e) => setCam({ ...cam, w: +e.target.value, x: Math.min(cam.x, 1 - +e.target.value) })} /></label>
              <label>Box height<input type="range" className="w-full" min={0.08} max={0.6} step={0.01} value={cam.h}
                onChange={(e) => setCam({ ...cam, h: +e.target.value, y: Math.min(cam.y, 1 - +e.target.value) })} /></label>
            </div>
          )}
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-400">1080×1920 H.264, from the start mark to the end mark.</span>
            <button className="btn btn-primary shrink-0" disabled={!valid}
              onClick={() => { addParts(item.id, [[from, to]], { short: { x, cam: facecam ? cam : null } }); close() }}>Make Short</button>
          </div>
        </div>
      )}
    </Modal>
  )
}

export default function Studio() {
  const item = useStore((s) => s.items.find((i) => i.id === s.studioId))
  return item ? <Body key={item.id} item={item} /> : null
}
