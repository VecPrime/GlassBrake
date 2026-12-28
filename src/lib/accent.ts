/** Recolours the interface to suit the chosen background. */

interface Tone { hue: number; chroma: number }
export interface Palette { main: Tone; second: Tone }

/** sRGB (0-255) to OKLab, the space in which hue and vividness behave as they look. */
function oklab(r: number, g: number, b: number): [number, number, number] {
  const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const [x, y, z] = [lin(r), lin(g), lin(b)]
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z)
  const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z)
  const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

const GREY: Palette = { main: { hue: 250, chroma: 0.015 }, second: { hue: 250, chroma: 0.015 } }
const BINS = 24

/** The two most prominent colours in a list of RGBA pixels, or greys if there is no real colour. */
export function paletteOf(pixels: ArrayLike<number>): Palette {
  const bins = Array.from({ length: BINS }, () => ({ weight: 0, a: 0, b: 0, count: 0 }))
  let total = 0
  let colourful = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue
    total++
    const [light, a, b] = oklab(pixels[i], pixels[i + 1], pixels[i + 2])
    const chroma = Math.hypot(a, b)
    // Near black and near white carry no useful hue.
    if (chroma < 0.035 || light < 0.15 || light > 0.97) continue
    colourful++
    const hue = (Math.atan2(b, a) * 180) / Math.PI
    const bin = bins[Math.floor(((hue + 360) % 360) / (360 / BINS)) % BINS]
    bin.weight += chroma
    bin.a += a
    bin.b += b
    bin.count++
  }
  if (!total || colourful / total < 0.04) return GREY
  const tone = (n: number): Tone => {
    const { a, b, count } = bins[n]
    return { hue: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, chroma: Math.min(0.17, Math.max(0.08, (Math.hypot(a, b) / count) * 1.1)) }
  }
  const order = bins.map((_, n) => n).sort((x, y) => bins[y].weight - bins[x].weight)
  const main = tone(order[0])
  const apart = order.find((n) => {
    const gap = Math.abs(n - order[0])
    return Math.min(gap, BINS - gap) >= 3 && bins[n].weight > bins[order[0]].weight * 0.15
  })
  return { main, second: apart === undefined ? { ...main, hue: (main.hue + 40) % 360 } : tone(apart) }
}

export function paletteFromHex(hex: string): Palette {
  const n = parseInt(hex.slice(1), 16)
  const [light, a, b] = oklab((n >> 16) & 255, (n >> 8) & 255, n & 255)
  const chroma = Math.hypot(a, b)
  // Backgrounds are very dark or very pale, so even a little tint is deliberate.
  if (chroma < 0.008 || light < 0.05) return GREY
  const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360
  return { main: { hue, chroma: 0.13 }, second: { hue: (hue + 40) % 360, chroma: 0.13 } }
}

export function paletteFromImage(url: string): Promise<Palette> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 64
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0, 64, 64)
      resolve(paletteOf(context.getImageData(0, 0, 64, 64).data))
    }
    image.onerror = () => reject(new Error('The picture could not be read'))
    image.src = url
  })
}

// Lightness is fixed per shade, so text and buttons stay readable whatever the hue.
const SHADES = {
  dark: { main: { 200: 0.9, 300: 0.83, 400: 0.76, 500: 0.64 }, second: { 300: 0.81, 400: 0.71, 500: 0.61, 600: 0.52 } },
  light: { main: { 200: 0.42, 300: 0.48, 400: 0.58, 500: 0.6 }, second: { 300: 0.48, 400: 0.55, 500: 0.55, 600: 0.48 } },
}

/** Overrides the accent colours, or restores the built-in ones. */
export function applyPalette(palette: Palette | null, theme: 'dark' | 'light') {
  const style = document.documentElement.style
  const set = (name: string, light: number, tone: Tone | undefined) =>
    tone ? style.setProperty(name, `oklch(${light} ${tone.chroma} ${tone.hue})`) : style.removeProperty(name)
  for (const [shade, light] of Object.entries(SHADES[theme].main)) set(`--color-sky-${shade}`, light, palette?.main)
  for (const [shade, light] of Object.entries(SHADES[theme].second)) set(`--color-violet-${shade}`, light, palette?.second)
  set('--color-indigo-500', SHADES[theme].second[500], palette?.second)
}
