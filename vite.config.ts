import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Relative paths, so it works at the root of a domain and under a sub-path such as /inframe/.
// One page, index.html: the instructions and the bookmark. The tool itself is meet.js (vite.meet.config.ts).
export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: { index: fileURLToPath(new URL('./index.html', import.meta.url)) },
    },
  },
});
