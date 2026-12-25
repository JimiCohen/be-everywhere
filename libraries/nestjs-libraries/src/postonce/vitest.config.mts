import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

const root = resolve(import.meta.dirname, '../../../..');

export default defineConfig({
  root,
  resolve: {
    alias: {
      '@gitroom/nestjs-libraries': resolve(root, 'libraries/nestjs-libraries/src'),
      '@gitroom/helpers': resolve(root, 'libraries/helpers/src'),
      '@gitroom/react': resolve(root, 'libraries/react-shared-libraries/src'),
      '@gitroom/frontend': resolve(root, 'apps/frontend/src'),
      '@gitroom/orchestrator': resolve(root, 'apps/orchestrator/src'),
      '@gitroom/backend': resolve(root, 'apps/backend/src'),
    },
  },
  // The root tsconfig keeps JSX for Next; component tests compile it here
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    include: [
      'libraries/nestjs-libraries/src/postonce/**/*.test.ts',
      'apps/frontend/src/components/postonce/**/*.test.{ts,tsx}',
    ],
    environment: 'node',
  },
});
