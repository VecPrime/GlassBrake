import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Heart, Loader2, MessageCircle, Repeat2, Search, Share2, Smartphone, X } from 'lucide-react'
import Modal from '../components/Modal'
import { Segmented } from '../components/controls'
import { bytes, change as percent } from '../lib/format'
import { overlayFor } from './presets'
import { photoApi, usePhotos } from './store'
import type { Overlay, PhotoItem, PhotoPreview as Result } from './types'

const Zone = ({ className, children }: { className: string; children?: React.ReactNode }) => (
  <div className={`absolute flex items-center justify-center border border-dashed border-rose-300/80 bg-rose-500/25 text-[#fff] ${className}`}>{children}</div>
)

/** Mock-ups of what the platforms draw over a picture. Display only: never part of the exported file. */
function SafeZones({ overlay, width }: { overlay: Overlay; width: number }) {
  if (overlay === 'off') return null
  // Everything is sized from the picture's width, so it scales with zoom.
  const u = width / 100
  if (overlay === 'youtube') {
    return (
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute inset-[5%] border border-dashed border-white/70" />
        <div className="absolute rounded bg-black/80 font-semibold text-[#fff]" style={{ right: u * 1.5, bottom: u * 2.5, fontSize: u * 3.6, padding: `${u * 0.3}px ${u * 1}px` }}>12:45</div>
        <div className="absolute inset-x-0 bottom-0 bg-white/35" style={{ height: u * 1 }}><div className="h-full w-[38%] bg-red-600" /></div>
      </div>
    )
  }
  const icon = { width: u * 7, height: u * 7 }
  return (
    <div className="pointer-events-none absolute inset-0" style={{ fontSize: u * 3.2 }}>
      <Zone className="inset-x-0 top-0 h-[10%] gap-1"><Search style={{ width: u * 4, height: u * 4 }} /> Status and search bar</Zone>
      <Zone className="right-0 bottom-[24%] w-[16%] flex-col !justify-evenly" >
        <div className="flex flex-col items-center" style={{ gap: u * 5, padding: `${u * 3}px 0` }}>
          <Heart style={icon} /><MessageCircle style={icon} /><Repeat2 style={icon} /><Share2 style={icon} />
        </div>
      </Zone>
      <Zone className="inset-x-0 bottom-0 h-[24%] flex-col">Caption, title and channel</Zone>
    </div>
  )
}

function Compare({ item }: { item: PhotoItem }) {
  const { settings, set } = usePhotos()
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [split, setSplit] = useState(50)
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 })
  const [overlay, setOverlay] = useState<Overlay>(() => overlayFor(settings.preset))
  const [mobile, setMobile] = useState(false)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const stage = useRef<HTMLDivElement>(null)

  useEffect(() => setOverlay(overlayFor(settings.preset)), [settings.preset])
  useEffect(() => {
    let stale = false
    setBusy(true)
    const timer = setTimeout(() => {
      photoApi.preview(item.info.path, settings)
        .then((r) => { if (!stale) { setResult(r); setError(null) } })
        .catch((e) => !stale && setError(String(e)))
        .finally(() => !stale && setBusy(false))
    }, 250)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [item.info.path, settings])

  useEffect(() => {
    const node = stage.current!
    const observer = new ResizeObserver(() => setBox({ w: node.clientWidth, h: node.clientHeight }))
    observer.observe(node)
    // React's wheel listener is passive, so it cannot stop the page from scrolling.
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = node.getBoundingClientRect()
      const px = e.clientX - rect.left - rect.width / 2
      const py = e.clientY - rect.top - rect.height / 2
      setView((v) => {
        const zoom = Math.min(16, Math.max(1, v.zoom * Math.exp(-e.deltaY * 0.0016)))
        if (zoom === 1) return { zoom, x: 0, y: 0 }
        const k = zoom / v.zoom
        // Keep the point under the cursor where it is.
        return { zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
      })
    }
    node.addEventListener('wheel', wheel, { passive: false })
    const key = (e: KeyboardEvent) => e.key === 'Escape' && set({ previewId: null })
    window.addEventListener('keydown', key)
    return () => {
      observer.disconnect()
      node.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', key)
    }
  }, [set])

  const drag = (e: ReactPointerEvent, move: (dx: number, dy: number, event: PointerEvent) => void) => {
    e.stopPropagation()
    const { clientX, clientY } = e
    const onMove = (ev: PointerEvent) => move(ev.clientX - clientX, ev.clientY - clientY, ev)
    const up = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', up)
  }
  const pan = (e: ReactPointerEvent) => {
    const from = view
    drag(e, (dx, dy) => from.zoom > 1 && setView({ zoom: from.zoom, x: from.x + dx, y: from.y + dy }))
  }
  const divide = (e: ReactPointerEvent) =>
    drag(e, (_x, _y, ev) => {
      const rect = stage.current!.getBoundingClientRect()
      setSplit(Math.min(100, Math.max(0, ((ev.clientX - rect.left) / rect.width) * 100)))
    })

  const aspect = result ? result.width / Math.max(1, result.height) : 16 / 9
  // Phone lists show thumbnails about this wide.
  const width = mobile ? 180 : Math.min(box.w, box.h * aspect)
  const height = width / aspect
  const picture = (src: string, alt: string) => (
    <div className="absolute top-1/2 left-1/2" style={{ width, height, marginLeft: -width / 2, marginTop: -height / 2, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
      <img src={src} alt={alt} draggable={false} className="h-full w-full" style={{ imageRendering: view.zoom > 3 ? 'pixelated' : 'auto' }} />
    </div>
  )

  return (
    <Modal wide>
      <div className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{item.info.fileName}</h2>
        {busy && <Loader2 className="size-4 animate-spin text-sky-400" />}
        <Segmented value={overlay} onChange={setOverlay} options={[['off', 'Off'], ['youtube', 'YouTube Thumbnail'], ['shorts', 'Shorts / Reels']]} />
        <button className={`btn ${mobile ? '!border-sky-400/70 !bg-sky-400/20' : ''}`} onClick={() => { setMobile(!mobile); setView({ zoom: 1, x: 0, y: 0 }) }}>
          <Smartphone className="size-3.5" /> Mobile size
        </button>
        <button className="btn !p-1.5" aria-label="Close preview" onClick={() => set({ previewId: null })}><X className="size-4" /></button>
      </div>
      {error && <p className="mt-3 text-rose-300 select-text">{error}</p>}
      <div ref={stage} onPointerDown={pan} onDoubleClick={() => setView({ zoom: 1, x: 0, y: 0 })}
        className="relative mt-3 h-[62vh] cursor-grab touch-none overflow-hidden rounded-xl bg-black/60 active:cursor-grabbing">
        {result && box.w > 0 && (
          <>
            {picture(result.compressed, 'Compressed')}
            <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
              <div className="absolute top-1/2 left-1/2 bg-[#000]" style={{ width, height, marginLeft: -width / 2, marginTop: -height / 2, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }} />
              {picture(result.original, 'Original')}
            </div>
            {/* The guides sit above both layers and move with them. */}
            <div className="pointer-events-none absolute top-1/2 left-1/2" style={{ width, height, marginLeft: -width / 2, marginTop: -height / 2, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
              <SafeZones overlay={overlay} width={width} />
            </div>
            <div className="absolute inset-y-0 -ml-2 w-4 cursor-ew-resize" style={{ left: `${split}%` }} onPointerDown={divide}>
              <div className="mx-auto h-full w-0.5 bg-[#fff] shadow-[0_0_12px_#fff]" />
            </div>
            <span className="pointer-events-none absolute top-2 left-2 rounded-full bg-slate-950/70 px-2 py-0.5 text-[#fff]">Original</span>
            <span className="pointer-events-none absolute top-2 right-2 rounded-full bg-slate-950/70 px-2 py-0.5 text-[#fff]">Compressed</span>
            <span className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-slate-950/80 px-3 py-1 whitespace-nowrap text-[#fff]">
              {result.width}×{result.height} · {result.format.toUpperCase()} · {bytes(result.sourceBytes)} → <b>{bytes(result.bytes)}</b> ({percent(result.sourceBytes, result.bytes)})
            </span>
          </>
        )}
      </div>
      <p className="mt-2 text-[11px] text-slate-400">Wheel to zoom, drag to pan, double-click to reset. Guides are never saved into the image.</p>
    </Modal>
  )
}

export default function PhotoPreview() {
  const item = usePhotos((s) => s.items.find((i) => i.id === s.previewId))
  return item ? <Compare key={item.id} item={item} /> : null
}
