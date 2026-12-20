import { createReadStream, existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { injectProductMetadata, productMetadata } from './server/socialMetadata.mjs';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(rootDir, 'dist');
const indexPath = path.join(distDir, 'index.html');
const port = Number(process.env.PORT || 80);
const apiUrl = (process.env.INTERNAL_API_BASE_URL || process.env.VITE_API_BASE_URL || 'https://optyshop-frontend.hmstech.org/api')
  .replace(/\/+$/, '');
const siteUrl = (process.env.PUBLIC_SITE_URL || 'https://optyshops.it').replace(/\/+$/, '');
const assetOrigin = (process.env.PUBLIC_ASSET_ORIGIN || new URL(apiUrl).origin).replace(/\/+$/, '');

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const productPath = (pathname) => {
  const match = pathname.match(/^\/(?:shop\/)?product\/([^/]+)\/?$/i);
  return match ? decodeURIComponent(match[1]) : null;
};

const fetchProduct = async (slug) => {
  const encoded = encodeURIComponent(slug);
  const isId = /^\d+$/.test(slug);
  const endpoint = isId ? `${apiUrl}/products/${encoded}` : `${apiUrl}/products/slug/${encoded}`;
  const response = await fetch(endpoint, { headers: { accept: 'application/json' } });
  if (!response.ok) return null;
  const payload = await response.json();
  return payload?.data?.product || payload?.data || payload?.product || null;
};

const sendHtml = (res, html, statusCode = 200) => {
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=300, s-maxage=300',
  });
  res.end(html);
};

const serveStatic = async (pathname, res) => {
  const requestedPath = path.normalize(path.join(distDir, pathname));
  if (!requestedPath.startsWith(distDir) || !existsSync(requestedPath)) return false;
  const file = await stat(requestedPath);
  if (!file.isFile()) return false;
  const extension = path.extname(requestedPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': contentTypes[extension] || 'application/octet-stream',
    'Cache-Control': extension ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
  });
  createReadStream(requestedPath).pipe(res);
  return true;
};

createServer(async (req, res) => {
  const requestUrl = new URL(req.url || '/', siteUrl);
  const pathname = requestUrl.pathname;

  // Blog content remains in the repository/API but is deliberately unavailable publicly.
  if (/^\/blog(?:\/|$)/i.test(pathname)) {
    res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  const slug = productPath(pathname);
  if (slug) {
    const indexHtml = await readFile(indexPath, 'utf8');
    try {
      const product = await fetchProduct(slug);
      if (product) {
        const metadata = productMetadata(product, { siteUrl, apiUrl, assetOrigin, slug });
        sendHtml(res, injectProductMetadata(indexHtml, metadata));
        return;
      }
    } catch (error) {
      console.error(`Unable to load share metadata for product ${slug}:`, error.message);
    }
    sendHtml(res, indexHtml);
    return;
  }

  if (await serveStatic(pathname, res)) return;
  sendHtml(res, await readFile(indexPath, 'utf8'));
}).listen(port, () => {
  console.log(`OPTYSHOPS storefront server listening on port ${port}`);
});
