/** Test media, rendered by ffmpeg inside a worker container, so the host needs only Docker. */
export async function fixture(name: string, args: string, input?: Uint8Array): Promise<File> {
  // `@in` in the arguments is the file handed over as `input`.
  const source = `/tmp/in-${name}`;
  const script = `${input ? `cat > ${source} && ` : ''}ffmpeg -v error -y ${args.replaceAll('@in', source)} /tmp/fx-${name} && cat /tmp/fx-${name} && rm /tmp/fx-${name}`;
  const process = Bun.spawn(['docker', 'compose', 'exec', '-T', 'worker', 'sh', '-c', script], {
    stderr: 'pipe',
    ...(input ? { stdin: input } : {}),
  });
  const bytes = await new Response(process.stdout).arrayBuffer();
  if ((await process.exited) !== 0) throw new Error(await new Response(process.stderr).text());
  return new File([bytes], name);
}

/**
 * The cache is shared by all projects and survives restarts, so every run needs new pixels:
 * otherwise the second one would find everything rendered and test nothing.
 */
export const mark = `drawbox=w=16:h=16:t=fill:color=0x${crypto.randomUUID().slice(0, 6)}`;
