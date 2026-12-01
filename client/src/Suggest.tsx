import { useEffect, useId, useRef, useState, type InputHTMLAttributes } from 'react'

export type Suggestion = { value: string; hint?: string }
type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'list'> & {
  value: string
  onChange: (value: string) => void
  options: (string | Suggestion)[]
}

// A text box with suggestions in a list right under it, narrowed as you type (anywhere in the text, any case; those
// starting with it first). Replaces <datalist>, whose popup the browser draws and we can't style or place.
// The list is position: fixed, so table and dialog scroll areas don't clip it; it closes when anything scrolls.
export default function Suggest({ value, onChange, options, onBlur, onKeyDown, readOnly, ...input }: Props) {
  const id = useId()
  const ref = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  const q = value.trim().toLowerCase()
  const starts = (s: Suggestion) => s.value.toLowerCase().startsWith(q)
  const shown = options
    .map((o) => (typeof o === 'string' ? { value: o } : o))
    .filter((o) => o.value.toLowerCase().includes(q))
    .sort((a, b) => Number(starts(b)) - Number(starts(a)))
  const visible = open && !readOnly && shown.length > 0 && !(shown.length === 1 && shown[0].value.toLowerCase() === q)
  const at = Math.min(active, shown.length - 1)

  useEffect(() => {
    if (!visible) return
    document.getElementById(`${id}-${at}`)?.scrollIntoView({ block: 'nearest' })
    const close = (e: Event) => { if (e.target !== list.current) setOpen(false) }
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [visible, at, id])

  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }

  // Below the box, or above it when there isn't room below.
  const r = visible ? ref.current!.getBoundingClientRect() : null
  const place = r && (window.innerHeight - r.bottom < 240
    ? { bottom: window.innerHeight - r.top + 4, left: r.left, width: r.width }
    : { top: r.bottom + 4, left: r.left, width: r.width })

  return (
    <>
      <input
        {...input}
        ref={ref}
        value={value}
        readOnly={readOnly}
        autoComplete="off"
        role="combobox"
        aria-expanded={visible}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={visible ? `${id}-${at}` : undefined}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(0) }}
        onClick={() => setOpen(true)}
        onBlur={(e) => { setOpen(false); onBlur?.(e) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); if (visible) setActive(Math.min(at + 1, shown.length - 1)); else setOpen(true) }
          else if (e.key === 'ArrowUp' && visible) { e.preventDefault(); setActive(Math.max(at - 1, 0)) }
          else if (e.key === 'Enter' && visible) { e.preventDefault(); pick(shown[at].value) }
          // Escape closes the list only, not the dialog around it.
          else if (e.key === 'Escape' && visible) { e.preventDefault(); e.stopPropagation(); setOpen(false) }
          onKeyDown?.(e)
        }}
      />
      {place && (
        <ul
          ref={list}
          id={`${id}-list`}
          role="listbox"
          style={place}
          className="fixed z-50 max-h-64 min-w-40 overflow-y-auto rounded-sm border border-slate-400 bg-white py-1 text-sm font-normal text-navy-900 shadow-lg"
        >
          {shown.map((o, i) => (
            <li
              key={i}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === at}
              // mousedown would move focus off the box (running its spelling fix) before the pick; preventDefault on
              // click stops a wrapping <label> from clicking the box again and reopening the list.
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => { e.preventDefault(); pick(o.value) }}
              onMouseEnter={() => setActive(i)}
              className={`cursor-pointer px-3 py-2 ${i === at ? 'bg-navy-50' : ''}`}
            >
              <span className="font-semibold">{o.value}</span>
              {o.hint && <span className="ml-2 text-xs text-slate-500">{o.hint}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
