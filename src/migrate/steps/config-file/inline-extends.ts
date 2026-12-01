// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { resolveExtendsChain } from "../../../core/config/config-extends";
import { isPlainObject } from "../../../core/config/deep-merge";
import { dropUnusableProjects } from "../../../core/config/schema/projects";

type Dict = Record<string, unknown>;

/**
 * `extends` (Deprecated in 0.10.261120, removed in 0.11) merged into the file once, and the key dropped. The merge is
 * the one every read runs (`resolveExtendsChain` over the file with its unusable projects dropped, as
 * `buildEffectiveConfig` calls it), so the file then resolves to exactly what it resolved to through the chain: each
 * layer's own fields win over its base's, a project is replaced whole by name, and what a read never took from a base
 * (its host-local keys, a connection's `apiKey`, a harness's `bin`/`args`/`workspace`, a strategy's `sync`) stays
 * out. A cycle or a base that cannot be read throws, as every read does. The archived 0.11 branch's
 * `inline-extends.ts` carried its own copy of the resolver; while 0.10 reads `extends`, this asks the reader's.
 */
export function inlineExtends(localRaw: Dict, configPath: string): { config: Dict; notes: string[] } {
  const ref = localRaw.extends;
  if (ref === undefined) return { config: localRaw, notes: [] };
  const { extends: _ref, ...config } = resolveExtendsChain(dropUnusableProjects(localRaw, configPath), configPath);
  const notes = [
    `extends ${JSON.stringify(ref)}: what this file inherited is copied into it and the key is removed; the base files are left as they are.`,
  ];
  const own = isPlainObject(localRaw.connections) ? localRaw.connections : {};
  const adopted = Object.keys(isPlainObject(config.connections) ? config.connections : {}).filter(
    (name) => !Object.hasOwn(own, name),
  );
  if (adopted.length > 0) {
    notes.push(
      `connections ${adopted.join(", ")}: defined only by the extends base until now, so a key stored on this host for them was not used; they are now this file's own, and a key credentials.json holds for them (for their endpoint) is.`,
    );
  }
  return { config, notes };
}
