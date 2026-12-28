import { useEffect, useState } from 'react'
import { useStore } from '../lib/store'

/** Loading screen: the logo draws itself while the graphics card is being checked. */
export default function Splash() {
  const ready = useStore((s) => s.caps !== null || s.error !== null)
  const [waited, setWaited] = useState(false)
  const [late, setLate] = useState(false)
  const [gone, setGone] = useState(false)
  const leaving = (ready && waited) || late

  useEffect(() => {
    const min = setTimeout(() => setWaited(true), 1500)
    const max = setTimeout(() => setLate(true), 9000)
    return () => {
      clearTimeout(min)
      clearTimeout(max)
    }
  }, [])
  useEffect(() => {
    if (!leaving) return
    useStore.getState().set({ booted: true })
    const t = setTimeout(() => setGone(true), 550)
    return () => clearTimeout(t)
  }, [leaving])

  if (gone) return null
  return (
    <div data-tauri-drag-region className={`fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 transition-all duration-500 ${leaving ? 'pointer-events-none scale-105 opacity-0' : ''}`} style={{ background: 'var(--bg)' }}>
      <svg viewBox="0 0 100 100" className="breathe size-28" fill="none" strokeLinecap="round">
        <defs>
          <linearGradient id="gb" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" style={{ stopColor: 'var(--color-sky-400)' }} />
            <stop offset="1" style={{ stopColor: 'var(--color-violet-500)' }} />
          </linearGradient>
        </defs>
        <circle className="draw" cx="50" cy="50" r="40" stroke="url(#gb)" strokeWidth="6" pathLength={1} />
        <path className="draw delay" d="M42 33 L68 50 L42 67 Z" stroke="url(#gb)" strokeWidth="6" strokeLinejoin="round" pathLength={1} />
      </svg>
      <div className="rise text-2xl font-semibold tracking-tight">GlassBrake</div>
      <div className="rise text-slate-400">{ready ? 'Ready' : 'Scanning your graphics card…'}</div>
      <div className="h-1 w-44 overflow-hidden rounded-full bg-white/10">
        <div className="loading-bar h-full w-1/3 rounded-full bg-gradient-to-r from-sky-400 to-violet-500" />
      </div>
    </div>
  )
}
