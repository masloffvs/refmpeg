/**
 * The only way out of the browser that runs uploaded projects. It reaches the internet (fonts,
 * pictures by link) and refuses everything private: the editor's API, the router, the metadata of
 * a cloud machine and this container itself.
 */
import { lookup } from 'node:dns/promises';
import { createServer, request } from 'node:http';
import { BlockList, connect, isIP } from 'node:net';

const closed = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) closed.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  closed.addSubnet(address, prefix, 'ipv6');
}

/** The address to connect to, or null. Connecting to what was checked leaves nothing to DNS tricks. */
export async function publicAddress(host) {
  const name = host.replace(/^\[|\]$/g, '');
  const found = isIP(name) ? [{ address: name, family: isIP(name) }] : await lookup(name, { all: true });
  // An IPv4 address written as IPv6 is matched against the IPv4 rules by BlockList itself.
  const open = found.length > 0 && found.every(({ address, family }) => !closed.check(address, `ipv${family}`));
  return open ? found[0].address : null;
}

export function startProxy(port) {
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url);
      const address = url.protocol === 'http:' && (await publicAddress(url.hostname));
      if (!address) return void outgoing.writeHead(403).end('blocked');
      const forward = request(
        { host: address, port: url.port || 80, path: url.pathname + url.search, method: incoming.method, headers: incoming.headers },
        (answer) => {
          outgoing.writeHead(answer.statusCode, answer.headers);
          answer.pipe(outgoing);
        },
      );
      forward.on('error', () => outgoing.destroy());
      incoming.pipe(forward);
    } catch {
      outgoing.writeHead(502).end();
    }
  });
  // https goes through a tunnel that the proxy only opens.
  server.on('connect', async (incoming, socket, head) => {
    socket.on('error', () => {});
    try {
      const url = new URL(`http://${incoming.url}`);
      const address = await publicAddress(url.hostname);
      if (!address) return void socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      const upstream = connect(Number(url.port || 443), address, () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
    } catch {
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
