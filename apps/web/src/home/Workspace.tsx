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

function Section({ href, icon, name }: { href: string; icon: string; name: string }) {
  const active = usePath() === href;
  return (
    <Link
      href={href}
      aria-label={name}
      title={name}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'flex h-10 items-center gap-3 rounded-lg px-2.5 transition-colors md:h-9 md:px-3',
        active ? 'bg-[#293d56] text-[#c5e1ff]' : 'text-[#d1d1d5] hover:bg-[#fff]/6',
      )}
    >
      <Icon name={icon} size={19} />
      <span className="max-md:sr-only">{name}</span>
      {href === '/about' && <span className="ml-auto text-small text-[#adb0b8] max-md:hidden">v{__BUILD__.version}</span>}
    </Link>
  );
}

export function Workspace({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col bg-[#19191b] text-[#f3f3f5] md:flex-row">
      <nav aria-label="Навигация" className="flex shrink-0 gap-1 border-[#343437] bg-[#222225] p-2 max-md:items-center max-md:border-b md:w-56 md:flex-col md:border-r md:p-3 lg:w-60">
        <Link href="/" className="mr-auto flex items-center gap-2.5 px-2 text-[19px] font-semibold tracking-[-.6px] md:mb-5 md:h-11">
          <img src="/favicon.svg" alt="" className="size-7" />
          remppeg
        </Link>
        <Section href="/" icon="material-symbols:folder-open-outline-rounded" name="Все проекты" />
        <Section href="/favorites" icon="material-symbols:star-outline-rounded" name="Избранное" />
        <div className="my-3 border-t border-[#38383c] max-md:hidden" />
        <Section href="/keys" icon="material-symbols:key-outline-rounded" name="Ключи" />
        <div className="mt-auto max-md:hidden" />
        <Section href="/about" icon="material-symbols:info-outline-rounded" name="О приложении" />
      </nav>
      <div className="min-h-0 min-w-0 flex-1">{children}</div>
    </div>
  );
}
