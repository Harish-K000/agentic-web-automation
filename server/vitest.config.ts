import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: '.',
    include: [
      'test/**/*.test.ts',
      'src/browser-agent/**/*.test.ts',
      'src/local-runner/**/*.test.ts',
    ],
  },
});
