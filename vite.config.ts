import { execSync } from 'node:child_process';
import { defineConfig } from 'vitest/config';

function commit(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'local';
  }
}

export default defineConfig({
  // Relative paths, so the site works under any GitHub Pages project path
  base: './',
  define: {
    __BUILD_COMMIT__: JSON.stringify(commit()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString().slice(0, 16).replace('T', ' ')),
  },
  test: { include: ['test/**/*.test.ts'] },
  build: {
    target: 'es2022',
    // Errors are read on the iPad without dev tools, so stack traces must name real functions
    minify: false,
    sourcemap: true,
  },
});
