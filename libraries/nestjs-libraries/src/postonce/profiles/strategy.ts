import raw from './strategy.json';
import type { PlatformStrategy, StrategyRule } from '../validators/types';

type StrategyFile = {
  prefixes: Record<string, string>;
  rules: Record<string, Record<string, Partial<StrategyRule>>>;
};
const file = raw as unknown as StrategyFile;

/** Playbook rules for one platform: the "all" rules with the platform's own merged over them, per rule ID. */
export function strategyFor(platform: string): PlatformStrategy {
  const all = file.rules.all ?? {};
  const own = file.rules[platform] ?? {};
  const out: PlatformStrategy = {};
  for (const id of new Set([...Object.keys(all), ...Object.keys(own)])) {
    out[id] = { ...all[id], ...own[id] } as StrategyRule;
  }
  return out;
}

/** Prefix used for limit rule IDs, e.g. "X" gives X-1 and X-F-image. */
export function rulePrefix(platform: string): string {
  return file.prefixes[platform] ?? platform.toUpperCase();
}
