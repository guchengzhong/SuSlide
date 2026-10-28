import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Deck } from '@mappt/document';

export function IconButton({ label, children, active, ...props }: {
  label: string; children: ReactNode; active?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" title={label} aria-label={label} className={`icon-button ${active ? 'active' : ''}`} {...props}>{children}</button>;
}
export function ColorInput({ value, onChange, onInput, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value'> & { value: string }) {
  const [draft, setDraft] = useState(value), submitted = useRef(value.toLowerCase());
  useEffect(() => { setDraft(value); submitted.current = value.toLowerCase(); }, [value]);
  return <input {...props} type="color" value={draft} onInput={event => { setDraft(event.currentTarget.value); onInput?.(event); }} onChange={event => {
    const next = event.currentTarget.value; setDraft(next);
    // Native color inputs emit input and change; retain the chosen value until its save returns.
    if (next.toLowerCase() === submitted.current) return;
    submitted.current = next.toLowerCase(); onChange?.(event);
  }} />;
}
export function CommitField({ value, deck, onCommit, multiline = false, label, ...props }: {
  value: string | number; deck: Deck; onCommit: (value: string, base: Deck) => void;
  multiline?: boolean; label: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'onFocus'>) {
  const [draft, setDraft] = useState(String(value));
  const focused = useRef(false);
  const base = useRef(deck);
  const original = useRef(String(value));
  useEffect(() => {
    if (!focused.current) setDraft(String(value));
    else if (draft === original.current) {
      // A field reached by Tab may focus before the previous field finishes saving.
      // Refresh its baseline while untouched; keep the original baseline once typing starts.
      base.current = deck; original.current = String(value); setDraft(String(value));
    }
  }, [value, deck]);
  const common = {
    value: draft, 'aria-label': label, disabled: props.disabled, readOnly: props.readOnly, className: props.className ?? 'field-input',
    onFocus: () => { focused.current = true; base.current = deck; original.current = String(value); },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value),
    onBlur: () => { focused.current = false; if (draft !== original.current) onCommit(draft, base.current); },
  };
  if (multiline) return <textarea {...common} rows={5} />;
  return <input {...props} {...common} onKeyDown={event => {
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') { setDraft(original.current); focused.current = false; }
  }} />;
}
export const timeLabel = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
