import { EditorPage } from './editor/EditorPage.tsx';
import { HomePage } from './home/HomePage.tsx';
import { usePath } from './lib/router.ts';
import { Snackbar } from './ui/overlays.tsx';

export function App() {
  const projectId = /^\/p\/([0-9a-f-]{36})$/.exec(usePath())?.[1];
  return (
    <>
      {projectId ? <EditorPage key={projectId} projectId={projectId} /> : <HomePage />}
      <Snackbar />
    </>
  );
}
