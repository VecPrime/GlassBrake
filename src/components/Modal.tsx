import type { ReactNode } from 'react'

export default function Modal({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center fade-in bg-slate-950/55 p-6 backdrop-blur-sm">
      <div role="dialog" aria-modal="true" className={`glass pop max-h-full overflow-auto rounded-2xl !bg-[var(--panel)] p-5 ${wide ? 'w-full max-w-5xl' : 'w-[26rem]'}`}>
        {children}
      </div>
    </div>
  )
}
