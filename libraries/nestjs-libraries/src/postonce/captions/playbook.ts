import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';

/**
 * The playbook text a platform's generation is driven by: the rules that apply to every platform
 * (playbooks/README.md) followed by `playbooks/<platform>.md`. A platform variant such as
 * `linkedin-page` falls back to its base file. A missing playbook is an error: no playbook, no adapter.
 */
export function loadPlaybook(platform: string, dir = playbooksDir()): string {
  const candidates = [platform, platform.split('-')[0]].map((p) => join(dir, `${p}.md`));
  const file = candidates.find((f) => existsSync(f));
  if (!file) throw new Error(`No playbook for ${platform} in ${dir}.`);
  const readme = readFileSync(join(dir, 'README.md'), 'utf8');
  const all = readme.match(/## Rules that apply to every platform[\s\S]*?(?=\n## )/)?.[0];
  if (!all) throw new Error(`${dir}/README.md has no "Rules that apply to every platform" section.`);
  return `${all.trim()}\n\n${readFileSync(file, 'utf8').trim()}`;
}

/**
 * POSTONCE_PLAYBOOKS_DIR if set; otherwise the nearest `playbooks/` above this file, so it is found
 * whichever app (backend, orchestrator) the code runs in.
 */
export function playbooksDir(env: Record<string, string | undefined> = process.env): string {
  if (env.POSTONCE_PLAYBOOKS_DIR) return resolve(env.POSTONCE_PLAYBOOKS_DIR);
  for (let d = __dirname; d !== dirname(d); d = dirname(d)) if (existsSync(join(d, 'playbooks', 'README.md'))) return join(d, 'playbooks');
  throw new Error('No playbooks/ directory found; set POSTONCE_PLAYBOOKS_DIR.');
}

/** Rule IDs defined in a playbook's tables (rows such as `| X-7 | HARD | ...`). */
export function playbookRuleIds(playbook: string): string[] {
  return Array.from(playbook.matchAll(/^\|\s*([A-Z]{1,4}-[A-Za-z0-9.-]+)\s*\|/gm), (m) => m[1]);
}
