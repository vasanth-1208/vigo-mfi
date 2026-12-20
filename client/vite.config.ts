import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * Generates a build-time precache manifest inside dist/sw.js containing
 * every Vite-hashed JS/CSS chunk, HTML, and static asset so the entire PWA
 * loads cleanly offline even without visiting every page first.
 */
function pwaPrecacheManifestPlugin(): Plugin {
  return {
    name: 'athiveera-pwa-precache',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(import.meta.dirname, 'dist');
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const assets: string[] = ['/'];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else {
            const rel = '/' + path.relative(distDir, full).replace(/\\/g, '/');
            if (rel === '/sw.js' || rel === '/_redirects' || rel === '/_headers' || rel.endsWith('.map')) continue;
            assets.push(rel);
          }
        }
      };
      walk(distDir);

      const uniqueAssets = Array.from(new Set(assets));
      const hash = crypto
        .createHash('md5')
        .update(uniqueAssets.join('|'))
        .digest('hex')
        .slice(0, 10);

      let swCode = fs.readFileSync(swPath, 'utf-8');
      swCode = swCode.replace('__CACHE_VERSION__', `athiveera-mfi-${hash}`);
      swCode = swCode.replace('["__PRECACHE_ASSETS__"]', JSON.stringify(uniqueAssets, null, 2));
      fs.writeFileSync(swPath, swCode, 'utf-8');
    }
  };
}

export default defineConfig({
  plugins: [react(), pwaPrecacheManifestPlugin()],
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET || 'http://127.0.0.1:5000',
        changeOrigin: true
      }
    }
  },
  build: {
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      output: {
        codeSplitting: {
          minSize: 20000,
          groups: [
            {
              name: 'react-vendor',
              test: /[/\\]node_modules[/\\](react|react-dom|react-router|react-router-dom|scheduler)[/\\]/,
              priority: 30
            },
            {
              name: 'export-vendor',
              test: /[/\\]node_modules[/\\](jspdf|html2canvas|html2canvas-pro|xlsx|dompurify|canvg)[/\\]/,
              priority: 25
            },
            {
              name: 'ui-vendor',
              test: /[/\\]node_modules[/\\](@tanstack|lucide-react)[/\\]/,
              priority: 20
            },
            {
              name: 'vendor',
              test: /[/\\]node_modules[/\\]/,
              priority: 10
            }
          ]
        }
      }
    }
  }
});
