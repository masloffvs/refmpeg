import { expect, test } from 'bun:test';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { fetchVia, parseProxy, proxyAddress, socksBridge } from '../src/proxy.ts';

test('proxies are read in every form sellers hand out', () => {
  const href = (text: string) => parseProxy(text).href.replace(/\/$/, '');
  expect(href('http://user:pass@1.2.3.4:8080')).toBe('http://user:pass@1.2.3.4:8080');
  expect(href('user:pass@1.2.3.4:8080')).toBe('http://user:pass@1.2.3.4:8080');
  expect(href('1.2.3.4:8080:user:pass')).toBe('http://user:pass@1.2.3.4:8080');
  expect(href(' socks5://1.2.3.4:1080:user:pass ')).toBe('socks5://user:pass@1.2.3.4:1080');
  expect(href('SOCKS5H://proxy.example')).toBe('socks5://proxy.example:1080');
  expect(href('http://us-er:p@s:s@host.example:3128')).toBe('http://us-er:p%40s%3As@host.example:3128');
  expect(href('http://user:p%40ss@host.example:3128')).toBe('http://user:p%40ss@host.example:3128');
  expect(proxyAddress(parseProxy('user:pass@host.example:80'))).toBe('http://host.example:80');
  for (const bad of ['', 'ftp://host:21', 'socks4://host:1', 'http://', 'host:99999', 'http://host:1/path']) {
    expect(() => parseProxy(bad)).toThrow();
  }
});

test('a key never travels through a proxy unencrypted', async () => {
  await expect(fetchVia(parseProxy('127.0.0.1:9'))('http://example.com')).rejects.toThrow('https');
});

test('the SOCKS5 bridge logs in, leaves names to the proxy and reports refusals', async () => {
  const listen = (server: Server) =>
    new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
  let asked = '';
  const socks = createServer((client) => {
    client.once('data', () => {
      client.write(Buffer.from([5, 2]));
      client.once('data', (login) => {
        const ok = login.toString('latin1') === '\x01\x04user\x04p@ss';
        client.write(Buffer.from([1, ok ? 0 : 1]));
        client.once('data', (request: Buffer) => {
          asked = request.subarray(5, 5 + request[4]!).toString();
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          client.on('data', (data) => client.write(`echo ${data}`));
        });
      });
    });
  });
  const port = await listen(socks);
  const talk = async (proxy: string) => {
    const bridge = new URL(await socksBridge(parseProxy(proxy)));
    const socket = connect(Number(bridge.port), bridge.hostname);
    const next = () => new Promise<string>((resolve) => socket.once('data', (data) => resolve(String(data))));
    socket.write('CONNECT blocked.example:443 HTTP/1.1\r\n\r\n');
    const answer = await next();
    if (!answer.startsWith('HTTP/1.1 200')) return answer;
    socket.write('hello');
    const echo = await next();
    socket.destroy();
    return echo;
  };
  try {
    expect(await talk(`socks5://user:p%40ss@127.0.0.1:${port}`)).toBe('echo hello');
    expect(asked).toBe('blocked.example');
    expect(await talk(`socks5://user:wrong@127.0.0.1:${port}`)).toMatch(/^HTTP\/1\.1 502 .*auth/i);
  } finally {
    socks.close();
  }
});
