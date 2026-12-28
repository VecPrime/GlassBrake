import { useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'

const EVERY_4_HOURS = 4 * 60 * 60 * 1000

export default function UpdateBanner() {
  const busy = useStore((s) => s.items.some((i) => i.status === 'running' || i.status === 'queued'))
  const set = useStore((s) => s.set)
  const [version, setVersion] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)

  useEffect(() => {
    // A failed check (offline, no release yet) is not worth interrupting anyone for.
    const check = () => api.checkUpdate().then(setVersion).catch(() => {})
    void check()
    const timer = setInterval(check, EVERY_4_HOURS)
    return () => clearInterval(timer)
  }, [])

  if (!version || version === dismissed) return null
  return (
    <div className="glass flex shrink-0 items-center gap-3 rounded-xl px-4 py-2">
      <Sparkles className="size-4 text-sky-400" />
      <span className="flex-1">
        GlassBrake {version} is ready to install.{busy && ' It can be installed when the queue finishes.'}
      </span>
      <button className="btn" onClick={() => setDismissed(version)}>Later</button>
      <button className="btn btn-primary" disabled={busy} onClick={() => api.installUpdate().catch((e) => set({ error: String(e) }))}>
        Update now
      </button>
    </div>
  )
}
