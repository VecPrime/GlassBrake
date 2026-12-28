import { useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import Modal from './Modal'
import { api } from '../lib/api'
import { bytes, change, time } from '../lib/format'
import { presetName } from '../lib/presets'
import { useStore } from '../lib/store'
import type { PreviewResult, QueueItem } from '../lib/types'

function Compare({ item }: { item: QueueItem }) {
  const set = useStore((s) => s.set)
  const { media, trimStart, trimEnd } = item.clips[0]
  const [at, setAt] = useState(((trimStart ?? 0) + (trimEnd ?? media.duration)) / 2)
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [split, setSplit] = useState(50)
  const [frame, setFrame] = useState(1)

  const generate = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(await api.preview(media.path, { ...item.preset, useHardware: useStore.getState().settings.engine === 'gpu' }, at))
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && set({ previewId: null })
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [set])

  const shown = result?.frames[frame]
  // The sample covers the whole file, so scale it to the trimmed length.
  const kept = media.duration ? ((trimEnd ?? media.duration) - (trimStart ?? 0)) / media.duration : 1
  const estimate = result ? result.estimatedBytes * (item.preset.mode === 'target' ? 1 : kept) : 0

  return (
    <Modal wide>
      <div className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{media.fileName} · {presetName(item.preset.id, useStore.getState().settings.customPresets)}</h2>
        <button className="btn !p-1.5" aria-label="Close preview" onClick={() => set({ previewId: null })}><X className="size-4" /></button>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <span className="text-slate-400">Sample at {time(at)}</span>
        <input type="range" className="flex-1" aria-label="Sample position" min={0} max={media.duration} step={0.1} value={at} onChange={(e) => setAt(+e.target.value)} />
        <button className="btn btn-primary" disabled={busy} onClick={() => void generate()}>
          {busy && <Loader2 className="size-3.5 animate-spin" />} {busy ? 'Encoding 5 s…' : 'Generate Preview'}
        </button>
      </div>
      {error && <p className="mt-3 whitespace-pre-wrap text-rose-300 select-text">{error}</p>}
      {shown && result && (
        <>
          <div className="relative mt-3 overflow-hidden rounded-xl bg-black" style={{ aspectRatio: `${media.width} / ${media.height}`, maxHeight: '58vh', marginInline: 'auto' }}>
            <img src={shown.compressed} alt="Compressed frame" className="absolute inset-0 h-full w-full object-contain" draggable={false} />
            <img src={shown.original} alt="Original frame" className="absolute inset-0 h-full w-full object-contain" draggable={false} style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
            <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_12px_white]" style={{ left: `${split}%` }} />
            <span className="absolute top-2 left-2 rounded-full bg-black/65 px-2 py-0.5">Original</span>
            <span className="absolute top-2 right-2 rounded-full bg-black/65 px-2 py-0.5">Compressed</span>
            <input type="range" aria-label="Comparison divider" min={0} max={100} step={0.5} value={split} onChange={(e) => setSplit(+e.target.value)}
              className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0" />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {result.frames.map((f, n) => (
              <button key={n} className={`btn !py-1 ${n === frame ? '!border-sky-400/70' : ''}`} onClick={() => setFrame(n)}>{time(f.time)}</button>
            ))}
            <div className="flex-1" />
            <span className="text-slate-400">{result.encoder}</span>
            <span className="text-[15px] font-semibold">
              {bytes(result.sourceBytes)} → ~{bytes(estimate)} <span className={estimate < result.sourceBytes ? 'text-emerald-400' : 'text-amber-300'}>({change(result.sourceBytes, estimate)})</span>
            </span>
          </div>
        </>
      )}
    </Modal>
  )
}

export default function PreviewModal() {
  const item = useStore((s) => s.items.find((i) => i.id === s.previewId))
  return item ? <Compare key={item.id} item={item} /> : null
}
