import { ownerOf, registry } from '@remppeg/nodes';
import type { JobDTO } from '@remppeg/protocol';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { formatAgo } from '../lib/format.ts';
import { selectOnly, useEditor } from '../store/editor.ts';
import { reportError } from '../store/ui.ts';
import { EmptyState, Icon } from '../ui/controls.tsx';
import { StatusChip } from './NodeCard.tsx';

export function HistoryPanel({ projectId }: { projectId: string }) {
  const [jobs, setJobs] = useState<JobDTO[] | null>(null);
  const states = useEditor((state) => state.states);
  const nodes = useEditor((state) => state.nodes);
  // Re-read when a job starts or ends, not on every progress tick.
  const version = Object.values(states).map(({ job }) => job && `${job.id}${job.status}`).join();
  useEffect(() => {
    let stale = false;
    api.jobs(projectId).then((loaded) => !stale && setJobs(loaded), reportError);
    return () => {
      stale = true;
    };
  }, [projectId, version]);

  if (jobs?.length === 0) {
    return (
      <EmptyState
        icon="material-symbols:history-rounded"
        title="Рендеров ещё не было"
        text="Здесь появятся все задачи: сколько заняли и какой воркер их выполнил."
      />
    );
  }
  return (
    <ul className="min-h-0 overflow-y-auto px-2 pb-2">
      {jobs?.map((saved) => {
        const live = states[saved.nodeId]?.job;
        const job = live?.id === saved.id ? live : saved;
        // Jobs of a called project belong to the node that calls it; those of HTTP calls to none.
        const owner = ownerOf(job.nodeId);
        const node = nodes.find((candidate) => candidate.id === owner);
        const definition = registry.get(node?.data.type ?? '');
        const title = job.nodeId.startsWith('@')
          ? 'Вызов по HTTP'
          : definition && `${definition.meta.title}${owner === job.nodeId ? '' : ' · внутри'}`;
        const facts = [
          formatAgo(job.createdAt),
          job.durationMs !== null && job.status === 'completed' && `${(job.durationMs / 1000).toFixed(1)} с`,
          job.worker?.slice(0, 6),
        ].filter(Boolean);
        return (
          <li key={job.id}>
            <button
              type="button"
              disabled={!definition}
              onClick={() => selectOnly(owner)}
              title={job.error ?? undefined}
              className="state-layer flex w-full items-center gap-3 rounded-2xl px-3 py-2 text-left disabled:opacity-50"
            >
              <Icon name={definition?.meta.icon ?? 'material-symbols:delete-outline-rounded'} className="text-on-surface-variant" />
              <span className="min-w-0 grow">
                <span className="block truncate text-label">{title ?? 'Нода удалена'}</span>
                <span className="block truncate text-small text-outline">{facts.join(' · ')}</span>
              </span>
              {job.status === 'canceled' ? (
                <span className="text-small text-outline">Отменено</span>
              ) : (
                <StatusChip state={{ status: job.status, inputHash: null, outputs: null, error: null, job }} issue={undefined} />
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
