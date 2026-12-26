import { EditorPage } from './editor/EditorPage.tsx';
import { HomePage } from './home/HomePage.tsx';
import { KeysPage } from './keys/KeysPage.tsx';
import { usePath } from './lib/router.ts';
import { Snackbar } from './ui/overlays.tsx';

export function App() {
  const path = usePath();
  const projectId = /^\/p\/([0-9a-f-]{36})$/.exec(path)?.[1];
  return (
    <>
      {projectId ? (
        <EditorPage key={projectId} projectId={projectId} />
      ) : path === '/keys' ? (
        <KeysPage />
      ) : (
        <HomePage />
      )}
      <Snackbar />
    </>
  );
}
