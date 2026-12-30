import type { DatabaseSync } from 'node:sqlite';
import { openSqliteDatabase } from './database.js';
import { RoadmapRepository } from './repository.js';
import { SnapshotSync } from './sync.js';

export interface OpenStorageOptions {
  currentGitBranch?: string | null;
  getCurrentGitBranch?: () => string | null;
}

export interface StorageInstance {
  readonly roadmapDir: string;
  readonly db: DatabaseSync;
  readonly repo: RoadmapRepository;
  readonly sync: SnapshotSync;
  close(): void;
}

export function openStorage(
  roadmapDir: string,
  options: OpenStorageOptions = {},
): StorageInstance {
  const db = openSqliteDatabase(roadmapDir);

  let syncInstance: SnapshotSync | undefined;

  const repo = new RoadmapRepository(db, {
    beforeOperation: () => {
      syncInstance?.hydrateFromSnapshotIfChanged();
    },
    afterMutation: () => {
      const resolvedBranch = options.getCurrentGitBranch
        ? options.getCurrentGitBranch()
        : undefined;
      syncInstance?.exportArtifacts(
        resolvedBranch !== undefined ? { gitBranch: resolvedBranch } : {},
      );
    },
  });

  const sync = new SnapshotSync(db, repo, roadmapDir);
  syncInstance = sync;

  // Hydrate immediately if snapshot.json already exists on disk (e.g. fresh clone / branch switch)
  const hydrated = sync.hydrateFromSnapshotIfChanged();

  // Only seed static initial branch when no snapshot branch was hydrated and DB has none yet
  if (
    !hydrated.hydrated &&
    options.currentGitBranch !== undefined &&
    options.currentGitBranch !== null &&
    repo.getMeta('last_git_branch') === null
  ) {
    repo.setMeta('last_git_branch', options.currentGitBranch);
  }

  return {
    roadmapDir,
    db,
    repo,
    sync,
    close: () => {
      db.close();
    },
  };
}

export * from './schema.js';
export * from './database.js';
export * from './repository.js';
export * from './sync.js';
