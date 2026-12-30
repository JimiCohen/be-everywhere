import { describe } from 'vitest';
import { publishingStoreContract } from '../store.contract';
import { MemoryPublishingStore, newTarget } from './memory.store';

describe('PublishingStore contract: in-memory test double', () => {
  let n = 0;
  publishingStoreContract(async () => {
    const store = new MemoryPublishingStore();
    return {
      store,
      orgId: 'org_1',
      seed: async (p = {}) => {
        const id = `m${++n}`;
        store.add(newTarget({ id, integrationId: 'int_1', dueAt: new Date('2027-01-15T08:59:00Z'), ...p }));
        return id;
      },
      transitions: async (id) => store.transitions.filter((t) => t.targetId === id),
      attempts: async (id) => store.attempts.filter((a) => a.targetId === id),
      alertCount: async (prefix) => store.alerts.filter((a) => a.dedupeKey.startsWith(prefix)).length,
    };
  });
});
