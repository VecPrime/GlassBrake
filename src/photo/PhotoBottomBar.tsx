import { Play, Square } from 'lucide-react'
import { duplicates, runnable, usePhotos } from './store'
import { bytes } from '../lib/format'

export default function PhotoBottomBar() {
  const { items, settings, running, progress, start, stop } = usePhotos()
  const dupes = duplicates(items)
  const list = items.filter((i) => runnable(i, settings, dupes))
  const saved = list.reduce((n, i) => n + (i.plan ? i.info.sizeBytes - i.plan.estimatedBytes : 0), 0)
  return (
    <footer className="glass flex shrink-0 items-center gap-3 rounded-2xl px-4 py-2.5">
      <div className="min-w-0 flex-1">
        {running ? (
          <div className="flex items-center gap-3">
            <span>{progress.done} of {progress.total}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/40">
              <div className="shimmer h-full rounded-full bg-gradient-to-r from-sky-400 to-violet-500 transition-[width]" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
            </div>
          </div>
        ) : list.length ? (
          <span className="text-[14px]">
            {saved >= 0 ? <>Saving <b className="text-emerald-400">~{bytes(saved)}</b></> : <>Output grows by <b className="text-amber-300">~{bytes(-saved)}</b></>} across {list.length} image{list.length > 1 ? 's' : ''}
          </span>
        ) : <span className="text-slate-400">{items.length ? 'Nothing left to compress with these settings' : 'Add photos to see estimated savings'}</span>}
      </div>
      {running && <button className="btn" onClick={stop} title="Images already being compressed will finish"><Square className="size-3.5" /> Stop</button>}
      <button className="btn btn-primary ready-glow !px-5 !py-2" disabled={running || !list.length} onClick={() => void start()}>
        <Play className="size-4" /> Compress{list.length > 0 && !running && ` (${list.length})`}
      </button>
    </footer>
  )
}
