import { formatGraph, recipeSchema } from '@remppeg/nodes';
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button } from '../ui/controls.tsx';

/** Makes a new project of ordinary nodes out of what Repeat Format found. */
export function UnfoldRecipe({ recipe, projectName }: { recipe: string; projectName: string }) {
  const [busy, setBusy] = useState(false);
  const unfold = () => {
    const parsed = recipeSchema.safeParse(JSON.parse(recipe));
    if (!parsed.success) return notify('Формат не читается: перерендерите ноду', { tone: 'error' });
    setBusy(true);
    api
      .createProject(`По формату: ${projectName}`.slice(0, 100))
      .then(async (project) => {
        await api.saveGraph(project.id, formatGraph(parsed.data), null);
        navigate(`/p/${project.id}`);
      })
      .catch((error: unknown) => {
        setBusy(false);
        reportError(error);
      });
  };
  return (
    <Button variant="tonal" icon="material-symbols:account-tree-outline-rounded" className="shrink-0" disabled={busy} onClick={unfold}>
      Развернуть в проект
    </Button>
  );
}
