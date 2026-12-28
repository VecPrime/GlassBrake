import { useState, type ReactNode } from 'react'
import { ChevronDown, Flame, FolderOpen, Subtitles } from 'lucide-react'
import { pickFolder } from '../lib/api'
import { time } from '../lib/format'
import { PRESETS, SIZE_PILLS } from '../lib/presets'
import { editable, useStore } from '../lib/store'
import type { PresetConfig, QueueItem, SubMode } from '../lib/types'

const Section = ({ title, children, id }: { title: string; children: ReactNode; id?: string }) => (
  <section id={id} className="glass rounded-2xl p-3">
    <h2 className="mb-2 text-[11px] font-semibold tracking-wide text-slate-400">{title}</h2>
    {children}
  </section>
)

const Pill = ({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: ReactNode; title?: string }) => (
  <button title={title} onClick={onClick} className={`btn !rounded-full !py-1 ${on ? '!border-sky-400/70 !bg-sky-400/20' : ''}`}>{children}</button>
)

function Trim({ item }: { item: QueueItem }) {
  const edit = useStore((s) => s.edit)
  const { media, trimStart, trimEnd } = item.clips[0]
  const start = trimStart ?? 0
  const end = trimEnd ?? media.duration
  const step = 0.1
  const set = (s: number, e: number) =>
    edit((i) => ({
      clips: [{ ...i.clips[0], trimStart: s > 0.05 ? +s.toFixed(1) : null, trimEnd: e < media.duration - 0.05 ? +e.toFixed(1) : null }],
    }))
  const pct = (v: number) => (media.duration ? (v / media.duration) * 100 : 0)
  return (
    <Section title="Trim" id="trim">
      <div className="trim relative h-7">
        <div className="absolute inset-x-0 top-2 h-3 rounded-full bg-black/45" />
        <div className="absolute top-2 h-3 rounded-full bg-sky-500/50" style={{ left: `${pct(start)}%`, right: `${100 - pct(end)}%` }} />
        <input type="range" aria-label="Trim start" min={0} max={media.duration} step={step} value={start}
          onChange={(e) => set(Math.min(+e.target.value, end - 0.5), end)} />
        <input type="range" aria-label="Trim end" min={0} max={media.duration} step={step} value={end}
          onChange={(e) => set(start, Math.max(+e.target.value, start + 0.5))} />
      </div>
      <div className="mt-1 flex justify-between text-slate-400">
        <span>Start {time(start)}</span><span>Keeps {time(end - start)}</span><span>End {time(end)}</span>
      </div>
    </Section>
  )
}

function Tracks({ item }: { item: QueueItem }) {
  const edit = useStore((s) => s.edit)
  const { media } = item.clips[0]
  const kept = item.audioTracks ?? media.audio.map((a) => a.index)
  const sub = (index: number, mode: SubMode) =>
    edit((i) => {
      const subtitles = { ...i.subtitles, [index]: mode }
      // Only one track can be burned into the picture.
      if (mode === 'burn') for (const s of media.subtitles) if (s.index !== index && subtitles[s.index] === 'burn') subtitles[s.index] = 'soft'
      return { subtitles }
    })
  return (
    <Section title="Audio & subtitles">
      <p className="mb-2 text-slate-400">
        {item.preset.audioMode === 'auto' ? 'Keeps every ticked track: copied if compatible, else AAC.' : item.preset.audioMode === 'copy' ? 'Audio is copied untouched.' : 'Audio is re-encoded to AAC.'}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {media.audio.length === 0 && <span className="text-slate-500">No audio</span>}
        {media.audio.map((a, n) => (
          <Pill key={a.index} on={kept.includes(a.index)} title={a.title}
            onClick={() => edit(() => ({ audioTracks: kept.includes(a.index) ? kept.filter((i) => i !== a.index) : [...kept, a.index] }))}>
            {a.language || `Track ${n + 1}`} · {a.codec} · {a.channels}ch
          </Pill>
        ))}
      </div>
      {media.subtitles.map((s, n) => {
        const mode = item.subtitles[s.index] ?? 'soft'
        return (
          <div key={s.index} className="mt-2 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate">{s.language || `Subtitle ${n + 1}`} · {s.title || s.codec}</span>
            <label className={`flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 ${mode === 'soft' ? 'bg-sky-500/20 text-sky-200' : 'text-slate-500'}`} title="Embedded, can be toggled in the player">
              <input type="checkbox" checked={mode === 'soft'} onChange={(e) => sub(s.index, e.target.checked ? 'soft' : 'off')} /><Subtitles className="size-3" /> Soft
            </label>
            <label className={`flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 ${mode === 'burn' ? 'bg-orange-500/25 text-orange-200' : 'text-slate-500'}`} title="Permanently drawn into the video">
              <input type="checkbox" checked={mode === 'burn'} onChange={(e) => sub(s.index, e.target.checked ? 'burn' : 'off')} /><Flame className="size-3" /> Burn-in
            </label>
          </div>
        )
      })}
    </Section>
  )
}

function ProControls({ preset }: { preset: PresetConfig }) {
  const editPreset = useStore((s) => s.editPreset)
  const [open, setOpen] = useState(false)
  const encoding = preset.mode !== 'remux'
  const field = (label: string, control: ReactNode) => <label className="block text-slate-400">{label}<div className="mt-1 text-slate-100">{control}</div></label>
  const select = <K extends keyof PresetConfig>(key: K, options: [PresetConfig[K], string][]) => (
    <select className="field" value={String(preset[key])}
      onChange={(e) => editPreset({ [key]: options.find(([v]) => String(v) === e.target.value)![0] })}>
      {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
    </select>
  )
  return (
    <section className="glass rounded-2xl p-3">
      <button className="flex w-full cursor-pointer items-center justify-between text-[11px] font-semibold tracking-wide text-slate-400" onClick={() => setOpen(!open)} aria-expanded={open}>
        Pro Controls <ChevronDown className={`spring size-4 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {field('Container', select('container', [['mp4', 'MP4'], ['mkv', 'MKV'], ['mov', 'MOV']]))}
          {encoding && field('Video codec', select('videoCodec', [['h264', 'H.264'], ['hevc', 'H.265'], ['av1', 'AV1'], ['prores', 'ProRes HQ']]))}
          {preset.mode === 'quality' && preset.videoCodec !== 'prores' && (
            <div className="col-span-2">
              {field(`Quality (CRF / CQ) ${preset.crf}. Lower is better.`, (
                <input type="range" className="w-full" min={12} max={preset.videoCodec === 'av1' ? 55 : 40} value={preset.crf} onChange={(e) => editPreset({ crf: +e.target.value })} />
              ))}
            </div>
          )}
          {encoding && field('Encoder speed', select('speed', [['veryfast', 'Very fast'], ['fast', 'Fast'], ['medium', 'Medium'], ['slow', 'Slow'], ['slower', 'Slower']]))}
          {encoding && field('Pixel format', select('pixelFormat', [['yuv420p', '8-bit 4:2:0'], ['yuv420p10le', '10-bit 4:2:0']]))}
          {encoding && field('Max height', select('maxHeight', [[null, 'Source'], [2160, '2160p'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p']]))}
          {field('Audio', select('audioMode', [['auto', 'Copy if compatible'], ['copy', 'Copy only'], ['aac', 'Re-encode AAC']]))}
          {field('AAC bitrate', select('audioBitrateKbps', [[96, '96 kbps'], [128, '128 kbps'], [192, '192 kbps'], [256, '256 kbps'], [320, '320 kbps']]))}
          {field('Channels', select('audioChannels', [[null, 'Source'], [2, 'Stereo'], [1, 'Mono']]))}
          {encoding && (
            <>
              <div className="col-span-2 grid grid-cols-4 gap-1">
                {(['top', 'bottom', 'left', 'right'] as const).map((side) => (
                  <label key={side} className="text-slate-400">Crop {side}
                    <input className="field mt-1" type="number" min={0} step={2} value={preset.crop[side]}
                      onChange={(e) => editPreset({ crop: { ...preset.crop, [side]: Math.max(0, Math.round(+e.target.value) || 0) } })} />
                  </label>
                ))}
              </div>
              <label className="flex items-center gap-2"><input type="checkbox" checked={preset.deinterlace} onChange={(e) => editPreset({ deinterlace: e.target.checked })} /> Deinterlace</label>
              <label className="flex items-center gap-2" title="Target-size and all-intra modes always use the CPU for accuracy">
                <input type="checkbox" checked={preset.useHardware} disabled={preset.mode !== 'quality'} onChange={(e) => editPreset({ useHardware: e.target.checked })} /> Use GPU
              </label>
            </>
          )}
        </div>
      )}
    </section>
  )
}

export default function Inspector() {
  const { items, settings, editPreset, saveSettings } = useStore()
  const selected = items.filter((i) => i.selected)
  const shown = selected[0] ?? items[0]
  const preset = shown?.preset ?? settings.preset
  const single = selected.length === 1 ? selected[0] : items.length === 1 && !selected.length ? items[0] : undefined
  const detail = single && single.clips.length === 1 && editable(single) ? single : undefined

  return (
    <aside className="flex w-[340px] shrink-0 flex-col gap-2 overflow-y-auto pr-1">
      <p className="px-1 text-slate-400">
        {selected.length ? `Editing ${selected.length} selected` : shown ? items.length === 1 ? 'Editing this file' : `Changes apply to all ${items.length} files` : 'Defaults for new files'}
      </p>
      <Section title="Preset">
        <div className="grid grid-cols-2 gap-1.5">
          {PRESETS.map((p) => (
            <button key={p.config.id} onClick={() => editPreset(p.config, true)}
              className={`btn !block !px-2.5 !py-2 text-left ${preset.id === p.config.id ? '!border-sky-400/70 !bg-sky-400/15 shadow-[0_0_18px_rgb(56_189_248/0.25)]' : ''}`}>
              <span className="block font-medium">{p.name}</span>
              <span className="block text-[11px] text-slate-400">{p.hint}</span>
            </button>
          ))}
        </div>
      </Section>

      {preset.mode === 'target' && (
        <Section title="Target size">
          <div className="flex flex-wrap gap-1.5">
            {SIZE_PILLS.map((s) => (
              <Pill key={s.mb} on={preset.targetSizeMb === s.mb} title={s.hint} onClick={() => editPreset({ targetSizeMb: s.mb })}>{s.label}</Pill>
            ))}
          </div>
          <label className="mt-2 flex items-center gap-2 text-slate-400">Custom
            <input className="field !w-24" type="number" min={1} value={preset.targetSizeMb ?? ''} onChange={(e) => editPreset({ targetSizeMb: +e.target.value || null })} /> MB
          </label>
        </Section>
      )}

      {detail && <Tracks item={detail} />}
      {detail && <Trim item={detail} />}
      <ProControls preset={preset} />

      <Section title="Output">
        <div className="flex gap-1.5">
          <span className="field truncate" title={settings.outputDir ?? undefined}>{settings.outputDir ?? 'Same folder as source'}</span>
          <button className="btn" title="Choose folder" onClick={async () => { const d = await pickFolder(); if (d) saveSettings({ outputDir: d }) }}><FolderOpen className="size-3.5" /></button>
          {settings.outputDir && <button className="btn" onClick={() => saveSettings({ outputDir: null })}>Reset</button>}
        </div>
        <label className="mt-2 flex cursor-pointer items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={settings.replaceOriginal} onChange={(e) => saveSettings({ replaceOriginal: e.target.checked })} />
          <span>Replace original if output is smaller
            <span className="block text-[11px] text-slate-400">The original goes to the Recycle Bin after the output is verified.</span>
          </span>
        </label>
      </Section>
    </aside>
  )
}
