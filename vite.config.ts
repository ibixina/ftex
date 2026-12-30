import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

function precacheManifestPlugin(): Plugin {
  return {
    name: 'ftex-precache-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const urls = new Set<string>([
        './',
        './index.html',
        './favicon.svg',
        './manifest.webmanifest',
      ]);
      for (const fileName of Object.keys(bundle)) {
        // Precache all JS, MJS, CSS, and WOFF2 fonts (skip legacy .ttf/.woff duplicates to stay fast & lean)
        if (/\.(js|mjs|css|woff2|svg|html)$/.test(fileName)) {
          urls.add('./' + fileName);
        }
      }
      this.emitFile({
        type: 'asset',
        fileName: 'precache-manifest.json',
        source: JSON.stringify({ version: Date.now(), urls: Array.from(urls) }, null, 2),
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), precacheManifestPlugin()],
  resolve: {
    alias: {
      'blake3-wasm/browser.js': fileURLToPath(
        new URL('./src/shims/blake3-disabled.ts', import.meta.url),
      ),
    },
    dedupe: ['@siglum/filesystem', 'yjs'],
  },
  build: {
    target: 'esnext',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: {
          codemirror: [
            '@codemirror/state',
            '@codemirror/view',
            '@codemirror/language',
            '@codemirror/commands',
            '@codemirror/autocomplete',
            '@codemirror/lint',
            '@codemirror/search',
            '@lezer/highlight',
          ],
          katex: ['katex'],
          pdfjs: ['pdfjs-dist'],
          collab: ['yjs', 'y-codemirror.next', 'trystero'],
        },
      },
    },
  },
  define: {
    global: 'globalThis',
  },
  optimizeDeps: {
    exclude: ['@siglum/engine'],
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  preview: {
    port: 4173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
});
