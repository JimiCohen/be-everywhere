import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../../../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

describe('D-159 the release step adds to the database and never removes', () => {
  const script = read('scripts/postonce-release-schema.sh');

  it('D-159: Fly runs the add-only step, not a bare schema push', () => {
    expect(read('fly.toml')).toContain(
      'release_command = "sh scripts/postonce-release-schema.sh"'
    );
  });

  it('D-159: it never passes the flag that accepts data loss', () => {
    expect(script).not.toContain('accept-data-loss');
  });

  it('D-159: it stops with a failure before a drop, rename or rewrite', () => {
    for (const word of ['DROP ', 'TRUNCATE', 'DELETE ', 'RENAME ', 'ALTER COLUMN']) {
      expect(script).toContain(word);
    }
    const refused = script.indexOf('REFUSED');
    const stop = script.indexOf('exit 1', refused);
    expect(refused).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(refused);
    expect(stop).toBeLessThan(script.indexOf('db execute'));
  });

  it('D-159: the image holds the script, since the release step runs inside it', () => {
    expect(read('Dockerfile.fly')).toContain('COPY . /app');
  });
});
