import { useState, type ReactNode } from 'react'
import { ChevronDown, Flame, FolderOpen, Gauge, Loader2, Save, Subtitles, Trash2 } from 'lucide-react'
import { Segmented, Switch } from './controls'
import { api, pickFolder, toJob, type SpeedResult } from '../lib/api'
import { sizeKey } from '../lib/sizes'
import { bytes, time } from '../lib/format'
import { PRESETS, SIZE_PILLS, SPEEDS } from '../lib/presets'
import { editable, useStore } from '../lib/store'
import type { PresetConfig, QueueItem, SubMode, TrackSettings } from '../lib/types'

/** Encodes a short stretch at every speed, so the choice rests on this PC rather than a label. */
function SpeedCheck() {
  const items = useStore((s) => s.items)
  const { editPreset } = useStore.getState()
  const item = items.find((i) => i.selected) ?? items[0]
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<{ key: string; results: SpeedResult[] } | null>(null)
  if (!item || item.clips.length > 1 || item.preset.mode === 'remux') return null
  const encoding = items.some((i) => i.status === 'running' || i.status === 'queued')
  const { settings } = useStore.getState()
  // Results describe one video with one set of settings; anything else would be misleading.
  const key = sizeKey(toJob({ ...item, preset: { ...item.preset, speed: 'medium' } }, settings), item.clips[0].media.sizeBytes)
  const run = async () => {
    setBusy(true)
    try {
      setFound({ key, results: await api.compareSpeeds(toJob(item, useStore.getState().settings)) })
    } catch (e) {
      useStore.getState().set({ error: String(e) })
    }
    setBusy(false)
  }
  return (
    <div className="mt-2">
      <button className="btn w-full justify-center" disabled={busy || encoding} onClick={() => void run()}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Gauge className="size-3.5" />}
        {busy ? 'Trying all four…' : 'Compare speeds on this video'}
      </button>
      {found?.key === key && !busy && (
        <div className="fade-in mt-2 flex flex-col gap-1">
          {found.results.map((r) => (
            <button key={r.speed} title="Use this speed" onClick={() => editPreset({ speed: r.speed as PresetConfig['speed'] })}
              className={`btn !flex justify-between ${item.preset.speed === r.speed ? '!border-sky-400/70 !bg-sky-400/15' : ''}`}>
              <span className="font-medium">{SPEEDS.find((s) => s.id === r.speed)?.label}</span>
              <span className="text-slate-400">about {time(r.seconds)} · {bytes(r.bytes)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const Section = ({ title, children, id }: { title: string; children: ReactNode; id?: string }) => (
  <section id={id} className="glass rise rounded-2xl p-3">
    <h2 className="mb-2 text-[11px] font-semibold tracking-wide text-slate-400">{title}</h2>
    {children}
  </section>
)

const Pill = ({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: ReactNode; title?: string }) => (
  <button title={title} onClick={onClick} className={`btn !rounded-full !py-1 ${on ? '!border-sky-400/70 !bg-sky-400/20' : ''}`}>{children}</button>
)

const Number_ = ({ label, value, onChange, placeholder, step = 2 }: { label: string; value: number | null; onChange: (v: number | null) => void; placeholder?: string; step?: number }) => (
  <label className="block text-slate-400">{label}
    <input className="field mt-1" type="number" min={0} step={step} placeholder={placeholder} value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? null : Math.max(0, Math.round(+e.target.value) || 0))} />
  </label>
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
        className={`btn !block h-full w-full !px-2.5 !py-2 text-left ${preset.id === config.id ? '!border-sky-400/70 !bg-sky-400/15 shadow-[0_0_18px_color-mix(in_oklab,var(--color-sky-400)_25%,transparent)]' : ''}`}>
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
        <div className="stagger grid grid-cols-2 gap-1.5">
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
          <SpeedCheck />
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
  const gpu = useStore((s) => s.settings.engine === 'gpu' && !!s.caps?.hardware.length)
  const encoding = preset.mode !== 'remux'
  const codec = preset.videoCodec
  // Only choices the encoder in use understands are offered.
  const tunes = codec === 'h264' ? (gpu ? ['hq', 'll', 'ull', 'lossless'] : ['film', 'animation', 'grain', 'stillimage', 'fastdecode', 'zerolatency'])
    : codec === 'hevc' ? (gpu ? ['hq', 'll', 'ull', 'lossless'] : ['grain', 'animation', 'fastdecode', 'zerolatency'])
    : codec === 'av1' && gpu ? ['hq', 'll', 'ull', 'lossless'] : []
  const profiles = codec === 'h264' ? ['baseline', 'main', 'high'] : codec === 'hevc' ? ['main', 'main10'] : []
  const levels = codec === 'h264' || codec === 'hevc' ? ['3.0', '3.1', '4.0', '4.1', '4.2', '5.0', '5.1', '5.2', '6.0', '6.1', '6.2'] : []
  const auto = (list: string[]) => [['', 'Auto'], ...list.map((v) => [v, v])] as [string, string][]
  return (
    <>
      <Section title="Video">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Container"><Select preset={preset} name="container" options={[['mp4', 'MP4'], ['mkv', 'MKV'], ['mov', 'MOV']]} /></Field>
          <Field label="Video codec">
            {/* Always shown: picking a codec while on Remux switches to converting. */}
            <select className="field" value={encoding ? codec : 'copy'} onChange={(e) => editPreset(e.target.value === 'copy'
              ? { mode: 'remux', videoCodec: 'copy' }
              : { videoCodec: e.target.value as PresetConfig['videoCodec'], mode: preset.mode === 'remux' ? 'quality' : preset.mode, audioMode: preset.audioMode === 'copy' ? 'auto' : preset.audioMode })}>
              <option value="copy">Copy (no conversion)</option>
              <option value="h264">H.264</option>
              <option value="hevc">H.265</option>
              <option value="av1">AV1</option>
              <option value="prores">ProRes HQ</option>
            </select>
          </Field>
          {encoding && <>
            <Field label="Frame rate"><Select preset={preset} name="fps" options={[[null, 'Same as source'], [120, '120'], [60, '60'], [30, '30'], [24, '24']]} /></Field>
            <Field label="Frame timing"><Select preset={preset} name="constantFps" options={[[false, 'Peak (cap only)'], [true, 'Constant']]} /></Field>
            <Field label="Pixel format"><Select preset={preset} name="pixelFormat" options={[['yuv420p', '8-bit 4:2:0'], ['yuv420p10le', '10-bit 4:2:0']]} /></Field>
            <Field label="Colour range"><Select preset={preset} name="colorRange" options={[['source', 'Same as source'], ['limited', 'Limited'], ['full', 'Full']]} /></Field>
            {preset.mode === 'quality' && codec !== 'prores' && !preset.allIntra && (
              <div className="col-span-2">
                <Switch label="Keep smaller than the original" hint="Caps the bitrate at 75% of the source" on={preset.capToSource} onChange={(capToSource) => editPreset({ capToSource })} />
              </div>
            )}
            {preset.mode === 'quality' && codec !== 'prores' && (
              <div className="col-span-2">
                <Field label={`Constant quality (${gpu ? 'CQ' : 'CRF'}) ${preset.crf}. Lower is better.`}>
                  <input type="range" className="w-full" min={12} max={codec === 'av1' ? 55 : 40} value={preset.crf} onChange={(e) => editPreset({ crf: +e.target.value })} />
                </Field>
              </div>
            )}
          </>}
        </div>
      </Section>
      {encoding && codec !== 'prores' && (
        <Section title="Encoder options">
          <div className="grid grid-cols-3 gap-2">
            <Field label="Tune"><Select preset={preset} name="tune" options={auto(tunes)} /></Field>
            <Field label="Profile"><Select preset={preset} name="profile" options={auto(profiles)} /></Field>
            <Field label="Level"><Select preset={preset} name="level" options={auto(levels)} /></Field>
          </div>
          <label className="mt-2 block text-slate-400">Advanced options
            <input className="field mt-1 font-mono" spellCheck={false} placeholder={gpu ? 'spatial-aq=1:rc-lookahead=20' : 'keyint=120:bframes=3'}
              value={preset.advanced} onChange={(e) => editPreset({ advanced: e.target.value })} />
          </label>
        </Section>
      )}
    </>
  )
}

const SIDES = ['top', 'bottom', 'left', 'right'] as const

function Size({ preset }: { preset: PresetConfig }) {
  const editPreset = useStore((s) => s.editPreset)
  if (preset.mode === 'remux') return <Section title="Size"><p className="text-slate-400">Remux copies the video untouched, so resizing needs an encoding preset.</p></Section>
  return (
    <>
      <Section title="Cropping and orientation">
        <Switch label="Automatic cropping" hint="Finds and removes black bars" on={preset.autoCrop} onChange={(autoCrop) => editPreset({ autoCrop })} />
        {!preset.autoCrop && (
          <div className="mt-1 grid grid-cols-4 gap-1">
            {SIDES.map((side) => <Number_ key={side} label={side} value={preset.crop[side]} onChange={(v) => editPreset({ crop: { ...preset.crop, [side]: v ?? 0 } })} />)}
          </div>
        )}
        <p className="mt-2 mb-1 text-slate-400">Rotate</p>
        <Segmented value={preset.rotate} onChange={(rotate) => editPreset({ rotate })} options={[[0, '0°'], [90, '90°'], [180, '180°'], [270, '270°']]} />
        <div className="mt-1"><Switch label="Mirror" on={preset.flip} onChange={(flip) => editPreset({ flip })} /></div>
      </Section>
      <Section title="Resolution">
        <Field label="Height limit"><Select preset={preset} name="maxHeight" options={[[null, 'Source'], [2160, '2160p'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p']]} /></Field>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Number_ label="Custom width" placeholder="Auto" value={preset.scaleWidth} onChange={(scaleWidth) => editPreset({ scaleWidth })} />
          <Number_ label="Custom height" placeholder="Auto" value={preset.scaleHeight} onChange={(scaleHeight) => editPreset({ scaleHeight })} />
        </div>
        <div className="mt-2">
          <Field label="Pixel shape (anamorphic)"><Select preset={preset} name="par" options={[['source', 'Same as source'], ['square', 'Square pixels'], ['custom', 'Custom aspect']]} /></Field>
        </div>
        {preset.par === 'custom' && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Number_ label="Pixel width" step={1} value={preset.parNum} onChange={(v) => editPreset({ parNum: v ?? 1 })} />
            <Number_ label="Pixel height" step={1} value={preset.parDen} onChange={(v) => editPreset({ parDen: v ?? 1 })} />
          </div>
        )}
      </Section>
      <Section title="Borders">
        <div className="grid grid-cols-4 gap-1">
          {SIDES.map((side) => <Number_ key={side} label={side} value={preset.border[side]} onChange={(v) => editPreset({ border: { ...preset.border, [side]: v ?? 0 } })} />)}
        </div>
        <label className="mt-2 flex items-center gap-2 text-slate-400">Colour
          <input type="color" value={preset.borderColor} onChange={(e) => editPreset({ borderColor: e.target.value })} className="h-6 w-10 cursor-pointer border-0 bg-transparent p-0" />
        </label>
      </Section>
    </>
  )
}

function Filters({ preset }: { preset: PresetConfig }) {
  const editPreset = useStore((s) => s.editPreset)
  if (preset.mode === 'remux') return <Section title="Filters"><p className="text-slate-400">Remux copies the video untouched, so filters need an encoding preset.</p></Section>
  const strength = (label: string, name: 'denoise' | 'deblock' | 'chromaSmooth') => (
    <div className="mt-2">
      <p className="mb-1 text-slate-400">{label}</p>
      <Segmented value={preset[name]} onChange={(v) => editPreset({ [name]: v })} options={[['off', 'Off'], ['light', 'Light'], ['strong', 'Strong']]} />
    </div>
  )
  return (
    <Section title="Filters">
      <Switch label="Detelecine" hint="For film footage that was converted for TV" on={preset.detelecine} onChange={(detelecine) => editPreset({ detelecine })} />
      <Switch label="Deinterlace" hint="For old camcorder and TV footage" on={preset.deinterlace} onChange={(deinterlace) => editPreset({ deinterlace })} />
      {preset.deinterlace && <Switch label="Interlace detection" hint="Only touch frames that need it" on={preset.interlaceDetect} onChange={(interlaceDetect) => editPreset({ interlaceDetect })} />}
      {strength('Denoise', 'denoise')}
      {strength('Deblock', 'deblock')}
      {strength('Chroma smooth', 'chromaSmooth')}
      <div className="mt-2">
        <Field label="Colourspace"><Select preset={preset} name="colorspace" options={[['source', 'Off'], ['bt709', 'BT.709 (HD)'], ['smpte170m', 'BT.601 (SD)'], ['bt2020', 'BT.2020']]} /></Field>
        <div className="mt-1">
          <Switch label="Sharpen" on={preset.sharpen} onChange={(sharpen) => editPreset({ sharpen })} />
          <Switch label="Grayscale" on={preset.grayscale} onChange={(grayscale) => editPreset({ grayscale })} />
        </div>
      </div>
    </Section>
  )
}

const DEFAULT_TRACK: TrackSettings = { codec: 'default', bitrate: 0, channels: 0, sampleRate: 0, gainDb: 0, drc: 0 }

/** Settings for each audio track of one file. */
function TrackAudio({ item }: { item: QueueItem }) {
  const edit = useStore((s) => s.edit)
  const [open, setOpen] = useState<number | null>(null)
  const { media } = item.clips[0]
  const kept = item.audioTracks ?? media.audio.map((a) => a.index)
  const change = (index: number, patch: Partial<TrackSettings>) =>
    edit((i) => ({ audioSettings: { ...i.audioSettings, [index]: { ...DEFAULT_TRACK, ...i.audioSettings[index], ...patch } } }))
  const pick = (index: number, key: 'bitrate' | 'channels' | 'sampleRate', label: string, value: number, options: [number, string][]) => (
    <Field label={label}>
      <select className="field" value={value} onChange={(e) => change(index, { [key]: +e.target.value })}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </Field>
  )
  if (!media.audio.length) return null
  return (
    <Section title="Each track">
      {media.audio.map((a, n) => {
        if (!kept.includes(a.index)) return null
        const t = item.audioSettings[a.index] ?? DEFAULT_TRACK
        const custom = !!item.audioSettings[a.index]
        return (
          <div key={a.index} className="mb-1.5">
            <button className="btn w-full !justify-between" aria-expanded={open === a.index} onClick={() => setOpen(open === a.index ? null : a.index)}>
              <span className="truncate">{n + 1}. {a.title || a.language || 'Track'} · {a.codec} · {a.channels}ch</span>
              <span className="flex items-center gap-1 text-[11px] text-slate-400">{custom && 'Custom'}<ChevronDown className={`spring size-3.5 ${open === a.index ? 'rotate-180' : ''}`} /></span>
            </button>
            {open === a.index && (
              <div className="rise mt-1.5 grid grid-cols-2 gap-2 rounded-xl bg-black/20 p-2">
                <Field label="Codec">
                  <select className="field" value={t.codec} onChange={(e) => change(a.index, { codec: e.target.value })}>
                    {[['default', 'Follow preset'], ['copy', 'Passthrough'], ['aac', 'AAC'], ['ac3', 'AC3'], ['eac3', 'E-AC3'], ['mp3', 'MP3'], ['opus', 'Opus'], ['flac', 'FLAC']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </Field>
                {pick(a.index, 'bitrate', 'Bitrate', t.bitrate, [[0, 'Preset'], [96, '96k'], [128, '128k'], [160, '160k'], [192, '192k'], [256, '256k'], [320, '320k'], [448, '448k'], [640, '640k']])}
                {pick(a.index, 'channels', 'Mixdown', t.channels, [[0, 'Source'], [1, 'Mono'], [2, 'Stereo'], [6, '5.1']])}
                {pick(a.index, 'sampleRate', 'Sample rate', t.sampleRate, [[0, 'Source'], [32000, '32 kHz'], [44100, '44.1 kHz'], [48000, '48 kHz'], [96000, '96 kHz']])}
                <label className="block text-slate-400">Gain {t.gainDb > 0 ? '+' : ''}{t.gainDb} dB
                  <input type="range" className="w-full" min={-20} max={20} value={t.gainDb} onChange={(e) => change(a.index, { gainDb: +e.target.value })} />
                </label>
                <label className="block text-slate-400">DRC {t.drc || 'off'}
                  <input type="range" className="w-full" min={0} max={4} step={0.5} value={t.drc} onChange={(e) => change(a.index, { drc: +e.target.value })} />
                </label>
                <button className="btn col-span-2" disabled={!custom} onClick={() => edit((i) => {
                  const audioSettings = { ...i.audioSettings }
                  delete audioSettings[a.index]
                  return { audioSettings }
                })}>Reset this track</button>
              </div>
            )}
          </div>
        )
      })}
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
  const [tab, setTab] = useState<'presets' | 'video' | 'size' | 'filters' | 'audio'>('presets')
  const selected = items.filter((i) => i.selected)
  const shown = selected[0] ?? items[0]
  const preset = shown?.preset ?? settings.preset
  const single = selected.length === 1 ? selected[0] : items.length === 1 && !selected.length ? items[0] : undefined
  const detail = single && single.clips.length === 1 && editable(single) ? single : undefined

  return (
    <aside className="flex w-[340px] shrink-0 flex-col gap-2 overflow-y-auto pr-1">
      <Segmented value={tab} onChange={setTab} options={[['presets', 'Presets'], ['video', 'Video'], ['size', 'Size'], ['filters', 'Filters'], ['audio', 'Audio']]} />
      <p className="px-1 text-slate-400">
        {selected.length ? `Editing ${selected.length} selected` : !shown ? 'Defaults for new files' : items.length === 1 ? 'Editing this file' : `Changes apply to all ${items.length} files`}
      </p>
      <div key={tab} className="flex flex-col gap-2">
        {tab === 'size' && <Size preset={preset} />}
        {tab === 'presets' && <><Presets preset={preset} />{detail && <Trim item={detail} />}</>}
        {tab === 'video' && <Video preset={preset} />}
        {tab === 'filters' && <Filters preset={preset} />}
        {tab === 'audio' && <>{detail && <Tracks item={detail} />}{detail && preset.mode !== 'remux' && <TrackAudio item={detail} />}<Audio preset={preset} /></>}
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
