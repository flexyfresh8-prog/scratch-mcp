import { ScratchProject } from '@scratchmcp/core';
import type { Session } from './tools.js';

export function createSession(opts: { projectDir?: string | null } = {}): Session {
  const dir = opts.projectDir ?? null;
  let project: ScratchProject;
  if (dir) {
    try { project = ScratchProject.open(dir); }
    catch { project = ScratchProject.create(dir); }
  } else {
    project = ScratchProject.create(undefined);
  }
  return { project, projectDir: dir, history: [], captureStage: null };
}
