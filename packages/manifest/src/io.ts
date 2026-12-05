import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CODEFORGE_DIR, MANIFEST_FILE_NAME } from '@codeforge/shared';
import { ProjectManifestSchema, type ProjectManifest } from './schema.js';

export function validateManifest(data: unknown): ProjectManifest {
  return ProjectManifestSchema.parse(data);
}

export function getManifestPath(
  projectRoot: string,
  relativePath = path.join(CODEFORGE_DIR, MANIFEST_FILE_NAME),
): string {
  return path.isAbsolute(relativePath) ? relativePath : path.join(projectRoot, relativePath);
}

export async function writeManifest(
  projectRoot: string,
  manifest: ProjectManifest,
  relativePath?: string,
): Promise<string> {
  const validated = validateManifest(manifest);
  const manifestPath = getManifestPath(projectRoot, relativePath);
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(manifestPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return manifestPath;
}

export async function readManifest(
  projectRoot: string,
  relativePath?: string,
): Promise<ProjectManifest | null> {
  const manifestPath = getManifestPath(projectRoot, relativePath);
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return validateManifest(parsed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}
