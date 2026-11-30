import { useState, type FormEvent } from 'react'
import { post, type Movement } from './api'
import Modal, { field, primaryButton, rowButton, secondaryButton } from './Modal'
import { qty } from './units'

// Reversals undo a mistaken delivery or release with an opposite movement, so history is never edited or deleted.

export const signed = (m: Movement) => (m.direction === 'in' ? m.quantity : -m.quantity)
export const canReverse = (m: Movement) => !m.reverses && !m.reversal

// "release of 20 ream Long bond paper to Bookstore"
export const describe = (m: Movement) =>
  `${m.direction === 'out' ? 'release' : 'delivery'} of ${qty(m.quantity)} ${m.unit?.name ?? ''} ${m.item?.name ?? 'item'}${m.department ? ` to ${m.department.name}` : ''}`

const tag = 'mr-2 rounded-sm border px-1.5 py-0.5 text-xs font-bold'

// Note cell: a reversal shows its reason; a reversed entry shows why it was undone (its own note in the tooltip).
export function MovementNote({ m }: { m: Movement }) {
  if (m.reverses) return <><span className={`${tag} border-amber-700 bg-amber-50 text-amber-800`}>Reversal</span>{m.note}</>
  if (m.reversal) {
    const by = `Reversed by ${m.reversal.recorded_by?.username ?? 'unknown'} on ${new Date(m.reversal.created_at).toLocaleDateString('en-CA')}`
    return (
      <span title={m.note ? `${by}. Original note: ${m.note}` : by}>
        <span className={`${tag} border-slate-400 bg-slate-50 text-slate-600`}>Reversed</span>{m.reversal.note}
      </span>
    )
  }
  return <>{m.note ?? '—'}</>
}

export const ReverseButton = ({ onClick }: { onClick: () => void }) =>
  <div className="-my-2 flex justify-end"><button onClick={onClick} className={`${rowButton} text-blue-700`}>Reverse</button></div>

type Props = { movement: Movement | null; onClose: () => void; onReversed: (original: Movement, reversal: Movement) => void }

// Admin-only confirmation with a required reason. Gives back the original (now tagged as reversed) and the reversal.
export function ReverseDialog({ movement, onClose, onReversed }: Props) {
  const isRelease = movement?.direction === 'out'
  return (
    <Modal
      open={!!movement}
      onClose={onClose}
      title={`Reverse ${isRelease ? 'release' : 'delivery'}?`}
      description={isRelease
        ? 'The stock returns to the central inventory and leaves the department. Both entries stay in the history.'
        : 'The stock comes out of the central inventory. Both entries stay in the history.'}
    >
      {movement && <ReverseForm movement={movement} onClose={onClose} onReversed={onReversed} />}
    </Modal>
  )
}

function ReverseForm({ movement, onClose, onReversed }: Props & { movement: Movement }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function reverse(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const reversal = await post<Movement>(`/movements/${movement.id}/reverse`, Object.fromEntries(new FormData(e.currentTarget)))
      onReversed({ ...movement, reversal: { note: reversal.note, created_at: reversal.created_at, recorded_by: reversal.recorded_by } }, reversal)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={reverse}>
      <p className="mb-4 text-sm">Reversing the {describe(movement)} on {new Date(movement.created_at).toLocaleDateString('en-CA')}.</p>
      <label className="mb-6 block text-sm font-semibold">
        Reason
        <textarea name="reason" required rows={2} autoFocus placeholder="e.g. wrong department" className={field} />
      </label>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Reversing…' : `Reverse ${movement.direction === 'out' ? 'release' : 'delivery'}`}</button>
        <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
