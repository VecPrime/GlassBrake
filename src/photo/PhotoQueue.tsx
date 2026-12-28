import { AlertTriangle, CheckCircle2, Eye, FolderOpen, FolderPlus, ImageIcon, Loader2, Plus, Sparkles, Upload, X } from 'lucide-react'
import { Segmented } from '../components/controls'
import { api, pickFolder } from '../lib/api'
import { addAny } from '../lib/drop'
import { bytes, change } from '../lib/format'
import { duplicates, isHeavyFormat, isOversized, matches, pickPhotos, skipReason, usePhotos, type Filter } from './store'
import type { PhotoItem, Skip } from './types'

const NAMES: Record<string, string> = { jpeg: 'JPEG', png: 'PNG', webp: 'WebP', avif: 'AVIF', bmp: 'BMP', tiff: 'TIFF' }

function skipText(why: Skip, minSavings: number) {
  return { optimized: 'Already optimized', 'low-quality': 'Skipped · already heavily compressed', savings: `Skipped · < ${minSavings}% savings`, duplicate: 'Duplicate' }[why]
}

const Pill = ({ tone, children }: { tone: 'amber' | 'violet' | 'slate' | 'rose' | 'green'; children: React.ReactNode }) => {
  const tones = {
    amber: 'bg-amber-500/20 text-amber-300', violet: 'bg-violet-500/25 text-violet-300', slate: 'bg-white/10 text-slate-300',
    rose: 'bg-rose-500/20 text-rose-300', green: 'bg-emerald-500/20 text-emerald-300',
  }
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${tones[tone]}`}>{children}</span>
}

function Card({ item, duplicate }: { item: PhotoItem; duplicate: boolean }) {
  const { settings, update, set, items } = usePhotos()
  const { info, plan, result } = item
  const why = item.status === 'skipped' ? (result?.skipped ?? null) : item.status === 'idle' ? skipReason(item, settings, duplicate ? new Set([item.id]) : new Set()) : null
  const output = item.status === 'done' ? result!.outputBytes : why ? undefined : plan?.estimatedBytes
  const size = item.status === 'done' ? result : plan
  const resized = size && (size.width !== info.width || size.height !== info.height)

  return (
    <li className={`glass spring rise lazy group flex items-center gap-3 rounded-2xl p-2.5 ${item.status === 'error' ? '!border-rose-400/40' : ''}`}>
      <input type="checkbox" aria-label="Include" checked={item.included} disabled={!!info.error} onChange={(e) => update(item.id, { included: e.target.checked })} />
      <div className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-black/40">
        {item.thumb ? <img src={item.thumb} alt="" className="fade-in h-full w-full object-cover" /> : <ImageIcon className="size-5 text-slate-500" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium" title={info.path}>{info.fileName}</span>
          {!info.error && isOversized(info, settings) && <Pill tone="amber">Oversized</Pill>}
          {!info.error && isHeavyFormat(info) && <Pill tone="slate">Heavy format</Pill>}
          {duplicate && <Pill tone="violet">Duplicate</Pill>}
        </div>
        {info.error ? (
          <p className="mt-1 flex items-center gap-1 text-rose-300"><AlertTriangle className="size-3.5 shrink-0" /> Skipped · {info.error}</p>
        ) : (
          <>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-slate-400">
              <span className="rounded-md bg-white/7 px-1.5">{NAMES[info.format] ?? info.format}{plan && plan.format !== info.format ? ` → ${NAMES[plan.format]}` : ''}</span>
              <span>{info.width}×{info.height}{resized ? ` → ${size.width}×${size.height}` : ''}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span>{bytes(info.sizeBytes)}</span>
              {output !== undefined && (
                <>
                  <span className="text-slate-500">→</span>
                  <span className="font-semibold">{item.status === 'done' ? '' : '~'}{bytes(output)}</span>
                  <Pill tone={output < info.sizeBytes ? 'green' : 'amber'}>{change(info.sizeBytes, output)}</Pill>
                </>
              )}
              {item.status === 'queued' && <span className="text-sky-300">Waiting</span>}
              {item.status === 'running' && <span className="flex items-center gap-1 text-sky-300"><Loader2 className="size-3.5 animate-spin" /> Compressing</span>}
              {item.status === 'done' && <span className="flex items-center gap-1 text-emerald-400"><CheckCircle2 className="done-pop size-3.5" /> {result?.replaced ? 'Replaced · original in Recycle Bin' : 'Done'}</span>}
              {why && <Pill tone="slate">{skipText(why, settings.minSavings)}</Pill>}
              {why && (
                <button className="btn !py-0.5" onClick={() => update(item.id, { force: true, status: 'idle', result: undefined, included: true })}>Compress anyway</button>
              )}
              {item.force && item.status === 'idle' && <Pill tone="violet">Forced</Pill>}
            </div>
            {item.error && <p className="mt-1 text-rose-300 select-text">{item.error}</p>}
            {item.status === 'running' && <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-black/40"><div className="loading-bar h-full w-1/3 rounded-full bg-gradient-to-r from-sky-400 to-violet-500" /></div>}
          </>
        )}
      </div>
      <div className="flex shrink-0 gap-1">
        {!info.error && <button className="btn !p-1.5" title="Compare" onClick={() => set({ previewId: item.id })}><Eye className="size-3.5" /></button>}
        {result?.outputPath && <button className="btn !p-1.5" title="Reveal in Explorer" onClick={() => void api.reveal(result.outputPath!)}><FolderOpen className="size-3.5" /></button>}
        <button className="btn !p-1.5" title="Remove from list" disabled={item.status === 'running' || item.status === 'queued'}
          onClick={() => set({ items: items.filter((i) => i.id !== item.id) })}><X className="size-3.5" /></button>
      </div>
    </li>
  )
}

/** What a folder holds and how much of it could be recovered, before anything is run. */
function BloatBanner({ dupes }: { dupes: Set<string> }) {
  const { items, settings, filter, set } = usePhotos()
  const readable = items.filter((i) => !i.info.error)
  const oversized = readable.filter((i) => isOversized(i.info, settings)).length
  const heavy = readable.filter((i) => isHeavyFormat(i.info)).length
  const recoverable = readable.reduce((n, i) => n + (i.plan && i.status !== 'done' && i.status !== 'skipped' && !skipReason(i, settings, dupes) ? Math.max(0, i.info.sizeBytes - i.plan.estimatedBytes) : 0), 0)
  const pick = (next: Filter) => set({ filter: next, items: items.map((i) => ({ ...i, included: matches(i, next, settings) })) })
  return (
    <section className="glass pop flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl !border-amber-400/30 px-3 py-2">
      <Sparkles className="size-4 text-amber-300" />
      <span><b>{oversized}</b> oversized</span>
      <span><b>{heavy}</b> heavy format</span>
      {dupes.size > 0 && <span><b>{dupes.size}</b> duplicate{dupes.size > 1 ? 's' : ''}</span>}
      <span className="min-w-0 flex-1">About <b className="text-emerald-400">{bytes(recoverable)}</b> recoverable</span>
      <Segmented value={filter} onChange={pick} options={[['all', 'All'], ['bloated', 'Bloated only'], ['large', `Large > ${settings.largeMb} MB`]]} />
    </section>
  )
}

function SummaryBanner() {
  const { summary, settings, set } = usePhotos()
  if (!summary) return null
  const reasons: Record<Skip, string> = { optimized: 'already optimized', 'low-quality': 'already heavily compressed', savings: `under ${settings.minSavings}% savings`, duplicate: 'exact copies' }
  const parts = [
    `${summary.savedBytes >= 0 ? `Saved ${bytes(summary.savedBytes)}` : `Grew by ${bytes(-summary.savedBytes)}`} across ${summary.images} image${summary.images === 1 ? '' : 's'}`,
    ...Object.entries(summary.skipped).map(([why, n]) => `${n} skipped as ${why === 'duplicate' && n === 1 ? 'an exact copy' : reasons[why as Skip]}`),
    ...(summary.failed ? [`${summary.failed} failed`] : []),
  ]
  return (
    <section role="status" className="glass pop flex items-center gap-3 rounded-2xl !border-emerald-400/40 !bg-emerald-500/10 px-3 py-2">
      <CheckCircle2 className="done-pop size-5 shrink-0 text-emerald-400" />
      <span className="min-w-0 flex-1 font-medium">{parts.join(' · ')}</span>
      <button aria-label="Dismiss" className="cursor-pointer" onClick={() => set({ summary: null })}><X className="size-4" /></button>
    </section>
  )
}

export default function PhotoQueue({ dragging }: { dragging: boolean }) {
  const { items, settings, filter, loading, error, set } = usePhotos()
  const dupes = duplicates(items)
  const shown = items.filter((i) => matches(i, filter, settings))
  const addFiles = async () => usePhotos.getState().add(await pickPhotos())
  const addFolder = async () => {
    const folder = await pickFolder()
    if (folder) await addAny([folder])
  }
  return (
    <main className={`flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-2xl ${dragging ? 'ring-2 ring-sky-400/70' : ''}`}>
      {error && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-rose-200">
          <span className="select-text">{error}</span>
          <button aria-label="Dismiss" className="cursor-pointer" onClick={() => set({ error: null })}><X className="size-4" /></button>
        </div>
      )}
      {items.length === 0 ? (
        <div className={`glass spring flex flex-1 flex-col items-center justify-center rounded-2xl !border-dashed ${dragging ? 'scale-[1.01] !bg-sky-400/10' : ''}`}>
          {loading ? <Loader2 className="size-10 animate-spin text-sky-400" /> : <Upload className="float size-10 text-sky-400" />}
          <p className="mt-4 text-lg font-medium">{loading ? 'Scanning…' : 'Drop photos or folders to compress'}</p>
          <p className="mt-1 text-slate-400">JPEG, PNG, WebP, AVIF, BMP and TIFF. Nothing changes until you press Start.</p>
          <div className="mt-5 flex gap-2">
            <button className="btn btn-primary" onClick={() => void addFiles()}><Plus className="size-4" /> Add photos</button>
            <button className="btn" onClick={() => void addFolder()}><FolderPlus className="size-4" /> Add folder</button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <button className="btn" onClick={() => void addFiles()}><Plus className="size-3.5" /> Photos</button>
            <button className="btn" onClick={() => void addFolder()}><FolderPlus className="size-3.5" /> Folder</button>
            {loading > 0 && <Loader2 className="size-4 animate-spin text-sky-400" />}
            <div className="flex-1" />
            <button className="btn" onClick={() => set({ items: items.filter((i) => i.status !== 'done') })}>Clear done</button>
            <button className="btn" disabled={usePhotos.getState().running} onClick={() => set({ items: [], summary: null, filter: 'all' })}>Clear all</button>
          </div>
          <SummaryBanner />
          <BloatBanner dupes={dupes} />
          <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
            {shown.map((item) => <Card key={item.id} item={item} duplicate={dupes.has(item.id)} />)}
          </ul>
        </>
      )}
    </main>
  )
}
