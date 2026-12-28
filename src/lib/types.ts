export interface AudioTrack { index: number; codec: string; channels: number; sampleRate: number; bitrate: number; language: string; title: string }
export interface SubtitleTrack { index: number; codec: string; language: string; title: string; bitmap: boolean }
export type Bloat = 'bloated' | 'average' | 'efficient'

export interface MediaInfo {
  path: string; fileName: string; duration: number; width: number; height: number; fps: number
  videoIndex: number; videoCodec: string; pixFmt: string; hdr: boolean; sizeBytes: number
  colorSpace: string; colorRange: string; videoBitrate: number; mbps: number; mbPerMin: number
  audio: AudioTrack[]; subtitles: SubtitleTrack[]; bloat: Bloat; bloatRatio: number
}

export interface PresetConfig {
  id: string
  mode: 'remux' | 'quality' | 'target'
  videoCodec: 'copy' | 'h264' | 'hevc' | 'av1' | 'prores'
  container: 'mp4' | 'mkv' | 'mov'
  crf: number
  speed: 'veryfast' | 'fast' | 'medium' | 'slow' | 'slower'
  pixelFormat: 'yuv420p' | 'yuv420p10le'
  useHardware: boolean
  deinterlace: boolean
  maxHeight: number | null
  crop: { top: number; bottom: number; left: number; right: number }
  audioMode: 'auto' | 'copy' | 'aac'
  audioBitrateKbps: number
  audioChannels: number | null
  targetSizeMb: number | null
  allIntra: boolean
  fps: number | null
  denoise: 'off' | 'light' | 'strong'
  sharpen: boolean
  grayscale: boolean
  rotate: 0 | 90 | 180 | 270
  flip: boolean
  volumeDb: number
  normalizeAudio: boolean
  constantFps: boolean
  autoCrop: boolean
  detelecine: boolean
  interlaceDetect: boolean
  deblock: 'off' | 'light' | 'strong'
  chromaSmooth: 'off' | 'light' | 'strong'
  colorspace: 'source' | 'bt709' | 'smpte170m' | 'bt2020'
  colorRange: 'source' | 'limited' | 'full'
  tune: string
  profile: string
  level: string
  advanced: string
  par: 'source' | 'square' | 'custom'
  parNum: number
  parDen: number
  scaleWidth: number | null
  scaleHeight: number | null
  border: { top: number; bottom: number; left: number; right: number }
  borderColor: string
  capToSource: boolean
}

export interface TrackSettings { codec: string; bitrate: number; channels: number; sampleRate: number; gainDb: number; drc: number }

export interface Box { x: number; y: number; w: number; h: number }
export interface Short { x: number; cam: Box | null }

export type SubMode = 'soft' | 'burn' | 'off'

export interface Clip { media: MediaInfo; trimStart: number | null; trimEnd: number | null }

export interface Warning { code: string; message: string; blocking: boolean }
export interface Analysis { estimatedBytes: number; sourceBytes: number; duration: number; encoder: string; warnings: Warning[]
  /** The size was measured from sample encodes, or could not be. */
  measured?: boolean
  /** Measuring failed, so the number is still a guess. */
  rough?: boolean }
export interface Progress { percent: number; fps: number; speed: number; etaSeconds: number | null
  outputBytes: number; currentPass: number; totalPasses: number; encoder: string }
export interface Result { outputPath: string; outputBytes: number; outputCodec: string; sourceBytes: number; replaced: boolean; note: string | null; log: string }

export type Status = 'idle' | 'queued' | 'running' | 'done' | 'error' | 'cancelled'

export interface QueueItem {
  id: string
  /** More than one clip means the item is a merge. */
  clips: Clip[]
  preset: PresetConfig
  audioTracks: number[] | null
  subtitles: Record<number, SubMode>
  audioSettings: Record<number, TrackSettings>
  included: boolean
  selected: boolean
  status: Status
  thumb?: string
  analysis?: Analysis
  analysisError?: string
  progress?: Progress
  result?: Result
  /** An H.264 version of this video that already exists. */
  converted?: string
  /** Set when this item is a vertical 9:16 layout of the video. */
  short?: Short
  /** A piece or new layout of a video, so its size is not a saving. */
  part?: boolean
  score?: { kind: 'vmaf' | 'ssim'; value: number } | 'checking'
  error?: string
  log?: string
}

export interface Capabilities { hardware: string[]; software: string[]; label: string; gpus: string[]; problem: string | null }
export interface PreviewResult {
  frames: { time: number; original: string; compressed: string }[]
  estimatedBytes: number; sourceBytes: number; encoder: string; warnings: Warning[]
}
export type PostAction = 'none' | 'open' | 'sound' | 'sleep' | 'shutdown'
