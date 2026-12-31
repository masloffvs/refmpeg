import { NodeError } from '@remppeg/node-sdk';

/** eSpeak NG: a robot voice that costs nothing and needs no network, for draft renders. */
export async function speak(text: string, { signal, tempFile }: { signal: AbortSignal; tempFile(extension: string): string }) {
  const path = tempFile('.wav');
  // Its Russian voice also reads Latin words the English way.
  const voice = /[а-яё]/i.test(text) ? 'ru' : 'en';
  // The text goes through stdin, where nothing in it can be taken for an option.
  const child = Bun.spawn(['espeak-ng', '-v', voice, '-s', '165', '-w', path, '--stdin'], {
    stdin: new Blob([text]),
    stdout: 'ignore',
    stderr: 'pipe',
    signal,
  });
  const [code, errors] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  signal.throwIfAborted();
  if (code !== 0) throw new NodeError(`Синтезатор речи не справился: ${errors.slice(0, 300)}`);
  return path;
}
