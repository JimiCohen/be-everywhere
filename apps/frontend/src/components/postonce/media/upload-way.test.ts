import { describe, expect, it } from 'vitest';
import { uploadWay } from './upload-way';

describe('D-212 how a file gets to the storage', () => {
  it('D-208 a workspace with limits always goes through the route that measures the file', () => {
    expect(uploadWay('cloudflare', true)).toBe('local');
    expect(uploadWay('local', true)).toBe('local');
  });

  it('D-212 the owner’s workspace goes as the storage wants it', () => {
    expect(uploadWay('cloudflare', false)).toBe('cloudflare');
    expect(uploadWay('local', false)).toBe('local');
  });
});
