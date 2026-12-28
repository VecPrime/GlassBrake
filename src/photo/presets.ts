import type { Overlay, PhotoSettings } from './types'

export const DEFAULTS: PhotoSettings = {
  preset: 'optimize', format: 'keep', quality: 80, lossless: false, targetBytes: null, width: null, height: null, fit: 'cover',
  maxWidth: null, maxHeight: null, scale: null, stripMetadata: true, keepIcc: true, srgb: false, smartSkip: true, minSavings: 5,
  skipLowQuality: true, skipDuplicates: false, output: 'subfolder', folder: null, suffix: '_min', backup: true, largeMb: 2,
}

/** What a preset sets. Everything else (output, privacy, skipping) stays as the user had it. */
type Shape = Pick<PhotoSettings, 'format' | 'quality' | 'lossless' | 'targetBytes' | 'width' | 'height' | 'fit' | 'maxWidth' | 'maxHeight' | 'scale'>
const shape = (patch: Partial<Shape>): Shape => ({
  format: 'keep', quality: 80, lossless: false, targetBytes: null, width: null, height: null, fit: 'cover',
  maxWidth: null, maxHeight: null, scale: null, ...patch,
})

export const PHOTO_PRESETS: { id: string; name: string; hint: string; overlay: Overlay; set: Partial<PhotoSettings> }[] = [
  { id: 'optimize', name: 'Optimize', hint: 'Same size, smaller file', overlay: 'off', set: { ...shape({}), suffix: '_min' } },
  { id: 'yt-thumb', name: 'YouTube Thumbnail', hint: '1280×720 · under 2 MB', overlay: 'youtube',
    set: { ...shape({ format: 'jpeg', quality: 95, targetBytes: 2_000_000, width: 1280, height: 720 }), keepIcc: true, suffix: '_yt' } },
  { id: 'yt-banner', name: 'YouTube Banner', hint: '2560×1440 · under 6 MB', overlay: 'off',
    set: { ...shape({ format: 'jpeg', quality: 95, targetBytes: 6_000_000, width: 2560, height: 1440 }), suffix: '_yt' } },
  { id: 'shorts', name: 'Shorts / Reels / TikTok', hint: '1080×1920 cover', overlay: 'shorts',
    set: { ...shape({ format: 'jpeg', quality: 85, width: 1080, height: 1920 }), suffix: '_yt' } },
  { id: 'ig-portrait', name: 'Instagram Portrait', hint: '1080×1350 · sRGB', overlay: 'off',
    set: { ...shape({ format: 'jpeg', quality: 85, width: 1080, height: 1350 }), srgb: true, suffix: '_min' } },
  { id: 'ig-square', name: 'Instagram Square', hint: '1080×1080 · sRGB', overlay: 'off',
    set: { ...shape({ format: 'jpeg', quality: 85, width: 1080, height: 1080 }), srgb: true, suffix: '_min' } },
  { id: 'social', name: 'X / Discord', hint: 'Max 1920 wide', overlay: 'off',
    set: { ...shape({ format: 'jpeg', quality: 90, targetBytes: 5_000_000, maxWidth: 1920 }), suffix: '_min' } },
  { id: 'web', name: 'Web / Portfolio', hint: 'WebP 75', overlay: 'off', set: { ...shape({ format: 'webp', quality: 75 }), suffix: '_min' } },
]

export const overlayFor = (preset: string): Overlay => PHOTO_PRESETS.find((p) => p.id === preset)?.overlay ?? 'off'
