// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { mermaidRenderer } from "@voithos-labs/aragonite-mermaid/renderer";

let ready: Promise<void> | undefined;
/** Mermaid draws maths, the hand-drawn look and the ELK layout only with these plugins. */
async function plugins() {
  const [{ default: mermaid }, { math }, { handDrawn }, { elkLayouts }] = await Promise.all([
    import("mermaid"),
    import("@mermaid-js/plugin-math"),
    import("@mermaid-js/plugin-hand-drawn"),
    import("@mermaid-js/layout-elk"),
  ]);
  await mermaid.registerPlugins([math, handDrawn, elkLayouts]);
}

/** Draws a diagram. Mermaid is read when the first one is. */
export const drawDiagram: typeof mermaidRenderer = async (...diagram) => {
  ready ??= plugins();
  await ready;
  return mermaidRenderer(...diagram);
};
