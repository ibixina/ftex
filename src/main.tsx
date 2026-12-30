import React from 'react';
import ReactDOM from 'react-dom/client';
import 'katex/dist/katex.min.css';
import './styles.css';
import { App } from './App';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import texWorkerUrl from '@siglum/engine/worker?url';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Register Offline-First Service Worker and proactively precache all app bundles + workers
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker
    .register('./sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => {
      const assetUrls = new Set<string>([
        window.location.href.split('#')[0],
        new URL('./index.html', window.location.href).href,
        new URL(pdfWorkerUrl, window.location.href).href,
        new URL(texWorkerUrl, window.location.href).href,
      ]);
      for (const el of document.querySelectorAll('script[src], link[rel="stylesheet"][href], link[rel="modulepreload"][href]')) {
        const attr = el.getAttribute('src') || el.getAttribute('href');
        if (attr) assetUrls.add(new URL(attr, window.location.href).href);
      }
      reg.active?.postMessage({
        type: 'PRECACHE_URLS',
        urls: Array.from(assetUrls),
      });
    })
    .catch(() => {
      // Service worker registration is best-effort
    });
}

