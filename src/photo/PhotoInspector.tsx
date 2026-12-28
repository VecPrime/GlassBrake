import type { ReactNode } from 'react'
import { FolderOpen } from 'lucide-react'
import { Segmented, Switch } from '../components/controls'
import { pickFolder } from '../lib/api'
import { PHOTO_PRESETS } from './presets'
import { usePhotos } from './store'
import type { PhotoSettings } from './types'

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="glass rise rounded-2xl p-3">
    <h2 className="mb-2 text-[11px] font-semibold tracking-wide text-slate-400">{title}</h2>
    {children}
  </section>
)

const Pill = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => (
  <button onClick={onClick} className={`btn !rounded-full !py-1 ${on ? '!border-sky-400/70 !bg-sky-400/20' : ''}`}>{children}</button>
)

function Num({ label, value, onChange, placeholder, step = 1 }: { label: string; value: number | null; onChange: (v: number | null) => void; placeholder?: string; step?: number }) {
  return (
    <label className="block text-slate-400">{label}
      <input className="field mt-1" type="number" min={0} step={step} placeholder={placeholder} value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : Math.max(0, +e.target.value || 0))} />
    </label>
  )
}

export default function PhotoInspector() {
  const { settings: s, change } = usePhotos()
  const exact = s.width !== null && s.height !== null
  const lossyLossless = s.lossless && s.format !== 'jpeg'
  const sizes: [number, string][] = s.preset === 'social' ? [[5e6, '5 MB'], [8e6, '8 MB'], [10e6, '10 MB']] : [[5e5, '500 KB'], [2e6, '2 MB'], [5e6, '5 MB']]

  return (
    <aside className="flex w-[340px] shrink-0 flex-col gap-2 overflow-y-auto pr-1">
      <Section title="Platform preset">
        <div className="stagger grid grid-cols-2 gap-1.5">
          {PHOTO_PRESETS.map((p) => (
            <button key={p.id} onClick={() => change({ ...p.set, preset: p.id })}
              className={`btn !block !px-2.5 !py-2 text-left ${s.preset === p.id ? '!border-sky-400/70 !bg-sky-400/15 shadow-[0_0_18px_color-mix(in_oklab,var(--color-sky-400)_25%,transparent)]' : ''}`}>
              <span className="block truncate font-medium">{p.name}</span>
              <span className="block truncate text-[11px] text-slate-400">{p.hint}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section title="Compression">
        <div className="flex flex-wrap gap-1.5">
          <Pill on={s.lossless} onClick={() => change({ lossless: true, quality: 100, targetBytes: null })}>Lossless</Pill>
          {([['Balanced 80', 80], ['Web 65', 65], ['Aggressive 45', 45]] as const).map(([name, quality]) => (
            <Pill key={name} on={!s.lossless && s.quality === quality} onClick={() => change({ quality, lossless: false })}>{name}</Pill>
          ))}
        </div>
        <label className="mt-2 block text-slate-400">Quality {lossyLossless ? '(lossless)' : s.quality}{s.targetBytes ? ' at most' : ''}
          <input type="range" className="w-full" min={1} max={100} value={s.quality} onChange={(e) => change({ quality: +e.target.value, lossless: false })} />
        </label>
        {s.lossless && s.format === 'jpeg' && <p className="text-amber-300">JPEG has no lossless mode. It is saved at quality 100.</p>}
        <p className="mt-2 mb-1 text-slate-400">Target file size</p>
        <div className="flex flex-wrap gap-1.5">
          <Pill on={!s.targetBytes} onClick={() => change({ targetBytes: null })}>Off</Pill>
          {sizes.map(([b, label]) => <Pill key={label} on={s.targetBytes === b} onClick={() => change({ targetBytes: b, lossless: false })}>{label}</Pill>)}
        </div>
        <div className="mt-1.5">
          <Num label="Custom limit (KB)" placeholder="Off" value={s.targetBytes ? Math.round(s.targetBytes / 1000) : null}
            onChange={(kb) => change({ targetBytes: kb ? Math.round(kb * 1000) : null })} />
        </div>
      </Section>

      <Section title="Format">
        <Segmented value={s.format} onChange={(format) => change({ format })}
          options={[['keep', 'Keep'], ['jpeg', 'JPEG'], ['png', 'PNG'], ['webp', 'WebP'], ['avif', 'AVIF']]} />
        {s.format === 'avif' && <p className="mt-1 text-[11px] text-slate-400">AVIF is the smallest and the slowest to make.</p>}
      </Section>

      <Section title="Resize">
        {exact ? (
          <>
            <p className="mb-2">Canvas {s.width}×{s.height}</p>
            <Segmented value={s.fit} onChange={(fit) => change({ fit })} options={[['cover', 'Crop to fill'], ['contain', 'Fit within']]} />
            <button className="btn mt-2 w-full" onClick={() => change({ width: null, height: null })}>Remove canvas size</button>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Num label="Max width" placeholder="None" value={s.maxWidth} onChange={(maxWidth) => change({ maxWidth })} />
              <Num label="Max height" placeholder="None" value={s.maxHeight} onChange={(maxHeight) => change({ maxHeight })} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-slate-400">Scale</span>
              {[null, 75, 50, 25].map((p) => <Pill key={String(p)} on={s.scale === p} onClick={() => change({ scale: p })}>{p ? `${p}%` : '100%'}</Pill>)}
            </div>
          </>
        )}
      </Section>

      <Section title="Metadata and colour">
        <Switch label="Strip metadata" hint="Removes EXIF, GPS and camera details" on={s.stripMetadata} onChange={(stripMetadata) => change({ stripMetadata })} />
        <Switch label="Keep colour profile" hint="Stops thumbnails looking washed out" on={s.keepIcc} onChange={(keepIcc) => change({ keepIcc })} />
        <Switch label="Convert to sRGB" on={s.srgb} onChange={(srgb) => change({ srgb })} />
      </Section>

      <Section title="Smart skip">
        <Switch label="Smart skip" hint="Leaves images that do not need another pass" on={s.smartSkip} onChange={(smartSkip) => change({ smartSkip })} />
        {s.smartSkip && (
          <>
            <Num label="Minimum savings (%)" value={s.minSavings} onChange={(v) => change({ minSavings: Math.min(90, v ?? 0) })} />
            <Switch label="Protect compressed photos" hint="Skips heavily compressed JPEG and WebP" on={s.skipLowQuality} onChange={(skipLowQuality) => change({ skipLowQuality })} />
          </>
        )}
        <Switch label="Skip exact duplicates" on={s.skipDuplicates} onChange={(skipDuplicates) => change({ skipDuplicates })} />
        <Num label="Flag files over (MB)" step={0.5} value={s.largeMb} onChange={(v) => change({ largeMb: v || 2 })} />
      </Section>

      <Section title="Save to">
        <Segmented value={s.output} onChange={(output: PhotoSettings['output']) => change({ output })}
          options={[['subfolder', '/compressed'], ['folder', 'Folder'], ['suffix', 'Suffix'], ['replace', 'Replace']]} />
        {s.output === 'folder' && (
          <div className="mt-2 flex gap-1.5">
            <span className="field truncate">{s.folder ?? 'No folder chosen'}</span>
            <button className="btn" title="Choose folder" onClick={async () => { const f = await pickFolder(); if (f) change({ folder: f }) }}><FolderOpen className="size-3.5" /></button>
          </div>
        )}
        {s.output === 'suffix' && <input className="field mt-2" aria-label="Filename suffix" value={s.suffix} maxLength={24} onChange={(e) => change({ suffix: e.target.value })} />}
        {s.output === 'replace' && (
          <div className="mt-1">
            <p className="text-slate-400">Only when the result is smaller. The original goes to the Recycle Bin.</p>
            <Switch label="Also keep a backup" hint="Copied to an _originals folder" on={s.backup} onChange={(backup) => change({ backup })} />
          </div>
        )}
      </Section>
    </aside>
  )
}
