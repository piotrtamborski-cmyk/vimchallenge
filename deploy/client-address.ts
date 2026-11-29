/**
 * The visitor's address for a web app with no proxy in front (a test server on a home network).
 * Loaded before Next.js with `node --import`, it writes the address of the connection into
 * `x-vc-client-address` on every request, replacing anything the visitor sent under that name;
 * the unit then sets `CLIENT_IP_HEADER=x-vc-client-address`.
 *
 * Without it the rate limits would use `X-Forwarded-For`, which Next.js fills in from the
 * connection only when the request has none, so anyone could send their own and get a fresh
 * allowance with every request. Behind Cloudflare this is not needed: the tunnel overwrites
 * `cf-connecting-ip`, which production uses.
 */
import http from 'node:http';

export const CLIENT_ADDRESS_HEADER = 'x-vc-client-address';

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
  if (event === 'request') {
    const req = args[0] as http.IncomingMessage;
    req.headers[CLIENT_ADDRESS_HEADER] = req.socket.remoteAddress ?? '';
  }
  return emit.call(this, event, ...args);
} as typeof emit;
