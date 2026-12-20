// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { resolveSourceEntries, type SearchSource } from "../../indexer/search/search-source";
import type { FindLegacyProposalBundle } from "../../proposals/legacy-records";
import type { Database } from "../../storage/database";
import {
  type ListStateProposalsOptions,
  getStateProposal as readStateProposal,
  listStateProposals as readStateProposals,
} from "../../storage/repositories/proposals-repository";
import { makeBundleRef } from "../asset/asset-ref";
import { type AkmConfig, loadConfig } from "../config/config";
import { bundleAtDir } from "../config/config-sources";
import { rethrowIfTestIsolationError } from "../errors";
import { bundleFor } from "./bundle";

const sourcesOf = new WeakMap<AkmConfig, SearchSource[]>();

/** The ref named by a bundle-relative path, even if the file no longer exists. */
function legacyRefOf(id: string, key: string): string | undefined {
  const conceptId = bundleFor(id).identifyKey(key);
  return conceptId === null ? undefined : makeBundleRef(id, conceptId);
}

/** The bundles of the loaded config (its sources are resolved once per loaded config); none when it cannot be read. */
export function loadLegacyProposalBundles(): FindLegacyProposalBundle {
  let config: AkmConfig | undefined;
  try {
    config = loadConfig();
  } catch (error) {
    rethrowIfTestIsolationError(error);
  }
  const found = (id: string) => {
    if (!config) return { id };
    let sources = sourcesOf.get(config);
    if (!sources) {
      try {
        sources = resolveSourceEntries(undefined, config);
      } catch (error) {
        // A config whose sources cannot be resolved (a disabled working bundle) converts no record; nothing is cached.
        rethrowIfTestIsolationError(error);
        return { id };
      }
      sourcesOf.set(config, sources);
    }
    const source = sources.find((source) => source.bundleId === id);
    return { id, path: source?.path, refForKey: source ? (key: string) => legacyRefOf(id, key) : undefined };
  };
  return (name, root) => {
    if (!config) return undefined;
    if (typeof name === "string" && config.bundles?.[name] !== undefined) return found(name);
    const id = typeof root === "string" ? bundleAtDir(config, root) : undefined;
    return id === undefined ? undefined : found(id);
  };
}

export function getStateProposal(db: Database, id: string, bundleId?: string) {
  return readStateProposal(db, loadLegacyProposalBundles, id, bundleId);
}

export function listStateProposals(db: Database, options?: ListStateProposalsOptions) {
  return readStateProposals(db, loadLegacyProposalBundles, options);
}
