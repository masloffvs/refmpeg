/** Unpacks an uploaded archive, installs what it needs on top of ours, and bundles it. */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { promisify } from 'node:util';
import { bundle } from '@remotion/bundler';
import { unzipSync } from 'fflate';

export const CACHE = process.env.CACHE_DIR ?? '/cache';
const MODULES = join(import.meta.dirname, 'node_modules');
const OURS = JSON.parse(await readFile(join(import.meta.dirname, 'package.json'), 'utf8')).dependencies;
const REMOTION = OURS.remotion;
const MAX_UNPACKED = 500 * 1024 * 1024;
const MAX_FILES = 5000;
/** How many projects are kept ready. Each new upload of one is a new entry. */
const KEPT = 20;

/** What the person who made the archive can fix. */
export class ProjectError extends Error {}

async function unpack(zip, target) {
  let size = 0;
  let count = 0;
  let files;
  try {
    files = unzipSync(await readFile(zip), {
      filter: (file) => {
        if (file.name.endsWith('/') || /(^|\/)(node_modules|\.git|__MACOSX)\//.test(file.name)) return false;
        size += file.originalSize;
        count += 1;
        if (size > MAX_UNPACKED || count > MAX_FILES) throw new ProjectError('Распакованный проект больше 500 МБ или 5000 файлов');
        return true;
      },
    });
  } catch (error) {
    throw error instanceof ProjectError ? error : new ProjectError('Это не zip-архив или он повреждён');
  }
  // A zipped folder has everything one level down.
  const manifest = Object.keys(files)
    .filter((name) => /^([^/]+\/)?remppeg\.json$/.test(name))
    .sort((a, b) => a.length - b.length)[0];
  if (!manifest) throw new ProjectError('В корне архива нет remppeg.json');
  const root = manifest.slice(0, -'remppeg.json'.length);
  for (const [name, bytes] of Object.entries(files)) {
    if (!name.startsWith(root)) continue;
    const path = posix.normalize(name.slice(root.length));
    if (path.startsWith('..') || path.startsWith('/') || path.includes('\\') || path.endsWith('.npmrc')) continue;
    await mkdir(dirname(join(target, path)), { recursive: true });
    await writeFile(join(target, path), bytes);
  }
}

const readJson = async (path, name) => {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new ProjectError(`${name} не читается как JSON`);
  }
};

/** Installs the dependencies we do not ship. No install script of any package runs. */
async function install(source) {
  const file = join(source, 'package.json');
  const own = existsSync(file) ? await readJson(file, 'package.json') : {};
  const extra = {};
  for (const [name, version] of Object.entries(own.dependencies ?? {})) {
    if (name in OURS) continue;
    // Only versions from the registry: no links, git repositories or folders.
    if (typeof version !== 'string' || !/^[\w.^~>=<| *+-]+$/.test(version) || !/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) {
      throw new ProjectError(`Зависимость «${name}»: поддерживаются только версии из npm`);
    }
    extra[name] = name.startsWith('@remotion/') ? REMOTION : version;
  }
  await writeFile(file, JSON.stringify({ name: 'project', private: true, ...(own.type ? { type: own.type } : {}), dependencies: extra }));
  await rm(join(source, 'package-lock.json'), { force: true });
  if (Object.keys(extra).length === 0) return;
  try {
    await promisify(execFile)(
      'npm',
      ['install', '--ignore-scripts', '--legacy-peer-deps', '--omit=dev', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org'],
      { cwd: source, timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 },
    );
  } catch (error) {
    throw new ProjectError(`npm не поставил зависимости:\n${String(error.stderr || error.message).slice(-800)}`);
  }
}

async function forgetOld() {
  const entries = await Promise.all(
    (await readdir(CACHE).catch(() => []))
      .filter((name) => /^[0-9a-f]{64}$/.test(name))
      .map(async (name) => ({ name, at: (await stat(join(CACHE, name))).mtimeMs })),
  );
  for (const { name } of entries.sort((a, b) => b.at - a.at).slice(KEPT)) {
    await rm(join(CACHE, name), { recursive: true, force: true });
  }
}

/** `{ manifest, serveUrl }` of a project that is ready to render, or null. */
export async function ready(sha) {
  const info = join(CACHE, sha, 'info.json');
  if (!existsSync(info)) return null;
  return JSON.parse(await readFile(info, 'utf8'));
}

/** `check` looks into the finished bundle; the project is remembered only if it agrees. */
export async function prepare(sha, zip, check) {
  const dir = join(CACHE, sha);
  const source = join(dir, 'project');
  await rm(dir, { recursive: true, force: true });
  await mkdir(source, { recursive: true });
  try {
    await unpack(zip, source);
    const manifest = await readJson(join(source, 'remppeg.json'), 'remppeg.json');
    const entry = posix.normalize(String(manifest.entry ?? 'src/index.ts'));
    if (entry.startsWith('..') || !existsSync(join(source, entry))) throw new ProjectError(`Нет входного файла «${entry}»`);
    await install(source);
    const serveUrl = await bundle({
      entryPoint: join(source, entry),
      rootDir: source,
      outDir: join(dir, 'bundle'),
      ...(existsSync(join(source, 'public')) ? { publicDir: join(source, 'public') } : {}),
      enableCaching: false,
      // Packages of the project come first, ours (react, remotion) fill in the rest.
      webpackOverride: (config) => ({
        ...config,
        resolve: { ...config.resolve, modules: ['node_modules', MODULES] },
        resolveLoader: { ...config.resolveLoader, modules: ['node_modules', MODULES] },
      }),
    }).catch((error) => {
      throw new ProjectError(`Проект не собирается:\n${String(error.message).slice(0, 1500)}`);
    });
    const info = { manifest, serveUrl, compositions: await check(serveUrl, manifest) };
    await writeFile(join(dir, 'info.json'), JSON.stringify(info));
    await forgetOld();
    return info;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
