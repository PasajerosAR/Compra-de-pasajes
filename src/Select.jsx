import { useEffect, useRef, useState } from 'react';

// Selector propio: el desplegable nativo del navegador no se puede pintar con la marca.
export default function Select({ value, onChange, options, placeholder = '', disabled = false, required = false, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [up, setUp] = useState(false);
  const root = useRef(null);
  const list = useRef(null);
  const selectedIndex = options.findIndex((option) => String(option.value) === String(value));
  const selected = options[selectedIndex];

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const box = root.current?.getBoundingClientRect();
    if (box) setUp(window.innerHeight - box.bottom < 280 && box.top > window.innerHeight - box.bottom);
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  useEffect(() => {
    if (open && active >= 0) list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const openList = () => { setActive(Math.max(selectedIndex, 0)); setOpen(true); };
  const choose = (option) => { setOpen(false); if (String(option.value) !== String(value)) onChange(option.value); };
  const onKeyDown = (event) => {
    if (disabled) return;
    const last = options.length - 1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return openList();
      setActive((index) => Math.min(last, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Home' || event.key === 'End') {
      if (open) { event.preventDefault(); setActive(event.key === 'Home' ? 0 : last); }
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!open) openList(); else if (options[active]) choose(options[active]);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === 'Tab') setOpen(false);
  };

  return (
    <div className={`select${open ? ' open' : ''}${up ? ' up' : ''}`} ref={root}>
      <button type="button" className="select-trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())} onKeyDown={onKeyDown}>
        <span className={selected ? 'select-value' : 'select-value placeholder'}>{selected ? selected.label : placeholder}</span>
        <span className="select-chevron" aria-hidden="true" />
      </button>
      {required && <input className="select-required" tabIndex={-1} aria-hidden="true" required value={selected ? String(selected.value) : ''} onChange={() => {}} />}
      {open && (
        <ul className="select-list" role="listbox" ref={list}>
          {options.map((option, index) => (
            <li key={option.value} role="option" aria-selected={index === selectedIndex} className={index === active ? 'active' : ''}
              onPointerEnter={() => setActive(index)} onClick={() => choose(option)}>{option.label}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
