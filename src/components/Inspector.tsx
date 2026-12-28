import { useState, type ReactNode } from 'react'
import { Flame, FolderOpen, Save, Subtitles, Trash2 } from 'lucide-react'
import { Segmented, Switch } from './controls'
import { pickFolder } from '../lib/api'
import { time } from '../lib/format'
import { PRESETS, SIZE_PILLS, SPEEDS } from '../lib/presets'
import { editable, useStore } from '../lib/store'
import type { PresetConfig, QueueItem, SubMode } from '../lib/types'

const Section = ({ title, children, id }: { title: string; children: ReactNode; id?: string }) => (
  <section id={id} className="glass rise rounded-2xl p-3">
    <h2 className="mb-2 text-[11px] font-semibold tracking-wide text-slate-400">{title}</h2>
    {children}
  </section>
)

const Pill = ({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: ReactNode; title?: string }) => (
  <button title={title} onClick={onClick} className={`btn !rounded-full !py-1 ${on ? '!border-sky-400/70 !bg-sky-400/20' : ''}`}>{children}</button>
)

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block text-slate-400">{label}<div className="mt-1 text-slate-100">{children}</div></label>
)

function Select<K extends keyof PresetConfig>({ preset, name, options }: { preset: PresetConfig; name: K; options: [PresetConfig[K], string][] }) {
  const editPreset = useStore((s) => s.editPreset)
  return (
    <select className="field" value={String(preset[name])} onChange={(e) => editPreset({ [name]: options.find(([v]) => String(v) === e.target.value)![0] })}>
      {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
    </select>
  )
}

function Trim({ item }: { item: QueueItem }) {
  const edit = useStore((s) => s.edit)
  const { media, trimStart, trimEnd } = item.clips[0]
  const start = trimStart ?? 0
  const end = trimEnd ?? media.duration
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
        <input type="range" aria-label="Trim start" min={0} max={media.duration} step={0.1} value={start}
          onChange={(e) => set(Math.min(+e.target.value, end - 0.5), end)} />
        <input type="range" aria-label="Trim end" min={0} max={media.duration} step={0.1} value={end}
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
    <Section title="Tracks">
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

function Presets({ preset }: { preset: PresetConfig }) {
  const { settings, editPreset, saveSettings } = useStore()
  const [naming, setNaming] = useState<string | null>(null)
  const card = (name: string, hint: string, config: PresetConfig, remove?: () => void) => (
    <div key={config.id} className="group relative">
      <button onClick={() => editPreset(config, true)}
        className={`btn !block h-full w-full !px-2.5 !py-2 text-left ${preset.id === config.id ? '!border-sky-400/70 !bg-sky-400/15 shadow-[0_0_18px_rgb(56_189_248/0.25)]' : ''}`}>
        <span className="block truncate font-medium">{name}</span>
        <span className="block truncate text-[11px] text-slate-400">{hint}</span>
      </button>
      {remove && <button aria-label={`Delete ${name}`} onClick={remove} className="absolute top-1 right-1 hidden cursor-pointer text-slate-400 group-hover:block hover:text-rose-400"><Trash2 className="size-3" /></button>}
    </div>
  )
  const save = () => {
    const name = naming?.trim()
    if (!name) return
    const config = { ...preset, id: `custom-${Date.now()}` }
    saveSettings({ customPresets: [...settings.customPresets, { name, config }] })
    editPreset(config, true)
    setNaming(null)
  }
  return (
    <>
      <Section title="Preset">
        <div className="grid grid-cols-2 gap-1.5">
          {PRESETS.map((p) => card(p.name, p.hint, p.config))}
          {settings.customPresets.map((p) =>
            card(p.name, 'My preset', p.config, () => saveSettings({ customPresets: settings.customPresets.filter((x) => x !== p) })))}
        </div>
        {naming === null ? (
          <button className="btn mt-2 w-full" onClick={() => setNaming('')}><Save className="size-3.5" /> Save current settings as a preset</button>
        ) : (
          <form className="mt-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); save() }}>
            <input autoFocus className="field" placeholder="Preset name" maxLength={40} value={naming} onChange={(e) => setNaming(e.target.value)} />
            <button className="btn" type="submit">Save</button>
            <button className="btn" type="button" onClick={() => setNaming(null)}>Cancel</button>
          </form>
        )}
      </Section>
      {preset.mode !== 'remux' && preset.videoCodec !== 'prores' && (
        <Section title="Encoding speed">
          <Segmented value={preset.speed} onChange={(speed) => editPreset({ speed })} options={SPEEDS.map((s) => [s.id as PresetConfig['speed'], s.label] as const)} />
        </Section>
      )}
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
    </>
  )
}

function Video({ preset }: { preset: PresetConfig }) {
  const editPreset = useStore((s) => s.editPreset)
  const encoding = preset.mode !== 'remux'
  return (
    <Section title="Video">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Container"><Select preset={preset} name="container" options={[['mp4', 'MP4'], ['mkv', 'MKV'], ['mov', 'MOV']]} /></Field>
        {encoding && <>
          <Field label="Video codec"><Select preset={preset} name="videoCodec" options={[['h264', 'H.264'], ['hevc', 'H.265'], ['av1', 'AV1'], ['prores', 'ProRes HQ']]} /></Field>
          <Field label="Frame rate"><Select preset={preset} name="fps" options={[[null, 'Same as source'], [120, 'Max 120'], [60, 'Max 60'], [30, 'Max 30'], [24, 'Max 24']]} /></Field>
          <Field label="Max height"><Select preset={preset} name="maxHeight" options={[[null, 'Source'], [2160, '2160p'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p']]} /></Field>
          <Field label="Pixel format"><Select preset={preset} name="pixelFormat" options={[['yuv420p', '8-bit 4:2:0'], ['yuv420p10le', '10-bit 4:2:0']]} /></Field>
          {preset.mode === 'quality' && preset.videoCodec !== 'prores' && (
            <div className="col-span-2">
              <Field label={`Quality (CRF / CQ) ${preset.crf}. Lower is better.`}>
                <input type="range" className="w-full" min={12} max={preset.videoCodec === 'av1' ? 55 : 40} value={preset.crf} onChange={(e) => editPreset({ crf: +e.target.value })} />
              </Field>
            </div>
          )}
          <div className="col-span-2 grid grid-cols-4 gap-1">
            {(['top', 'bottom', 'left', 'right'] as const).map((side) => (
              <label key={side} className="text-slate-400">Crop {side}
                <input className="field mt-1" type="number" min={0} step={2} value={preset.crop[side]}
                  onChange={(e) => editPreset({ crop: { ...preset.crop, [side]: Math.max(0, Math.round(+e.target.value) || 0) } })} />
              </label>
            ))}
          </div>
        </>}
      </div>
    </Section>
  )
}

function Filters({ preset }: { preset: PresetConfig }) {
  const editPreset = useStore((s) => s.editPreset)
  if (preset.mode === 'remux') return <Section title="Filters"><p className="text-slate-400">Remux copies the video untouched, so filters need an encoding preset.</p></Section>
  return (
    <Section title="Filters">
      <p className="mb-1 text-slate-400">Remove noise</p>
      <Segmented value={preset.denoise} onChange={(denoise) => editPreset({ denoise })} options={[['off', 'Off'], ['light', 'Light'], ['strong', 'Strong']]} />
      <p className="mt-3 mb-1 text-slate-400">Rotate</p>
      <Segmented value={preset.rotate} onChange={(rotate) => editPreset({ rotate })} options={[[0, '0°'], [90, '90°'], [180, '180°'], [270, '270°']]} />
      <div className="mt-2">
        <Switch label="Sharpen" on={preset.sharpen} onChange={(sharpen) => editPreset({ sharpen })} />
        <Switch label="Mirror" on={preset.flip} onChange={(flip) => editPreset({ flip })} />
        <Switch label="Black and white" on={preset.grayscale} onChange={(grayscale) => editPreset({ grayscale })} />
        <Switch label="Deinterlace" hint="For old camcorder and TV footage" on={preset.deinterlace} onChange={(deinterlace) => editPreset({ deinterlace })} />
      </div>
    </Section>
  )
}

function Audio({ preset }: { preset: PresetConfig }) {
  const editPreset = useStore((s) => s.editPreset)
  return (
    <Section title="Audio">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Handling"><Select preset={preset} name="audioMode" options={[['auto', 'Copy if compatible'], ['copy', 'Copy only'], ['aac', 'Re-encode AAC']]} /></Field>
        <Field label="AAC bitrate"><Select preset={preset} name="audioBitrateKbps" options={[[96, '96 kbps'], [128, '128 kbps'], [192, '192 kbps'], [256, '256 kbps'], [320, '320 kbps']]} /></Field>
        <Field label="Channels"><Select preset={preset} name="audioChannels" options={[[null, 'Source'], [2, 'Stereo'], [1, 'Mono']]} /></Field>
      </div>
      {preset.mode !== 'remux' && <>
        <label className="mt-2 block text-slate-400">Volume {preset.volumeDb > 0 ? '+' : ''}{preset.volumeDb} dB
          <input type="range" className="w-full" min={-12} max={12} value={preset.volumeDb} onChange={(e) => editPreset({ volumeDb: +e.target.value })} />
        </label>
        <Switch label="Even out loudness" hint="Makes quiet and loud clips match" on={preset.normalizeAudio} onChange={(normalizeAudio) => editPreset({ normalizeAudio })} />
      </>}
    </Section>
  )
}

export default function Inspector() {
  const { items, settings, saveSettings } = useStore()
  const [tab, setTab] = useState<'presets' | 'video' | 'filters' | 'audio'>('presets')
  const selected = items.filter((i) => i.selected)
  const shown = selected[0] ?? items[0]
  const preset = shown?.preset ?? settings.preset
  const single = selected.length === 1 ? selected[0] : items.length === 1 && !selected.length ? items[0] : undefined
  const detail = single && single.clips.length === 1 && editable(single) ? single : undefined

  return (
    <aside className="flex w-[340px] shrink-0 flex-col gap-2 overflow-y-auto pr-1">
      <Segmented value={tab} onChange={setTab} options={[['presets', 'Presets'], ['video', 'Video'], ['filters', 'Filters'], ['audio', 'Audio']]} />
      <p className="px-1 text-slate-400">
        {selected.length ? `Editing ${selected.length} selected` : !shown ? 'Defaults for new files' : items.length === 1 ? 'Editing this file' : `Changes apply to all ${items.length} files`}
      </p>
      <div key={tab} className="flex flex-col gap-2">
        {tab === 'presets' && <><Presets preset={preset} />{detail && <Trim item={detail} />}</>}
        {tab === 'video' && <Video preset={preset} />}
        {tab === 'filters' && <Filters preset={preset} />}
        {tab === 'audio' && <>{detail && <Tracks item={detail} />}<Audio preset={preset} /></>}
      </div>
      <Section title="Save to">
        <div className="flex gap-1.5">
          <span className="field truncate" title={settings.outputDir ?? undefined}>{settings.outputDir ?? 'Same folder as source'}</span>
          <button className="btn" title="Choose folder" onClick={async () => { const d = await pickFolder(); if (d) saveSettings({ outputDir: d }) }}><FolderOpen className="size-3.5" /></button>
          {settings.outputDir && <button className="btn" onClick={() => saveSettings({ outputDir: null })}>Reset</button>}
        </div>
        <input className="field mt-1.5" aria-label="File name" placeholder="File name: {name}_glassbrake" value={settings.nameTemplate}
          onChange={(e) => saveSettings({ nameTemplate: e.target.value })} title="{name} is the source name, {preset} the preset" />
        <div className="mt-1">
          <Switch label="Replace original if smaller" hint="The original goes to the Recycle Bin after the output is checked."
            on={settings.replaceOriginal} onChange={(replaceOriginal) => saveSettings({ replaceOriginal })} />
        </div>
      </Section>
    </aside>
  )
}
