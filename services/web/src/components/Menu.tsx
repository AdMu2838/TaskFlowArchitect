import { useEffect, useRef, useState, type ReactNode } from 'react';

export function Menu({ label, trigger, children, className = 'icon', disabled = false }: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  return (
    <div className="menu" ref={ref}
      onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          setOpen(false);
          ref.current?.querySelector('button')?.focus();
        }
      }}>
      <button aria-label={label} aria-expanded={open} className={className} disabled={disabled}
        onClick={() => setOpen(!open)}>{trigger}</button>
      {open && <div className="dropdown" onClick={() => setOpen(false)}>{children}</div>}
    </div>
  );
}
