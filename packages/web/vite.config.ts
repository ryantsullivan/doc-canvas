import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // The page is served from a folder (`PAGE_PATH`), beside the pages of other canvases.
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    // Everything the page needs ships with the plugin: fonts and icons are inlined or bundled.
    assetsInlineLimit: 0,
  },
  server: { host: '127.0.0.1' },
});
