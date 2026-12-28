import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { create } from 'zustand'
import { useStore } from './store'

export const SWATCHES = {
  dark: ['#080b14', '#000000', '#17102b', '#0a1f1c', '#210c14', '#0b1a33', '#1c1917'],
  light: ['#e9eef8', '#ffffff', '#f1ebfb', '#e6f5ee', '#fcecef', '#e3f1fb', '#f6f1e7'],
}

/** Changes theme with a circle that grows out of the switch. */
export function switchTheme(theme: 'dark' | 'light', x: number, y: number) {
  const apply = () => {
    useStore.getState().saveSettings({ theme })
    document.documentElement.dataset.theme = theme
  }
  const root = document.documentElement
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.classList.add('theming')
    apply()
    setTimeout(() => root.classList.remove('theming'), 500)
    return
  }
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
  void document.startViewTransition(() => flushSync(apply)).ready.then(() => {
    root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 650, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
    )
  })
}

// The wallpaper lives in IndexedDB: GIFs are far too big for localStorage.
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('glassbrake', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('files')
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
}

async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const base = await db()
  return new Promise((resolve, reject) => {
    const tx = base.transaction('files', mode)
    const request = run(tx.objectStore('files'))
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = () => reject(tx.error)
  })
}

export const useWallpaper = create<{ url: string | null; set: (file: Blob | null) => Promise<void>; load: () => Promise<void> }>((set, get) => ({
  url: null,
  set: async (file) => {
    if (file) await store('readwrite', (s) => s.put(file, 'wallpaper'))
    else await store('readwrite', (s) => s.delete('wallpaper'))
    const old = get().url
    if (old) URL.revokeObjectURL(old)
    set({ url: file ? URL.createObjectURL(file) : null })
  },
  load: async () => {
    const file = await store<Blob | undefined>('readonly', (s) => s.get('wallpaper'))
    if (file) set({ url: URL.createObjectURL(file) })
  },
}))

/** A ripple from the pointer on every button press. */
export function useRipple() {
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const button = (e.target as Element).closest?.<HTMLButtonElement>('.btn')
      if (!button || button.disabled) return
      const box = button.getBoundingClientRect()
      const size = Math.max(box.width, box.height) * 2
      const dot = document.createElement('span')
      dot.className = 'ripple'
      dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - box.left - size / 2}px;top:${e.clientY - box.top - size / 2}px`
      button.appendChild(dot)
      setTimeout(() => dot.remove(), 600)
    }
    window.addEventListener('pointerdown', down)
    return () => window.removeEventListener('pointerdown', down)
  }, [])
}
