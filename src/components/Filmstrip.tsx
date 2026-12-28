import { useEffect, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { api } from '../lib/api'
import { time } from '../lib/format'
import { editable, useStore } from '../lib/store'
import type { QueueItem } from '../lib/types'

const COUNT = 10
const at = (duration: number, n: number) => (duration * (n + 0.5)) / COUNT

function Strip({ item }: { item: QueueItem }) {
  const update = useStore((s) => s.update)
  const { media, trimStart, trimEnd } = item.clips[0]
  const [frames, setFrames] = useState<(string | null)[]>(Array(COUNT).fill(null))
  const [index, setIndex] = useState(3)
  const [large, setLarge] = useState<{ n: number; url: string } | null>(null)

  useEffect(() => {
    let stop = false
    void (async () => {
      for (let n = 0; n < COUNT && !stop; n++) {
        const url = await api.thumbnail(media.path, at(media.duration, n), 200).catch(() => null)
        if (!stop) setFrames((f) => f.map((old, i) => (i === n ? url : old)))
      }
    })()
    return () => {
      stop = true
    }
  }, [media.path, media.duration])

  useEffect(() => {
    let stop = false
    void api.thumbnail(media.path, at(media.duration, index), 960).then((url) => !stop && setLarge({ n: index, url })).catch(() => {})
    return () => {
      stop = true
    }
  }, [index, media.path, media.duration])

  const moment = at(media.duration, index)
  // Trimming from a frame: what you see is where the clip starts or ends.
  const trim = (patch: { trimStart?: number; trimEnd?: number }) =>
    update(item.id, { clips: [{ ...item.clips[0], ...patch }], status: 'idle', analysis: undefined, result: undefined, progress: undefined })
  const shown = large?.n === index ? large.url : frames[index]

  return (
    <div className="flex gap-3">
      <div className="relative h-36 w-64 shrink-0 overflow-hidden rounded-xl bg-black/50">
        {shown && <img key={index} src={shown} alt={`Frame at ${time(moment)}`} className="fade-in h-full w-full object-contain" />}
        <span className="absolute bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-slate-950/70 px-2 text-[11px] whitespace-nowrap text-[#fff]">
          Frame {index + 1} of {COUNT} · {time(moment)}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
        <div className="flex gap-1 overflow-x-auto pb-1">
          {frames.map((url, n) => (
            <button key={n} onClick={() => setIndex(n)} aria-label={`Frame ${n + 1}`}
              className={`spring h-14 w-24 shrink-0 cursor-pointer overflow-hidden rounded-lg border-2 bg-black/40 hover:-translate-y-0.5 ${n === index ? 'border-sky-400' : 'border-transparent opacity-60'}`}>
              {url ? <img src={url} alt="" className="fade-in h-full w-full object-cover" /> : <span className="shimmer block h-full w-full" />}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button className="btn !p-1.5" aria-label="Previous frame" disabled={index === 0} onClick={() => setIndex(index - 1)}><ChevronLeft className="size-3.5" /></button>
          <button className="btn !p-1.5" aria-label="Next frame" disabled={index === COUNT - 1} onClick={() => setIndex(index + 1)}><ChevronRight className="size-3.5" /></button>
          <button className="btn" disabled={!editable(item) || moment >= (trimEnd ?? media.duration) - 0.5} onClick={() => trim({ trimStart: +moment.toFixed(1) })}>Start here</button>
          <button className="btn" disabled={!editable(item) || moment <= (trimStart ?? 0) + 0.5} onClick={() => trim({ trimEnd: +moment.toFixed(1) })}>End here</button>
          {(trimStart !== null || trimEnd !== null) && editable(item) && (
            <button className="btn" onClick={() => update(item.id, { clips: [{ ...item.clips[0], trimStart: null, trimEnd: null }], status: 'idle', analysis: undefined })}>Reset trim</button>
          )}
        </div>
      </div>
    </div>
  )
}

export default function Filmstrip() {
  const items = useStore((s) => s.items)
  const [open, setOpen] = useState(true)
  const item = items.find((i) => i.selected) ?? items[0]
  if (!item || item.clips.length > 1) return null
  return (
    <section className="glass rise shrink-0 rounded-2xl p-2.5">
      <button className="flex w-full cursor-pointer items-center gap-2 text-[11px] font-semibold tracking-wide text-slate-400" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="min-w-0 flex-1 truncate text-left">Filmstrip · {item.clips[0].media.fileName}</span>
        <ChevronDown className={`spring size-4 ${open ? '' : 'rotate-180'}`} />
      </button>
      {open && <div className="mt-2"><Strip key={item.id} item={item} /></div>}
    </section>
  )
}
