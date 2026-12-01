// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { carryBundleDir } from "./carry-bundle-dir";
import { convertBundleComponents } from "./convert-bundle-components";
import { inlineExtends } from "./inline-extends";

type Dict = Record<string, unknown>;

/**
 * The file's own retired forms, once the `engines` form is converted and its keys are moved: each bundle's `components`
 * lifted onto it, `extends` inlined, and an `AKM_BUNDLE_DIR` set now carried into `bundles` / `defaultBundle`. Returns
 * the file in its current form and a note for each conversion.
 */
export function convertFileForms(
  config: Dict,
  configPath: string,
  env: NodeJS.ProcessEnv,
): { config: Dict; notes: string[] } {
  const lifted = convertBundleComponents(config);
  const inlined = inlineExtends(lifted.config, configPath);
  const carried = carryBundleDir(inlined.config, env);
  return {
    config: carried.config,
    notes: [
      ...lifted.bundles.map(
        (name) => `bundles.${name}.components: its adapter, root and writable are now on the bundle itself.`,
      ),
      ...inlined.notes,
      ...carried.notes,
    ],
  };
}
