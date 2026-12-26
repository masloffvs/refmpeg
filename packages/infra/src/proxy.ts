import { createServer, type AddressInfo } from 'node:net';
import { NodeError } from '@remppeg/node-sdk';
import { SocksClient } from 'socks';

export type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

const PORTS: Record<string, string> = { http: '80', https: '443', socks5: '1080' };

/**
 * Reads what proxy sellers hand out: `http://user:pass@host:port`, the same without a scheme, or
 * `host:port:user:pass`. Throws an `Error` for the user when it is something else.
 */
export function parseProxy(text: string): URL {
  const [, prefix, rest] = /^(?:([a-z0-9]+):\/\/)?(.+?)\/?$/i.exec(text.trim()) ?? [];
  const scheme = (prefix ?? 'http').toLowerCase().replace('socks5h', 'socks5');
  if (!rest || !PORTS[scheme]) throw new Error('Прокси бывает http://, https:// или socks5://');

  const at = rest.lastIndexOf('@');
  let address = rest.slice(at + 1);
  let [user, password] = [rest.slice(0, Math.max(0, at)), ''];
  const parts = rest.split(':');
  if (at < 0 && parts.length === 4) {
    address = `${parts[0]}:${parts[1]}`;
    [user, password] = [parts[2]!, parts[3]!];
  } else if (user.includes(':')) {
    [user, password] = [user.slice(0, user.indexOf(':')), user.slice(user.indexOf(':') + 1)];
  }
  const encode = (value: string) => {
    try {
      return encodeURIComponent(decodeURIComponent(value));
    } catch {
      return encodeURIComponent(value);
    }
  };
  // Parsed as http, whose rules are the strictest; the real scheme is put back below.
  const parsed = /^(\[[^\]]+\]|[^:/?#\s]+)(:\d+)?$/.test(address) ? URL.parse(`http://${address}`) : null;
  if (!parsed) {
    throw new Error('Не похоже на адрес прокси: нужен вид socks5://логин:пароль@адрес:порт');
  }
  const port = /:(\d+)$/.exec(address)?.[1] ?? PORTS[scheme];
  const login = user ? `${encode(user)}:${encode(password)}@` : '';
  return new URL(`${scheme}://${login}${parsed.hostname}:${port}`);
}

/** What may be shown: no login and no password. */
export const proxyAddress = (proxy: URL) =>
  `${proxy.protocol}//${proxy.hostname}:${proxy.port || PORTS[proxy.protocol.slice(0, -1)]}`;

const bridges = new Map<string, Promise<string>>();

/** fetch() speaks only HTTP to a proxy, so SOCKS5 goes through a tunnel on the loopback interface. */
export function socksBridge(proxy: URL): Promise<string> {
  const known = bridges.get(proxy.href);
  if (known) return known;
  const bridge = new Promise<string>((resolve, reject) => {
    const server = createServer((client) => {
      client.on('error', () => client.destroy());
      client.once('data', async (request) => {
        const [, host, port] = /^CONNECT \[?([^\s\]]+)\]?:(\d+) /.exec(request.toString('latin1')) ?? [];
        if (!host) return client.end('HTTP/1.1 405 CONNECT only\r\n\r\n');
        try {
          const { socket } = await SocksClient.createConnection({
            command: 'connect',
            // The name is resolved by the proxy: local DNS may be blocked, and it would leak the visit.
            destination: { host, port: Number(port) },
            proxy: {
              type: 5,
              host: proxy.hostname.replace(/^\[|\]$/g, ''),
              port: Number(proxy.port),
              ...(proxy.username
                ? { userId: decodeURIComponent(proxy.username), password: decodeURIComponent(proxy.password) }
                : {}),
            },
            timeout: 15_000,
          });
          socket.on('error', () => client.destroy());
          socket.on('close', () => client.destroy());
          client.on('close', () => socket.destroy());
          client.write('HTTP/1.1 200 OK\r\n\r\n');
          client.pipe(socket).pipe(client);
        } catch (error) {
          const reason = String(error instanceof Error ? error.message : error).replace(/[^\x20-\x7e]/g, ' ');
          client.end(`HTTP/1.1 502 ${reason}\r\n\r\n`);
        }
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
    server.unref();
  });
  bridges.set(proxy.href, bridge);
  bridge.catch(() => bridges.delete(proxy.href));
  return bridge;
}

function proxyProblem(error: Error & { code?: string }): string {
  if (/\b407\b|auth/i.test(error.message)) return 'Прокси не принял логин или пароль';
  if (error.code === 'ERR_PROXY_TUNNEL' && !/ECONNREFUSED|timed out|ENOTFOUND/i.test(error.message)) {
    return `Прокси отказался соединять: ${error.message.replace(/^.*tunnel: /, '')}`;
  }
  return 'Прокси не отвечает';
}

/**
 * fetch() through a proxy, or the plain one for null. A broken proxy is an error of its own: the
 * request is never repeated directly, because the service would see the real address.
 */
export function fetchVia(proxy: URL | null): Fetch {
  if (!proxy) return (url, init) => fetch(url, init);
  return async (url, init) => {
    // Over plain http the owner of the proxy would read the key.
    if (new URL(url).protocol !== 'https:') throw new NodeError('Через прокси можно ходить только по https');
    const via = proxy.protocol === 'socks5:' ? await socksBridge(proxy) : proxy.href;
    try {
      return await fetch(url, { ...init, proxy: via });
    } catch (error) {
      if (init?.signal?.aborted || !(error instanceof Error)) throw error;
      throw new NodeError(proxyProblem(error));
    }
  };
}

export interface ProxyExit {
  ip: string;
  /** Two letters, e.g. `DE`. */
  country: string | null;
}

/** Where the proxy comes out. Asks Cloudflare and sends no keys. */
export async function proxyExit(proxy: URL): Promise<ProxyExit> {
  const signal = AbortSignal.timeout(12_000);
  const response = await fetchVia(proxy)('https://www.cloudflare.com/cdn-cgi/trace', { signal }).catch((error) => {
    throw signal.aborted ? new NodeError('Прокси не отвечает') : error;
  });
  const text = await response.text();
  const field = (name: string) => new RegExp(`^${name}=(.+)$`, 'm').exec(text)?.[1];
  const ip = field('ip');
  if (!response.ok || !ip) throw new NodeError('Прокси подменяет ответы: проверить его не удалось');
  return { ip, country: /^[A-Z]{2}$/.test(field('loc') ?? '') ? field('loc')! : null };
}
