<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Answer } from "./answers.svelte";
  import { appHref } from "./client";
  import ProjectRules from "./ProjectRules.svelte";
  import { onDestroy, tick, type Snippet } from "svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
  import FormFooter from "./ui/FormFooter.svelte";
  import Notice from "./ui/Notice.svelte";
  import { workspace } from "./state/workspace.svelte";
  import {
    draftChanges,
    draftErrors,
    nameError,
    projectChange,
    projectDraft,
    type ProjectDraft,
    type ProjectRow,
    type RuleChoices,
  } from "./projects-model";

  let {
    original,
    bundles,
    existing,
    defaultTarget,
    rules,
    busy,
    failure,
    about,
    save,
  }: {
    /** The project being edited; null when adding. */
    original: ProjectRow | null;
    bundles: Array<{ name: string; writeBlocker: string | null }>;
    /** Names of every project, for the duplicate check. */
    existing: string[];
    /** The write bundle used when the project names none, for the select's first option. */
    defaultTarget: string;
    rules: Answer<RuleChoices> | undefined;
    busy: boolean;
    /** What akm said when it refused the save. */
    failure: unknown;
    /** What stands at the end of a bundle's line: what it holds, or why akm does not read it. */
    about?: Snippet<[string]>;
    /** Settles when the save is over, also one that failed. */
    save: (body: ReturnType<typeof projectChange>, name: string) => Promise<void>;
  } = $props();

  // The form is keyed by the project, so what it starts from never changes while it is open.
  // svelte-ignore state_referenced_locally
  const base = $state.snapshot(projectDraft(original?.name ?? "", original?.entry));
  // svelte-ignore state_referenced_locally
  const inherited = !!original?.inherited;
  let draft = $state<ProjectDraft>($state.snapshot(base));
  let submitted = $state(false),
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
  // A new project is in the list as soon as it is saved, while this form is still open.
  const nameProblem = $derived(inherited || saving ? "" : nameError(draft.name, existing, original?.name ?? ""));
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
      await tick();
      form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving = true;
    await save(projectChange(draft, original), draft.name.trim());
    saving = false;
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
          rows={Math.max(2, row.values.split("\n").length)}
          disabled={busy}
          placeholder="One value per line"
          aria-label={`${label} values ${index + 1}`}></textarea>
        <button
          type="button"
          class="btn-quiet"
          disabled={busy}
          aria-label={`Remove ${label.toLowerCase()} ${index + 1}`}
          onclick={() => rows.splice(index, 1)}
        >
          Remove
        </button>
        <label class="check-label">
          <input type="checkbox" bind:checked={row.absent} disabled={busy} /> Include assets without this label
        </label>
      </div>
    {/each}
    <div class="btn-row">
      <button
        type="button"
        class="btn-secondary"
        disabled={busy}
        onclick={() => rows.push({ key: "", values: "", absent: false })}
      >
        {add}
      </button>
    </div>
  </fieldset>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<form class="project-form" bind:this={form} onsubmit={submit} aria-busy={busy} novalidate>
  {#if inherited}<Notice>
      <p>This project comes from a config file this one extends. Saving makes a copy here, which is used instead.</p>
    </Notice>{/if}
  <section class="form-group first">
    <h3>Project</h3>
    <div>
      <Field label="Name" hint={inherited ? "The copy keeps this name." : ""} error={submitted ? nameProblem : ""}>
        {#snippet children(field)}<input
            {...field}
            bind:value={draft.name}
            disabled={busy || inherited}
            autocomplete="off"
            spellcheck="false"
          />{/snippet}
      </Field>
      <Field label="Folders" hint="One folder per line" error={submitted ? pathsProblem : ""}>
        {#snippet children(field)}<textarea
            {...field}
            class="mono"
            bind:value={draft.paths}
            rows="3"
            disabled={busy}
            placeholder={"~/code/my-project\n/work/my-project"}
            spellcheck="false"></textarea>{/snippet}
      </Field>
    </div>
  </section>
  <section class="form-group">
    <h3>What akm reads</h3>
    <div>
      <fieldset class="field">
        <legend class="field-label">Bundles</legend>
        <p class="field-hint">With none chosen, akm reads them all.</p>
        {#each choices as bundle (bundle)}
          <div class="bundle">
            <label class="check-label">
              <input
                type="checkbox"
                checked={draft.from.includes(bundle)}
                disabled={busy}
                onchange={(event) => toggle(bundle, event.currentTarget.checked)}
              />
              {bundle}{#if note(bundle)}<span class="muted">{note(bundle)}</span>{/if}
            </label>{@render about?.(bundle)}
          </div>
        {/each}
      </fieldset>
      {@render scope(draft.filters, "Filters", "Only read assets with these labels", "Add filter", "filters")}
      {@render scope(draft.prefer, "Preference", "Show assets with these labels first", "Add preference")}
      {#if rules}<ProjectRules
          bind:rules={draft.rules}
          offered={rules}
          project={original?.name ?? ""}
          name={draft.name}
          {busy}
        />{/if}
    </div>
  </section>
  <section class="form-group">
    <h3>What akm saves</h3>
    <div>
      <label class="field">
        <span class="field-label">Save new content in</span>
        <select bind:value={draft.bundle} disabled={busy}>
          <option value="">Library default{defaultTarget ? ` (${defaultTarget})` : ""}</option>
          {#each choices as bundle}<option
              value={bundle}
              disabled={unusableForWrites(bundle) && bundle !== draft.bundle}
            >
              {bundle}{note(bundle)}
            </option>{/each}
        </select>
      </label>
      <fieldset class="field">
        <legend class="field-label">Extra fields</legend>
        <p class="field-hint">Added to new assets</p>
        <div class="made-by">
          <label class="field">
            <span class="field-label">User</span><input bind:value={draft.user} disabled={busy} />
          </label>
          <label class="field">
            <span class="field-label">Agent</span><input bind:value={draft.agent} disabled={busy} />
          </label>
          <label class="field">
            <span class="field-label">Channel</span><input bind:value={draft.channel} disabled={busy} />
          </label>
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
              onclick={() => draft.metadata.splice(index, 1)}
            >
              Remove
            </button>
          </div>
        {/each}
        <div class="btn-row">
          <button
            type="button"
            class="btn-secondary"
            disabled={busy}
            onclick={() => draft.metadata.push({ key: "", value: "" })}
          >
            Add field
          </button>
        </div>
      </fieldset>
    </div>
  </section>
  {#if failure}<ErrorBlock title="The project was not saved" error={failure} />{/if}
  {#each submitted ? listErrors : [] as message}<p class="field-error" role="alert">{message}</p>{/each}
  <FormFooter
    save={original ? "Save project" : "Add project"}
    {changes}
    problems={submitted ? problems : 0}
    {busy}
    cancelHref={original ? undefined : appHref("/projects")}
    discard={() => {
      draft = $state.snapshot(base);
      submitted = false;
    }}
  />
</form>

<style>
  .project-form {
    display: grid;
    gap: var(--space-5);
  }
  .first {
    padding-block-start: 0;
    border-block-start: 0;
  }
  fieldset.field {
    gap: var(--space-2);
  }
  .bundle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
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
