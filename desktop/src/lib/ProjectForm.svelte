<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import ProjectRules from "./ProjectRules.svelte";
  import { onDestroy, tick } from "svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Notice from "./ui/Notice.svelte";
  import { plural } from "./format";
  import { workspace } from "./state/workspace.svelte";
  import {
    draftChanges,
    draftErrors,
    nameError,
    projectChange,
    projectDraft,
    type ProjectDraft,
    type ProjectRow,
  } from "./projects-model";

  let {
    original,
    bundles,
    existing,
    defaultTarget,
    busy,
    failure,
    cancelHref,
    save,
    remove,
  }: {
    /** The project being edited; null when adding. */
    original: ProjectRow | null;
    bundles: Array<{ name: string; writeBlocker: string | null }>;
    /** Names of every project, for the duplicate check. */
    existing: string[];
    /** The write bundle used when the project names none, for the select's first option. */
    defaultTarget: string;
    busy: boolean;
    /** What akm said when it refused the save. */
    failure: unknown;
    cancelHref: string;
    /** Resolves to false when the save failed, so the form is dirty again. */
    save: (body: ReturnType<typeof projectChange>, name: string) => Promise<boolean> | void;
    /** Throws when the removal failed. */
    remove: () => Promise<void>;
  } = $props();

  // The form is keyed by the project, so what it starts from never changes while it is open.
  // svelte-ignore state_referenced_locally
  const base = $state.snapshot(projectDraft(original?.name ?? "", original?.entry));
  // svelte-ignore state_referenced_locally
  const inherited = !!original?.inherited;
  let draft = $state<ProjectDraft>($state.snapshot(base));
  let submitted = $state(false),
    removing = $state(false),
    saving = $state(false),
    form = $state<HTMLFormElement>();

  // A configured bundle the project names that is no longer registered stays selectable, so saving does not drop it.
  const known = $derived(bundles.map((b) => b.name));
  const choices = $derived([...new Set([...known, ...base.from, ...draft.from])]);
  const note = (name: string) => {
    const bundle = bundles.find((b) => b.name === name);
    return !bundle ? " (not added)" : bundle.writeBlocker === null ? "" : " (read only)";
  };
  const unusableForWrites = (name: string) => {
    const bundle = bundles.find((b) => b.name === name);
    return !!bundle && bundle.writeBlocker !== null;
  };
  const pathsProblem = $derived(
    draft.paths
      .split("\n")
      .map((line) => line.trim())
      .some((line) => line && !/^(~([\\/]|$)|\/|[A-Za-z]:[\\/])/.test(line))
      ? "Use an absolute path or one starting with ~."
      : "",
  );
  const listErrors = $derived(draftErrors(draft));
  /** Everything but the name and the folders is folded, until the project sets some of it. */
  let advanced = $state(draftChanges({ ...base, name: "", paths: "" }, projectDraft("")) > 0);
  const nameProblem = $derived(inherited ? "" : nameError(draft.name, existing, original?.name ?? ""));
  const problems = $derived(listErrors.length + (nameProblem ? 1 : 0) + (pathsProblem ? 1 : 0));
  const changes = $derived(draftChanges(draft, base));
  $effect(() => {
    workspace.guard.dirty = changes > 0 && !saving;
    workspace.guard.what = original
      ? `Your changes to “${original.name}” have not been saved.`
      : "This new project has not been saved.";
  });
  onDestroy(() => {
    workspace.guard.dirty = false;
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    submitted = true;
    if (problems) {
      if (listErrors.length) advanced = true;
      await tick();
      form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving = true;
    if ((await save(projectChange(draft, original), draft.name.trim())) === false) saving = false;
  }
  async function confirmRemove() {
    saving = true;
    try {
      await remove();
    } catch (cause) {
      saving = false;
      throw cause;
    }
  }
  function toggle(bundle: string, on: boolean) {
    draft.from = on ? [...draft.from, bundle] : draft.from.filter((name) => name !== bundle);
  }
</script>

{#snippet scope(rows: ProjectDraft["filters"], label: string, hint: string, add: string, id?: string)}
  <fieldset class="field" {id}>
    <legend class="field-label">{label}</legend>
    <p class="field-hint">{hint}</p>
    {#each rows as row, index}
      <div class="scope-row">
        <input
          bind:value={row.key}
          disabled={busy}
          placeholder="Label, such as channel"
          aria-label={`${label} label ${index + 1}`}
        />
        <textarea
          bind:value={row.values}
          rows="2"
          disabled={busy}
          placeholder="One value per line"
          aria-label={`${label} values ${index + 1}`}></textarea>
        <button
          type="button"
          class="btn-quiet"
          disabled={busy}
          aria-label={`Remove ${label.toLowerCase()} ${index + 1}`}
          onclick={() => rows.splice(index, 1)}>Remove</button
        >
        <label class="check-label"
          ><input type="checkbox" bind:checked={row.absent} disabled={busy} /> Include assets without this label</label
        >
      </div>
    {/each}
    <div class="btn-row">
      <button
        type="button"
        class="btn-secondary"
        disabled={busy}
        onclick={() => rows.push({ key: "", values: "", absent: false })}>{add}</button
      >
    </div>
  </fieldset>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<form class="project-form" bind:this={form} onsubmit={submit} aria-busy={busy} novalidate>
  {#if inherited}<Notice>
      <p>This project comes from a config file this one extends. Saving makes a copy here, which is used instead.</p>
    </Notice>{/if}
  <label class="field">
    <span class="field-label">Name</span>
    <input
      bind:value={draft.name}
      disabled={busy || inherited}
      autocomplete="off"
      spellcheck="false"
      aria-invalid={submitted && nameProblem ? "true" : undefined}
      aria-describedby={submitted && nameProblem ? "project-name-error" : undefined}
    />
    {#if inherited}<span class="field-hint">The copy keeps this name.</span>{/if}
    {#if submitted && nameProblem}<span class="field-error" id="project-name-error">{nameProblem}</span>{/if}
  </label>
  <label class="field">
    <span class="field-label">Folders</span>
    <textarea
      class="mono"
      bind:value={draft.paths}
      rows="3"
      disabled={busy}
      placeholder={"~/code/my-project\n/work/my-project"}
      aria-invalid={submitted && pathsProblem ? "true" : undefined}
      aria-describedby={submitted && pathsProblem ? "project-paths-error" : undefined}
      spellcheck="false"></textarea>
    <span class="field-hint">One folder per line</span>
    {#if submitted && pathsProblem}<span class="field-error" id="project-paths-error">{pathsProblem}</span>{/if}
  </label>
  <details bind:open={advanced}>
    <summary>Advanced</summary>
    <div class="fields">
      <h2>What akm reads</h2>
      <fieldset class="field">
        <legend class="field-label">Bundles</legend>
        <p class="field-hint">With none chosen, akm reads them all.</p>
        {#each choices as bundle (bundle)}
          <label class="check-label"
            ><input
              type="checkbox"
              checked={draft.from.includes(bundle)}
              disabled={busy}
              onchange={(event) => toggle(bundle, event.currentTarget.checked)}
            />
            {bundle}{#if note(bundle)}<span class="muted">{note(bundle)}</span>{/if}</label
          >
        {/each}
      </fieldset>
      {@render scope(draft.filters, "Filters", "Only read assets with these labels", "Add filter", "filters")}
      {@render scope(draft.prefer, "Preference", "Show assets with these labels first", "Add preference")}
      <ProjectRules bind:rules={draft.rules} project={original?.name ?? ""} name={draft.name} {busy} />
      <h2>What akm saves</h2>
      <label class="field">
        <span class="field-label">Save new content in</span>
        <select bind:value={draft.bundle} disabled={busy}>
          <option value="">Library default{defaultTarget ? ` (${defaultTarget})` : ""}</option>
          {#each choices as bundle}<option
              value={bundle}
              disabled={unusableForWrites(bundle) && bundle !== draft.bundle}>{bundle}{note(bundle)}</option
            >{/each}
        </select>
      </label>
      <fieldset class="field">
        <legend class="field-label">Extra fields</legend>
        <p class="field-hint">Added to new assets</p>
        <div class="made-by">
          <label class="field"
            ><span class="field-label">User</span><input bind:value={draft.user} disabled={busy} /></label
          >
          <label class="field"
            ><span class="field-label">Agent</span><input bind:value={draft.agent} disabled={busy} /></label
          >
          <label class="field"
            ><span class="field-label">Channel</span><input bind:value={draft.channel} disabled={busy} /></label
          >
        </div>
        {#each draft.metadata as row, index}
          <div class="scope-row">
            <input bind:value={row.key} disabled={busy} placeholder="Name" aria-label={`Field name ${index + 1}`} />
            <input bind:value={row.value} disabled={busy} placeholder="Value" aria-label={`Field value ${index + 1}`} />
            <button
              type="button"
              class="btn-quiet"
              disabled={busy}
              aria-label={`Remove field ${index + 1}`}
              onclick={() => draft.metadata.splice(index, 1)}>Remove</button
            >
          </div>
        {/each}
        <div class="btn-row">
          <button
            type="button"
            class="btn-secondary"
            disabled={busy}
            onclick={() => draft.metadata.push({ key: "", value: "" })}>Add field</button
          >
        </div>
      </fieldset>
    </div>
  </details>
  {#if inherited}<p class="muted">To remove this project, remove it from the config file that has it.</p>
  {:else if original}<div class="btn-row">
      <button type="button" class="btn-delete" disabled={busy} onclick={() => (removing = true)}>Remove project…</button
      >
    </div>{/if}
  {#if failure}<ErrorBlock title="The project was not saved" error={failure} />{/if}
  {#each submitted ? listErrors : [] as message}<p class="field-error" role="alert">{message}</p>{/each}
  {#if submitted && problems}<p class="field-error" role="alert">
      Fix {plural(problems, "problem")} before saving.
    </p>{/if}
  <div class="settings-footer sticky-footer" data-bottom-bar>
    {#if original}<span class="muted">{changes ? plural(changes, "unsaved change") : "No unsaved changes"}</span>{/if}
    <div class="btn-row">
      <a class="btn btn-secondary" href={appHref(cancelHref)}>Cancel</a><button
        type="submit"
        disabled={busy || (!!original && !changes)}
        >{#if busy}<span class="spinner" aria-hidden="true"></span> Saving…{:else}{original
            ? "Save project"
            : "Add project"}{/if}</button
      >
    </div>
  </div>
</form>
{#if original}<ConfirmDialog
    bind:open={removing}
    title={`Remove project “${original.name}”?`}
    confirm="Remove project"
    cancel="Keep project"
    danger
    onconfirm={confirmRemove}
  >
    <p>Its bundles and assets stay as they are.</p>
  </ConfirmDialog>{/if}

<style>
  .project-form,
  .fields {
    display: grid;
    gap: var(--space-5);
  }
  .project-form {
    max-inline-size: 44rem;
  }
  .fields {
    padding-block-start: var(--space-3);
  }
  h2 {
    margin: 0;
    font-size: var(--text-m);
  }
  h2:not(:first-child) {
    margin-block-start: var(--space-3);
  }
  .settings-footer .btn-row {
    margin-inline: auto 0;
  }
  /* A field focused near the save bar, or opened by a link, scrolls clear of it. */
  .project-form :is(input, textarea, select, button, fieldset) {
    scroll-margin-block: var(--space-6) 6rem;
  }
  fieldset.field {
    gap: var(--space-2);
  }
  .scope-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto;
    align-items: start;
    gap: var(--space-2);
  }
  .scope-row .check-label {
    grid-column: 2 / -1;
  }
  .made-by {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-3);
  }
  @media (width < 48rem) {
    .scope-row {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .scope-row > :nth-child(2),
    .scope-row .check-label {
      grid-column: 1 / -1;
      grid-row: auto;
    }
    .scope-row > button {
      grid-area: 1 / 2;
    }
  }
</style>
