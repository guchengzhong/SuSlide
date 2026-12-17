import { useEffect, useRef, useState, type ReactNode } from 'react';
import { dependenciesFor, type Deck, type Operation } from '@suslide/document';
import type { EditDraftStore } from './editDrafts.ts';

const makeDraftUid = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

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
export function CommitField({
  value,
  deck,
  onCommit,
  multiline = false,
  label,
  drafts,
  draftTarget,
  buildOperations,
  hasPending,
  onStorageFull,
  ...props
}: {
  value: string | number;
  deck: Deck;
  onCommit: (value: string, base: Deck, idempotencyKey?: string) => void;
  multiline?: boolean;
  label: string;
  drafts?: EditDraftStore;
  draftTarget?: string;
  buildOperations?: (value: string) => Operation[] | null;
  hasPending?: boolean;
  onStorageFull?: () => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'onFocus'>) {
  const stringValue = String(value);
  const scope = `${deck.id}:${draftTarget ?? label}`;
  const [draft, setDraft] = useState(stringValue);
  const draftRef = useRef(stringValue);
  const committedDraft = useRef<string | null>(null);
  const focused = useRef(false);
  const dirty = useRef(false);
  const cancelling = useRef(false);
  const composing = useRef(false);
  const base = useRef(deck);
  const original = useRef(stringValue);
  const prevScope = useRef(scope);
  const prevValue = useRef(stringValue);
  const sessionRef = useRef<{ draftId: string; idempotencyKey: string; scope: string } | null>(null);
  const latestOnCommit = useRef(onCommit); latestOnCommit.current = onCommit;
  const activeCommitRef = useRef(onCommit);
  if (prevScope.current === scope) activeCommitRef.current = onCommit;
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const draftTargetRef = useRef(draftTarget); draftTargetRef.current = draftTarget;
  const buildOpsRef = useRef(buildOperations); buildOpsRef.current = buildOperations;
  const onStorageFullRef = useRef(onStorageFull); onStorageFullRef.current = onStorageFull;
  const disabledRef = useRef(Boolean(props.disabled || props.readOnly));
  disabledRef.current = Boolean(props.disabled || props.readOnly);

  function clearSession() {
    if (sessionRef.current) {
      draftsRef.current?.remove(sessionRef.current.draftId);
      sessionRef.current = null;
    }
  }

  function persistDraft(nextValue: string) {
    const store = draftsRef.current, target = draftTargetRef.current, builder = buildOpsRef.current;
    if (!store || !target || !builder || disabledRef.current) return;
    if (nextValue === original.current) {
      if (sessionRef.current) store.remove(sessionRef.current.draftId);
      return;
    }
    if (!sessionRef.current || sessionRef.current.scope !== scope) {
      if (sessionRef.current) store.remove(sessionRef.current.draftId);
      sessionRef.current = { draftId: makeDraftUid('draft'), idempotencyKey: makeDraftUid('edit'), scope };
    }
    const session = sessionRef.current;
    const ops = builder(nextValue);
    if (!ops || !ops.length) {
      store.markEditing(session.draftId, base.current.id, target);
      return;
    }
    try {
      const readSet = dependenciesFor(base.current, ops);
      if (!store.save({
        draftId: session.draftId,
        idempotencyKey: session.idempotencyKey,
        deckId: base.current.id,
        targetKey: target,
        readSet,
        ops,
      })) {
        onStorageFullRef.current?.();
      }
    } catch {
      store.markEditing(session.draftId, base.current.id, target);
    }
  }

  useEffect(() => {
    if (!drafts || !draftTarget || !buildOperations) return;
    return drafts.registerFlush(() => {
      if (focused.current && !cancelling.current && dirty.current && draftRef.current !== original.current) {
        persistDraft(draftRef.current);
      }
    });
  });

  useEffect(() => {
    if (prevScope.current !== scope) {
      if (focused.current && !cancelling.current && dirty.current && draftRef.current !== original.current && !draftsRef.current?.pageHidden) {
        activeCommitRef.current(draftRef.current, base.current, sessionRef.current?.idempotencyKey);
      }
      clearSession();
      prevScope.current = scope;
      prevValue.current = stringValue;
      base.current = deck;
      original.current = stringValue;
      draftRef.current = stringValue;
      committedDraft.current = null;
      dirty.current = false;
      cancelling.current = false;
      setDraft(stringValue);
      activeCommitRef.current = latestOnCommit.current;
      return;
    }
    const valueChanged = stringValue !== prevValue.current;
    if (valueChanged && !hasPending) committedDraft.current = null;
    const pendingActive = hasPending ?? (committedDraft.current !== null);
    if (!focused.current) {
      if (valueChanged || !pendingActive) {
        committedDraft.current = null;
        original.current = stringValue;
        if (draftRef.current !== stringValue) {
          draftRef.current = stringValue;
          setDraft(stringValue);
        }
      }
    } else if (!dirty.current && draftRef.current === original.current && !pendingActive) {
      // Refresh untouched focused fields when server values or baselines advance,
      // while preserving any in-progress local edits.
      base.current = deck;
      if (valueChanged && draftRef.current !== stringValue) {
        original.current = stringValue;
        draftRef.current = stringValue;
        setDraft(stringValue);
      }
    }
    prevValue.current = stringValue;
  }, [scope, stringValue, deck, hasPending]);

  useEffect(() => () => {
    if (draftsRef.current?.pageHidden) return;
    if (focused.current && !cancelling.current && dirty.current && draftRef.current !== original.current) {
      dirty.current = false;
      activeCommitRef.current(draftRef.current, base.current, sessionRef.current?.idempotencyKey);
    }
    clearSession();
  }, []);

  const updateInput = (next: string) => {
    draftRef.current = next;
    setDraft(next);
    if (!disabledRef.current) dirty.current = next !== original.current;
    persistDraft(next);
  };

  const common = {
    value: draft, 'aria-label': label, disabled: props.disabled, readOnly: props.readOnly, className: props.className ?? 'field-input',
    onFocus: () => {
      focused.current = true;
      cancelling.current = false;
      dirty.current = false;
      base.current = deck;
      const pendingActive = hasPending ?? (committedDraft.current !== null);
      if (prevScope.current === scope && !pendingActive && draftRef.current !== stringValue) {
        draftRef.current = stringValue;
        setDraft(stringValue);
      }
      original.current = draftRef.current;
    },
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      composing.current = false;
      updateInput(event.currentTarget.value);
    },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => updateInput(event.target.value),
    onBlur: () => {
      focused.current = false;
      composing.current = false;
      if (cancelling.current) {
        cancelling.current = false;
        dirty.current = false;
        clearSession();
        return;
      }
      const hadEdit = dirty.current && draftRef.current !== original.current;
      dirty.current = false;
      if (hadEdit) {
        committedDraft.current = draftRef.current;
        onCommit(draftRef.current, base.current, sessionRef.current?.idempotencyKey);
      }
      clearSession();
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) return;
      if (!multiline && event.key === 'Enter') {
        event.preventDefault();
        event.currentTarget.blur();
        return;
      }
      if (event.key === 'Escape') {
        const dialog = event.currentTarget.closest<HTMLElement>('[role="dialog"]');
        const hasEdit = dirty.current || draftRef.current !== original.current;
        if (dialog && !hasEdit) {
          clearSession();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        cancelling.current = true;
        dirty.current = false;
        draftRef.current = original.current;
        setDraft(original.current);
        clearSession();
        event.currentTarget.blur();
        if (dialog && !dialog.contains(document.activeElement)) {
          dialog.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
        }
      }
    },
  };
  if (multiline) return <textarea {...common} rows={5} />;
  return <input {...props} {...common} />;
}
export const timeLabel = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
