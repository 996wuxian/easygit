import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react(), {
    // The archive worker resolves this exact filename relative to its own bundle.
    name: 'preview-resources',
    apply: 'build',
    generateBundle() {
      for (const folder of ['cmaps', 'standard_fonts']) {
        const directory = 'node_modules/pdfjs-dist/' + folder;
        for (const name of readdirSync(directory)) {
          this.emitFile({
            type: 'asset', fileName: 'assets/pdf/' + folder + '/' + name,
            source: readFileSync(directory + '/' + name),
          });
        }
      }
      this.emitFile({
        type: 'asset', fileName: 'assets/libarchive.wasm',
        source: readFileSync('node_modules/libarchive.js/dist/libarchive.wasm'),
      });
    },
  }],
  optimizeDeps: { exclude: ['libarchive.js'] },
  worker: { format: 'es' },
  clearScreen: false,
  server: {
    port: 1437,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
});
