/** What agents handed over to be judged: drafts and final renders, with a verdict for each. */
import type { ReviewDTO, ReviewStatus } from '@remppeg/protocol';
import { useState } from 'react';
import { Chip, FIELD } from '../files/shared.tsx';
import { Link } from '../home/Workspace.tsx';
import { api } from '../lib/api.ts';
import { describeMedia, formatAgo } from '../lib/format.ts';
import { usePoll } from '../lib/poll.ts';
import { navigate } from '../lib/router.ts';
import { reportError } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton, LinearProgress } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';

const FILTERS = [['pending', 'Ждут оценки'], ['approved', 'Принятые'], ['rejected', 'Отклонённые']] as const;
const EMPTY: Record<ReviewStatus, string> = {
  pending: 'Здесь появится то, что ИИ отправит на оценку через MCP.',
  approved: 'Пока ничего не принято.',
  rejected: 'Пока ничего не отклонено.',
};

function Media({ review }: { review: ReviewDTO }) {
  const { artifact, title } = review;
  if (!('s3Key' in artifact)) return null;
  const src = artifact.previewUrl ?? artifact.url;
  if (artifact.kind === 'video') {
    return <video src={src} poster={artifact.thumbUrl} controls preload={artifact.thumbUrl ? 'none' : 'metadata'} playsInline aria-label={title} className="size-full" />;
  }
  if (artifact.kind === 'image') {
    return (
      <a href={artifact.url} target="_blank" rel="noreferrer" className="size-full">
        <img src={src} alt={title} loading="lazy" className="size-full object-contain" />
      </a>
    );
  }
  return (
    <div className="flex size-full flex-col items-center justify-center gap-4 px-4">
      <Icon name="material-symbols:music-note-rounded" size={36} className="text-outline" />
      <audio src={src} controls preload="metadata" aria-label={title} className="w-full" />
    </div>
  );
}

function Card({ review, onDecide, onDelete }: {
  review: ReviewDTO;
  onDecide(status: ReviewStatus, comment: string): Promise<void>;
  onDelete(): void;
}) {
  const [comment, setComment] = useState(review.comment);
  const [busy, setBusy] = useState(false);
  const decide = (status: ReviewStatus) => {
    setBusy(true);
    onDecide(status, comment).finally(() => setBusy(false));
  };
  const { artifact } = review;
  return (
    <li aria-label={review.title} className="flex flex-col overflow-hidden rounded-2xl bg-surface-container-low">
      <div className="aspect-video bg-surface-container-lowest">
        <Media review={review} />
      </div>
      <div className="flex grow flex-col gap-2 p-4">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 grow text-label break-words">{review.title}</h2>
          <span className={cx(
            'shrink-0 rounded-full px-2 py-0.5 text-small',
            review.draft ? 'bg-surface-container-highest text-on-surface-variant' : 'bg-primary text-on-primary',
          )}>
            {review.draft ? 'Черновик' : 'Финальный'}
          </span>
        </div>
        <p className="text-small text-on-surface-variant">
          <Link href={`/p/${review.projectId}`} className="text-primary hover:underline">{review.projectName}</Link>
          {' · '}{formatAgo(review.createdAt)}
          {'info' in artifact && <> · {describeMedia(artifact).join(' · ')}</>}
        </p>
        {review.note && <p className="rounded-xl bg-surface-container px-3 py-2 whitespace-pre-wrap break-words">{review.note}</p>}

        <div className="mt-auto flex flex-col gap-2 pt-1">
          {review.status === 'pending' ? (
            <>
              <textarea value={comment} onChange={(event) => setComment(event.target.value)} rows={2} maxLength={2000}
                aria-label={`Комментарий к «${review.title}»`} placeholder="Комментарий для ИИ (необязательно)"
                className={cx(FIELD, 'h-auto w-full resize-y py-2')} />
              <div className="flex flex-wrap items-center gap-2">
                <Button icon="material-symbols:check-rounded" disabled={busy} onClick={() => decide('approved')}>Принять</Button>
                <Button variant="tonal" icon="material-symbols:close-rounded" disabled={busy} onClick={() => decide('rejected')}>Отклонить</Button>
              </div>
            </>
          ) : (
            <>
              <p className={cx('flex items-center gap-2 text-label', review.status === 'approved' ? 'text-primary' : 'text-error')}>
                <Icon name={review.status === 'approved' ? 'material-symbols:check-circle-outline-rounded' : 'material-symbols:cancel-outline-rounded'} />
                {review.status === 'approved' ? 'Принято' : 'Отклонено'}
              </p>
              {review.comment && <p className="whitespace-pre-wrap break-words text-on-surface-variant">{review.comment}</p>}
              <Button variant="text" disabled={busy} onClick={() => decide('pending')} className="self-start">Вернуть на оценку</Button>
            </>
          )}
          <div className="flex items-center justify-end gap-1">
            <a href={review.downloadUrl} aria-label={`Скачать «${review.title}»`} title="Скачать"
              className="state-layer inline-flex size-8 items-center justify-center rounded-full text-on-surface-variant">
              <Icon name="material-symbols:download-rounded" size={18} />
            </a>
            <IconButton size="sm" icon="material-symbols:delete-outline-rounded" label={`Убрать «${review.title}»`} onClick={onDelete} className="hover:text-error!" />
          </div>
        </div>
      </div>
    </li>
  );
}

export function ReviewPage({ superId }: { superId?: string | undefined }) {
  const [reviews, refresh, failure] = usePoll(api.reviews, 5000);
  const [folders] = usePoll(api.superProjects, 30_000);
  const [status, setStatus] = useState<ReviewStatus>('pending');
  const [doomed, setDoomed] = useState<ReviewDTO | null>(null);

  const mine = reviews?.filter((review) => !superId || review.superProjectId === superId);
  const shown = mine?.filter((review) => review.status === status);

  return (
    <main className="h-full overflow-y-auto">
      <title>На оценку — remppeg</title>
      <div className="mx-auto max-w-[1740px] px-4 pt-7 pb-10 sm:px-7 lg:px-10">
        <h1 className="text-title-lg">Ресурсы на оценку</h1>
        <p className="mt-1 mb-5 max-w-2xl text-on-surface-variant">
          Черновики и финальные рендеры, которые ИИ отметил для просмотра. Это копии: новые рендеры и очистка кэша их не трогают.
        </p>
        <div className="mb-5 flex flex-wrap items-center gap-2">
          {FILTERS.map(([value, name]) => (
            <Chip key={value} active={status === value} onClick={() => setStatus(value)}>
              {name}{mine ? ` · ${mine.filter((review) => review.status === value).length}` : ''}
            </Chip>
          ))}
          {!!folders?.length && (
            <select aria-label="Суперпроект" value={superId ?? ''} className={cx(FIELD, 'ml-auto h-8')}
              onChange={(event) => navigate(event.target.value ? `/review/${event.target.value}` : '/review')}>
              <option value="">Все проекты</option>
              {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
          )}
        </div>

        {failure && !reviews && <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Список не загрузился" text={failure.message} />}
        {!reviews && !failure && <LinearProgress value={null} />}
        {shown && shown.length === 0 && <EmptyState icon="material-symbols:rate-review-outline-rounded" title="Пусто" text={EMPTY[status]} />}
        {shown && shown.length > 0 && (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-5">
            {shown.map((review) => (
              <Card key={review.id} review={review} onDelete={() => setDoomed(review)}
                onDecide={(next, comment) => api.decideReview(review.id, next, comment).then(refresh, reportError)} />
            ))}
          </ul>
        )}
      </div>
      {doomed && (
        <ConfirmDialog title="Убрать материал?" text={`«${doomed.title}» и его копия файла удалятся. Сам проект не изменится.`}
          action="Убрать" onClose={() => setDoomed(null)}
          onConfirm={() => {
            const { id } = doomed;
            setDoomed(null);
            api.deleteReview(id).then(refresh, reportError);
          }} />
      )}
    </main>
  );
}
