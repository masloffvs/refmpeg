/**
 * Walks through the editor in a real browser: new project → upload → link → render → reload →
 * delete. Uses the installed Chrome (or BROWSER=msedge) and leaves a screenshot in ui.png.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chromium, type Locator, type Page } from 'playwright-core';
import { fixture, mark } from './fixture.ts';
import { startMock } from './models/mock.ts';

const WEB = process.env.WEB_URL ?? 'http://localhost:8090';
const NAME = `ui ${crypto.randomUUID().slice(0, 8)}`;

const problems: string[] = [];
let project = '';
const mock = await startMock();
let budget = '';
const browser = await chromium.launch({ channel: process.env.BROWSER ?? 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(30_000);
page.on('pageerror', (error) => problems.push(`exception: ${error.message}`));
page.on('console', (message) => message.type() === 'error' && problems.push(`console: ${message.text()}`));
page.on('response', (response) => {
  if (response.status() >= 400) problems.push(`${response.status()} ${new URL(response.url()).pathname}`);
});

const step = async (name: string, action: () => Promise<unknown>) => {
  const started = Date.now();
  await action();
  console.log(`  ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
};
const node = (title: string) =>
  page.locator('.react-flow__node').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const saved = () => page.getByText('Сохранено', { exact: true }).waitFor();
const center = async (target: Locator) => {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** Pulls a link out of the output of a node and lets go of it at `to`. */
async function pull(page: Page, from: string, to: { x: number; y: number }): Promise<void> {
  const start = await center(node(from).locator('.react-flow__handle.source').first());
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}
/** Pulls a link out of a port, drops it on empty canvas and picks a node from the menu. */
async function extend(page: Page, from: string, search: string, down = -120): Promise<void> {
  const start = await center(node(from).locator('.react-flow__handle.source').first());
  await pull(page, from, { x: start.x + 120, y: start.y + down });
  await page.getByLabel('Найти ноду').fill(search);
  await page.keyboard.press('Enter');
}

try {
  const clip = await fixture('ui.mp4', `-f lavfi -i "testsrc2=s=640x360:r=30:d=3,drawbox=x=288:y=148:w=64:h=64:color=lime:t=fill,${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`);

  await step('a project is created and renamed', async () => {
    await page.goto(WEB);
    await page.getByRole('button', { name: 'Новый проект', exact: true }).click();
    await page.waitForURL('**/p/*');
    project = page.url().split('/').at(-1)!;
    await page.getByLabel('Название проекта').fill(NAME);
    await page.keyboard.press('Enter');
    await page.waitForFunction((name) => document.title.startsWith(name), NAME);
  });
  await step('an update of the server is announced on top, and ends with a reload', async () => {
    const redis = async (...args: string[]) => {
      const process = Bun.spawn(['docker', 'compose', 'exec', '-T', 'redis', 'redis-cli', ...args], { stdout: 'ignore' });
      if ((await process.exited) !== 0) throw new Error('redis-cli failed');
    };
    await redis('set', 'remppeg:update', JSON.stringify({ phase: 'restarting', since: new Date().toISOString() }), 'EX', '60');
    await page.getByText('Сервер перезапускается').waitFor();
    await page.screenshot({ path: 'ui-update.png' });
    await redis('del', 'remppeg:update');
    await page.getByText('Обновление закончилось').waitFor();
    await page.getByRole('button', { name: 'Перезагрузить' }).click();
    await page.getByText('Обновление закончилось').waitFor({ state: 'detached' });
  });
  await step('a key is stored and shown only by its end', async () => {
    const secret = `ui-${crypto.randomUUID()}`;
    await page.goto(`${WEB}/keys`);
    await page.getByRole('button', { name: 'Новый аккаунт' }).click();
    await page.getByRole('radio', { name: 'Другой сервис' }).click();
    await page.getByLabel('Название', { exact: true }).fill(NAME);
    await page.keyboard.press('Enter');
    const card = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Удалить аккаунт «${NAME}»` }) });
    await card.getByLabel('Новый ключ').fill(secret);
    await card.getByRole('button', { name: 'Добавить' }).click();
    await card.getByText(`•••• ${secret.slice(-4)}`).waitFor();
    if ((await page.content()).includes(secret)) throw new Error('the key is still on the page');
    await page.screenshot({ path: 'ui-keys.png' });
    await card.getByRole('button', { name: `Удалить аккаунт «${NAME}»` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Удалить', exact: true }).click();
    await card.waitFor({ state: 'detached' });
    await page.goto(`${WEB}/p/${project}`);
  });
  await step('an uploaded clip becomes a node with a thumbnail', async () => {
    await page.locator('input[type=file]').first().setInputFiles({
      name: clip.name, mimeType: 'video/mp4', buffer: Buffer.from(await clip.arrayBuffer()),
    });
    await node('Video').locator('img').waitFor();
  });
  await step('chroma key samples the foreground even without a background', async () => {
    await extend(page, 'Video', 'хромакей');
    await node('Chroma Key').waitFor();
    await page.getByRole('button', { name: 'Пипетка по кадру' }).click();
    const frame = page.getByLabel('Кадр для выбора цвета');
    await frame.waitFor();
    await page.waitForFunction(() => {
      const video = document.querySelector<HTMLVideoElement>('video[aria-label="Кадр для выбора цвета"]');
      return video && video.readyState >= 2 && !video.seeking;
    });
    await frame.click();
    const color = await page.getByRole('textbox', { name: 'Key color', exact: true }).inputValue();
    const [red, green, blue] = color.slice(1).match(/../g)!.map((hex) => parseInt(hex, 16));
    if (red! > 10 || green! < 245 || blue! > 10) throw new Error(`Wrong sample: ${color}`);
    await page.getByRole('button', { name: 'Рендер до сюда' }).click();
    await node('Chroma Key').getByText('Готово').waitFor({ timeout: 120_000 });
    await page.getByRole('button', { name: 'Закрыть инспектор' }).click();
    await node('Chroma Key').getByRole('heading').click();
    await page.keyboard.press('Delete');
    await node('Chroma Key').waitFor({ state: 'detached' });
  });
  await step('a link dropped on the canvas adds a connected node', async () => {
    await extend(page, 'Video', 'Color Grade');
    await node('Color Grade').waitFor();
    await page.locator('.react-flow__edge').waitFor({ state: 'attached' });
    await saved();
  });
  await step('the render finishes and shows its result', async () => {
    await page.getByRole('button', { name: 'Рендер', exact: true }).click();
    await node('Color Grade').getByText('Готово').waitFor({ timeout: 120_000 });
    await node('Color Grade').locator('img').waitFor();
  });
  await step('hovering a node loads its video', async () => {
    await page.getByRole('button', { name: 'Закрыть инспектор' }).click();
    await node('Color Grade').locator('img').hover();
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('.react-flow__node video')?.readyState === 4);
  });
  await step('everything is still there after a reload', async () => {
    await page.reload();
    await node('Color Grade').getByText('Готово').waitFor();
    await page.locator('.react-flow__edge').waitFor({ state: 'attached' });
    await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
  });
  await step('a result handed over by an agent is judged on its page', async () => {
    const editor = page.url();
    const client = new Client({ name: 'ui', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('/api/mcp', WEB)));
    const id = editor.split('/p/')[1]!;
    const graph = ((await (await fetch(`${WEB}/api/projects/${id}`)).json()) as { graph: { nodes: { id: string; type: string }[] } }).graph;
    const title = `review ${NAME.slice(3)}`;
    const sent = await client.callTool({
      name: 'request_review',
      arguments: { project: id, node: graph.nodes.find((one) => one.type === 'video.color-grade')!.id, title, note: 'Проверь цвет' },
    });
    await client.close();
    if (sent.isError) throw new Error(JSON.stringify(sent.content));

    await page.goto(`${WEB}/review`);
    const card = page.getByRole('listitem', { name: title });
    await card.getByText('Проверь цвет').waitFor();
    await card.locator('video').waitFor();
    await page.getByRole('link', { name: /^На оценку: \d+$/ }).waitFor();
    await card.getByRole('textbox').fill('Годится');
    await page.screenshot({ path: 'ui-review.png' });
    await card.getByRole('button', { name: 'Принять' }).click();
    await card.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /^Принятые/ }).click();
    await card.getByText('Годится').waitFor();
    await card.getByRole('button', { name: `Убрать «${title}»` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Убрать', exact: true }).click();
    await card.waitFor({ state: 'detached' });
    await page.goto(editor);
    await node('Color Grade').getByText('Готово').waitFor();
    await node('Color Grade').locator('img').waitFor();
  });
  await step('a sequence grows a new input for every clip dropped on it', async () => {
    await extend(page, 'Video', 'Video Sequence', 180);
    const sequence = node('Video Sequence');
    await sequence.getByText('Clip B', { exact: true }).waitFor();
    for (const next of ['Clip C', 'Clip D']) {
      if (await sequence.getByText(next, { exact: true }).count()) throw new Error(`${next} is there too early`);
      await pull(page, 'Video', await center(sequence.getByRole('heading')));
      await sequence.getByText(next, { exact: true }).waitFor();
    }
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__edge').length === 4);
    await saved();
  });
  if (mock) {
    await step('a model from the catalogue becomes a node and draws', async () => {
      const post = async (path: string, body: object) =>
        (await fetch(`${WEB}/api${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })).json() as Promise<{ id: string }>;
      budget = (await post('/keystore', { provider: 'fal', name: NAME })).id;
      await post(`/keystore/${budget}/keys`, { key: `fal-ui-${crypto.randomUUID()}` });
      await page.reload();
      await node('Color Grade').waitFor();
      await page.keyboard.press('Tab');
      await page.getByRole('button', { name: 'Модели из каталогов' }).click();
      const picker = page.getByRole('dialog');
      await picker.getByLabel('Найти модель').fill('seedance');
      await picker.getByRole('listitem').filter({ hasText: 'bytedance/seedance-2.6/text-to-video' }).waitFor();
      await page.screenshot({ path: 'ui-models.png' });
      await picker.getByRole('listitem').filter({ hasText: 'bytedance/seedance-2.6/text-to-video' }).getByRole('button').click();
      await picker.waitFor({ state: 'detached' });
      const card = page.locator('.react-flow__node').filter({ hasText: 'Seedance' });
      await card.locator('textarea').fill(`a cat ${NAME}`);
      await saved();
      // The only budget of the provider is already chosen.
      const payer = await page.getByRole('combobox', { name: /Аккаунт|Account/ }).inputValue();
      if (payer !== budget) throw new Error(`The account is ${payer || 'empty'}`);
      await page.getByRole('button', { name: 'Запустить', exact: true }).click();
      await card.getByText('Готово').waitFor({ timeout: 60_000 });
      await card.locator('img').waitFor();
      await page.screenshot({ path: 'ui.png' });
      // The node is of a type this page has to learn before it opens the project.
      await page.reload();
      await card.getByText('Готово').waitFor();
    });
  } else {
    await page.screenshot({ path: 'ui.png' });
  }
  await step('the Remotion dialog gives the prompt for a language model', async () => {
    await page.keyboard.press('Tab');
    await page.getByRole('button', { name: 'Проект Remotion' }).click();
    const dialog = page.getByRole('dialog');
    const prompt = await dialog.getByLabel('Промпт для ЛЛМ').inputValue();
    if (!prompt.includes('remppeg.json')) throw new Error('The prompt is empty');
    // Works over plain http as well, where the clipboard API does not exist.
    await dialog.getByRole('button', { name: 'Скопировать промпт' }).click();
    await dialog.getByRole('button', { name: 'Скопировано' }).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });

  await step('nodes go into a folder that collapses and opens again', async () => {
    const before = await page.locator('.react-flow__node').count();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+g');
    const folder = page.locator('.react-flow__node-folder');
    await folder.getByRole('button', { name: 'Свернуть папку' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 1);
    await saved();
    await page.reload();
    await folder.getByRole('button', { name: 'Развернуть папку' }).click();
    await page.waitForFunction((count) => document.querySelectorAll('.react-flow__node').length === count + 1, before);
    await folder.getByRole('button', { name: 'Действия с папкой' }).click();
    await page.getByText('Разгруппировать', { exact: true }).click();
    await folder.waitFor({ state: 'detached' });
    await saved();
  });

  await step('a draft render stands in for a neural network', async () => {
    await page.locator('.react-flow__pane').click({ position: { x: 700, y: 120 } });
    await page.keyboard.press('Tab');
    await page.getByLabel('Найти ноду').fill('Translate');
    await page.keyboard.press('Enter');
    const translate = node('Translate');
    await translate.getByRole('textbox', { name: 'Text' }).fill('черновик без аккаунта');
    await saved();
    await page.getByRole('button', { name: 'Черновик', exact: true }).click();
    await translate.getByText('Черновик', { exact: true }).waitFor({ timeout: 120_000 });
    // The mark stays after a reload.
    await page.reload();
    await translate.getByText('Черновик', { exact: true }).waitFor();
    await page.screenshot({ path: 'ui-draft.png' });
    await translate.getByRole('heading').click();
    await page.keyboard.press('Delete');
    await translate.waitFor({ state: 'detached' });
    await saved();
  });

  await step('a project gets its doors and shows how to call it', async () => {
    for (const title of ['Input Request', 'Output Response']) {
      await page.locator('.react-flow__pane').click({ position: { x: 700, y: 120 } });
      await page.keyboard.press('Tab');
      await page.getByLabel('Найти ноду').fill(title);
      await page.keyboard.press('Enter');
      await node(title).waitFor();
      await page.getByRole('button', { name: 'Добавить поле' }).click();
      await node(title).getByText('field1', { exact: true }).waitFor();
    }
    await page.getByText(`/api/projects/${project}/call`).waitFor();
    // A renamed field renames the port.
    await page.getByRole('textbox', { name: 'Имя поля' }).fill('result');
    await page.keyboard.press('Enter');
    await node('Output Response').getByText('result', { exact: true }).waitFor();
    await saved();
  });

  await step('a project is dragged into a super project, moved out and back', async () => {
    const title = `super ${NAME.slice(3)}`;
    await page.getByRole('button', { name: 'К проектам' }).click();
    await page.getByRole('button', { name: 'Суперпроект', exact: true }).click();
    await page.getByRole('dialog').getByLabel('Название суперпроекта').fill(title);
    await page.keyboard.press('Enter');
    const tile = page.getByRole('link').filter({ hasText: title });
    const card = page.getByRole('listitem').filter({ hasText: NAME });
    // The tile pushes the card down when it appears.
    await tile.waitFor();
    await card.dragTo(tile);
    await card.waitFor({ state: 'detached' });
    await tile.getByText('1 проект', { exact: true }).waitFor();
    await page.screenshot({ path: 'ui-super.png' });
    await tile.click();
    await page.waitForURL('**/s/*');
    const home = page.url();
    await page.getByRole('heading', { name: 'Сейчас ничего не рендерится' }).waitFor();
    await card.hover();
    await card.getByRole('button', { name: `Роль проекта «${NAME}»` }).click();
    await page.getByRole('menuitem', { name: 'Точка входа' }).click();
    await page.getByRole('heading', { name: 'Точки входа' }).waitFor();
    // A project opened from here leads back here.
    await card.getByRole('link').click();
    await page.getByRole('button', { name: 'К проектам' }).click();
    await page.waitForURL(home);
    await card.hover();
    await card.getByRole('button', { name: `Переместить проект «${NAME}»` }).click();
    await page.getByRole('menuitem', { name: 'Убрать из суперпроекта' }).click();
    await card.waitFor({ state: 'detached' });
    await page.getByRole('link', { name: 'Все проекты' }).last().click();
    await card.hover();
    await card.getByRole('button', { name: `Переместить проект «${NAME}»` }).click();
    await page.getByRole('menuitem', { name: title }).click();
    await card.waitFor({ state: 'detached' });
    await tile.click();
    await card.waitFor();
    await page.getByRole('button', { name: 'Удалить суперпроект' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Удалить', exact: true }).click();
    await page.waitForURL(`${WEB}/`);
    await card.waitFor();
  });

  await step('the project is deleted from the list', async () => {
    const card = page.getByRole('listitem').filter({ hasText: NAME });
    await card.hover();
    await card.getByRole('button', { name: `Удалить проект «${NAME}»` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Удалить', exact: true }).click();
    await card.waitFor({ state: 'detached' });
  });
} catch (error) {
  problems.push(error instanceof Error ? error.message : String(error));
  await page.screenshot({ path: 'ui.png' });
  if (project) await fetch(`${WEB}/api/projects/${project}`, { method: 'DELETE' });
} finally {
  // A run that failed half way leaves its super project behind.
  const left = (await (await fetch(`${WEB}/api/super-projects`)).json()) as { id: string; name: string }[];
  for (const { id, name } of left) {
    if (name === `super ${NAME.slice(3)}`) await fetch(`${WEB}/api/super-projects/${id}`, { method: 'DELETE' });
  }
  if (budget) await fetch(`${WEB}/api/keystore/${budget}`, { method: 'DELETE' });
  await mock?.stop();
  await browser.close();
}

for (const problem of problems) console.log(` FAIL  ${problem}`);
console.log(problems.length === 0 ? '\nThe editor works' : `\n${problems.length} problems, see ui.png`);
process.exit(problems.length === 0 ? 0 : 1);
