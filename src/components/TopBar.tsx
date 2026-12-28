import { useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Cpu, Disc3, Eye, Minus, Settings, Square, X, Zap } from 'lucide-react'
import Modal from './Modal'
import { api, pickFolder } from '../lib/api'
import { PRESETS } from '../lib/presets'
import { useStore } from '../lib/store'

export default function TopBar() {
  const { settings, caps, saveSettings, set } = useStore()
  const [open, setOpen] = useState(false)
  const win = () => getCurrentWindow()

  const watch = async (folder: string | null) => {
    try {
      await api.watch(folder)
      saveSettings({ watchFolder: folder })
    } catch (e) {
      set({ error: String(e) })
    }
  }
  const chooseWatch = async () => {
    const folder = await pickFolder()
    if (folder) await watch(folder)
  }

  return (
    <header data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-3">
      <div data-tauri-drag-region className="flex items-center gap-2 pl-1 text-[15px] font-semibold tracking-tight">
        <Disc3 className="pointer-events-none size-5 text-sky-400" /> <span className="pointer-events-none">GlassBrake</span>
      </div>
      <div data-tauri-drag-region className="h-full flex-1" />
      <button className="btn !rounded-full" onClick={() => setOpen(true)} title={settings.watchFolder ?? 'Watch folder is off'}>
        <Eye className={`size-3.5 ${settings.watchFolder ? 'text-emerald-400' : 'text-slate-500'}`} />
        {settings.watchFolder ? 'Watching' : 'Watch off'}
      </button>
      <span className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5" title={caps?.hardware.join(', ') || 'No hardware encoder passed the test'}>
        {caps?.hardware.length ? <Zap className="size-3.5 text-amber-300" /> : <Cpu className="size-3.5 text-slate-400" />}
        {caps?.label ?? 'Detecting…'}
      </span>
      <div className="flex rounded-full border border-white/10 bg-black/25 p-0.5" title="Simultaneous encodes">
        {[1, 2, 3].map((n) => (
          <button key={n} onClick={() => saveSettings({ concurrency: n })} className={`spring cursor-pointer rounded-full px-2.5 py-1 ${settings.concurrency === n ? 'bg-white/15 font-semibold' : 'text-slate-400'}`}>
            {n}x
          </button>
        ))}
      </div>
      <button className="btn !px-2" onClick={() => setOpen(true)} aria-label="Settings"><Settings className="size-4" /></button>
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

      {open && (
        <Modal>
          <h2 className="text-base font-semibold">Settings</h2>
          <h3 className="mt-4 font-medium">Watch folder</h3>
          <p className="text-slate-400">New videos in this folder are encoded automatically once they finish writing. Subfolders and existing files are ignored.</p>
          <p className="mt-2 truncate rounded-lg bg-black/30 px-2 py-1.5">{settings.watchFolder ?? 'Off'}</p>
          <div className="mt-2 flex gap-2">
            <button className="btn" onClick={() => void chooseWatch()}>Choose folder</button>
            <button className="btn" disabled={!settings.watchFolder} onClick={() => void watch(null)}>Turn off</button>
          </div>
          <label className="mt-3 block text-slate-400">Preset for watched files
            <select className="field mt-1" value={settings.watchPreset} onChange={(e) => saveSettings({ watchPreset: e.target.value })}>
              {PRESETS.map((p) => <option key={p.config.id} value={p.config.id}>{p.name}</option>)}
            </select>
          </label>
          {settings.watchFolder && settings.replaceOriginal && (
            <p className="mt-2 text-amber-300">“Replace original” is on, so watched files will move to the Recycle Bin after encoding.</p>
          )}
          <div className="mt-4 flex justify-end"><button className="btn btn-primary" onClick={() => setOpen(false)}>Done</button></div>
        </Modal>
      )}
    </header>
  )
}
