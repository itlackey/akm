// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Embedded text imports must be registered before evaluating the workspace graph.
import "./text-import-hook.mjs";

const {
  AkmError,
  CONFLICT_CODES,
  ConfigError,
  NotFoundError,
  TransientError,
  UsageError,
  activity,
  assets,
  backups,
  bundles,
  children,
  clearAdapterCaches,
  config,
  documents,
  embedPendingWrites,
  feedback,
  indexFiles,
  plugins,
  proposals,
  scrubUrlCredentials,
  sensitive,
  setup,
  tasks,
} = await import("./workspace.js");

export {
  AkmError,
  activity,
  assets,
  backups,
  bundles,
  CONFLICT_CODES,
  ConfigError,
  children,
  clearAdapterCaches,
  config,
  documents,
  embedPendingWrites,
  feedback,
  indexFiles,
  NotFoundError,
  plugins,
  proposals,
  scrubUrlCredentials,
  sensitive,
  setup,
  TransientError,
  tasks,
  UsageError,
};
