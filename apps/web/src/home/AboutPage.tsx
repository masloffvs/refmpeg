import { notify, reportError } from '../store/ui.ts';
import { Icon } from '../ui/controls.tsx';

export function AboutPage() {
  const { version, revision, builtAt } = __BUILD__;
  const date = new Date(builtAt).toLocaleString('ru', { dateStyle: 'long', timeStyle: 'medium' });
  const copy = async () => {
    const text = [`remppeg v${version}`, revision, builtAt].filter(Boolean).join(' · ');
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(text);
      else {
        // Plain HTTP on a LAN has no Clipboard API.
        const field = document.createElement('textarea');
        field.value = text;
        field.style.position = 'fixed';
        document.body.append(field);
        try {
          field.select();
          if (!document.execCommand('copy')) throw new Error('Не удалось скопировать данные');
        } finally {
          field.remove();
        }
      }
      notify('Информация о сборке скопирована');
    } catch (error) {
      reportError(error);
    }
  };

  return (
    <main className="h-full overflow-y-auto px-5 py-10 md:px-10">
      <title>О приложении — remppeg</title>
      <div className="mx-auto max-w-2xl">
        <h1 className="text-[23px] font-semibold tracking-tight">О приложении</h1>
        <div className="mt-8 overflow-hidden rounded-2xl border border-[#39393e] bg-[#222225]">
          <div className="flex items-center gap-4 border-b border-[#39393e] bg-[radial-gradient(#414147_1px,transparent_1px)] bg-size-[16px_16px] p-6 sm:p-9">
            <img src="/favicon.svg" className="size-16" alt="" />
            <div>
              <h2 className="text-[28px] leading-tight font-semibold tracking-tight">remppeg</h2>
              <p className="mt-1 text-on-surface-variant">Нодовый видеоредактор на базе FFmpeg</p>
            </div>
          </div>
          <dl className="divide-y divide-[#38383d] px-6 sm:px-9">
            <div className="flex items-center justify-between gap-4 py-5">
              <dt>Текущая версия</dt>
              <dd className="font-mono text-title text-primary">v{version}</dd>
            </div>
            {revision && (
              <div className="flex justify-between gap-4 py-5">
                <dt>Коммит</dt>
                <dd className="font-mono select-all" title={revision}>{revision.slice(0, 8)}</dd>
              </div>
            )}
            <div className="flex justify-between gap-4 py-5">
              <dt>{import.meta.env.DEV ? 'Запуск dev-сервера' : 'Дата сборки'}</dt>
              <dd className="text-right"><time dateTime={builtAt}>{date}</time></dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-5 px-6 pt-3 pb-7 text-primary sm:px-9">
            <button type="button" className="flex items-center gap-2 hover:underline" onClick={copy}>
              <Icon name="material-symbols:content-copy-rounded" size={17} /> Скопировать данные
            </button>
            <a href="https://github.com/masloffvs/refmpeg" target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:underline">
              GitHub <Icon name="material-symbols:open-in-new-rounded" size={17} />
            </a>
          </div>
        </div>
      </div>
    </main>
  );
}
