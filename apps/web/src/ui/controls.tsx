import { Icon as Iconify, addCollection } from '@iconify/react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import symbols from 'virtual:material-symbols';

addCollection(symbols);

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

export function Icon({ name, size = 20, className }: { name: string; size?: number; className?: string }) {
  return <Iconify icon={name} width={size} height={size} ssr aria-hidden className={cx('shrink-0', className)} />;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'filled' | 'tonal' | 'text' | 'danger';
  icon?: string;
  children: ReactNode;
};

const VARIANTS = {
  filled: 'bg-primary text-on-primary',
  tonal: 'bg-secondary-container text-on-secondary-container',
  text: 'text-primary',
  danger: 'bg-error-container text-on-error-container',
};

export function Button({ variant = 'filled', icon, children, className, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'state-layer inline-flex h-10 items-center justify-center gap-2 rounded-full text-label whitespace-nowrap',
        'disabled:bg-on-surface/12 disabled:text-on-surface/38',
        icon ? 'pr-5 pl-4' : 'px-5',
        VARIANTS[variant],
        className,
      )}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  icon: string;
  /** Doubles as the tooltip and the accessible name. */
  label: string;
  selected?: boolean;
  size?: 'md' | 'sm';
};

export function IconButton({ icon, label, selected, size = 'md', className, ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={selected}
      {...props}
      className={cx(
        'state-layer inline-flex shrink-0 items-center justify-center rounded-full disabled:opacity-38',
        size === 'md' ? 'size-10' : 'size-8',
        selected ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface-variant',
        className,
      )}
    >
      <Icon name={icon} size={size === 'md' ? 22 : 18} />
    </button>
  );
}

export function Switch({ checked, onChange, disabled, label }: {
  checked: boolean;
  onChange(value: boolean): void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative h-7 w-12 shrink-0 rounded-full border-2 transition-colors disabled:opacity-38',
        checked ? 'border-primary bg-primary' : 'border-outline bg-surface-container-highest',
      )}
    >
      <span
        className={cx(
          'absolute top-1/2 -translate-y-1/2 rounded-full transition-all duration-200 ease-standard',
          checked ? 'left-[22px] size-5 bg-on-primary' : 'left-1 size-3.5 bg-outline',
        )}
      />
    </button>
  );
}

export function LinearProgress({ value }: { value: number | null }) {
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(value)}
      className="h-1 w-full overflow-hidden rounded-full bg-secondary-container"
    >
      <div
        className={cx(
          'h-full rounded-full bg-primary',
          value === null ? 'w-1/3 animate-sweep' : 'transition-[width] duration-200',
        )}
        style={value === null ? undefined : { width: `${value}%` }}
      />
    </div>
  );
}

export function EmptyState({ icon, title, text, children }: {
  icon: string;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <Icon name={icon} size={36} className="mb-1 text-outline" />
      <h3 className="text-title">{title}</h3>
      <p className="max-w-72 text-on-surface-variant">{text}</p>
      {children && <div className="mt-3 flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}
