import { Pause, Play, Square } from 'lucide-react'
import { bytes } from '../lib/format'
import { ready, useStore } from '../lib/store'
import type { PostAction } from '../lib/types'

export default function BottomBar() {
  const { items, paused, postAction, set, start, cancelAll, togglePause } = useStore()
  const counted = items.filter((i) => i.included && (i.result || i.analysis))
  const saved = counted.reduce((n, i) => n + i.clips.reduce((s, c) => s + c.media.sizeBytes, 0) - (i.result?.outputBytes ?? i.analysis!.estimatedBytes), 0)
  const active = items.some((i) => i.status === 'running' || i.status === 'queued')
  const startable = items.filter(ready).length

  return (
    <footer className="glass flex shrink-0 items-center gap-3 rounded-2xl px-4 py-2.5">
      <div className="min-w-0 flex-1">
        {counted.length === 0 ? <span className="text-slate-400">Add videos to see estimated savings</span> : (
          <span className="text-[14px]">
            {saved >= 0 ? <>Saving <b className="text-emerald-400">~{bytes(saved)}</b></> : <>Output grows by <b className="text-amber-300">~{bytes(-saved)}</b></>}
            {' '}across {counted.length} file{counted.length > 1 ? 's' : ''}
          </span>
        )}
      </div>
      <label className="flex items-center gap-2 text-slate-400">When done
        <select className="field !w-40" value={postAction} onChange={(e) => set({ postAction: e.target.value as PostAction })}>
          <option value="none">Do Nothing</option>
          <option value="open">Open Output Folder</option>
          <option value="sound">Play Sound</option>
          <option value="sleep">Sleep PC</option>
          <option value="shutdown">Shutdown PC</option>
        </select>
      </label>
      <button className="btn" disabled={!active} onClick={() => void togglePause()} title="Running encodes finish; no new ones start">
        {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />} {paused ? 'Resume' : 'Pause after current'}
      </button>
      <button className="btn" disabled={!active} onClick={() => void cancelAll()}><Square className="size-3.5" /> Cancel all</button>
      <button className="btn btn-primary ready-glow !px-5 !py-2" disabled={!startable} onClick={() => void start()}>
        <Play className="size-4" /> Start Queue{startable > 0 && ` (${startable})`}
      </button>
    </footer>
  )
}
