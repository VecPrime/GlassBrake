import { useEffect } from 'react'
import { SWATCHES, useWallpaper } from '../lib/appearance'
import { applyPalette, paletteFromHex, paletteFromImage } from '../lib/accent'
import { useStore } from '../lib/store'

export default function Backdrop() {
  const { theme, background, dim, matchColors } = useStore((s) => s.settings)
  const { url, load } = useWallpaper()

  useEffect(() => void load().catch(() => {}), [load])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.setProperty('--bg', background[theme])
  }, [theme, background])

  useEffect(() => {
    let stale = false
    const colour = background[theme]
    const apply = (palette: Parameters<typeof applyPalette>[0]) => !stale && applyPalette(palette, theme)
    if (!matchColors) apply(null)
    else if (url) paletteFromImage(url).then(apply).catch(() => apply(null))
    // The first swatch is the default look and keeps its own colours.
    else apply(colour === SWATCHES[theme][0] ? null : paletteFromHex(colour))
    return () => {
      stale = true
    }
  }, [url, theme, background, matchColors])

  // Panels get more body over a picture, so their text stays readable.
  useEffect(() => void (document.documentElement.dataset.wall = url ? 'on' : 'off'), [url])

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
