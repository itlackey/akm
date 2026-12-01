// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { bundleIdForDir } from "../../../core/bundle-id";
import { bundleAtDir } from "../../../core/config/config-sources";
import type { AkmConfig } from "../../../core/config/config-types";
import { isPlainObject } from "../../../core/config/deep-merge";

type Dict = Record<string, unknown>;

/**
 * `AKM_BUNDLE_DIR` (Deprecated, removed in 0.11) carried into the file as what a read makes of it: the directory is
 * the working bundle, the default and writable, searched first. So the bundle configured at that directory, else a new
 * `{ path, writable: true }` bundle named as a read names the directory (`bundleIdForDir`), becomes `defaultBundle`
 * and the first bundle, with the previous default second, which is the order a read searched them in. A file whose
 * `defaultBundle` is already at that directory is left as it is. A disabled bundle, or a directory that does not
 * exist, is not carried: a read refuses it. The variable itself is the user's to unset; the note says so.
 */
export function carryBundleDir(localRaw: Dict, env: NodeJS.ProcessEnv): { config: Dict; notes: string[] } {
  const value = env.AKM_BUNDLE_DIR?.trim();
  if (!value) return { config: localRaw, notes: [] };
  const dir = path.resolve(value);
  const unset =
    "Unset AKM_BUNDLE_DIR wherever it is set (a shell profile, a service or CI environment); akm stops reading it in 0.11.";
  const bundles = isPlainObject(localRaw.bundles) ? localRaw.bundles : {};
  const configured = bundleAtDir(localRaw as AkmConfig, dir);
  if (configured !== undefined && localRaw.defaultBundle === configured) {
    return { config: localRaw, notes: [`AKM_BUNDLE_DIR names ${dir}, the defaultBundle "${configured}". ${unset}`] };
  }
  if (configured !== undefined && isPlainObject(bundles[configured]) && bundles[configured].enabled === false) {
    return {
      config: localRaw,
      notes: [
        `AKM_BUNDLE_DIR names ${dir}, the disabled bundle "${configured}", which akm refuses as the working bundle; nothing is carried. ${unset}`,
      ],
    };
  }
  if (configured === undefined && !isDirectory(dir)) {
    return {
      config: localRaw,
      notes: [`AKM_BUNDLE_DIR names ${dir}, which is not a directory; nothing is carried. ${unset}`],
    };
  }
  const name = configured ?? bundleIdForDir(dir, new Set(Object.keys(bundles)));
  const previous = typeof localRaw.defaultBundle === "string" ? localRaw.defaultBundle : undefined;
  const ordered: Dict = { [name]: bundles[name] ?? { path: dir, writable: true } };
  if (previous !== undefined && Object.hasOwn(bundles, previous)) ordered[previous] = bundles[previous];
  for (const [key, entry] of Object.entries(bundles)) if (!Object.hasOwn(ordered, key)) ordered[key] = entry;
  return {
    config: { ...localRaw, bundles: ordered, defaultBundle: name },
    notes: [
      `AKM_BUNDLE_DIR names ${dir}: ${configured === undefined ? `registered as bundle "${name}" and` : `bundle "${name}" is`} made the defaultBundle, searched first as before. ${unset}`,
    ],
  };
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
