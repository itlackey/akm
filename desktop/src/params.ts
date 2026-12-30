// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { defineParams } from "@sveltejs/kit/params";
import { PARAM_VALUES } from "./lib/page-names.ts";

const oneOf = (values: readonly string[]) => (value: string) => (values.includes(value) ? value : undefined);

export const params = defineParams({
  libraryView: oneOf(PARAM_VALUES.libraryView),
  activityMoved: oneOf(PARAM_VALUES.activityMoved),
  projectSub: oneOf(PARAM_VALUES.projectSub),
  settingsSection: oneOf(PARAM_VALUES.settingsSection),
});
