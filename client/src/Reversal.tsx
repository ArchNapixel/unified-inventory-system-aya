import { useState, type FormEvent } from 'react'
import { post, settings, type Movement } from './api'
import Modal, { field, primaryButton, rowButton, secondaryButton } from './Modal'
import { qty } from './units'

// Reversals undo a mistaken delivery or release with an opposite movement, so history is never edited or deleted.

// What the Reversed/Reversal tags need; central movements and department history entries both have it.
type Reversible = Pick<Movement, 'note' | 'reverses' | 'reversal'>

export const signed = (m: Movement) => (m.direction === 'in' ? m.quantity : -m.quantity)
export const canReverse = (m: Reversible) => !m.reverses && !m.reversal

// "release of 20 ream Long bond paper to Bookstore"
export const describe = (m: Movement) =>
  `${m.kind === 'adjust' ? 'count adjustment' : m.direction === 'out' ? 'release' : 'delivery'} of ${qty(m.quantity)} ${m.unit?.name ?? ''} ${m.item?.name ?? 'item'}${m.department ? ` to ${m.department.name}` : ''}`

const tag = 'ml-2 rounded-sm border px-1.5 py-0.5 text-xs font-bold'

// Tag after the quantity: Reversal on the undoing entry, Reversed on the one undone. The reason (and who reversed it,
// when) shows on hover and is read out by screen readers. Nothing for ordinary entries.
export function ReversalTag({ m }: { m: Reversible }) {
  if (m.reverses) {
    const why = `Reason: ${m.note ?? ''}`
    return <span title={why} className={`${tag} border-amber-700 bg-amber-50 text-amber-800`}>Reversal<span className="sr-only">. {why}</span></span>
  }
  if (!m.reversal) return null
  const why = `Reversed by ${m.reversal.recorded_by?.username ?? 'unknown'} on ${new Date(m.reversal.created_at).toLocaleDateString('en-CA')}. Reason: ${m.reversal.note ?? ''}`
  return <span title={why} className={`${tag} border-slate-400 bg-slate-50 text-slate-600`}>Reversed<span className="sr-only">. {why}</span></span>
}

export const ReverseButton = ({ onClick }: { onClick: () => void }) =>
  <div className="-my-2 flex justify-end"><button onClick={onClick} className={`${rowButton} text-blue-700`}>Reverse</button></div>

type Props = { movement: Movement | null; onClose: () => void; onReversed: (original: Movement, reversal: Movement) => void }

// Admin-only confirmation for a central delivery or release. Gives back the original (now tagged as reversed) and the reversal.
export function ReverseDialog({ movement, onClose, onReversed }: Props) {
  const isAdjust = movement?.kind === 'adjust'
  const isRelease = !isAdjust && movement?.direction === 'out'
  return (
    <ReverseEntryDialog
      entry={movement && { id: movement.id, created_at: movement.created_at, noun: isAdjust ? 'adjustment' : isRelease ? 'release' : 'delivery', summary: describe(movement) }}
      description={isAdjust
        ? 'The stock goes back to what it was before the count. Both entries stay in the history.'
        : isRelease
          ? 'The stock returns to the central inventory and leaves the department. Both entries stay in the history.'
          : 'The stock comes out of the central inventory. Both entries stay in the history.'}
      onClose={onClose}
      onReversed={(reversal) => onReversed({ ...movement!, reversal: reversalOf(reversal!) }, reversal!)}
    />
  )
}

// What a Reversed tag shows, from the reversal the server returns.
export const reversalOf = (r: Movement) => ({ note: r.note, created_at: r.created_at, recorded_by: r.recorded_by })

type Entry = { id: string; created_at: string; noun: string; summary: string }
// `via`: sends the reversal another way (department staff undo through their department's route); onReversed then gets null.
type EntryProps = { entry: Entry | null; description: string; onClose: () => void; onReversed: (reversal: Movement | null) => void; via?: (reason: string) => Promise<unknown> }

// Confirmation with a required reason, for any ledger entry (a delivery, release, opening or sale).
export function ReverseEntryDialog({ entry, description, onClose, onReversed, via }: EntryProps) {
  return (
    <Modal open={!!entry} onClose={onClose} title={`Reverse ${entry?.noun ?? 'entry'}?`} description={description}>
      {entry && <ReverseForm entry={entry} onClose={onClose} onReversed={onReversed} via={via} />}
    </Modal>
  )
}

function ReverseForm({ entry, onClose, onReversed, via }: Omit<EntryProps, 'entry' | 'description'> & { entry: Entry }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function reverse(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const body = Object.fromEntries(new FormData(e.currentTarget))
      if (via) {
        await via(String(body.reason))
        onReversed(null)
      } else onReversed(await post<Movement>(`/movements/${entry.id}/reverse`, body))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={reverse}>
      <p className="mb-4 text-sm">Reversing the {entry.summary} on {new Date(entry.created_at).toLocaleDateString('en-CA')}.</p>
      <label className="mb-6 block text-sm font-semibold">
        Reason
        <textarea name="reason" required maxLength={settings.max_note_length} rows={2} autoFocus placeholder="e.g. wrong department" className={field} />
      </label>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Reversing…' : `Reverse ${entry.noun}`}</button>
        <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
