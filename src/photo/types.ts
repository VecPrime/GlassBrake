export interface PhotoInfo {
  path: string; fileName: string; format: string; width: number; height: number; sizeBytes: number
  jpegQuality: number | null; lossy: boolean; marked: boolean; hash: string; error: string | null
}
export type Skip = 'optimized' | 'low-quality' | 'savings' | 'duplicate'
export interface PhotoPlan { width: number; height: number; format: string; estimatedBytes: number; skip: Skip | null }
export interface PhotoResult {
  outputPath: string | null; outputBytes: number; sourceBytes: number; width: number; height: number
  replaced: boolean; skipped: Skip | null
}
export interface PhotoPreview { original: string; compressed: string; width: number; height: number; bytes: number; sourceBytes: number; format: string }

export type Overlay = 'off' | 'youtube' | 'shorts'
export interface PhotoSettings {
  preset: string
  format: 'keep' | 'jpeg' | 'png' | 'webp' | 'avif'
  quality: number
  lossless: boolean
  targetBytes: number | null
  width: number | null
  height: number | null
  fit: 'cover' | 'contain'
  maxWidth: number | null
  maxHeight: number | null
  scale: number | null
  stripMetadata: boolean
  keepIcc: boolean
  srgb: boolean
  smartSkip: boolean
  minSavings: number
  skipLowQuality: boolean
  skipDuplicates: boolean
  output: 'subfolder' | 'folder' | 'suffix' | 'replace'
  folder: string | null
  suffix: string
  backup: boolean
  /** Files over this many megabytes (or over 4K) are flagged. */
  largeMb: number
}

export interface PhotoItem {
  id: string
  info: PhotoInfo
  thumb?: string
  plan?: PhotoPlan
  status: 'idle' | 'queued' | 'running' | 'done' | 'skipped' | 'error'
  result?: PhotoResult
  error?: string
  included: boolean
  /** The user overrode the skip rules for this one. */
  force: boolean
}
