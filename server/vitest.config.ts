import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: '.',
    include: [
      'src/browser/**/*.test.ts',
      'src/perception/**/*.test.ts',
      'src/action/**/*.test.ts',
      'src/agent/**/*.test.ts',
      'src/domain/**/*.test.ts',
      'src/llm/**/*.test.ts',
    ],
  },
});
