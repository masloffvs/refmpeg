import type { ComponentProps, ReactNode } from 'react';
import { api } from '../lib/api.ts';
import { usePoll } from '../lib/poll.ts';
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

function Section({ href, icon, name, short = name, also, count = 0 }: {
  href: string;
  icon: string;
  name: string;
  /** What fits under the icon on a narrow screen. */
  short?: string;
  also?: string;
  count?: number;
}) {
  const path = usePath();
  // The page of a super project is a part of the list of all projects.
  const active = path === href || path === also || (href === '/' && path.startsWith('/s/'))
    || ((href === '/review' || href === '/characters') && path.startsWith(`${href}/`));
  return (
    <Link
      href={href}
      aria-label={count > 0 ? `${name}: ${count}` : name}
      title={name}
      aria-current={active ? 'page' : undefined}
      // M3 navigation: a pill-shaped drawer item on wide screens, an indicator behind the icon in the bar.
      className={cx(
        'state-layer relative flex items-center text-label whitespace-nowrap',
        'max-md:min-w-0 max-md:flex-1 max-md:flex-col max-md:gap-1 max-md:rounded-2xl max-md:py-1 max-md:text-[11px]',
        'md:h-14 md:gap-3 md:rounded-full md:pr-3 md:pl-4',
        active ? 'text-on-surface md:bg-secondary-container md:text-on-secondary-container' : 'text-on-surface-variant',
      )}
    >
      <span className={cx(
        'flex h-8 w-12 items-center justify-center rounded-full md:contents',
        active && 'max-md:bg-secondary-container max-md:text-on-secondary-container',
      )}>
        <Icon name={icon} size={22} />
      </span>
      <span className="md:hidden">{short}</span>
      <span className="max-md:hidden">{name}</span>
      {count > 0 && (
        <span aria-hidden className="ml-auto rounded-full bg-primary px-2 text-small text-on-primary max-md:absolute max-md:top-0.5 max-md:left-1/2 max-md:ml-2">
          {count}
        </span>
      )}
      {href === '/about' && <span className="ml-auto text-small max-md:hidden">v{__BUILD__.version}</span>}
    </Link>
  );
}

export function Workspace({ children }: { children: ReactNode }) {
  const [reviews] = usePoll(api.reviews, 15_000);
  return (
    <div className="flex h-full flex-col md:flex-row">
      <nav aria-label="Навигация" className="flex shrink-0 gap-1 max-md:order-last max-md:bg-surface-container max-md:px-1 max-md:py-2 md:w-60 md:flex-col md:bg-surface-container-low md:p-3">
        <Link href="/" className="flex items-center gap-3 px-4 text-title-lg max-md:hidden md:mb-3 md:h-14">
          <img src="/favicon.svg" alt="" className="size-7" />
          remppeg
        </Link>
        <Section href="/" icon="material-symbols:folder-open-outline-rounded" name="Все проекты" short="Проекты" />
        <Section href="/favorites" icon="material-symbols:star-outline-rounded" name="Избранное" />
        <Section href="/review" icon="material-symbols:rate-review-outline-rounded" name="На оценку" short="Оценка"
          count={reviews?.filter((review) => review.status === 'pending').length ?? 0} />
        <Section href="/characters" icon="material-symbols:person-outline-rounded" name="Персонажи" />
        <div className="mx-4 my-2 border-t border-outline-variant max-md:hidden" />
        <Section href="/files" also="/disks" icon="material-symbols:hard-drive-outline-rounded" name="Файлы" />
        <Section href="/keys" icon="material-symbols:key-outline-rounded" name="Ключи" />
        <Section href="/dc0" icon="material-symbols:cloud-upload-outline-rounded" name="DC0" />
        <Section href="/license" icon="material-symbols:verified-outline-rounded" name="Лицензия" />
        <div className="mt-auto max-md:hidden" />
        <Section href="/about" icon="material-symbols:info-outline-rounded" name="О приложении" short="Инфо" />
      </nav>
      <div className="min-h-0 min-w-0 flex-1">{children}</div>
    </div>
  );
}
