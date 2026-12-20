// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { resetConfigCache } from "../core/config/config";
import { AkmError } from "../core/errors";
import { withQuiet } from "../core/warn";
import { redactForUi, redactUrlsInText } from "./redact";

/** Return the action's safe result or its typed error without emitting CLI diagnostics. */
export async function runAction<T>(perform: () => T | Promise<T>): Promise<T> {
  try {
    return await withQuiet(async () => redactForUi(await perform()) as T);
  } catch (error) {
    if (error instanceof Error) error.message = redactUrlsInText(error.message);
    if (error instanceof AkmError) {
      const hint = error.hint();
      if (hint !== undefined) error.hint = () => redactUrlsInText(hint);
    }
    throw error;
  } finally {
    resetConfigCache();
  }
}
