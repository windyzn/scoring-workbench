import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

// Two pages from one build, sharing the scoring engine and association data:
//   /scoring-workbench/          the workbench (index.html)
//   /scoring-workbench/compare/  Version Compare (compare/index.html)
export default defineConfig({
  plugins: [react()],
  base: '/scoring-workbench/',
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        compare: fileURLToPath(new URL('./compare/index.html', import.meta.url)),
      },
    },
  },
})
