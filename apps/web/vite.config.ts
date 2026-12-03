// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { brand, glyphs, product } from '@opensuite/brand';

const api = process.env[`${product.envPrefix}DEV_API`] ?? `http://localhost:${product.port}`;

/**
 * Everything brand-specific in the HTML shell (title, theme color, favicon, PWA manifest)
 * comes from the brand corpus at build time, so a rename never touches index.html.
 */
function brandShell(): Plugin {
  const color = brand.tokens.color.light;
  const icon = glyphs.proof
    .replace('stroke="currentColor"', `stroke="${color['brand-contrast']}"`)
    .replace(
      /^<svg([^>]*)>/,
      `<svg$1><rect x="-2" y="-2" width="28" height="28" rx="6" fill="${color.brand}" stroke="none"/>`,
    )
    .replace('viewBox="0 0 24 24"', 'viewBox="-2 -2 28 28"');
  const manifest = JSON.stringify(
    {
      name: product.name,
      short_name: product.noun,
      description: brand.products.proof.descriptor,
      start_url: '/',
      display: 'standalone',
      background_color: color.bg,
      theme_color: color['nav-bg'],
      icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
    },
    null,
    2,
  );
  return {
    name: 'brand-shell',
    transformIndexHtml: (html) =>
      html
        .replaceAll('%PRODUCT_NAME%', product.name)
        .replaceAll('%PRODUCT_DESCRIPTOR%', brand.products.proof.descriptor)
        .replaceAll('%THEME_COLOR%', color['nav-bg']),
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === '/icon.svg')
          return (res.setHeader('content-type', 'image/svg+xml'), res.end(icon));
        if (req.url === '/manifest.webmanifest')
          return (res.setHeader('content-type', 'application/manifest+json'), res.end(manifest));
        next();
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'icon.svg', source: icon });
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: manifest });
    },
  };
}

export default defineConfig({
  plugins: [react(), brandShell()],
  server: {
    port: 5173,
    proxy: {
      '/api/v1/ws': { target: api.replace(/^http/, 'ws'), ws: true },
      '/api': { target: api, changeOrigin: false },
      '/pdfjs': { target: api, changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
  },
});
