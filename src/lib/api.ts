import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type { Analysis, Capabilities, MediaInfo, PresetConfig, PreviewResult, QueueItem } from './types'

export interface JobOptions { engine: 'gpu' | 'cpu'; outputDir: string | null; replaceOriginal: boolean; nameTemplate: string }

export const toJob = (item: QueueItem, o: JobOptions) => ({
  id: item.id,
  inputs: item.clips.map((c) => ({ path: c.media.path, trimStart: c.trimStart, trimEnd: c.trimEnd })),
  preset: { ...item.preset, useHardware: o.engine === 'gpu' },
  audioTracks: item.audioTracks,
  subtitles: item.subtitles,
  audioSettings: item.audioSettings,
  short: item.short ?? null,
  outputDir: o.outputDir,
  replaceOriginal: o.replaceOriginal && !item.part,
  nameTemplate: (item.part && !item.short ? '{name}_clip' : o.nameTemplate) || null,
})
type Job = ReturnType<typeof toJob>
export interface SpeedResult { speed: string; seconds: number; bytes: number }
const frames = new Map<string, Promise<string>>()

export const api = {
  probeFiles: (paths: string[]) => invoke<MediaInfo[]>('probe_files', { paths }),
  detectEncoders: (rescan = false) => invoke<Capabilities>('detect_encoders', { rescan }),
  analyzeJob: (job: Job) => invoke<Analysis>('analyze_job', { job }),
  measure: (job: Job) => invoke<number>('measure_job', { job }),
  thumbnail: (path: string, time: number, width = 240) => {
    // Going back to a frame already seen should not decode it again.
    const key = `${path}|${time.toFixed(2)}|${width}`
    let frame = frames.get(key)
    if (!frame) {
      frame = invoke<string>('thumbnail', { path, time, width })
      frames.set(key, frame)
      frame.catch(() => frames.delete(key))
      if (frames.size > 150) frames.delete(frames.keys().next().value!)
    }
    return frame
  },
  compareSpeeds: (job: Job) => invoke<SpeedResult[]>('compare_speeds', { job }),
  startQueue: (jobs: Job[], concurrency: number) => invoke<void>('start_queue', { jobs, concurrency }),
  setConcurrency: (concurrency: number) => invoke<void>('set_concurrency', { concurrency }),
  setPaused: (paused: boolean) => invoke<void>('set_paused', { paused }),
  cancelJob: (jobId: string) => invoke<void>('cancel_job', { jobId }),
  cancelAll: () => invoke<void>('cancel_all'),
  preview: (input: string, preset: PresetConfig, timestampSec: number) =>
    invoke<PreviewResult>('generate_preview', { input, preset, timestampSec }),
  watch: (folder: string | null) => invoke<void>('toggle_watch_folder', { config: folder ? { folder } : null }),
  reveal: (path: string) => invoke<void>('reveal_path', { path }),
  power: (action: 'sleep' | 'shutdown') => invoke<void>('power_action', { action }),
  checkUpdate: () => invoke<string | null>('check_update'),
  installUpdate: () => invoke<void>('install_update'),
  forceQuit: () => invoke<void>('force_quit'),
  findConverted: (sources: { path: string; duration: number }[], outputDir: string | null) =>
    invoke<(string | null)[]>('find_converted', { sources, outputDir }),
  freeSpace: (dirs: string[]) => invoke<({ key: string; free: number } | null)[]>('free_space', { dirs }),
  existingFiles: (paths: string[]) => invoke<boolean[]>('existing_files', { paths }),
  reorder: (ids: string[]) => invoke<void>('reorder_queue', { ids }),
  highlights: (path: string) => invoke<number[]>('highlights', { path }),
  saveFrame: (path: string, time: number) => invoke<string>('save_frame', { path, time }),
  quality: (source: string, output: string, offset: number, duration: number) =>
    invoke<{ kind: 'vmaf' | 'ssim'; value: number }>('quality_score', { source, output, offset, duration }),
  explorerMenu: (enabled: boolean) => invoke<void>('set_explorer_menu', { enabled }),
  takeConvertPaths: () => invoke<string[]>('take_convert_paths'),
  notify: (title: string, body: string) => invoke<void>('notify_user', { title, body }),
}

const EXTENSIONS = ['mp4', 'mkv', 'mov', 'avi', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', 'ts', 'm2ts', 'mts', '3gp', 'vob', 'ogv']

export async function pickFiles(): Promise<string[]> {
  const picked = await open({ multiple: true, filters: [{ name: 'Video', extensions: EXTENSIONS }] })
  return picked ?? []
}

export const pickFolder = () => open({ directory: true }) as Promise<string | null>
