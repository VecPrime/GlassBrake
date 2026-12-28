import { useEffect, useState } from 'react'
import Modal from './Modal'
import { api } from '../lib/api'
import { useStore } from '../lib/store'

export function CloseDialog() {
  const { closeAsked, set } = useStore()
  if (!closeAsked) return null
  return (
    <Modal>
      <h2 className="text-base font-semibold">Encodes are still running</h2>
      <p className="mt-2 text-slate-300">Quitting cancels them and removes the unfinished output files. Your originals are not touched.</p>
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn" onClick={() => set({ closeAsked: false })}>Keep encoding</button>
        <button className="btn !bg-rose-600/70" onClick={() => void api.forceQuit()}>Cancel jobs and quit</button>
      </div>
    </Modal>
  )
}

export function PowerDialog() {
  const { countdown, set } = useStore()
  const [left, setLeft] = useState(30)

  useEffect(() => {
    if (!countdown) return
    const end = Date.now() + 30_000
    setLeft(30)
    const timer = setInterval(() => {
      const seconds = Math.ceil((end - Date.now()) / 1000)
      setLeft(Math.max(0, seconds))
      if (seconds <= 0) {
        clearInterval(timer)
        set({ countdown: null, postAction: 'none' })
        api.power(countdown).catch((e) => set({ error: String(e) }))
      }
    }, 250)
    return () => clearInterval(timer)
  }, [countdown, set])

  if (!countdown) return null
  return (
    <Modal>
      <h2 className="text-base font-semibold">Queue finished</h2>
      <p className="mt-2 text-slate-300">The PC will {countdown === 'sleep' ? 'sleep' : 'shut down'} in {left} seconds.</p>
      <div className="mt-4 flex justify-end">
        <button className="btn btn-primary" onClick={() => set({ countdown: null })}>Stay on</button>
      </div>
    </Modal>
  )
}
