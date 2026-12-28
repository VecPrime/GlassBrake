import { getCurrentWindow } from '@tauri-apps/api/window'
import { Cpu, Disc3, Eye, Film, ImageIcon, Minus, Settings, Square, X, Zap } from 'lucide-react'
import ThemeToggle from './ThemeToggle'
import { Segmented } from './controls'
import { useStore } from '../lib/store'

export default function TopBar() {
  const { settings, caps, saveSettings, set } = useStore()
  const win = () => getCurrentWindow()
  const video = settings.mode === 'video'
  const gpu = settings.engine === 'gpu' && !!caps?.hardware.length

  return (
    <header data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-3">
      <div data-tauri-drag-region className="flex items-center gap-2 pl-1 text-[15px] font-semibold tracking-tight">
        <Disc3 className="pointer-events-none size-5 text-sky-400" /> <span className="pointer-events-none">GlassBrake</span>
      </div>
      <div className="ml-3">
        <Segmented value={settings.mode} onChange={(mode) => saveSettings({ mode })} options={[
          ['video', <span key="v" className="flex items-center gap-1.5"><Film className="size-3.5" /> Video</span>],
          ['photo', <span key="p" className="flex items-center gap-1.5"><ImageIcon className="size-3.5" /> Photos</span>],
        ]} />
      </div>
      <div data-tauri-drag-region className="h-full flex-1" />
      {video && (
        <div className="fade-in flex items-center gap-3">
      <button className="btn !rounded-full" onClick={() => set({ settingsTab: 'watch' })} title={settings.watchFolder ?? 'Watch folder is off'}>
        <Eye className={`size-3.5 ${settings.watchFolder ? 'text-emerald-400' : 'text-slate-500'}`} />
        {settings.watchFolder ? 'Watching' : 'Watch off'}
      </button>
      <button className="btn !rounded-full" onClick={() => set({ settingsTab: 'performance' })} title={caps?.problem ?? caps?.gpus.join(', ')}>
        {gpu ? <Zap className="size-3.5 text-emerald-400" /> : <Cpu className={`size-3.5 ${caps?.problem ? 'text-amber-300' : 'text-slate-400'}`} />}
        {!caps ? 'Detecting…' : gpu ? `GPU · ${caps.label}` : 'CPU encoding'}
      </button>
      <div title="Simultaneous encodes">
        <Segmented value={settings.concurrency} options={[[1, '1x'], [2, '2x'], [3, '3x']]} onChange={(concurrency) => saveSettings({ concurrency })} />
      </div>
        </div>
      )}
      <ThemeToggle />
      <button className="btn !px-2" onClick={() => set({ settingsTab: 'performance' })} aria-label="Settings"><Settings className="size-4" /></button>
      <div className="ml-1 flex">
        {[
          { icon: Minus, label: 'Minimize', run: () => win().minimize() },
          { icon: Square, label: 'Maximize', run: () => win().toggleMaximize() },
          { icon: X, label: 'Close', run: () => win().close() },
        ].map(({ icon: Icon, label, run }) => (
          <button key={label} aria-label={label} onClick={() => void run()} className={`cursor-pointer rounded-lg p-2 text-slate-400 hover:text-white ${label === 'Close' ? 'hover:bg-rose-600' : 'hover:bg-white/10'}`}>
            <Icon className="size-3.5" />
          </button>
        ))}
      </div>
    </header>
  )
}
