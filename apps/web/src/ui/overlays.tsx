import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { dismissSnack, useUi } from '../store/ui.ts';
import { Button, cx, Icon } from './controls.tsx';

/** A menu surface at a screen point, nudged back inside the window. */
export function Popup({ at, onClose, className, children }: {
  at: { x: number; y: number };
  onClose(): void;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const { offsetWidth: width, offsetHeight: height } = element;
    element.style.left = `${Math.max(8, Math.min(at.x, innerWidth - width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(at.y, innerHeight - height - 8))}px`;
  }, [at.x, at.y]);
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      onContextMenu={(event) => event.preventDefault()}
      className={cx(
        'fixed z-50 origin-top-left animate-enter overflow-hidden rounded-2xl bg-surface-container-high shadow-xl shadow-scrim/40',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function MenuItem({ icon, label, hint, danger, disabled, onClick }: {
  icon: string;
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'state-layer flex h-10 w-full items-center gap-3 px-4 text-left text-label disabled:opacity-38',
        danger ? 'text-error' : 'text-on-surface',
      )}
    >
      <Icon name={icon} className={danger ? '' : 'text-on-surface-variant'} />
      <span className="min-w-0 grow truncate">{label}</span>
      {hint && <span className="text-small text-outline">{hint}</span>}
    </button>
  );
}

export function Dialog({ title, wide, onClose, children }: {
  title: string;
  wide?: boolean;
  onClose(): void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      className={cx(
        'm-auto max-w-[calc(100vw-2rem)] animate-enter rounded-3xl bg-surface-container-high p-6 text-on-surface backdrop:bg-scrim/60',
        wide ? 'w-3xl' : 'w-96',
      )}
    >
      <h2 className="text-title-lg">{title}</h2>
      {children}
    </dialog>
  );
}

export function ConfirmDialog({ title, text, action, onConfirm, onClose }: {
  title: string;
  text: string;
  action: string;
  onConfirm(): void;
  onClose(): void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="mt-3 text-on-surface-variant">{text}</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="text" onClick={onClose}>Отмена</Button>
        <Button variant="danger" onClick={onConfirm}>{action}</Button>
      </div>
    </Dialog>
  );
}

export function Snackbar() {
  const snack = useUi((state) => state.snack);
  if (!snack) return null;
  return (
    <div
      key={snack.id}
      role={snack.tone === 'error' ? 'alert' : 'status'}
      className={cx(
        // Above the navigation bar on a compact screen.
        'fixed bottom-6 left-1/2 z-50 max-md:bottom-24 flex max-w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-2 rounded-2xl py-2 pr-2 pl-4 shadow-lg shadow-scrim/40',
        snack.tone === 'error'
          ? 'bg-error-container text-on-error-container'
          : 'bg-inverse-surface text-inverse-on-surface',
      )}
    >
      <span className="line-clamp-3 grow py-1 whitespace-pre-line">{snack.text}</span>
      {snack.actions.map((action) => (
        <button
          key={action.label}
          type="button"
          onClick={() => {
            action.run();
            dismissSnack(snack.id);
          }}
          className="state-layer h-8 shrink-0 rounded-full px-3 text-label font-semibold"
        >
          {action.label}
        </button>
      ))}
      <button
        type="button"
        aria-label="Закрыть"
        onClick={() => dismissSnack(snack.id)}
        className="state-layer flex size-8 shrink-0 items-center justify-center rounded-full"
      >
        <Icon name="material-symbols:close-rounded" size={18} />
      </button>
    </div>
  );
}
