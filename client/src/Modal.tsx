import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'

// onKeyDown for number boxes: browsers let e, + and - through (1e5, -3), which no quantity or price needs.
export const numberKeys = (e: KeyboardEvent<HTMLInputElement>) => { if ('eE+-'.includes(e.key)) e.preventDefault() }

export const field = 'mt-1.5 w-full rounded-sm border border-slate-400 bg-white px-3 py-2.5 font-normal outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200'
export const primaryButton = 'rounded-sm bg-blue-700 px-6 py-3 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none disabled:opacity-60'
export const secondaryButton = 'rounded-sm border border-slate-400 px-6 py-3 text-sm font-bold hover:bg-navy-50'
export const dangerButton = 'rounded-sm bg-red-700 px-6 py-3 text-sm font-bold text-white hover:bg-red-800 focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:outline-none'
// Edit/Delete buttons inside table rows: 36px tall; wrap them in `-my-2` so the row keeps its height.
export const rowButton = 'rounded-sm px-3 py-2 font-semibold hover:bg-navy-100 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none'

type Props = { open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode; wide?: boolean }

// Native <dialog>: focus trap, Esc to close and the dimmed backdrop come from the browser.
// Children mount only while open, so forms start fresh each time.
// Checked on every render: a dialog Esc closed while `open` is still true shows again once the parent re-renders.
export default function Modal({ open, onClose, title, description, children, wide }: Props) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const d = ref.current!
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  })

  return (
    <dialog
      ref={ref}
      aria-label={title}
      // Only its own close: a dialog opened inside this one (a confirmation) fires close too, and React passes it up here.
      onClose={(e) => { if (e.target === e.currentTarget) onClose() }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
      className={`m-auto w-[calc(100%-2rem)] ${wide ? 'max-w-5xl' : 'max-w-xl'} rounded-lg border border-navy-100 bg-white p-0 text-navy-900 shadow-xl backdrop:bg-navy-950/50`}
    >
      <div className="p-6 sm:p-8">
        <h2 className={`font-display text-3xl font-bold ${description ? '' : 'mb-6'}`}>{title}</h2>
        {description && <p className="mt-1 mb-6 text-sm text-slate-500">{description}</p>}
        {open && children}
      </div>
    </dialog>
  )
}

// Success message in the top-right corner that hides itself after 4 seconds (10 with an `action`, such as Undo, so
// there's time to use it); a new message restarts the timer.
export function Toast({ message, onClose, action }: { message: string; onClose: () => void; action?: { label: string; onClick: () => void } }) {
  useEffect(() => {
    if (!message) return
    const t = setTimeout(onClose, action ? 10_000 : 4000)
    return () => clearTimeout(t)
  }, [message]) // eslint-disable-line react-hooks/exhaustive-deps -- pages pass a new onClose each render

  return (
    <div role="status" className="pointer-events-none fixed top-4 right-4 z-50 max-w-sm">
      {message && (
        <div className="pointer-events-auto flex items-start gap-3 rounded-lg border border-navy-100 bg-white py-3 pr-2 pl-4 text-sm font-semibold text-navy-900 shadow-lg motion-safe:animate-toast-in">
          <span aria-hidden className="text-blue-700">✓</span>
          <p className="flex-1">{message}</p>
          {action && <button onClick={action.onClick} className="-my-1 rounded-sm px-2 py-1 font-bold text-blue-700 hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">{action.label}</button>}
          <button onClick={onClose} aria-label="Close message" className="-my-1 rounded-sm px-2 text-lg leading-none text-slate-500 hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">×</button>
        </div>
      )}
    </div>
  )
}

// Delete confirmation. Cancel comes first so the dialog focuses it, and Enter doesn't delete by accident.
// `also`: what else goes with it, said before "It can't be undone."
export function ConfirmDelete({ name, noun, also, onConfirm, onClose }: { name: string | undefined; noun: string; also?: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal open={name !== undefined} onClose={onClose} title={`Delete “${name}”?`} description={`This removes the ${noun} for good${also ? `, ${also}` : ''}. It can’t be undone.`}>
      <div className="flex flex-wrap gap-3">
        <button onClick={onClose} className={secondaryButton}>Cancel</button>
        <button onClick={onConfirm} className={dangerButton}>Delete {noun}</button>
      </div>
    </Modal>
  )
}
