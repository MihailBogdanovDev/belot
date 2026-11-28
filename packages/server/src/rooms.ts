import type { Rng } from '@belot/engine';
import { Table } from './table.js';

export const WEB_ROOM = 'web';
export const ROOM_IDLE_MS = 30 * 60 * 1000;

export function isRoomId(x: unknown): x is string {
  return typeof x === 'string' && (x === WEB_ROOM || /^dc:[A-Za-z0-9_-]{1,100}$/.test(x));
}

export class Rooms {
  private tables = new Map<string, Table>();
  private active = new Map<string, number>();

  constructor(
    private rng: Rng,
    private now: () => number = Date.now,
  ) {}

  get(roomId: string): Table {
    let t = this.tables.get(roomId);
    if (!t) {
      t = new Table(this.rng);
      this.tables.set(roomId, t);
    }
    if (!this.active.has(roomId)) this.active.set(roomId, this.now());
    return t;
  }

  touch(roomId: string): void {
    if (this.tables.has(roomId)) this.active.set(roomId, this.now());
  }

  has(roomId: string): boolean {
    return this.tables.has(roomId);
  }

  /** Deletes dc:* rooms with no connected humans for longer than 30 minutes. */
  sweep(hasSockets: (roomId: string) => boolean = () => false): string[] {
    const now = this.now();
    const deleted: string[] = [];
    for (const [id, table] of this.tables) {
      if (id === WEB_ROOM) continue;
      if (table.hasConnectedHumans() || hasSockets(id)) {
        this.active.set(id, now);
        continue;
      }
      if (now - (this.active.get(id) ?? now) > ROOM_IDLE_MS) {
        this.tables.delete(id);
        this.active.delete(id);
        deleted.push(id);
      }
    }
    return deleted;
  }
}
