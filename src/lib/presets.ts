import type { PresetConfig } from './types'

const base: PresetConfig = {
  id: 'balanced', mode: 'quality', videoCodec: 'hevc', container: 'mp4', crf: 23, speed: 'fast',
  pixelFormat: 'yuv420p', useHardware: true, deinterlace: false, maxHeight: null,
  crop: { top: 0, bottom: 0, left: 0, right: 0 }, audioMode: 'auto', audioBitrateKbps: 192,
  audioChannels: null, targetSizeMb: null, allIntra: false,
  fps: null, denoise: 'off', sharpen: false, grayscale: false, rotate: 0, flip: false, volumeDb: 0, normalizeAudio: false,
  constantFps: false, autoCrop: false, detelecine: false, interlaceDetect: false, deblock: 'off', chromaSmooth: 'off',
  colorspace: 'source', colorRange: 'source', tune: '', profile: '', level: '', advanced: '',
  par: 'source', parNum: 1, parDen: 1, scaleWidth: null, scaleHeight: null,
  border: { top: 0, bottom: 0, left: 0, right: 0 }, borderColor: '#000000', capToSource: true,
}

export const PRESETS: { name: string; hint: string; config: PresetConfig }[] = [
  { name: 'Remux (Zero Loss)', hint: 'No conversion, same codec', config: { ...base, id: 'remux', mode: 'remux', videoCodec: 'copy', audioMode: 'copy' } },
  { name: 'Archive', hint: 'Near-lossless H.265', config: { ...base, id: 'archive', crf: 18, speed: 'slow', container: 'mkv', pixelFormat: 'yuv420p10le' } },
  { name: 'Balanced', hint: 'Best size to quality', config: base },
  { name: 'Tiny File', hint: 'Aggressive, 720p max', config: { ...base, id: 'tiny', crf: 30, maxHeight: 720, audioMode: 'aac', audioBitrateKbps: 128 } },
  { name: 'Discord 10MB', hint: 'Auto target size', config: { ...base, id: 'discord10', mode: 'target', videoCodec: 'h264', targetSizeMb: 10 } },
  { name: 'Discord 25MB', hint: 'Auto target size', config: { ...base, id: 'discord25', mode: 'target', videoCodec: 'h264', targetSizeMb: 25 } },
  { name: 'Creator / Edit', hint: 'All-intra, fast seek', config: { ...base, id: 'creator', videoCodec: 'h264', container: 'mov', crf: 16, speed: 'fast', allIntra: true, } },
  { name: 'Dkay', hint: 'H.264, works in Premiere', config: { ...base, id: 'dkay', videoCodec: 'h264', crf: 20, speed: 'slow', fps: 60, constantFps: true } },
  { name: 'Premiere Ready', hint: 'H.264, keeps frame rate', config: { ...base, id: 'premiere', videoCodec: 'h264', crf: 20, speed: 'slow', constantFps: true } },
  { name: 'Target Size', hint: 'Pick any MB', config: { ...base, id: 'target', mode: 'target', videoCodec: 'h264', targetSizeMb: 50 } },
]

export const SIZE_PILLS = [
  { mb: 10, label: '10 MB', hint: 'Discord' },
  { mb: 25, label: '25 MB', hint: 'Email / Discord' },
  { mb: 50, label: '50 MB', hint: '' },
  { mb: 100, label: '100 MB', hint: '' },
]

export const SPEEDS = [
  { id: 'veryfast', label: 'Turbo' },
  { id: 'fast', label: 'Fast' },
  { id: 'medium', label: 'Balanced' },
  { id: 'slow', label: 'Best' },
] as const

export interface SavedPreset { name: string; config: PresetConfig }

export const presetById = (id: string, saved: SavedPreset[] = []) =>
  [...PRESETS, ...saved].find((p) => p.config.id === id)?.config ?? base
export const presetName = (id: string, saved: SavedPreset[] = []) =>
  [...PRESETS, ...saved].find((p) => p.config.id === id)?.name ?? 'Custom'
/** Presets saved by an older version lack newer fields. */
export const complete = (config: Partial<PresetConfig>): PresetConfig => ({ ...base, ...config })
