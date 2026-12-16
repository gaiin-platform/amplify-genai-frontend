/**
 * Everything a run writes (screenshots, traces, results, reports) is private to the person who ran it. Folders are 0700 and files 0600
 * whoever created them. Playwright writes its own files (`ui.json`, `.last-run.json`, screenshots, traces) with the process umask,
 * so the config and `verify` first set the umask to 077; `hardenTree` then repairs anything that is already there (folders from
 * older runs, files written by a tool that ignores the umask).
 */
import { chmodSync, existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** umask that leaves group and others no access to anything the process creates. */
export const PRIVATE_UMASK = 0o077;

/** Set the process umask to PRIVATE_UMASK. Children started afterwards inherit it. */
export function usePrivateUmask(): void {
  process.umask(PRIVATE_UMASK);
}

/**
 * chmod a tree: directories 0700, regular files 0600. Symbolic links are left alone (chmod would follow them out of the tree).
 * A path that is missing is not an error. Returns how many entries were changed.
 */
export function hardenTree(root: string): { dirs: number; files: number } {
  const changed = { dirs: 0, files: 0 };
  if (!existsSync(root)) return changed;
  const walk = (path: string): void => {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      if ((st.mode & 0o777) !== 0o700) {
        chmodSync(path, 0o700);
        changed.dirs++;
      }
      for (const name of readdirSync(path)) walk(join(path, name));
    } else if (st.isFile() && (st.mode & 0o777) !== 0o600) {
      chmodSync(path, 0o600);
      changed.files++;
    }
  };
  walk(root);
  return changed;
}
