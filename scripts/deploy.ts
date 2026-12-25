/** Installs the editor on the server from DEPLOY_HOST, or updates it right away if it is there. */
const host = process.env.DEPLOY_HOST;
if (!host) {
  console.error('Set DEPLOY_HOST=user@server in .env.local');
  process.exit(1);
}
const ssh = Bun.spawn(['ssh', host, 'bash -s'], {
  stdin: Bun.file(process.argv[2] ?? 'deploy/install.sh'),
  stdout: 'inherit',
  stderr: 'inherit',
});
process.exit(await ssh.exited);

export {};
