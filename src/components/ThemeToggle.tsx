import { Moon, Sun } from 'lucide-react'
import { switchTheme } from '../lib/appearance'
import { useStore } from '../lib/store'

export default function ThemeToggle() {
  const light = useStore((s) => s.settings.theme === 'light')
  return (
    <button type="button" role="switch" aria-checked={light} aria-label="Light mode" title={light ? 'Switch to dark' : 'Switch to light'}
      onClick={(e) => switchTheme(light ? 'dark' : 'light', e.clientX, e.clientY)}
      className="relative h-7 w-13 shrink-0 cursor-pointer rounded-full border border-white/10 bg-black/25">
      <span className={`slide absolute top-0.5 left-0.5 flex size-5.5 items-center justify-center rounded-full ${light ? 'translate-x-6 bg-amber-400 text-[#111]' : 'bg-indigo-500 text-[#fff]'}`}>
        {light ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
      </span>
    </button>
  )
}
