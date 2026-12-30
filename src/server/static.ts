import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { extname, isAbsolute, relative, resolve } from 'node:path';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const FALLBACK_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nexus Board — Local Control Plane</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 2rem; }
    .card { max-width: 560px; margin: 3rem auto; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 1.5rem; }
    h1 { margin: 0 0 0.75rem; font-size: 1.25rem; }
    code { background: #0f172a; padding: 0.15rem 0.4rem; border-radius: 4px; font-size: 0.9rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Nexus Board API Server is running</h1>
    <p>Local Control Plane endpoints are active at <code>/api/state</code> and <code>/api/events</code>.</p>
    <p>Build the React Dashboard UI (<code>dist/public/index.html</code>) to view the Live Architecture Radar.</p>
  </div>
</body>
</html>
`;

function isContainedInDir(rootDir: string, candidatePath: string): boolean {
  const rel = relative(rootDir, candidatePath);
  return rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel);
}

function sendJsonError(
  res: ServerResponse,
  statusCode: number,
  error: string,
  message: string,
  isHead: boolean,
): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  const body = JSON.stringify({ error, message });
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body, 'utf8'),
    'x-content-type-options': 'nosniff',
  });
  res.end(isHead ? undefined : body);
}

function sendFallbackHtml(res: ServerResponse, isHead: boolean): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(FALLBACK_HTML, 'utf8'),
    'x-content-type-options': 'nosniff',
  });
  res.end(isHead ? undefined : FALLBACK_HTML);
}

function sendStaticFile(res: ServerResponse, filePath: string, fileSize: number, isHead: boolean): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  if (isHead) {
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': fileSize,
      'x-content-type-options': 'nosniff',
    });
    res.end();
    return;
  }
  const content = readFileSync(filePath);
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': content.length,
    'x-content-type-options': 'nosniff',
  });
  res.end(content);
}

export function serveStaticAsset(
  rawPathname: string,
  publicDir: string,
  res: ServerResponse,
  isHead = false,
): void {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPathname);
  } catch {
    sendJsonError(res, 400, 'BadRequest', 'Malformed URI path', isHead);
    return;
  }

  // Block raw traversal patterns, NUL bytes, and backslashes immediately
  if (
    decodedPath.includes('\0') ||
    decodedPath.includes('\\') ||
    decodedPath.split('/').some((segment) => segment === '..')
  ) {
    sendJsonError(res, 403, 'Forbidden', 'Path traversal is not allowed', isHead);
    return;
  }

  const normalizedRoot = resolve(publicDir);
  if (!existsSync(normalizedRoot)) {
    sendFallbackHtml(res, isHead);
    return;
  }

  try {
    const realRoot = realpathSync(normalizedRoot);
    const relativeRequest = decodedPath.replace(/^\/+/, '');
    const requestedPath = resolve(realRoot, relativeRequest || 'index.html');

    if (!isContainedInDir(realRoot, requestedPath)) {
      sendJsonError(res, 403, 'Forbidden', 'Path escapes public root', isHead);
      return;
    }

    if (existsSync(requestedPath)) {
      const realTarget = realpathSync(requestedPath);
      if (!isContainedInDir(realRoot, realTarget)) {
        sendJsonError(res, 403, 'Forbidden', 'Symlink escapes public root', isHead);
        return;
      }

      const stat = statSync(realTarget);
      if (stat.isFile()) {
        sendStaticFile(res, realTarget, stat.size, isHead);
        return;
      }
    }

    // If request looks like a specific asset file (has extension) and wasn't found -> 404
    if (extname(relativeRequest).length > 0 && relativeRequest !== 'index.html') {
      sendJsonError(res, 404, 'NotFound', 'Static asset not found', isHead);
      return;
    }

    // SPA fallback to index.html
    const indexHtmlPath = resolve(realRoot, 'index.html');
    if (existsSync(indexHtmlPath)) {
      const realIndex = realpathSync(indexHtmlPath);
      const indexStat = statSync(realIndex);
      if (isContainedInDir(realRoot, realIndex) && indexStat.isFile()) {
        sendStaticFile(res, realIndex, indexStat.size, isHead);
        return;
      }
    }

    sendFallbackHtml(res, isHead);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String(error.code)
        : '';
    if (code === 'ENOENT') {
      sendJsonError(res, 404, 'NotFound', 'Static asset not found', isHead);
      return;
    }
    if (code === 'EACCES' || code === 'EPERM') {
      sendJsonError(res, 403, 'Forbidden', 'Permission denied reading static asset', isHead);
      return;
    }
    sendJsonError(res, 500, 'InternalServerError', 'Failed to serve static asset', isHead);
  }
}
