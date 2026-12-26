import { REMOTION_PROMPT } from '@remppeg/nodes';
import type { ProjectUploadDTO } from '@remppeg/protocol';
import { useRef, useState } from 'react';
import { api, uploadFile } from '../lib/api.ts';
import { addConnectedNode, addNode, learnModels } from '../store/editor.ts';
import { closeRemotion, notify, useUi, type Picker } from '../store/ui.ts';
import { Button, LinearProgress } from '../ui/controls.tsx';
import { Dialog } from '../ui/overlays.tsx';

export function RemotionDialog() {
  const opened = useUi((state) => state.remotion);
  return opened && <ProjectDialog at={opened.at} />;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `at`: where the new node goes; null when the dialog is opened from a node that exists. */
function ProjectDialog({ at }: { at: Picker | null }) {
  const input = useRef<HTMLInputElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  const [step, setStep] = useState<{ text: string; percent: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const copy = async () => {
    // Browsers offer the clipboard only over https and on localhost; the old way works everywhere.
    if (navigator.clipboard) await navigator.clipboard.writeText(REMOTION_PROMPT);
    else {
      prompt.current!.select();
      document.execCommand('copy');
      prompt.current!.setSelectionRange(0, 0);
    }
    setCopied(true);
  };

  const upload = async (file: File) => {
    setError(null);
    setStep({ text: 'Загружаю архив', percent: 0 });
    try {
      const { id, uploadUrl } = await api.createProjectUpload(file.name, file.size);
      await uploadFile(uploadUrl, file, (percent) => setStep({ text: 'Загружаю архив', percent }));
      setStep({ text: 'Ставлю зависимости и собираю проект', percent: null });
      let answer: ProjectUploadDTO = await api.completeProjectUpload(id);
      while (answer.state === 'processing') {
        await wait(1500);
        answer = await api.projectUpload(id);
      }
      if (answer.state !== 'ready') throw new Error(answer.error ?? 'Проект не загрузился');
      const manifests = await api.models();
      learnModels(manifests);
      const added = manifests.find((manifest) => manifest.type === answer.type)!;
      // A closed dialog means the person moved on: the node is in the list, the canvas stays as it is.
      const open = useUi.getState().remotion !== null;
      if (open && at) {
        if (at.end) addConnectedNode(added.type, at.position, at.end);
        else addNode(added.type, at.position);
      }
      if (open) closeRemotion();
      notify(`Нода «${added.title}» готова`);
    } catch (cause) {
      setStep(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <Dialog title="Проект Remotion" wide onClose={closeRemotion}>
      <p className="pt-3 text-on-surface-variant">
        Загрузите zip с проектом, в корне которого лежит <code className="font-mono">remppeg.json</code>: по нему редактор
        соберёт ноду со входами и выходами. Повторная загрузка с тем же <code className="font-mono">name</code> обновит ноду.
      </p>
      <h3 className="pt-5 text-label">Как подготовить проект</h3>
      <p className="pt-1 pb-2 text-small text-on-surface-variant">
        Скопируйте промпт и отдайте его ЛЛМ вместе со своим проектом или идеей. В нём описано, как принимать параметры,
        объявлять выходы, делать прозрачный фон и брать размер кадра.
      </p>
      <textarea
        ref={prompt}
        readOnly
        aria-label="Промпт для ЛЛМ"
        value={REMOTION_PROMPT}
        className="block h-48 w-full resize-none rounded-2xl bg-surface-container px-4 py-3 font-mono text-small outline-none focus:ring-2 focus:ring-primary"
      />
      {step && (
        <div className="pt-4">
          <p className="pb-2 text-small">{step.text}…</p>
          <LinearProgress value={step.percent} />
        </div>
      )}
      {error && (
        <pre role="alert" className="mt-4 max-h-40 overflow-auto rounded-2xl bg-error-container px-4 py-3 font-mono text-small whitespace-pre-wrap text-on-error-container">
          {error}
        </pre>
      )}
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip"
        aria-label="Архив проекта"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file);
        }}
      />
      <div className="flex flex-wrap justify-end gap-2 pt-5">
        <Button variant="tonal" icon="material-symbols:content-copy-outline-rounded" onClick={() => void copy()}>
          {copied ? 'Скопировано' : 'Скопировать промпт'}
        </Button>
        <Button icon="material-symbols:folder-zip-outline-rounded" disabled={step !== null} onClick={() => input.current?.click()}>
          Загрузить архив
        </Button>
      </div>
    </Dialog>
  );
}
