export function bytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 MB'
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB`
  return `${Math.ceil(n / 1e3)} KB`
}

export function time(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rest = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`
}

export const change = (from: number, to: number) => {
  if (!from) return ''
  const pct = Math.round((to / from - 1) * 100)
  return `${pct > 0 ? '+' : ''}${pct}%`
}

const CODECS: Record<string, string> = { h264: 'H.264', hevc: 'H.265', av1: 'AV1', vp9: 'VP9', prores: 'ProRes', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2' }
export const codecName = (codec: string) => CODECS[codec] ?? codec.toUpperCase()
