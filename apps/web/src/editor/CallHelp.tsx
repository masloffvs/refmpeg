import { fieldsOf, INPUT_TYPE, OUTPUT_TYPE } from '@remppeg/nodes';
import { copyText } from '../lib/clipboard.ts';
import { answerExample, curlExample } from '../lib/call.ts';
import { useEditor } from '../store/editor.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button } from '../ui/controls.tsx';

const BLOCK = 'overflow-x-auto rounded-2xl bg-surface-container-high px-4 py-3 font-mono text-small whitespace-pre select-text';

/** How to call this project from outside: what to send and what comes back. */
export function CallHelp({ projectId }: { projectId: string }) {
  const nodes = useEditor((state) => state.nodes);
  const fields = (type: string) => fieldsOf(nodes.find((node) => node.data.type === type)?.data.params);
  const outputs = fields(OUTPUT_TYPE);
  if (outputs.length === 0) {
    return (
      <p className="shrink-0 text-small text-on-surface-variant">
        Чтобы проект можно было вызывать, добавьте ноду Output Response и хотя бы одно поле в ней.
      </p>
    );
  }
  const command = curlExample(`${location.origin}/api/projects/${projectId}/call`, fields(INPUT_TYPE));
  const copy = () => copyText(command).then(() => notify('Команда скопирована'), reportError);
  return (
    <section className="flex shrink-0 flex-col gap-2">
      <h3 className="text-label text-on-surface-variant">Вызов по HTTP</h3>
      <pre className={BLOCK}>{command}</pre>
      <Button variant="tonal" icon="material-symbols:content-copy-outline-rounded" onClick={() => void copy()}>
        Скопировать команду
      </Button>
      <h3 className="pt-1 text-label text-on-surface-variant">Ответ</h3>
      <pre className={BLOCK}>{answerExample(outputs)}</pre>
      <p className="text-small text-outline">
        Ответ приходит, когда рендер готов. С ?wait=0 сразу вернётся statusUrl, по которому можно спрашивать.
        Пароля нет: вызвать может любой, кто открывает редактор. Проект также есть в каталоге нод других проектов.
      </p>
    </section>
  );
}
