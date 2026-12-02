import { defineConfig } from 'vite';
export default defineConfig({
  base: './',
  build: { outDir: 'dist', chunkSizeWarningLimit: 4000 },
  optimizeDeps: {
    include: ['scratch-vm', 'scratch-render', 'scratch-blocks', 'scratch-storage']
  }
});
