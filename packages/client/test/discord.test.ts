import { describe, expect, it } from 'vitest';
import { apiPath, isDiscord } from '../src/discord.js';

describe('discord helpers', () => {
  it('detects discord by frame_id', () => {
    expect(isDiscord('?frame_id=1&instance_id=2')).toBe(true);
    expect(isDiscord('?slot=2')).toBe(false);
    expect(isDiscord('')).toBe(false);
  });
  it('prefixes api paths in discord', () => {
    expect(apiPath('/api/token', true)).toBe('/.proxy/api/token');
    expect(apiPath('/api/token', false)).toBe('/api/token');
  });
});
