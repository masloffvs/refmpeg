import type { ComponentProps, ReactNode } from 'react';
import { navigate, usePath } from '../lib/router.ts';
import { cx, Icon } from '../ui/controls.tsx';

export function Link({ href, ...props }: ComponentProps<'a'> & { href: string }) {
  return (
    <a {...props} href={href} onClick={(event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      navigate(href);
    }} />
  );
}

function Section({ href, icon, name, also }: { href: string; icon: string; name: string; also?: string }) {
  const path = usePath();
  // The page of a super project is a part of the list of all projects.
  const active = path === href || path === also || (href === '/' && path.startsWith('/s/'));
  return (
    <Link
      href={href}
      aria-label={name}
      title={name}
      aria-current={active ? 'page' : undefined}
      // M3 navigation: a pill-shaped drawer item on wide screens, an indicator behind the icon in the bar.
      className={cx(
        'state-layer flex items-center text-label whitespace-nowrap',
        'max-md:flex-1 max-md:flex-col max-md:gap-1 max-md:rounded-2xl max-md:py-1 max-md:text-small',
        'md:h-14 md:gap-3 md:rounded-full md:pr-3 md:pl-4',
        active ? 'text-on-surface md:bg-secondary-container md:text-on-secondary-container' : 'text-on-surface-variant',
      )}
    >
      <span className={cx(
        'flex h-8 w-16 items-center justify-center rounded-full md:contents',
        active && 'max-md:bg-secondary-container max-md:text-on-secondary-container',
      )}>
        <Icon name={icon} size={22} />
      </span>
      {name}
      {href === '/about' && <span className="ml-auto text-small max-md:hidden">v{__BUILD__.version}</span>}
    </Link>
  );
}

export function Workspace({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col md:flex-row">
      <nav aria-label="Навигация" className="flex shrink-0 gap-1 max-md:order-last max-md:bg-surface-container max-md:px-2 max-md:py-2 md:w-60 md:flex-col md:bg-surface-container-low md:p-3">
        <Link href="/" className="flex items-center gap-3 px-4 text-title-lg max-md:hidden md:mb-3 md:h-14">
          <img src="/favicon.svg" alt="" className="size-7" />
          remppeg
        </Link>
        <Section href="/" icon="material-symbols:folder-open-outline-rounded" name="Все проекты" />
        <Section href="/favorites" icon="material-symbols:star-outline-rounded" name="Избранное" />
        <div className="mx-4 my-2 border-t border-outline-variant max-md:hidden" />
        <Section href="/files" also="/disks" icon="material-symbols:hard-drive-outline-rounded" name="Файлы" />
        <Section href="/keys" icon="material-symbols:key-outline-rounded" name="Ключи" />
        <Section href="/license" icon="material-symbols:verified-outline-rounded" name="Лицензия" />
        <div className="mt-auto max-md:hidden" />
        <Section href="/about" icon="material-symbols:info-outline-rounded" name="О приложении" />
      </nav>
      <div className="min-h-0 min-w-0 flex-1">{children}</div>
    </div>
  );
}
