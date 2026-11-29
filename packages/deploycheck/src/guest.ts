/**
 * A guest player of the live rooms, as the room page drives them: forms to create and join, JSON
 * actions, and the room's event stream. Each guest has a token of its own, sent as the guest
 * cookie the site would have set.
 */
import { randomBytes } from 'node:crypto';
import { assert, postForm, postJson, request, type Reply, type Site } from './harness.ts';

export const guestCookieName = (site: Site) => (site.publicUrl.protocol === 'https:' ? '__Host-vc_guest' : 'vc_guest');

export class Guest {
  readonly site: Site;
  readonly name: string;
  token = randomBytes(32).toString('base64url');

  constructor(site: Site, name: string) {
    this.site = site;
    this.name = name;
  }

  get cookie(): string {
    return `${guestCookieName(this.site)}=${this.token}`;
  }

  /** A form post with this guest's cookie; the reply is the site's redirect. */
  form(path: string, fields: Record<string, string>, origin: boolean | string = true): Promise<Reply> {
    return postForm(this.site, path, fields, { origin, headers: { cookie: this.cookie } });
  }

  act(code: string, action: string, body: object = {}, origin: boolean | string = true): Promise<Reply> {
    return postJson(this.site, `/api/rooms/${code}/${action}`, body, { origin, headers: { cookie: this.cookie } });
  }

  view(code: string): Promise<Reply> {
    return request(this.site, `/api/rooms/${code}`, { headers: { cookie: this.cookie } });
  }

  /** Creates a room; returns its code. */
  async create(rounds = 1, level = '1'): Promise<string> {
    const reply = await this.form('/api/rooms', { name: this.name, rounds: String(rounds), level });
    assert(reply.status === 303, `creating a room: HTTP ${reply.status}`);
    const to = new URL(reply.headers.get('location') ?? '/', this.site.url);
    const code = /^\/rooms\/([a-z0-9]+)$/.exec(to.pathname)?.[1];
    assert(code, `creating a room led to ${to.pathname}${to.search}${to.search.includes('rate') ? ' (rate limited: wait a few minutes)' : ''}`);
    return code;
  }

  async join(code: string): Promise<void> {
    const reply = await this.form(`/api/rooms/${code}/join`, { name: this.name });
    assert(reply.status === 303, `joining: HTTP ${reply.status}`);
    const to = new URL(reply.headers.get('location') ?? '/', this.site.url);
    assert(to.pathname === `/rooms/${code}` && !to.search, `joining led to ${to.pathname}${to.search}`);
  }
}

/** One Server-Sent Events stream, read in the background; `next` waits for a message that matches. */
export class EventStream {
  private readonly abort = new AbortController();
  private readonly messages: { event: string; data: string; at: number }[] = [];
  private waiters: (() => void)[] = [];
  status = 0;
  contentType = '';
  ended?: string;
  readonly opened: Promise<void>;

  constructor(site: Site, path: string, headers: Record<string, string>) {
    let opened!: () => void;
    this.opened = new Promise((r) => (opened = r));
    void (async () => {
      try {
        const res = await fetch(new URL(path, site.url), { headers, signal: this.abort.signal });
        this.status = res.status;
        this.contentType = res.headers.get('content-type') ?? '';
        opened();
        if (!res.ok || !res.body) return;
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
          let end: number;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            let event = 'message';
            const data: string[] = [];
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
            }
            if (data.length) this.messages.push({ event, data: data.join('\n'), at: Date.now() });
            this.wake();
          }
        }
        this.ended = 'closed by the server';
      } catch (err) {
        this.ended = (err as Error).name === 'AbortError' ? 'closed' : (err as Error).message;
        opened();
      }
      this.wake();
    })();
  }

  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  /** The first message (from the start of the stream) that `match` accepts, within `ms`. */
  async next<T>(match: (view: any, event: string) => T | undefined, ms: number): Promise<T> {
    const until = Date.now() + ms;
    let seen = 0;
    for (;;) {
      for (; seen < this.messages.length; seen++) {
        const m = this.messages[seen]!;
        let parsed: unknown;
        try {
          parsed = JSON.parse(m.data);
        } catch {
          continue;
        }
        const found = match(parsed, m.event);
        if (found !== undefined) return found;
      }
      if (this.ended) throw new Error(`event stream ${this.ended} before the expected message`);
      const left = until - Date.now();
      if (left <= 0) throw new Error(`no matching message on the event stream within ${ms} ms (${this.messages.length} received)`);
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }

  get count(): number {
    return this.messages.length;
  }

  close(): void {
    this.abort.abort();
  }
}

/**
 * The one room a run of the checks makes, with its host and a second member. The site lets an
 * address make five rooms at once and then one every three minutes, so the checks share one: a
 * few runs in a row still work, and the players' own allowance is left alone.
 */
let shared: Promise<{ code: string; host: Guest; member: Guest }> | undefined;

export function sharedRoom(site: Site): Promise<{ code: string; host: Guest; member: Guest }> {
  shared ??= (async () => {
    const host = new Guest(site, `check-${Date.now().toString(36).slice(-6)}`);
    const member = new Guest(site, `${host.name}-b`);
    const code = await host.create(1, '1');
    await member.join(code);
    return { code, host, member };
  })();
  // A failed attempt is not kept: the next check tries again.
  shared.catch(() => (shared = undefined));
  return shared;
}

/** Both members leave the shared room, if one was made. */
export async function leaveSharedRoom(): Promise<void> {
  const room = await shared?.catch(() => undefined);
  if (!room) return;
  await Promise.allSettled([room.host.act(room.code, 'leave'), room.member.act(room.code, 'leave')]);
}
