import { describe, expect, it } from 'vitest';
import { Rooms, WEB_ROOM, isRoomId } from '../src/rooms.js';

const rng = () => 0.5;
const MIN = 60 * 1000;

describe('Rooms', () => {
  it('creates rooms lazily and returns same table', () => {
    const rooms = new Rooms(rng);
    expect(rooms.has('dc:a')).toBe(false);
    const t = rooms.get('dc:a');
    expect(rooms.has('dc:a')).toBe(true);
    expect(rooms.get('dc:a')).toBe(t);
  });

  it('rooms are isolated', () => {
    const rooms = new Rooms(rng);
    const a = rooms.get('dc:a');
    const b = rooms.get('dc:b');
    a.hello('x');
    expect(a.sit('x', 0, 'X')).toBeNull();
    expect(a.messageFor('x').seats[0]?.name).toBe('X');
    expect(b.messageFor('x').seats[0]).toBeNull();
  });

  it('sweep deletes idle dc rooms after 30 min, keeps web and active rooms', () => {
    let now = 0;
    const rooms = new Rooms(rng, () => now);
    rooms.get(WEB_ROOM);
    rooms.get('dc:idle');
    rooms.get('dc:busy').hello('h');
    now = 29 * MIN;
    expect(rooms.sweep()).toEqual([]);
    now = 31 * MIN;
    expect(rooms.sweep()).toEqual(['dc:idle']);
    expect(rooms.has('dc:idle')).toBe(false);
    expect(rooms.has(WEB_ROOM)).toBe(true);
    expect(rooms.has('dc:busy')).toBe(true);
    // busy room goes idle after its human leaves
    rooms.get('dc:busy').disconnect('h');
    now = 50 * MIN;
    expect(rooms.sweep()).toEqual([]);
    now = 62 * MIN;
    expect(rooms.sweep()).toEqual(['dc:busy']);
    expect(rooms.has(WEB_ROOM)).toBe(true);
  });

  it('validates room ids', () => {
    expect(isRoomId('web')).toBe(true);
    expect(isRoomId('dc:abc_DEF-1')).toBe(true);
    for (const bad of ['', 'dc:', 'dc:a b', 'x', 5, null, 'dc:' + 'a'.repeat(101)]) expect(isRoomId(bad)).toBe(false);
  });

  it('sweep keeps a room that still has any live socket', () => {
    let now = 0;
    const rooms = new Rooms(rng, () => now);
    rooms.get('dc:lurk');
    now = 40 * MIN;
    expect(rooms.sweep((id) => id === 'dc:lurk')).toEqual([]);
    now = 80 * MIN;
    expect(rooms.sweep((id) => id === 'dc:lurk')).toEqual([]);
    expect(rooms.sweep(() => false)).toEqual([]); // idle clock restarted by the live-socket sweep
    now = 111 * MIN;
    expect(rooms.sweep(() => false)).toEqual(['dc:lurk']);
  });
});
