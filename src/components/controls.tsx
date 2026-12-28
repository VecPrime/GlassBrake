import type { ReactNode } from 'react'

/** Choice row with a highlight that slides to the picked option. */
export function Segmented<T extends string | number>({ value, options, onChange }: {
  value: T
  options: readonly (readonly [T, ReactNode])[]
  onChange: (v: T) => void
}) {
  const index = options.findIndex(([v]) => v === value)
  return (
    <div className="relative grid auto-cols-fr grid-flow-col rounded-full border border-white/10 bg-black/25 p-0.5">
      {index >= 0 && (
        <span className="slide absolute inset-y-0.5 rounded-full bg-sky-500/30" style={{ width: `calc((100% - 4px) / ${options.length})`, left: 2, transform: `translateX(${index * 100}%)` }} />
      )}
      {options.map(([v, label]) => (
        <button key={String(v)} type="button" onClick={() => onChange(v)} aria-pressed={v === value}
          className={`relative cursor-pointer rounded-full px-2.5 py-1 transition-colors ${v === value ? 'font-semibold' : 'text-slate-400'}`}>
          {label}
        </button>
      ))}
    </div>
  )
}

export function Switch({ on, onChange, label, hint }: { on: boolean; onChange: (on: boolean) => void; label: string; hint?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex w-full cursor-pointer items-center gap-3 py-1 text-left">
      <span className="min-w-0 flex-1">
        {label}
        {hint && <span className="block text-[11px] text-slate-400">{hint}</span>}
      </span>
      <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-300 ${on ? 'bg-sky-500' : 'bg-white/15'}`}>
        <span className={`slide absolute top-0.5 left-0.5 size-4 rounded-full bg-[#fff] shadow ${on ? 'translate-x-4' : ''}`} />
      </span>
    </button>
  )
}
