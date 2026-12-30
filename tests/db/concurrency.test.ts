import { execFile } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStorage, type SnapshotDocument } from '../../src/db/index.js';

const execFileAsync = promisify(execFile);

const DB_SOURCE_FILES = ['schema.ts', 'database.ts', 'repository.ts', 'sync.ts', 'index.ts'] as const;

function transpileDbModuleToDir(outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
  symlinkSync(resolve(process.cwd(), 'node_modules'), join(outDir, 'node_modules'), 'dir');

  for (const filename of DB_SOURCE_FILES) {
    const sourcePath = resolve(process.cwd(), 'src/db', filename);
    const sourceText = readFileSync(sourcePath, 'utf8');
    const transpiled = ts.transpileModule(sourceText, {
      fileName: sourcePath,
      compilerOptions: {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      },
    });
    const outFile = join(outDir, filename.replace(/\.ts$/, '.js'));
    writeFileSync(outFile, transpiled.outputText, 'utf8');
  }
}

describe('SPEC-001 Real Multi-Process Concurrency (WAL & Snapshot Serialization)', () => {
  let tempDir: string;
  let roadmapDir: string;
  let compiledDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'nexus-board-mp-'));
    roadmapDir = join(tempDir, '.agent-roadmap');
    compiledDir = join(tempDir, 'compiled');
    transpileDbModuleToDir(compiledDir);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('Critical #1 & #2: handles 4 parallel OS processes opening DB, mutating tasks, and exporting snapshot.json with zero SQLITE_BUSY, zero lost updates, and zero false log wipes', async () => {
    const workerCount = 4;
    const iterationsPerWorker = 6;

    const setup = openStorage(roadmapDir, { currentGitBranch: 'main' });
    setup.repo.upsertRoadmap({
      projectName: 'Multi-Process Stress',
      phases: [
        {
          id: 'p-1',
          title: 'Parallel Phase',
          tasks: Array.from({ length: workerCount }, (_, idx) => ({
            id: `t-${idx}`,
            title: `Worker Task ${idx}`,
            sortOrder: idx,
          })),
        },
      ],
    });
    setup.close();

    const workerScript = join(compiledDir, 'worker.mjs');
    const storageModuleUrl = `file://${join(compiledDir, 'index.js')}`;
    writeFileSync(
      workerScript,
      `
import { openStorage } from ${JSON.stringify(storageModuleUrl)};

const [roadmapDir, workerIdStr, iterationsStr] = process.argv.slice(2);
const workerId = Number(workerIdStr);
const iterations = Number(iterationsStr);
const taskId = 't-' + workerId;
const agentId = 'agent-' + workerId;

const storage = openStorage(roadmapDir);
try {
  for (let i = 0; i < iterations; i++) {
    storage.repo.updateTask({
      taskId,
      status: i === iterations - 1 ? 'done' : 'in_progress',
      agentId,
      agentName: 'Worker ' + workerId,
      note: 'step-' + i,
    });
    storage.repo.getCompactRoadmap();
  }
} finally {
  storage.close();
}
`,
      'utf8',
    );

    await Promise.all(
      Array.from({ length: workerCount }, (_, workerId) =>
        execFileAsync(process.execPath, [
          workerScript,
          roadmapDir,
          String(workerId),
          String(iterationsPerWorker),
        ]),
      ),
    );

    const verifier = openStorage(roadmapDir);
    try {
      const state = verifier.repo.getFullDashboardState();
      expect(state.tasks).toHaveLength(workerCount);
      expect(state.tasks.every((t) => t.status === 'done')).toBe(true);
      expect(state.agents).toHaveLength(workerCount);

      for (let workerId = 0; workerId < workerCount; workerId += 1) {
        const detail = verifier.repo.getTaskDetail(`t-${workerId}`);
        expect(detail.logs).toHaveLength(iterationsPerWorker);
      }

      const snapshotOnDisk = JSON.parse(
        readFileSync(verifier.sync.snapshotPath, 'utf8'),
      ) as SnapshotDocument;
      expect(snapshotOnDisk.tasks).toHaveLength(workerCount);
      expect(snapshotOnDisk.tasks.every((t) => t.status === 'done')).toBe(true);
    } finally {
      verifier.close();
    }
  }, 20000);
});
