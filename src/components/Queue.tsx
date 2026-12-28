import Filmstrip from './Filmstrip'
import { addAny } from '../lib/drop'
import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Clapperboard, GripVertical, FileText, Film, FolderOpen, FolderPlus, Layers, Loader2, Plus, Scissors, SplitSquareHorizontal, Upload, X } from 'lucide-react'
import { api, pickFiles, pickFolder } from '../lib/api'
import { bytes, change, time, codecName } from '../lib/format'
import { presetById, presetName } from '../lib/presets'
import { cancelOne, editable, useStore } from '../lib/store'
import type { Bloat, QueueItem } from '../lib/types'

const BADGE: Record<Bloat, { label: string; badge: string; glow: string }> = {
  bloated: { label: 'Bloated', badge: 'bg-rose-500/20 text-rose-300', glow: 'shadow-[0_0_22px_rgb(244_63_94/0.2)] !border-rose-400/30' },
  average: { label: 'Average', badge: 'bg-white/10 text-slate-300', glow: '' },
  efficient: { label: 'Efficient', badge: 'bg-emerald-500/20 text-emerald-300', glow: '' },
}

function EncoderTag({ encoder }: { encoder: string }) {
  if (encoder === 'copy') return <span className="rounded-md bg-white/7 px-1.5">No re-encode</span>
  const gpu = /_(nvenc|amf|qsv)$/.test(encoder)
  return (
    <span title={encoder} className={`rounded-md px-1.5 ${gpu ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`}>
      {gpu ? 'GPU' : 'CPU'}
    </span>
  )
}

function Card({ item }: { item: QueueItem }) {
  const { update, remove, unmerge, set, items } = useStore()
  const media = item.clips[0].media
  const merged = item.clips.length > 1
  const bloat = BADGE[media.bloat]
  const source = item.clips.reduce((n, c) => n + c.media.sizeBytes, 0)
  const output = item.result?.outputBytes ?? item.analysis?.estimatedBytes
  const running = item.status === 'running'
  // Copying keeps the codec, which is easy to mistake for a conversion.
  const staysCodec = item.preset.mode === 'remux' && ['av1', 'vp9'].includes(media.videoCodec)
  // Null means the video is copied as it is.
  const outputCodec = item.preset.mode === 'remux' ? null : (item.result?.outputCodec ?? item.preset.videoCodec)
  // A constant-quality size is only a guess until samples have been encoded.
  const rough = !item.result && item.preset.mode === 'quality' && (!item.analysis?.measured || item.analysis.rough)
  const trimmed = item.clips.some((c) => c.trimStart !== null || c.trimEnd !== null)
  const p = item.progress
  const [held, setHeld] = useState(false)

  const select = (additive: boolean) =>
    useStore.setState({
      items: items.map((i) =>
        i.id === item.id ? { ...i, selected: additive || !i.selected || items.filter((x) => x.selected).length > 1 } : additive ? i : { ...i, selected: false }),
    })

  // Pointer events, because the window's file drop switches off HTML drag and drop on Windows.
  const grab = (e: React.PointerEvent) => {
    e.preventDefault()
    setHeld(true)
    const move = (ev: PointerEvent) => {
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('li[data-id]')?.dataset.id
      if (over && over !== item.id) useStore.getState().move(item.id, over)
    }
    const up = () => {
      setHeld(false)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      void api.reorder(useStore.getState().items.map((i) => i.id))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  return (
    <li
      data-id={item.id}
      onClick={(e) => select(e.ctrlKey || e.metaKey || e.shiftKey)}
      className={`glass spring rise group flex cursor-pointer gap-3 rounded-2xl p-2.5 ${bloat.glow} ${item.selected ? '!border-sky-400/70 !bg-sky-400/10' : ''} ${held ? 'opacity-70 !border-sky-400' : ''}`}
    >
      <button className="-mr-2 cursor-grab touch-none self-center text-slate-500 hover:text-sky-300 active:cursor-grabbing" title="Drag to reorder"
        onPointerDown={grab} onClick={(e) => e.stopPropagation()}>
        <GripVertical className="size-4" />
      </button>
      <input type="checkbox" aria-label="Include in queue" className="self-center" checked={item.included} disabled={!editable(item)}
        onClick={(e) => e.stopPropagation()} onChange={(e) => update(item.id, { included: e.target.checked })} />
      <div className="flex h-[68px] w-28 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-black/40">
        {item.thumb ? <img src={item.thumb} alt="" className="h-full w-full object-cover" /> : <Film className="size-5 text-slate-600" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium" title={item.clips.map((c) => c.media.path).join('\n')}>
            {merged ? `${media.fileName} + ${item.clips.length - 1} more` : media.fileName}
          </span>
          {!merged && <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${bloat.badge}`} title={`${media.mbps.toFixed(1)} Mbps · ${media.mbPerMin.toFixed(0)} MB/min`}>{bloat.label}</span>}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-400">
          <span className="rounded-md bg-white/7 px-1.5">{media.width}×{media.height} · {Math.round(media.fps)} fps</span>
          {outputCodec === null ? (
            <span>{codecName(media.videoCodec)} · kept</span>
          ) : (
            <span className="rounded-md bg-sky-500/15 px-1.5 text-sky-300" title={item.result ? 'Read back from the finished file' : 'What the file will be converted to'}>
              {codecName(media.videoCodec)} → {codecName(outputCodec)}
            </span>
          )}
          <span>{time(item.clips.reduce((n, c) => n + ((c.trimEnd ?? c.media.duration) - (c.trimStart ?? 0)), 0))}</span>
          <span>{presetName(item.preset.id, useStore.getState().settings.customPresets)}</span>
          {item.analysis && editable(item) && <EncoderTag encoder={item.analysis.encoder} />}
          {item.short && <span className="rounded-md bg-violet-500/20 px-1.5 text-violet-300">Short 9:16</span>}
          {trimmed && <Scissors className="size-3 text-sky-300" />}
        </div>
        <div className="mt-1 flex items-center gap-1.5">
          <span>{bytes(source)}</span>
          <span className="text-slate-500">→</span>
          {item.status === 'idle' && item.included && rough && !item.analysis?.measured ? (
            <span className="flex items-center gap-1 text-slate-400"><Loader2 className="size-3 animate-spin" /> measuring real size…</span>
          ) : (
            <>
              <span className="font-semibold">{output === undefined ? '…' : `${item.result ? '' : '~'}${bytes(output)}`}</span>
              {output !== undefined && !item.part && <span className={output < source ? 'text-emerald-400' : 'text-amber-300'}>{change(source, output)}</span>}
              {rough && output !== undefined && <span className="text-slate-500">rough guess</span>}
            </>
          )}
        </div>

        {running && (
          <div className="mt-1.5">
            <div className="h-1.5 overflow-hidden rounded-full bg-black/40">
              <div className="shimmer h-full rounded-full bg-gradient-to-r from-sky-400 to-violet-500 transition-[width]" style={{ width: `${p?.percent ?? 0}%` }} />
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {p ? `${p.percent.toFixed(0)}% · ${p.fps.toFixed(0)} FPS · ${p.speed.toFixed(2)}x · ETA ${p.etaSeconds === null ? '—' : time(p.etaSeconds)}${p.totalPasses > 1 ? ` · pass ${p.currentPass}/${p.totalPasses}` : ''}` : 'Starting…'}
              {p && <> <EncoderTag encoder={p.encoder} /></>}
            </div>
          </div>
        )}
        {item.status === 'queued' && <p className="mt-1 text-sky-300">Waiting in queue</p>}
        {item.status === 'cancelled' && <p className="mt-1 text-slate-400">Cancelled. The partial file was removed.</p>}
        {item.status === 'done' && (
          <p className="mt-1 flex items-center gap-1 text-emerald-400">
            <CheckCircle2 className="done-pop size-3.5" /> Done{item.result?.replaced && ' · original moved to Recycle Bin'}
            {item.result?.note && <span className="text-amber-300"> · {item.result.note}</span>}
          </p>
        )}
        {item.status === 'done' && item.result && !merged && !item.short && !item.result.replaced && item.preset.mode !== 'remux' && (
          <Quality item={item} />
        )}
        {item.converted && editable(item) && (
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-violet-300">
            <CheckCircle2 className="size-3.5 shrink-0" />
            <span title={item.converted}>Already has an H.264 copy, so it is skipped.</span>
            <button className="btn !py-0.5" onClick={(e) => { e.stopPropagation(); update(item.id, { converted: undefined, included: true }) }}>Convert anyway</button>
            <button className="btn !py-0.5" onClick={(e) => { e.stopPropagation(); void api.reveal(item.converted!).catch((err) => set({ error: String(err) })) }}>Show copy</button>
          </p>
        )}
        {staysCodec && !running && item.status !== 'queued' && (
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-amber-300">
            <AlertTriangle className="size-3 shrink-0" />
            <span>{item.status === 'done' ? 'Copied, not converted: this file is still' : 'Copy only: the video stays'} {media.videoCodec.toUpperCase()}. Some editors, including Premiere Pro, may not open it.</span>
            <button className="btn !py-0.5" onClick={(e) => {
              e.stopPropagation()
              update(item.id, { preset: presetById('premiere'), status: 'idle', included: true, result: undefined, error: undefined, log: undefined, progress: undefined, analysis: undefined, analysisError: undefined })
            }}>Convert to H.264 instead</button>
          </p>
        )}
        {(item.error || item.analysisError) && <p className="mt-1 whitespace-pre-wrap text-rose-300 select-text">{item.error ?? item.analysisError}</p>}
        {editable(item) && item.analysis?.warnings.map((w) => (
          <p key={w.code} className={`mt-1 flex items-start gap-1 ${w.blocking ? 'text-amber-300' : 'text-slate-400'}`}>
            <AlertTriangle className="mt-0.5 size-3 shrink-0" />
            <span>{w.message}</span>
            {w.code === 'audio_incompatible' && (
              <button className="btn !py-0.5" onClick={(e) => { e.stopPropagation(); update(item.id, { preset: { ...item.preset, audioMode: 'auto' }, analysis: undefined }) }}>
                Re-encode audio only
              </button>
            )}
          </p>
        ))}
      </div>

      <div className="flex shrink-0 flex-col items-end justify-between gap-1" onClick={(e) => e.stopPropagation()}>
        {running || item.status === 'queued' ? (
          <button className="btn !p-1.5" title="Cancel" onClick={() => void cancelOne(item.id)}><X className="size-3.5" /></button>
        ) : (
          <button className="btn !p-1.5" title="Remove from list" onClick={() => remove(item.id)}><X className="size-3.5" /></button>
        )}
        <div className="flex gap-1">
          {merged && editable(item) && <button className="btn !p-1.5" title="Split back into separate files" onClick={() => unmerge(item.id)}><Layers className="size-3.5" /></button>}
          {item.log && <button className="btn !p-1.5" title="Activity log" onClick={() => set({ logId: item.id })}><FileText className="size-3.5" /></button>}
          {!merged && !item.part && <button className="btn !p-1.5" title="Clips, Shorts and thumbnail" onClick={() => set({ studioId: item.id })}><Clapperboard className="size-3.5" /></button>}
          {!merged && !item.short && <button className="btn !p-1.5" title="Preview" onClick={() => set({ previewId: item.id })}><SplitSquareHorizontal className="size-3.5" /></button>}
          <button className="btn !p-1.5" title="Trim" disabled={!editable(item)} onClick={() => {
            useStore.setState({ items: items.map((i) => ({ ...i, selected: i.id === item.id })) })
            setTimeout(() => document.getElementById('trim')?.scrollIntoView({ behavior: 'smooth' }), 50)
          }}><Scissors className="size-3.5" /></button>
          <button className="btn !p-1.5" title="Reveal in Explorer" onClick={() => void api.reveal(item.result?.outputPath ?? media.path).catch((e) => set({ error: String(e) }))}>
            <FolderOpen className="size-3.5" />
          </button>
        </div>
      </div>
    </li>
  )
}

function Quality({ item }: { item: QueueItem }) {
  const update = useStore((s) => s.update)
  const { media, trimStart, trimEnd } = item.clips[0]
  const score = item.score
  const check = async () => {
    update(item.id, { score: 'checking' })
    try {
      const found = await api.quality(media.path, item.result!.outputPath, trimStart ?? 0, (trimEnd ?? media.duration) - (trimStart ?? 0))
      update(item.id, { score: found })
    } catch (e) {
      update(item.id, { score: undefined })
      useStore.getState().set({ error: String(e) })
    }
  }
  if (score === undefined) return <button className="btn mt-1 !py-0.5" onClick={(e) => { e.stopPropagation(); void check() }}>Check quality</button>
  if (score === 'checking') return <p className="mt-1 flex items-center gap-1 text-slate-400"><Loader2 className="size-3 animate-spin" /> comparing with the original…</p>
  const vmaf = score.kind === 'vmaf'
  const grade = (vmaf ? [95, 90, 80] : [0.98, 0.96, 0.92]).findIndex((min) => score.value >= min)
  const words = ['Looks the same as the original', 'Very close to the original', 'Some detail lost', 'Visibly softer than the original']
  return (
    <p className={`mt-1 ${grade === 0 || grade === 1 ? 'text-emerald-400' : 'text-amber-300'}`}>
      {words[grade < 0 ? 3 : grade]} · {vmaf ? `VMAF ${score.value.toFixed(1)} of 100` : `SSIM ${score.value.toFixed(3)} of 1`}
    </p>
  )
}

export default function Queue({ dragging }: { dragging: boolean }) {
  const { items, loading, error, addPaths, merge, set, premiereReady } = useStore()
  const addFiles = async () => addPaths(await pickFiles())
  const addFolder = async () => {
    const folder = await pickFolder()
    if (folder) await addAny([folder])
  }
  const selected = items.filter((i) => i.selected && editable(i)).length
  const filtered = items.some((i) => !i.included)
  const onlyBloated = () =>
    useStore.setState({ items: items.map((i) => ({ ...i, included: i.clips.length === 1 && i.clips[0].media.bloat === 'bloated' })) })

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
          <p className="mt-4 text-lg font-medium">{loading ? 'Analyzing…' : 'Drop videos or folders to analyze & compress'}</p>
          <p className="mt-1 text-slate-400">Nothing is changed until you press Start Queue.</p>
          <div className="mt-5 flex gap-2">
            <button className="btn btn-primary" onClick={() => void addFiles()}><Plus className="size-4" /> Add files</button>
            <button className="btn" onClick={() => void addFolder()}><FolderPlus className="size-4" /> Add folder</button>
            <button className="btn" onClick={() => void premiereReady()}><Clapperboard className="size-4" /> Premiere Ready folder</button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn" onClick={() => void addFiles()}><Plus className="size-3.5" /> Files</button>
            <button className="btn" onClick={() => void addFolder()}><FolderPlus className="size-3.5" /> Folder</button>
            {loading > 0 && <Loader2 className="size-4 animate-spin text-sky-400" />}
            <button className="btn" onClick={() => void premiereReady()} title="Queue only what Premiere Pro cannot open, as H.264"><Clapperboard className="size-3.5" /> Premiere Ready</button>
            <div className="flex-1" />
            <button className="btn" disabled={selected < 2} onClick={merge} title="Ctrl+click to select several"><Layers className="size-3.5" /> Merge Selected</button>
            <button className="btn" onClick={onlyBloated}>Queue Only Bloated</button>
            {filtered && <button className="btn" onClick={() => useStore.setState({ items: items.map((i) => ({ ...i, included: true })) })}>Include all</button>}
            <button className="btn" onClick={() => useStore.setState({ items: items.filter((i) => i.status !== 'done') })}>Clear done</button>
          </div>
          <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
            {items.map((item) => <Card key={item.id} item={item} />)}
          </ul>
          <Filmstrip />
        </>
      )}
    </main>
  )
}
