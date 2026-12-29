<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import { ApiError, apiPost } from "./client";
  import { navigate } from "./navigation";
  import { assetTypes, createSensitiveHref, nameProblem, parentPath } from "./library-files-model";
  import type { Bundle } from "./types";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Field from "./ui/Field.svelte";
  let {
    bundles,
    bundle,
    folder,
    type = "knowledge",
    topic = "",
    onCreated,
    onCancel,
  }: {
    bundles: Bundle[];
    /** The bundle chosen as this opens. */
    bundle: string;
    /** The folder the person is in, and what akm keeps there (`type`, null for files of no type). Left out: akm's own folder for the type. */
    folder?: string;
    type?: string | null;
    /** The words the person searched for: the title of the new asset, and its name as a file name. */
    topic?: string;
    onCreated: (created: { bundle: string; folder: string; file: string; ref: string | null }) => void;
    onCancel: () => void;
  } = $props();
  const plainFile = "file";
  // The folder and what it holds when this opened: a file goes there while the bundle and type are still its own.
  const here = untrack(() => ({ bundle, folder, type: type ?? plainFile }));
  const types = assetTypes.some((entry) => entry.type === here.type)
    ? assetTypes
    : [...assetTypes, { type: here.type, label: here.type === plainFile ? "Plain file" : here.type }];
  const suggested = untrack(() =>
    topic
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, ""),
  );
  let open = $state(true),
    chosenBundle = $state(here.bundle),
    // A bundle's own top folder takes any file, and what a person makes there is most often knowledge.
    chosenType = $state(here.type === plainFile && !here.folder ? "knowledge" : here.type),
    chosenName = $state(suggested),
    asked = $state(false),
    taken = $state("");
  const place = $derived([chosenBundle, chosenType, chosenName].join("\n"));
  const problem = $derived.by(() => {
    if (!asked) return "";
    if (taken === place) return "This name is already used in the folder.";
    // akm reads what follows it in a ref as a heading.
    if (chosenName.includes("#")) return "A name cannot contain “#”.";
    const said = nameProblem(chosenName);
    return /[/\\]/.test(chosenName) ? `${said} Open the folder in Files first, then create the asset there.` : said;
  });
  const inFolder = $derived(
    here.folder !== undefined && chosenBundle === here.bundle && chosenType === here.type ? here.folder : undefined,
  );
  // Its text is written in the protected editor, which also makes the file.
  const isProtected = $derived(chosenType === "env" || chosenType === "secret");

  async function create() {
    asked = true;
    if (problem) return false;
    if (isProtected) {
      await navigate(createSensitiveHref(chosenType, chosenBundle, inFolder ?? here.folder ?? "", chosenName.trim()));
      onCancel();
      return;
    }
    const name = chosenName.trim();
    const made = await apiPost("/documents/create-file", {
      bundle: chosenBundle,
      name,
      ...(name === suggested ? { title: topic } : {}),
      ...(inFolder !== undefined
        ? { folder: inFolder }
        : // akm keeps scripts in a folder of files and not of documents, so it is named by its folder.
          chosenType === "script"
          ? { folder: "scripts" }
          : chosenType === plainFile
            ? { folder: "" }
            : { type: chosenType }),
    }).catch((cause) => {
      if (!(cause instanceof ApiError && cause.code === "RESOURCE_ALREADY_EXISTS")) throw cause;
      taken = place;
    });
    if (!made) return false;
    onCreated({ bundle: made.bundle, folder: parentPath(made.file), file: made.file, ref: made.ref });
  }
</script>

<ConfirmDialog
  bind:open
  title="Create asset"
  confirm={isProtected ? "Continue" : "Create asset"}
  disabled={!chosenBundle}
  onconfirm={create}
  oncancel={onCancel}
>
  <div class="form">
    <Field label="Name" error={problem}>
      {#snippet children(field)}<input
          {...field}
          bind:value={chosenName}
          required
          autocomplete="off"
          spellcheck="false"
        />{/snippet}
    </Field>
    <label class="field"
      ><span class="field-label">Type</span><select bind:value={chosenType}
        >{#each types as option (option.type)}<option value={option.type}>{option.label}</option>{/each}</select
      ></label
    >
    <label class="field"
      ><span class="field-label">Bundle</span><select bind:value={chosenBundle}
        >{#each bundles.filter((entry) => entry.enabled) as option (option.name)}<option
            value={option.name}
            disabled={option.writeBlocker !== null}
            >{option.name}{option.writeBlocker === null ? "" : " (read only)"}</option
          >{/each}</select
      ></label
    >
    {#if inFolder}<p class="field-hint">Saves to {chosenBundle}/{inFolder}</p>{/if}
  </div>
</ConfirmDialog>

<style>
  .form {
    display: grid;
    gap: var(--space-4);
  }
</style>
