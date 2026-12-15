# Svelte components in AKM

## Rules for new controls

Keep a feature's decisions in the page or feature that owns it. A control should be usable by a second page with different state, navigation and persistence.

1. Give the control a small, typed Svelte 5 props interface. Pass display data and callbacks. A form can emit a property change without knowing the bundle, user, server or destination URL.
2. Keep focus, keyboard interaction, disclosure and temporary input state local. Make ownership of saved data, loading, errors and dirty state explicit. Cancel subscriptions and clean up listeners on teardown. Verify two copies work on the same page without shared mutable state or duplicate IDs.
3. Keep SvelteKit imports, route changes, workspace stores, browser storage, API calls and native bridges in the feature. Pass links or callbacks in. Leave write permissions, revisions, validation and redaction to the existing AKM operations.
4. Use semantic HTML, visible focus and accessible names. Scope styles to the control. Prefer existing CSS variables with fallback values. Avoid selectors that require a particular page ancestor, global resets, or the entire Desktop stylesheet.
5. Keep dependencies local and explicit, including types, helpers, icons and styles. A client component must be safe to import without starting a server or reading browser globals at module initialization. Preserve escaping and reviewed rendering for untrusted content.
6. Test the control with sample props and a callback spy, then test the surrounding feature against its real data flow. Include keyboard use and a narrow container. Change existing components incrementally when the feature calls for it.

For example, [PropertiesForm](../src/lib/PropertiesForm.svelte) receives parsed properties and emits edits. [LibraryEditor](../src/lib/LibraryEditor.svelte) handles applying them, checking content, managing revisions and saving. Keep that division when adding a new field type. A route or feature component can remain application-specific.

## Possible library after the next minor release

Revisit after 0.11 ships if a consumer needs its own UI. This is an exploration proposal. No package name, release date or stable component API is committed. Hosts that need the existing app can use the [hosted client](hosted-client.md) today.

A separate Svelte application could own its page structure, navigation, authentication and requests while importing a few controls. The first candidates are the properties form and [Diff](../src/lib/Diff.svelte). A local feasibility check compiled those two controls plus Library, LibraryEditor, LibraryFiles and LibraryAsset with a second Svelte 5 compiler (5.48). The form and diff rendered in Chromium outside the AKM shell. A changed title produced the expected callback and the diff showed one addition and one removal. This established basic compatibility only. It did not qualify a published package or its styles.

| Candidate | Work to verify before export |
| --- | --- |
| PropertiesForm | Include the small types it consumes. Verify changes, removal, disabled state and keyboard use. |
| Diff | Include the diff algorithm, safe markup helpers and scoped styles. Verify multiple instances and escaped content. |
| Markdown | Supply link resolution explicitly. Review rendering, navigation and untrusted content first. |
| Editor and file browser | Separate view controls from workspace state, draft storage, request lifetimes and navigation only when a consumer needs them. |
| Whole Library | Keep the full feature in AKM Web. It relies on routing and application state. |

### First experiment

Package only the first two controls from the same source Desktop uses. Evaluate Svelte's package tooling, declare Svelte as a peer dependency, expose explicit imports and type declarations, and include the required CSS and license notices. Avoid requiring SvelteKit, Electron or `akm-cli` at runtime in the consuming app.

Install a packed artifact into a small Svelte 5 consumer outside the AKM application. Test a production build, server-side import, browser mount and teardown, accessibility and styling without Desktop globals. Include a consumer on a different SvelteKit major version. Inspect the dependency graph for duplicate Svelte runtimes and server-only imports. Decide whether to maintain a public API only after a real consumer can use the controls this way.
