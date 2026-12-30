<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import { filesHref } from "../../../lib/library-files-model";
  import LibraryFiles from "../../../lib/LibraryFiles.svelte";
  import { navigate } from "../../../lib/navigation";
  import { ownPage } from "../../../lib/page-title";
  import SensitiveEditor from "../../../lib/SensitiveEditor.svelte";
  import { filesChanged } from "../../../lib/state/library.svelte";
  import { showToast } from "../../../lib/state/toasts.svelte";
  import { workspace } from "../../../lib/state/workspace.svelte";
  import type { SensitiveWriteResult } from "../../../lib/types";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const query = $derived(page.url.searchParams);

  async function saved({ bundle, file, warnings }: SensitiveWriteResult) {
    const title = `${file.split("/").at(-1)} created`;
    showToast(warnings.length ? { kind: "warning", title, detail: warnings.join(" ") } : { title });
    void filesChanged(bundle);
    await navigate(filesHref({ bundle, path: file.split("/").slice(0, -1).join("/"), file, open: true }));
  }
</script>

<LibraryFiles bundleName={data.bundle} path={data.path} listing={data.listing} git={data.git} documentOpen writing>
  {#key query.get("kind")}<SensitiveEditor
      creating
      type={query.get("kind") === "secret" ? "secret" : "env"}
      named={query.get("name") ?? ""}
      bundle={data.bundle}
      bundles={workspace.bundles}
      onSaved={saved}
      onCancel={() => navigate(ownPage(query.get("returnTo")) || "/library/files")}
    />{/key}
</LibraryFiles>
