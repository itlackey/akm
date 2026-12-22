import { resolveStashDir } from "../../src/core/common";
import { gitTargetAt, syncBundle } from "../../src/sources/providers/git";

/** `akm sync` of the repository at `options.repoDir` (else the working directory), as improve's and akm's own sync call it. */
export function syncDir(
  message?: string,
  writable?: boolean,
  options: { repoDir?: string; paths?: string[]; push?: boolean; body?: string[] } = {},
) {
  const { repoDir, ...rest } = options;
  return syncBundle(gitTargetAt(repoDir ?? resolveStashDir()), { message, writable: writable === true, ...rest });
}
