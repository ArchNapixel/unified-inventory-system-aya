import { useEffect, useId, useRef, useState, type InputHTMLAttributes } from 'react'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'list'> & {
  value: string
  onChange: (value: string) => void
  options: string[]
  // Optional grouping: options are listed under a heading per group (A–Z, ungrouped ones last under `rest`), and the
  // text also matches group names, so typing "erasers" lists every type filed under Erasers.
  group?: { of: (option: string) => string | null; rest: string }
}

// A text box with suggestions in a list right under it, narrowed as you type (anywhere in the text, any case; those
// starting with it first). Replaces <datalist>, whose popup the browser draws and we can't style or place.
// The list is position: fixed, so table and dialog scroll areas don't clip it; it closes when anything scrolls.
export default function Suggest({ value, onChange, options, group, onBlur, onKeyDown, readOnly, ...input }: Props) {
  const id = useId()
  const ref = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  const q = value.trim().toLowerCase()
  const starts = (s: string) => s.toLowerCase().startsWith(q)
  const groupOf = (o: string) => group?.of(o) ?? null
  const shown = options
    .filter((o) => o.toLowerCase().includes(q) || !!groupOf(o)?.toLowerCase().includes(q))
    .sort((a, b) => {
      const [x, y] = [groupOf(a), groupOf(b)]
      return Number(x === null) - Number(y === null) || (x ?? '').localeCompare(y ?? '') || Number(starts(b)) - Number(starts(a))
    })
  // A heading before the first option of each group.
  const heading = (i: number) => group && (i === 0 || groupOf(shown[i]) !== groupOf(shown[i - 1])) ? groupOf(shown[i]) ?? group.rest : null
  const visible = open && !readOnly && shown.length > 0 && !(shown.length === 1 && shown[0].toLowerCase() === q)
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
          else if (e.key === 'Enter' && visible) { e.preventDefault(); pick(shown[at]) }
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
          {shown.map((o, i) => [
            heading(i) && <li key={`h${i}`} role="presentation" className="px-3 pt-2 pb-1 text-xs font-bold tracking-wide text-slate-500 uppercase">{heading(i)}</li>,
            <li
              key={i}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === at}
              // mousedown would move focus off the box (running its spelling fix) before the pick; preventDefault on
              // click stops a wrapping <label> from clicking the box again and reopening the list.
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => { e.preventDefault(); pick(o) }}
              onMouseEnter={() => setActive(i)}
              className={`cursor-pointer py-2 pr-3 font-semibold ${group ? 'pl-5' : 'pl-3'} ${i === at ? 'bg-navy-50' : ''}`}
            >
              {o}
            </li>,
          ])}
        </ul>
      )}
    </>
  )
}
