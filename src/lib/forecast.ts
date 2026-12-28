import { useEffect, useState } from 'react'
import { api } from './api'
import { ready, useStore } from './store'
import type { QueueItem } from './types'

const length = (i: QueueItem) => i.clips.reduce((n, c) => n + ((c.trimEnd ?? c.media.duration) - (c.trimStart ?? 0)), 0)

/** Seconds until the whole queue is done, or null until there is a speed to judge by. */
export function timeLeft(items: QueueItem[], concurrency: number, paused: boolean): number | null {
  const running = items.filter((i) => i.status === 'running' && i.progress?.etaSeconds != null)
  const speeds = running.map((i) => i.progress!.speed).filter((s) => s > 0)
  if (!speeds.length) return null
  const speed = speeds.reduce((a, b) => a + b, 0) / speeds.length
  const waiting = paused ? 0 : items.filter((i) => i.status === 'queued').reduce((n, i) => n + length(i) / speed, 0)
  const current = running.map((i) => i.progress!.etaSeconds!)
  return Math.max(...current, (current.reduce((a, b) => a + b, 0) + waiting) / Math.max(1, concurrency))
}

const folder = (path: string) => path.replace(/[\\/][^\\/]*$/, '')

/** Set when a destination drive cannot hold what the queue is expected to write to it. */
export function useDiskShortfall() {
  const items = useStore((s) => s.items)
  const outputDir = useStore((s) => s.settings.outputDir)
  const [short, setShort] = useState<{ need: number; free: number } | null>(null)
  const wanted = new Map<string, number>()
  for (const item of items) {
    if (!ready(item) && item.status !== 'queued' && item.status !== 'running') continue
    const dir = outputDir ?? folder(item.clips[0].media.path)
    const size = item.analysis?.estimatedBytes ?? 0
    // What a running job has already written is no longer in the free space.
    const still = item.status === 'running' ? size * (1 - (item.progress?.percent ?? 0) / 100) : size
    wanted.set(dir, (wanted.get(dir) ?? 0) + still)
  }
  const key = JSON.stringify([...wanted].map(([d, n]) => [d, Math.round(n / 1e8)]))

  useEffect(() => {
    let stale = false
    const timer = setTimeout(async () => {
      const dirs = [...wanted.keys()]
      const volumes = dirs.length ? await api.freeSpace(dirs) : []
      const drives = new Map<string, { need: number; free: number }>()
      volumes.forEach((v, n) => {
        if (!v) return
        const drive = drives.get(v.key) ?? { need: 0, free: v.free }
        drive.need += wanted.get(dirs[n])!
        drives.set(v.key, drive)
      })
      if (!stale) setShort([...drives.values()].find((d) => d.need > d.free * 0.97) ?? null)
    }, 500)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [key])
  return short
}
