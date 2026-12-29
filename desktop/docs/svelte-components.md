# Svelte components in AKM

## Shared parts

Use these before writing a control, a state or a sentence of your own. Each file says what its props mean. Sizes and
colours come from the tokens in [theming.md](theming.md).

| Part | What for, and its props |
| --- | --- |
| [`PageHeader`](../src/lib/ui/PageHeader.svelte) | The top of every page: `title`, `crumbs` (the way back), `actions` (a snippet, at most one filled button), `children` (facts in one muted line), `tabs` with `tabsLabel` and `current`. `level={2}` for an item opened in a pane beside a list. `titleHidden` where the open tab above says the title already. |
| [`AssetHeader`](../src/lib/ui/AssetHeader.svelte) | The same header for an asset or a file, on its own page (`level={1}`) and in the Files pane (`level={2}`): `title`, `type` and `bundle` (written "Knowledge in personal"), `description`, `crumbs`, `edit` (`href`, `allowed`, `reason`), `actions` (what follows Edit, or Save and Cancel in the editor), `children` (further facts), `tabs`. |
| [`Tabs`](../src/lib/ui/Tabs.svelte) | Links between the views of a section: `label`, `tabs` (`name`, `href`, `count`, `mark` for a dot and the words a screen reader hears), `current`. `PageHeader` draws it from `tabs`; use it alone only under a level 2 header. |
| [`MoreMenu`](../src/lib/ui/MoreMenu.svelte) | A menu of links and buttons behind one button: `label`, `children`. For a choice among many of one kind (what to insert, the theme). A page's own actions are buttons on the page, never in a menu. |
| [`FormFooter`](../src/lib/ui/FormFooter.svelte) | The save bar of a form: `save`, `changes`, `busy`, `discard`. It shows once something changed; a form that adds something passes `cancelHref` and always has it. |
| [`Crumbs`](../src/lib/ui/Crumbs.svelte) | The way back, without the page itself: `crumbs`. `PageHeader` draws it. |
| [`Segmented`](../src/lib/ui/Segmented.svelte) | A choice between a few views of the same thing: `label`, `options` (`value`, `label`, `title` for its tooltip), `bind:value`, `onchange`. |
| [`Loading`](../src/lib/ui/Loading.svelte) | In place of content that is on its way: `label`, `rows`. Nothing shows for 300ms, and the space is kept. |
| [`Empty`](../src/lib/ui/Empty.svelte) | In place of content that does not exist: `text` (one sentence), `children` (one action). |
| [`ErrorBlock`](../src/lib/ui/ErrorBlock.svelte) | In place of content that could not load, or beside a form that could not save: `title`, `error` (the caught error), `retry`, `children` (another next step). Desktop's words first, akm's under Technical details. |
| [`Notice`](../src/lib/ui/Notice.svelte) | A lasting remark in the page: `tone` (`info`, `ok`, `warn`), `title`, `children`. |
| [`showToast`](../src/lib/state/toasts.svelte.ts) | A saved change or a finished action: `title`, `detail`, `action` (Undo), `kind`. No full stop, thing first: "Project saved". |
| [`ConfirmDialog`](../src/lib/ui/ConfirmDialog.svelte) | Before something that cannot be undone, or that needs a field first: `bind:open`, `title`, `confirm`, `cancel`, `danger`, `disabled`, `wide`, `onconfirm`, `oncancel`, `children`. It stays open and busy until `onconfirm` settles, and shows its failure inside; `false` from `onconfirm` keeps it open for a field that still needs an answer. Put it outside any `<form>`. |
| [`CreateAsset`](../src/lib/CreateAsset.svelte) | The one form that makes an asset, wherever it is asked for: `bundles`, `bundle`, `name`, `folder` and `type` (what akm keeps in the open folder), `onCreated`, `onCancel`. Shown while it is mounted. |
| [`Field`](../src/lib/ui/Field.svelte) | A label, a control and what is said about it: `label`, `hint`, `error` (set when the form is sent: "Enter a name."), `id`, `children` (a snippet that gives the control its id and its descriptions). |
| [`ShowMore`](../src/lib/ui/ShowMore.svelte) | Under a list that is cut: `bind:shown`, `total`, `step`, `one`, `many`. |
| [`TechnicalDetails`](../src/lib/ui/TechnicalDetails.svelte) | Folded ids, paths, commands and akm's own text: `text` or `children`, `label`. |
| [`Time`](../src/lib/ui/Time.svelte) | A recorded time: `value`, `missing`. Relative for a week, then a date, with the whole time in its tooltip. |
| [`AgentMark`](../src/lib/ui/AgentMark.svelte) | The mark of an agent: `agent` (akm's id), `name` (`""` where the name is beside it), `size`. |
| [`Icon`](../src/lib/Icon.svelte) | Every other icon: `name`. 16px unless the control is an icon alone. |
| [`Outcome`](../src/lib/Outcome.svelte) | How a run ended: `outcome` from `statusOutcome` or `improveOutcome` in `run-model.ts`, `detail`. |
| [`rowLinks`](../src/lib/ui/row-links.ts) | `{@attach rowLinks}` on a table or list: the whole row opens what its first link opens. Rows highlight on hover only with it. |
| [`format.ts`](../src/lib/format.ts) | `plural`, `number`, `percent`, `duration`, `bytes`, `age`, `shortDate`, `exactDate`, `agentLabel`. A missing number is "No data". |
| [`messages.ts`](../src/lib/messages.ts) | `explain(error)`: Desktop's sentence for a failure akm reports, and where to go next. Add a message here, not in a page. |

Classes, from `components.css` and `utilities.css`: buttons are filled by default, then `.btn-secondary`, `.btn-quiet`,
`.btn-link`, `.btn-delete` (starts a deletion) and `.btn-danger` (confirms one); `.btn-row` and `.toolbar` line controls up;
`.badge` is for exceptions; `.card`, `.kv` (names and values), `.field`, `.num` (numbers in a table), `.muted`,
`.small`, `.mono`, `.sr-only` and `.sr-only-phone` (words a phone has no room for).

Every list and table draws its rows alike. A list is `ul.row-list`, a table stands in `.table-wrap`: the words start on the
page's edge, and the fill under the pointer reaches 12px past them on both sides. A title that opens something is a link
(14/500, accent), its second line is `.row-more` (14/400, muted), a fact at the end of a row and a column heading are 12px and
muted, and a value in a column is 14px.

Every form ends with a `.btn-row.at-end` (or a `.settings-footer`, with the count of unsaved changes at its start): Cancel,
then the main action, at the form's right edge. The main button of an incomplete form stays on: sending it says at each field
what is missing, and focus goes to the first one. It is off only when there is nothing to save, or while akm refuses and the page
says why. A form is `novalidate`, so that the browser's own bubbles do not speak instead.

A row that scrolls sideways takes `{@attach scrollEdges}` (`src/lib/ui/scroll-edges.ts`), which fades it out at a side that
hides something; `Tabs` has it. A quiet button (`.btn-quiet`) at the end of a line reaches past the margin with its unseen
padding, so that its words end on it: `PageHeader` and the last cell of a row do this.

A field with something wrong has `aria-invalid="true"`, which draws its edge, and its `.field-error` as description; `Field`
does both. The save bar of a long form is `.settings-footer.sticky-footer`, and a control that takes the focus in that form
scrolls clear of it. A part that sticks or scrolls into view keeps clear of the
bars with `--top-inset` and `--bottom-inset`.

A view reads akm with `known()` (`src/lib/state/answers.ts`), which gives the last answer at once and asks again behind it;
`reread()` runs the view's load again when the new answer is another one. A write, **Refresh** and **Try again** forget what
is kept. Resting the pointer on a link reads what it leads to. What must be true at that moment, such as the files a commit
would record, is asked with `api()`. Never read a protected file with `known()`.

`+layout.svelte` draws the header of an address (`pageHead` in `src/lib/page-title.ts`, which holds the title and the tabs of
every section) until the library is read, and says under it when it cannot be. So a page never shows its own guess for
data that did not arrive. A page that shows one thing gives its name with `nameOpened(() => …)`, for the window's title. After
a link inside a section, the heading of what it opened has the focus when the link is gone.

The page frame is in `base.css` and `+layout.svelte`: every page fills the room beside the sections, `--page-inset` from its
edges, and `workspace-active` makes a page of panes fill the window. A section's page starts with one bar, from
`PageHeader`: its tabs, or its title where it has none, with its buttons at the end. `Beside` shows an open item with its list
at its side where there is room for both. A project, a connection and a bundle open as their form: there is no page to read
first and no Edit. A page of its own columns asks how
wide it is with `@container page`.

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
