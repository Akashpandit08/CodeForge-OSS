import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface TempProjectHandle {
  rootDir: string;
  writeFile(relativePath: string, content: string | Buffer): Promise<string>;
  cleanup(): Promise<void>;
}

export async function createTempProject(prefix = 'codeforge-test-'): Promise<TempProjectHandle> {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));

  return {
    rootDir,
    async writeFile(relativePath: string, content: string | Buffer): Promise<string> {
      const targetPath = path.join(rootDir, relativePath);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, content);
      return targetPath;
    },
    async cleanup(): Promise<void> {
      await fs.rm(rootDir, { recursive: true, force: true });
    },
  };
}
