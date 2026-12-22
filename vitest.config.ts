import { defineConfig } from 'vitest/config';

const shared = {
  environment: 'node' as const,
  setupFiles: ['test/setup.ts'],
  globalSetup: ['vitest.global-setup.ts'],
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          ...shared,
          include: ['test/**/*.test.ts'],
          exclude: [
            'test/store/lock-mechanics.test.ts',
            'test/store/lock-interleavings.test.ts',
            'test/store/lock-stress.test.ts',
            'test/store/liveness.test.ts',
            'test/store/probe.test.ts',
          ],
          sequence: { groupOrder: 0 },
        },
      },
      {
        test: {
          name: 'lock',
          ...shared,
          include: [
            'test/store/lock-mechanics.test.ts',
            'test/store/lock-interleavings.test.ts',
            'test/store/lock-stress.test.ts',
            'test/store/liveness.test.ts',
            'test/store/probe.test.ts',
          ],
          testTimeout: 30_000,
          hookTimeout: 30_000,
          fileParallelism: false,
          maxWorkers: 1,
          sequence: { groupOrder: 1, concurrent: false },
        },
      },
    ],
  },
});
