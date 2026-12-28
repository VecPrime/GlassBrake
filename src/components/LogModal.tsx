import { useState } from 'react'
import Modal from './Modal'
import { useStore } from '../lib/store'

export default function LogModal() {
  const item = useStore((s) => s.items.find((i) => i.id === s.logId))
  const set = useStore((s) => s.set)
  const [copied, setCopied] = useState(false)
  if (!item?.log) return null
  return (
    <Modal wide>
      <h2 className="text-base font-semibold">Activity log · {item.clips[0].media.fileName}</h2>
      <pre className="mt-3 max-h-[60vh] overflow-auto rounded-xl bg-black/30 p-3 text-[11px] break-all whitespace-pre-wrap select-text">{item.log}</pre>
      <div className="mt-3 flex justify-end gap-2">
        <button className="btn" onClick={() => void navigator.clipboard.writeText(item.log!).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
        <button className="btn btn-primary" onClick={() => { setCopied(false); set({ logId: null }) }}>Close</button>
      </div>
    </Modal>
  )
}
