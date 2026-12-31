/** Everyone who was described once, to be drawn in any project. */
import type { CharacterDTO } from '@remppeg/protocol';
import { useState } from 'react';
import { Link } from '../home/Workspace.tsx';
import { api } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { usePoll } from '../lib/poll.ts';
import { navigate } from '../lib/router.ts';
import { reportError } from '../store/ui.ts';
import { Button, EmptyState, Icon } from '../ui/controls.tsx';
import { cover, photoCount } from './photos.ts';

export function CharactersPage() {
  const [characters, , failure] = usePoll<CharacterDTO[]>(api.characters, 5000);
  const [creating, setCreating] = useState(false);

  const create = () => {
    setCreating(true);
    api.createCharacter('Новый персонаж').then(
      (character) => navigate(`/characters/${character.id}`),
      (error) => {
        setCreating(false);
        reportError(error);
      },
    );
  };
  const button = (
    <Button icon="material-symbols:person-add-outline-rounded" disabled={creating} onClick={create}>
      Новый персонаж
    </Button>
  );

  return (
    <main className="mx-auto h-full max-w-5xl overflow-y-auto px-6 py-10">
      <title>Персонажи — remppeg</title>
      <header className="flex flex-wrap items-center gap-3 pb-3">
        <h1 className="grow text-headline">Персонажи</h1>
        {!!characters?.length && button}
      </header>
      <p className="max-w-2xl pb-6 text-on-surface-variant">
        Актёр описывается один раз: фото и внешность. Дальше нода «Персонаж» берёт его в любом проекте, а «Персонаж2Сцена»
        ставит в нужную сцену.
      </p>
      {!characters ? (
        <p role="status" className="text-on-surface-variant">{failure ? failure.message : 'Загрузка персонажей…'}</p>
      ) : characters.length === 0 ? (
        <EmptyState icon="material-symbols:person-outline-rounded" title="Персонажей пока нет" text="Создайте первого: загрузите фото лица и в полный рост.">
          {button}
        </EmptyState>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))] gap-4">
          {characters.map((character) => (
            <li key={character.id}>
              <Link href={`/characters/${character.id}`} className="state-layer block overflow-hidden rounded-2xl bg-surface-container-low">
                <div className="flex aspect-[3/4] items-center justify-center bg-surface-container text-outline">
                  {cover(character) ? (
                    <img src={cover(character)} alt="" loading="lazy" className="size-full object-cover" />
                  ) : (
                    <Icon name="material-symbols:person-outline-rounded" size={48} />
                  )}
                </div>
                <div className="px-4 py-3">
                  <h2 className="truncate text-label" title={character.name}>{character.name}</h2>
                  <p className="mt-0.5 truncate text-small text-on-surface-variant">
                    {plural(photoCount(character), 'фото', 'фото', 'фото')}
                    {character.description && ` · ${character.description}`}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
