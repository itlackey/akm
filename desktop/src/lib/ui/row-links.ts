// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Attachment } from "svelte/attachments";

/**
 * `{@attach rowLinks}` on a table or a list: the whole row opens what its first link opens. The link itself stays the control that
 * the keyboard and a screen reader use. A row without a link is left alone, and so are a click on another control in the
 * row, a text selection, and a click with a modifier or the middle button (those belong to the link).
 */
export const rowLinks: Attachment<HTMLElement> = (list) => {
  const click = (event: MouseEvent) => {
    const target = event.target as Element;
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (target.closest("a, button, input, select, textarea, label, summary, dialog, [popover]")) return;
    if (getSelection()?.isCollapsed === false) return;
    const row = target.closest("tr, li");
    if (row && list.contains(row)) row.querySelector<HTMLAnchorElement>("a[href]")?.click();
  };
  list.dataset.opens = "";
  list.addEventListener("click", click);
  return () => {
    delete list.dataset.opens;
    list.removeEventListener("click", click);
  };
};
