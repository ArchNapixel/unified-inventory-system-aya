import { useEffect, useRef, type ReactNode } from 'react'

export const field = 'mt-1.5 w-full rounded-sm border border-slate-400 bg-white px-3 py-2.5 font-normal outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200'
export const primaryButton = 'rounded-sm bg-blue-700 px-6 py-3 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none disabled:opacity-60'
export const secondaryButton = 'rounded-sm border border-slate-400 px-6 py-3 text-sm font-bold hover:bg-navy-50'

type Props = { open: boolean; onClose: () => void; title: string; description: string; children: ReactNode }

// Native <dialog>: focus trap, Esc to close and the dimmed backdrop come from the browser.
// Children mount only while open, so forms start fresh each time.
export default function Modal({ open, onClose, title, description, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const d = ref.current!
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
      className="m-auto w-[calc(100%-2rem)] max-w-xl border border-navy-100 bg-white p-0 text-navy-900 shadow-xl backdrop:bg-navy-950/50"
    >
      <div className="p-6 sm:p-8">
        <h2 className="font-display text-3xl font-bold">{title}</h2>
        <p className="mt-1 mb-6 text-sm text-slate-500">{description}</p>
        {open && children}
      </div>
    </dialog>
  )
}
