/**
 * Answers requests whose path cannot be decoded (`/tasks/%ff`, `/%E2%82`) with 400 before Next.js
 * sees them. Loaded with `node --import` by the web unit, in production and on a test server.
 *
 * Next.js throws on such a path before the proxy and the app run, fails to render its 400 page and
 * ends with a bare 500 "Internal Server Error", without the site's security headers. Only the path
 * matters: a query such as `?text=%ff` is decoded leniently and reaches the app.
 */
import http from 'node:http';

/** Whether the path of a request target (`/a/b?c`) is valid percent-encoding. */
export function decodablePath(url: string | undefined): boolean {
  const path = (url ?? '/').split(/[?#]/, 1)[0]!;
  try {
    decodeURIComponent(path);
    return true;
  } catch {
    return false;
  }
}

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
  if (event === 'request') {
    const [req, res] = args as [http.IncomingMessage, http.ServerResponse];
    if (!decodablePath(req.url)) {
      res.writeHead(400, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      });
      res.end('Bad request: the address is not valid.\n');
      return true;
    }
  }
  return emit.call(this, event, ...args);
} as typeof emit;
