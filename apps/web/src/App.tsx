import { CharacterPage } from './characters/CharacterPage.tsx';
import { CharactersPage } from './characters/CharactersPage.tsx';
import { Dc0Page } from './dc0/Dc0Page.tsx';
import { EditorPage } from './editor/EditorPage.tsx';
import { DisksPage } from './files/DisksPage.tsx';
import { FilesPage } from './files/FilesPage.tsx';
import { AboutPage } from './home/AboutPage.tsx';
import { HomePage } from './home/HomePage.tsx';
import { Workspace } from './home/Workspace.tsx';
import { KeysPage } from './keys/KeysPage.tsx';
import { usePath } from './lib/router.ts';
import { LicensePage } from './license/LicensePage.tsx';
import { ReviewPage } from './review/ReviewPage.tsx';
import { Snackbar } from './ui/overlays.tsx';
import { UpdateBanner } from './ui/UpdateBanner.tsx';

export function App() {
  const path = usePath();
  const projectId = /^\/p\/([0-9a-f-]{36})$/.exec(path)?.[1];
  const superId = /^\/s\/([0-9a-f-]{36})$/.exec(path)?.[1];
  const review = /^\/review(?:\/([0-9a-f-]{36}))?$/.exec(path);
  const characterId = /^\/characters\/([0-9a-f-]{36})$/.exec(path)?.[1];
  return (
    <>
      {projectId ? (
        <EditorPage key={projectId} projectId={projectId} />
      ) : (
        <Workspace>
          {review ? <ReviewPage superId={review[1]} />
            : characterId ? <CharacterPage key={characterId} characterId={characterId} />
            : path === '/characters' ? <CharactersPage />
            : path === '/files' ? <FilesPage /> : path === '/disks' ? <DisksPage />
            : path === '/dc0' ? <Dc0Page /> : path === '/keys' ? <KeysPage /> : path === '/license' ? <LicensePage />
            : path === '/about' ? <AboutPage /> : <HomePage key={superId ?? path} favorites={path === '/favorites'} superId={superId} />}
        </Workspace>
      )}
      <UpdateBanner />
      <Snackbar />
    </>
  );
}
