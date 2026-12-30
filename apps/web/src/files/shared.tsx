/** The frame the two pages of the storage share. */
import type { ReactNode } from 'react';
import { navigate, usePath } from '../lib/router.ts';
import { cx, IconButton } from '../ui/controls.tsx';

export const FIELD =
  'h-10 min-w-0 rounded-xl bg-surface-container-highest px-3 outline-none placeholder:text-outline focus:ring-2 focus:ring-primary';

const TABS = [['/files', 'Файлы'], ['/disks', 'Диски и место']] as const;

export function Chip({ active, children, onClick }: { active: boolean; children: ReactNode; onClick(): void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cx(
        'state-layer h-8 rounded-lg border px-3 text-label whitespace-nowrap',
        active ? 'border-transparent bg-secondary-container text-on-secondary-container' : 'border-outline-variant text-on-surface-variant',
      )}
    >
      {children}
    </button>
  );
}

export function StoragePage({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  const path = usePath();
  return (
    <main className="mx-auto h-full max-w-5xl overflow-y-auto px-6 py-10">
      <title>{`${title} — remppeg`}</title>
      <header className="flex flex-wrap items-center gap-3 pb-3">
        <IconButton icon="material-symbols:arrow-back-rounded" label="К проектам" onClick={() => navigate('/')} />
        <h1 className="grow text-headline">{title}</h1>
        <nav aria-label="Разделы хранилища" className="flex gap-2">
          {TABS.map(([href, name]) => <Chip key={href} active={path === href} onClick={() => navigate(href)}>{name}</Chip>)}
        </nav>
      </header>
      <p className="max-w-2xl pb-6 text-on-surface-variant">{note}</p>
      {children}
    </main>
  );
}
