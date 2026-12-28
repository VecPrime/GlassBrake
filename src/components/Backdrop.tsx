import { useEffect } from 'react'
import { useWallpaper } from '../lib/appearance'
import { useStore } from '../lib/store'

export default function Backdrop() {
  const { theme, background, dim } = useStore((s) => s.settings)
  const { url, load } = useWallpaper()

  useEffect(() => void load().catch(() => {}), [load])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.setProperty('--bg', background[theme])
  }, [theme, background])

  return (
    <div className="ambient pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      {url && (
        <>
          <img src={url} alt="" className="fade-in absolute inset-0 h-full w-full object-cover" />
          {/* Keeps text readable over any picture. */}
          <div className="absolute inset-0" style={{ background: 'var(--bg)', opacity: dim / 100 }} />
        </>
      )}
    </div>
  )
}
