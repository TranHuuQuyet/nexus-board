import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startWebServer, type WebServerHandle } from '../../src/server/index.js';

function getLocal(port: number, path: string): Promise<{ status: number; contentType: string; body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { connection: 'close' }, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            contentType: String(res.headers['content-type'] ?? ''),
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReq);
    req.end();
  });
}

describe('SPEC-004 Built React Dashboard Bundle Integration', () => {
  let tempDir: string | null = null;
  let server: WebServerHandle | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('AC-1: SPEC-003 startWebServer serves built dist/public/index.html and its JS/CSS assets', async () => {
    const builtPublicDir = resolve(process.cwd(), 'dist', 'public');
    expect(existsSync(join(builtPublicDir, 'index.html'))).toBe(true);

    tempDir = mkdtempSync(join(tmpdir(), 'nexus-board-web-int-'));
    server = await startWebServer({
      repoDir: tempDir,
      publicDir: builtPublicDir,
      preferredPort: 0,
    });

    const htmlRes = await getLocal(server.port, '/');
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.contentType).toContain('text/html');
    expect(htmlRes.body).toContain('<div id="root"></div>');
    expect(htmlRes.body).not.toContain('Build the React Dashboard UI');

    const scriptMatch = /src="(\/assets\/[^"]+\.js)"/.exec(htmlRes.body);
    expect(scriptMatch?.[1]).toBeDefined();

    const jsRes = await getLocal(server.port, scriptMatch![1]!);
    expect(jsRes.status).toBe(200);
    expect(jsRes.contentType).toContain('javascript');
    expect(jsRes.body.length).toBeGreaterThan(1000);

    const cssMatch = /href="(\/assets\/[^"]+\.css)"/.exec(htmlRes.body);
    expect(cssMatch?.[1]).toBeDefined();

    const cssRes = await getLocal(server.port, cssMatch![1]!);
    expect(cssRes.status).toBe(200);
    expect(cssRes.contentType).toContain('text/css');
    expect(cssRes.body.length).toBeGreaterThan(100);
  });
});
