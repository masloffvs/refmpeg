# remppeg

[![CI](https://github.com/masloffvs/refmpeg/actions/workflows/ci.yml/badge.svg)](https://github.com/masloffvs/refmpeg/actions/workflows/ci.yml)

Нодовый видеоредактор: каждая нода рендерится отдельной задачей FFmpeg, результат виден прямо на
холсте, а всё, что уже посчитано, берётся из кэша.

## Запуск

Нужен только Docker.

```sh
docker compose up -d --build --wait
```

Редактор откроется на http://localhost:8090. Это OpenResty, единственный контейнер с открытым портом:

| Путь | Куда ведёт |
| --- | --- |
| `/` | Редактор |
| `/api/`, `/ws` | API и живые события |
| `/remppeg/` | Файлы в MinIO, только по подписанным ссылкам |

Postgres, Redis, консоль и админка MinIO снаружи недоступны. Маршруты описаны в `docker/nginx.conf`.

Порт, пароли и число воркеров меняются в `.env` (образец в `.env.example`). По умолчанию порт слушает
только `127.0.0.1`, `PUBLIC_BIND=0.0.0.0` открывает его в сеть. Входа по паролю и HTTPS нет: любой, кто
достучится до порта, сможет смотреть, менять и удалять проекты. Ссылки на файлы не содержат адреса,
поэтому редактор работает с любого IP и домена без настройки.

```sh
docker compose up -d --scale worker=6   # больше FFmpeg-воркеров
bun run studio                          # Drizzle Studio: https://local.drizzle.studio, порт 4983 на 127.0.0.1
bun run logs                            # логи шлюза, api и воркеров
```

## Как устроено

```
apps/web      React 19 + React Compiler, Vite, Tailwind v4, React Flow; в проде — Bun-сервер статики
apps/api      Hono: REST, WebSocket, планировщик графа
apps/worker   BullMQ-воркер с FFmpeg, любое число одинаковых реплик
packages/node-sdk   defineNode, Port, Param, граф, хэш, построитель команд FFmpeg
packages/nodes      Все встроенные ноды
packages/protocol   Типы REST и WebSocket, общие для фронта и бэка
packages/infra      Drizzle-схема, S3, Redis, жизненный цикл задач
```

**Рендер.** API раскладывает граф на задачи. Готовые ноды сразу отдаются из кэша, остальные попадают
в `jobs`: без зависимостей — в очередь, с зависимостями — ждут. Воркер, закончив задачу, сам ставит в
очередь тех, кто её ждал. Прогресс идёт через Redis Pub/Sub и API в WebSocket.

**Кэш.** Ключ — `sha256(тип ноды + версия + параметры + sha256 входных файлов)`. Поэтому правка
пересчитывает только то, что ниже по графу, отмена правки возвращает результат мгновенно, а одинаковые
файлы дают общий кэш даже между проектами. Артефакты лежат в MinIO 30 дней (`CACHE_TTL_DAYS`), потом
удаляются и при необходимости считаются заново.

**Сбои.** Если реплика умирает посреди рендера, другая подхватывает задачу примерно через 15–25 секунд.
Состояние живёт в Postgres, API раз в 30 секунд возвращает в очередь потерянное.

**Видеокарта.** Необязательна. Воркер при старте пробует закодировать несколько кадров через NVENC. Если
получилось, H.264 и H.265 кодирует карта, если нет — процессор. Упавшая на карте команда повторяется на
процессоре. Ноды об этом не знают. Скрипт деплоя сам находит карту и подключает её к контейнерам, в шапке
редактора появляется значок GPU. При том же качестве файлы с карты крупнее примерно в полтора раза.
Отключить: `GPU=off` в `.env` на сервере.

## Своя нода

Файл в `packages/nodes/src` и строка в `packages/nodes/src/index.ts`. Порты, проверка связей, контролы
в инспекторе и выполнение на воркере берутся из одного объявления:

```ts
export const SharpenNode = defineNode({
  id: 'color.sharpen',
  meta: {
    title: 'Sharpen',
    category: 'color',
    icon: 'material-symbols:deblur-rounded',
    description: 'Повышает резкость',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    // connectable даёт параметру порт: его можно вести от ноды Number
    amount: Param.number({ label: 'Amount', default: 1, min: 0, max: 3, connectable: true }),
  },
  async processing({ inputs, params, ctx }) {
    const out = ctx.tempFile('.mp4');
    await ctx.ffmpeg().input(inputs.video.path).videoFilter(`unsharp=la=${params.amount}`).output(out).run();
    return { video: out };
  },
});
```

- Меняете результат `processing()` — поднимите `version`, иначе вернётся старый кэш.
- `throw new NodeError('…')` показывает текст на ноде. Остальные ошибки считаются сбоем и повторяются.
- `runtime: 'inline'` — для нод без FFmpeg (числа, строки): они считаются сразу, без очереди.
- `Port.video({ accepts: ['image'] })` разрешает входу несколько типов.
- `inputs: Port.sequence('audio', { label: 'Track' })` — входы от A до Z, которые появляются по мере
  подключения. `inSequence(inputs)` отдаёт подключённые по порядку.

После изменений пересоберите образы: ноды попадают и во фронт, и в воркер.

## Деплой

На сервере нужны git, curl и Docker, вход по SSH-ключу и пользователь в группе `docker`. Адрес лежит в
`.env.local`, в git он не попадает:

```sh
echo "DEPLOY_HOST=user@server" > .env.local
bun run deploy
```

Первый запуск клонирует репозиторий в `~/refmpeg`, создаёт `.env` со случайными паролями и поднимает
редактор на порту 8090. Дальше сервер обновляется сам: раз в две минуты смотрит на `main` и берёт новый
коммит, когда для него прошёл CI. Пока новая версия собирается, работает старая. Если новая не поднялась,
возвращается прежняя, но миграции базы назад не откатываются.

```sh
journalctl --user -u refmpeg-update -f              # что делает автообновление
~/refmpeg/deploy/update.sh now                      # применить правки .env или обновиться сейчас
systemctl --user disable --now refmpeg-update.timer # выключить автообновление
```

## Разработка

```sh
bun install
bun run dev:infra    # Postgres, Redis, MinIO и воркеры в Docker, порты открыты на 127.0.0.1
bun run dev:api      # http://localhost:4000, перезапускается при правках
bun run dev:web      # http://localhost:5173
```

Консоль MinIO в этом режиме на http://localhost:9101 (`remppeg` / `remppeg-dev-secret`). Обычный
`docker compose up -d` снова закрывает все порты, кроме шлюза.

```sh
bun run typecheck
bun test
bun run e2e          # ~40 с, нужен запущенный стек: реальные рендеры всех нод, кэш, отмена, сбои
bun run e2e:ui       # тот же стек, но руками в настоящем Chrome; снимок экрана в ui.png
bun run db:generate  # миграция после правки packages/infra/src/schema.ts
```
