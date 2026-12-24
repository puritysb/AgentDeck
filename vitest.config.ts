import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Lower Stream Deck's @action decorators so Node can load the mocked SDK
  // in lifecycle tests. The plugin build uses its own TypeScript compiler.
  oxc: { decorator: { legacy: true } },
  test: {
    setupFiles: ['./vitest.setup.ts'],
    include: [
      'bridge/src/__tests__/**/*.test.ts',
      'hooks/src/__tests__/**/*.test.ts',
      'shared/src/__tests__/**/*.test.ts',
      'plugin/src/__tests__/**/*.test.ts',
      'plugin-ulanzi/src/__tests__/**/*.test.ts',
      'scripts/__tests__/**/*.test.ts',
      'setup/src/__tests__/**/*.test.ts',
      'services/dot-relay/src/__tests__/**/*.test.ts',
    ],
    testTimeout: 10_000,
    // Setup hooks carry the first-use cost of native modules (27 files open an
    // ApmeStore, i.e. load better-sqlite3, inside beforeEach). On a cold
    // 4-core container that first load pushed three hooks past 10 s
    // (2026-09-28, import phase 45 s); the warm re-run took under 1 s. A
    // bounded 30 s keeps a genuine hang failing without flaking a cold runner.
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: [
        'bridge/src/**/*.ts',
        'shared/src/**/*.ts',
        'plugin/src/**/*.ts',
        'hooks/src/**/*.ts',
        'services/dot-relay/src/**/*.ts',
        // Only the unit-tested Ulanzi modules — pulling the whole package in would
        // count its many untested renderer files against the global thresholds.
        'plugin-ulanzi/src/reconnect-supervisor.ts',
        'plugin-ulanzi/src/studio-endpoint.ts',
        'plugin-ulanzi/src/raster-recovery.ts',
      ],
      exclude: [
        '**/__tests__/**',
        '**/node_modules/**',
        '**/dist/**',
      ],
      thresholds: {
        // Round down each recent master minimum minus three percentage points.
        // Sample and scope: docs/devlog/entries/2026-12-19-coverage-floor.md
        lines: 64,
        functions: 66,
        branches: 60,
        statements: 63,
      },
    },
  },
});
