/**
 * How many room event streams may be open at once: per client address, per room, and in all.
 * Every open stream holds memory in this process (about 0.1 MB) and is sent the room on every
 * change, so without a cap one client could open thousands and run the web app out of memory.
 */

export interface StreamCaps {
  /** Streams of one client address; a class behind one address needs one per player. */
  perClient: number;
  /** Streams watching one room: its 8 players with a few tabs each, and some onlookers. */
  perRoom: number;
  /** Streams in this process. */
  total: number;
}

export type StreamPlace = { release: () => void } | { full: 'client' | 'room' | 'total' };

export class StreamPlaces {
  readonly caps: StreamCaps;
  private readonly clients = new Map<string, number>();
  private readonly rooms = new Map<string, number>();
  private open = 0;

  constructor(caps: StreamCaps) {
    this.caps = caps;
  }

  /** A place for a stream of `client` watching `room`, or which cap is reached. `release` gives it back once. */
  take(client: string, room: string): StreamPlace {
    if (this.open >= this.caps.total) return { full: 'total' };
    if ((this.clients.get(client) ?? 0) >= this.caps.perClient) return { full: 'client' };
    if ((this.rooms.get(room) ?? 0) >= this.caps.perRoom) return { full: 'room' };
    add(this.clients, client, 1);
    add(this.rooms, room, 1);
    this.open++;
    let held = true;
    return {
      release: () => {
        if (!held) return;
        held = false;
        add(this.clients, client, -1);
        add(this.rooms, room, -1);
        this.open--;
      },
    };
  }

  /** Streams open now. */
  get size(): number {
    return this.open;
  }
}

function add(counts: Map<string, number>, key: string, by: number) {
  const n = (counts.get(key) ?? 0) + by;
  if (n > 0) counts.set(key, n);
  else counts.delete(key);
}
