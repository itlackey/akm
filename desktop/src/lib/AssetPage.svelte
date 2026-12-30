<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<!-- An asset as a page of its own, beside the results of the search it was opened from. -->
<script lang="ts">
  import { page, type ReadonlyURLSearchParams } from "$app/state";
  import type { Answer } from "./answers.svelte";
  import { appHref, appPath, matchesAssetRef, type StateResult, title } from "./client";
  import { typeTitle } from "./format";
  import LibraryAsset from "./LibraryAsset.svelte";
  import { filesHref, parentPath } from "./library-files-model";
  import type { AssetViewAnswers, DocumentAnswer } from "./library-load";
  import { resultContext, searchHref } from "./library-model";
  import { navigate } from "./navigation";
  import { wayBack } from "./page-title";
  import { fileSaved, library } from "./state/library.svelte";
  import { workspace } from "./state/workspace.svelte";
  import Beside from "./ui/Beside.svelte";
  let {
    document,
    improve,
    view,
    query,
  }: {
    document: DocumentAnswer;
    improve: Answer<StateResult<"/asset/improve">>;
    view: AssetViewAnswers;
    query: ReadonlyURLSearchParams;
  } = $props();
  const ref = $derived(query.get("ref") ?? "");
  const back = $derived(wayBack(page.url));
  const returnTo = $derived(back.href || searchHref(resultContext(query)));
  const defaultBundle = $derived(workspace.bundles.find((bundle) => bundle.default)?.name ?? "");
  const hits = $derived((library.found?.results.current?.hits ?? []).filter((hit) => "ref" in hit));
  const match = $derived(hits.find((hit) => matchesAssetRef(hit, ref, defaultBundle)));
  const place = $derived(document.current?.asset?.redacted ? null : document.current?.asset?.location);
  /** The search with these assets chosen: one waits for the second, and two are compared. */
  function compare(refs: string[]) {
    const params = resultContext(query);
    for (const chosen of refs) params.append("compare", chosen);
    void navigate(searchHref(params));
  }
</script>

<Beside
  label="Search results"
  wide
  under={false}
  items={match && !back.href
    ? hits.map((hit) => ({
        href: appHref(searchHref(library.found!.params, hit.ref)),
        title: title(hit),
        note: typeTitle(hit.type ?? ""),
        current: hit === match,
      }))
    : []}
>
  <section class="inspector" aria-label="Asset workspace">
    <LibraryAsset
      {ref}
      {document}
      {improve}
      {view}
      {returnTo}
      crumbs={[{ label: back.label, href: appHref(returnTo) }]}
      mode="search"
      filesHref={place
        ? filesHref(
            { bundle: place.bundle, path: place.parent, file: place.path },
            appPath(page.url.pathname) + page.url.search,
          )
        : ""}
      onCompare={compare}
      onSaved={(at, unchanged, became) => {
        fileSaved(at.bundle, unchanged);
        // One that akm now reads as another asset, or as none, opens as what it is now.
        if (became)
          void navigate(filesHref({ ...at, path: parentPath(at.file), ref: became.ref ?? "", open: true }), true);
      }}
      match={match ?? null}
    />
  </section>
</Beside>

<style>
  .inspector {
    min-width: 0;
    margin-block-start: 0;
  }
</style>
