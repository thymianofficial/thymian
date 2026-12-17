import { type Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';

import ignore, { type Ignore } from 'ignore';

/** Folders that never hold the project's own files, at any depth. */
const SKIPPED_DIRECTORIES = new Set(['node_modules']);

/** A `.gitignore` and the folder it sits in, relative to the search root. */
type GitignoreScope = { base: string; rules: Ignore };

/**
 * Search `cwd` for the project's own files whose name ends in one of
 * `extensions`, and return their paths relative to `cwd`, `/`-separated and
 * sorted.
 *
 * Skips `node_modules` and hidden entries (`.git`, `.github`, …) at any depth,
 * and every path a `.gitignore` in the project excludes. Each `.gitignore`
 * applies to its own folder and below, and a deeper one can re-include what a
 * shallower one excluded, as in git. A file inside an excluded folder stays
 * excluded. Only `.gitignore` files at or below `cwd` are read.
 *
 * A symlinked file is followed; a symlinked folder is not, so the walk cannot
 * loop. A folder that cannot be read is skipped.
 *
 * Each extension includes its leading dot, e.g. `.har`.
 */
export async function searchProjectFiles(
  cwd: string,
  extensions: readonly string[],
): Promise<string[]> {
  const found: string[] = [];

  async function walk(dir: string, scopes: GitignoreScope[]): Promise<void> {
    const entries = await readEntries(join(cwd, dir));
    const gitignore = await readGitignore(cwd, dir, entries);
    const inScope = gitignore
      ? [...scopes, { base: dir, rules: gitignore }]
      : scopes;

    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }

      const path = dir ? posix.join(dir, entry.name) : entry.name;

      if (entry.isDirectory()) {
        if (
          !SKIPPED_DIRECTORIES.has(entry.name) &&
          !isIgnored(inScope, `${path}/`)
        ) {
          await walk(path, inScope);
        }
      } else if (
        extensions.some((extension) => entry.name.endsWith(extension)) &&
        (await isFile(cwd, path, entry)) &&
        !isIgnored(inScope, path)
      ) {
        found.push(path);
      }
    }
  }

  await walk('', []);

  return found.sort();
}

async function readEntries(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** A regular file, or a symlink that resolves to one. */
async function isFile(
  cwd: string,
  path: string,
  entry: Dirent,
): Promise<boolean> {
  if (entry.isFile()) {
    return true;
  }
  if (!entry.isSymbolicLink()) {
    return false;
  }

  return stat(join(cwd, path)).then(
    (target) => target.isFile(),
    () => false,
  );
}

async function readGitignore(
  cwd: string,
  dir: string,
  entries: Dirent[],
): Promise<Ignore | undefined> {
  if (!entries.some((entry) => entry.name === '.gitignore' && entry.isFile())) {
    return undefined;
  }

  return ignore().add(await readFile(join(cwd, dir, '.gitignore'), 'utf8'));
}

/** Later (deeper) scopes override earlier ones, as git's own lookup does. */
function isIgnored(scopes: GitignoreScope[], path: string): boolean {
  let ignored = false;

  for (const { base, rules } of scopes) {
    const relative = base ? path.slice(base.length + 1) : path;
    const result = rules.test(relative);

    if (result.ignored) {
      ignored = true;
    } else if (result.unignored) {
      ignored = false;
    }
  }

  return ignored;
}
