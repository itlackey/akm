// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { getStringArg, PROJECT_ARG } from "../../cli/parse-args";
import { fromValues, scopeFilterArg } from "../../cli/search-args";
import { defineJsonCommand, output, parseAllFlagValues } from "../../cli/shared";
import { registerMdRenderer } from "../../output/render-registry";
import { formatRulesText } from "../../output/text/rules";
import { akmRules, type RulesResult } from "./rules";

export const rulesCommand = defineJsonCommand({
  help: { section: "AGENT LOOP", order: 40 },
  meta: {
    name: "rules",
    description:
      "The rules that apply here, in full: the project's and the shared ones, read from the files of the project's bundles (its `from`, else the default bundle and its write bundle)",
  },
  args: {
    from: {
      type: "string",
      description: "Bundle name (repeatable); default: the project's from, else the default bundle",
    },
    filter: scopeFilterArg,
    ...PROJECT_ARG,
  },
  async run({ args }) {
    output(
      "rules",
      akmRules({
        from: fromValues(args.from),
        filters: parseAllFlagValues("--filter"),
        project: getStringArg(args, "project"),
      }),
    );
  },
});

registerMdRenderer("rules", (result) => formatRulesText(result as RulesResult));
