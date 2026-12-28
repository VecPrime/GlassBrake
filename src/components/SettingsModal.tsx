import { useState } from 'react'
import { Cpu, ImagePlus, RefreshCw, Zap } from 'lucide-react'
import Modal from './Modal'
import ThemeToggle from './ThemeToggle'
import { Segmented, Switch } from './controls'
import { api, pickFolder } from '../lib/api'
import { SWATCHES, useWallpaper } from '../lib/appearance'
import { PRESETS } from '../lib/presets'
import { useStore } from '../lib/store'

function Performance() {
  const { settings, caps, saveSettings, set } = useStore()
  const [scanning, setScanning] = useState(false)
  const hasGpu = !!caps?.hardware.length
  const rescan = async () => {
    setScanning(true)
    set({ caps: null })
    try {
      set({ caps: await api.detectEncoders(true) })
    } catch (e) {
      set({ error: String(e) })
    }
    setScanning(false)
  }
  const choice = (engine: 'gpu' | 'cpu', title: string, hint: string) => (
    <button onClick={() => saveSettings({ engine })} aria-pressed={settings.engine === engine}
      className={`btn !flex-col !items-start !gap-1 !p-3 text-left !whitespace-normal ${settings.engine === engine ? '!border-sky-400/70 !bg-sky-400/15' : ''}`}>
      <span className="flex items-center gap-2 font-semibold">{engine === 'gpu' ? <Zap className="size-4 text-emerald-400" /> : <Cpu className="size-4 text-sky-400" />}{title}</span>
      <span className="text-[11px] text-slate-400">{hint}</span>
    </button>
  )
  return (
    <>
      <p className="mb-2 text-slate-400">What should do the encoding?</p>
      <div className="grid grid-cols-2 gap-2">
        {choice('gpu', 'Graphics card', 'Many times faster. Recommended.')}
        {choice('cpu', 'Processor', 'Slower, slightly smaller files.')}
      </div>
      <div className="mt-3 rounded-xl bg-black/20 p-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{caps?.gpus.join(', ') || (caps ? 'No graphics card reported' : 'Scanning…')}</p>
            <p className={hasGpu ? 'text-emerald-400' : 'text-amber-300'}>{!caps ? '' : hasGpu ? `${caps.label} is working` : (caps.problem ?? 'No GPU encoder is available, so the processor is used.')}</p>
          </div>
          <button className="btn" disabled={scanning} onClick={() => void rescan()}><RefreshCw className={`size-3.5 ${scanning ? 'animate-spin' : ''}`} /> Scan again</button>
        </div>
      </div>
      <p className="mt-2 text-[11px] text-slate-400">ProRes is always encoded by the processor.</p>
      <div className="mt-3">
        <Switch label="Convert for Premiere in Explorer" hint="Adds it to the right-click menu of videos and folders (on Windows 11, under Show more options)" on={settings.explorerMenu}
          onChange={(explorerMenu) => { saveSettings({ explorerMenu }); void api.explorerMenu(explorerMenu).catch((e) => set({ error: String(e) })) }} />
        <Switch label="Notify when a queue finishes" hint="A Windows notification" on={settings.notify} onChange={(notify) => saveSettings({ notify })} />
      </div>
    </>
  )
}

function Appearance() {
  const { settings, saveSettings, set } = useStore()
  const { url, set: setWallpaper } = useWallpaper()
  const { theme, background } = settings
  const colour = (value: string) => saveSettings({ background: { ...background, [theme]: value } })
  return (
    <>
      <div className="flex items-center justify-between">
        <span>{theme === 'light' ? 'Light mode' : 'Dark mode'}</span>
        <ThemeToggle />
      </div>
      <div className="mt-2">
        <Switch label="Animations" hint="Entrances, ripples and movement" on={settings.animations} onChange={(animations) => saveSettings({ animations })} />
      </div>
      <Switch label="Match colours to background" hint="Buttons and highlights follow your picture or colour" on={settings.matchColors} onChange={(matchColors) => saveSettings({ matchColors })} />
      <p className="mt-3 mb-2 text-slate-400">Background colour</p>
      <div className="flex flex-wrap items-center gap-2">
        {SWATCHES[theme].map((c) => (
          <button key={c} aria-label={`Background ${c}`} onClick={() => colour(c)} style={{ background: c }}
            className={`spring size-8 cursor-pointer rounded-full border-2 hover:scale-110 ${background[theme] === c ? 'border-sky-400' : 'border-white/20'}`} />
        ))}
        <label className="btn !rounded-full" title="Any colour">
          <input type="color" value={background[theme]} onChange={(e) => colour(e.target.value)} className="size-5 cursor-pointer border-0 bg-transparent p-0" /> Custom
        </label>
      </div>
      <p className="mt-4 mb-2 text-slate-400">Background picture or GIF</p>
      <div className="flex items-center gap-2">
        {url && <img src={url} alt="Current background" className="h-12 w-20 rounded-lg object-cover" />}
        <label className="btn">
          <ImagePlus className="size-3.5" /> Choose file
          <input type="file" accept="image/*" hidden onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            if (file.size > 40e6) return set({ error: 'That picture is over 40 MB. Pick a smaller one.' })
            void setWallpaper(file).catch((err) => set({ error: String(err) }))
          }} />
        </label>
        {url && <button className="btn" onClick={() => void setWallpaper(null)}>Remove</button>}
      </div>
      {url && (
        <label className="mt-3 block text-slate-400">Fade the picture ({settings.dim}%)
          <input type="range" className="w-full" min={0} max={90} value={settings.dim} onChange={(e) => saveSettings({ dim: +e.target.value })} />
        </label>
      )}
    </>
  )
}

function WatchFolder() {
  const { settings, saveSettings, set } = useStore()
  const watch = async (folder: string | null) => {
    try {
      await api.watch(folder)
      saveSettings({ watchFolder: folder })
    } catch (e) {
      set({ error: String(e) })
    }
  }
  return (
    <>
      <p className="text-slate-400">New videos in this folder are encoded automatically once they finish writing. Subfolders and existing files are ignored.</p>
      <p className="mt-2 truncate rounded-lg bg-black/30 px-2 py-1.5">{settings.watchFolder ?? 'Off'}</p>
      <div className="mt-2 flex gap-2">
        <button className="btn" onClick={async () => { const f = await pickFolder(); if (f) await watch(f) }}>Choose folder</button>
        <button className="btn" disabled={!settings.watchFolder} onClick={() => void watch(null)}>Turn off</button>
      </div>
      <label className="mt-3 block text-slate-400">Preset for watched files
        <select className="field mt-1" value={settings.watchPreset} onChange={(e) => saveSettings({ watchPreset: e.target.value })}>
          {[...PRESETS, ...settings.customPresets].map((p) => <option key={p.config.id} value={p.config.id}>{p.name}</option>)}
        </select>
      </label>
      {settings.watchFolder && settings.replaceOriginal && (
        <p className="mt-2 text-amber-300">“Replace original” is on, so watched files will move to the Recycle Bin after encoding.</p>
      )}
    </>
  )
}

export default function SettingsModal() {
  const tab = useStore((s) => s.settingsTab)
  const set = useStore((s) => s.set)
  if (!tab) return null
  return (
    <Modal>
      <h2 className="mb-3 text-base font-semibold">Settings</h2>
      <Segmented value={tab} onChange={(settingsTab) => set({ settingsTab })}
        options={[['performance', 'Performance'], ['appearance', 'Appearance'], ['watch', 'Watch folder']]} />
      <div key={tab} className="rise mt-4">
        {tab === 'performance' ? <Performance /> : tab === 'appearance' ? <Appearance /> : <WatchFolder />}
      </div>
      <div className="mt-4 flex justify-end"><button className="btn btn-primary" onClick={() => set({ settingsTab: null })}>Done</button></div>
    </Modal>
  )
}
