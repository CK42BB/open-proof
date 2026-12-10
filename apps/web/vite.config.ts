// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import sharp from 'sharp';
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
      id: '/',
      scope: '/',
      categories: ['productivity', 'business'],
      icons: [
        { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      shortcuts: [
        { name: 'My reviews', url: '/reviews' },
        { name: 'Search', url: '/search' },
      ],
    },
    null,
    2,
  );
  // PNG icons for install prompts and home screens that don't take SVG (iOS, older Android).
  // Maskable: the glyph inside the central 80% safe zone on a full-bleed brand square.
  const maskable = icon
    .replace('viewBox="-2 -2 28 28"', 'viewBox="-5 -5 34 34"')
    .replace(
      /<rect x="-2" y="-2" width="28" height="28" rx="6"/,
      '<rect x="-5" y="-5" width="34" height="34" rx="0"',
    );
  const png = (svg: string, px: number) =>
    sharp(Buffer.from(svg), { density: 72 * (px / 24) })
      .resize(px, px)
      .png()
      .toBuffer();
  const pngs = () =>
    Promise.all([
      png(icon, 192).then((b) => ['icon-192.png', b] as const),
      png(icon, 512).then((b) => ['icon-512.png', b] as const),
      png(maskable, 512).then((b) => ['icon-maskable-512.png', b] as const),
      png(maskable, 180).then((b) => ['apple-touch-icon.png', b] as const),
    ]);
  let cached: ReturnType<typeof pngs> | null = null;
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
        const name = req.url?.slice(1);
        if (name?.endsWith('.png'))
          return void (cached ??= pngs()).then((all) => {
            const hit = all.find(([n]) => n === name);
            if (!hit) return next();
            res.setHeader('content-type', 'image/png');
            res.end(hit[1]);
          });
        if (req.url === '/manifest.webmanifest')
          return (res.setHeader('content-type', 'application/manifest+json'), res.end(manifest));
        next();
      });
    },
    async generateBundle() {
      for (const [fileName, source] of await (cached ??= pngs()))
        this.emitFile({ type: 'asset', fileName, source });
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
