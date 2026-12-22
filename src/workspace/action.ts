// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { resetConfigCache } from "../core/config/config";
import { AkmError, type AkmErrorKind } from "../core/errors";
import { redactUrlsInText } from "../core/redaction";
import { withQuiet } from "../core/warn";
import { redactForUi } from "./redact";

/** Expose only the action's public error fields to a host. */
export class CommandError extends AkmError {
  constructor(
    message: string,
    readonly code: string,
    readonly kind: AkmErrorKind,
    private readonly detail?: string,
  ) {
    super(redactUrlsInText(message));
  }
  hint() {
    return this.detail;
  }
}

/** Return the action's safe result or its typed error without emitting CLI diagnostics. */
export async function runAction<T>(perform: () => T | Promise<T>): Promise<T> {
  // A parent config named by extends may have changed without touching the top-level file.
  resetConfigCache();
  try {
    return await withQuiet(async () => redactForUi(await perform()) as T);
  } catch (error) {
    if (error instanceof AkmError) {
      const hint = error.hint();
      throw new CommandError(error.message, error.code, error.kind, hint && redactUrlsInText(hint));
    }
    throw new Error(redactUrlsInText(error instanceof Error ? error.message : String(error)));
  } finally {
    resetConfigCache();
  }
}
