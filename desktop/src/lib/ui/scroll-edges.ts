// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Attachment } from "svelte/attachments";

/** `{@attach scrollEdges}` on a row that scrolls sideways: it fades out (`.scroll-edges`) at a side that hides something. */
export const scrollEdges: Attachment<HTMLElement> = (row) => {
  const look = () => {
    row.classList.toggle("more-before", row.scrollLeft > 1);
    row.classList.toggle("more-after", row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
  };
  const sized = new ResizeObserver(look);
  sized.observe(row);
  if (row.firstElementChild) sized.observe(row.firstElementChild);
  row.classList.add("scroll-edges");
  row.addEventListener("scroll", look, { passive: true });
  look();
  return () => {
    sized.disconnect();
    row.removeEventListener("scroll", look);
  };
};
