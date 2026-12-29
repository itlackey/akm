# Visualizations

Desktop draws a few pictures of what AKM records. None adds a metric: every mark is a recorded run, a
recorded event, a recorded link or an indexed asset. Each reads `akm-cli/workspace` operations only,
and each has the same information as text beside it (a table or a list). The design behind them is
in [prototypes](prototypes/README.md).

## Runs (Activity, Runs)

One table of everything akm ran in a period, newest first: task runs, workflow runs and improve runs. A failed run has
its recorded reason under its name, and an improve run how many assets it changed. The result, a part of the name, the
kind and the period filter it, and all four are in the address:
`/activity/runs?window=30d&kind=task&result=failed&q=digest`. A run with no recorded end is "Running" while
its process is there, "Waiting" when a workflow is blocked, and "No result" when its process is gone; it never counts as
completed.

Each run opens on a page of its own (`src/lib/ActivityRun.svelte`), in one order for all three kinds: how it ended and
when, what failed in words with the text akm recorded and where to go next, then its output, its timeline, the models it
called and the raw record. The words are in `src/lib/run-model.ts`.

| Run | Address | Read by |
| --- | --- | --- |
| Task run | `/activity/run?task=<id>&at=<start>` | its task and start: `activity.taskHistory` rows carry no id. The workflow run it ran is linked by run id (`detail.runId`) |
| Workflow run | `/activity/run?workflow=<id>` | run id |
| Improve run | `/activity/run?improve=<id>` | run id, however old |

Addresses from before (`/activity/overview?view=…`, `/activity/improve`) lead to what they named:
`movedActivity` in `src/lib/activity-address.ts`.

| Limit | Why |
| --- | --- |
| At most 20,000 task runs in a period | `activity.taskRuns` stops there and says so. |
| An improve run's model use is its persisted report only | A run recorded before the report existed, or stopped before it, has "No model details for this run". A call that reported no tokens is counted ("3 of 5 calls reported tokens") and never read as zero. |
| An improve run names no task run, and a task run no improve run | No record carries the link, so none is guessed from their times. |
| A workflow run names the agent or connection of each unit, not its model | `activity.workflowRun` returns each unit's engine. |
| A workflow that failed with no failed step does not say why | akm records an abandoned run as failed too. |

## Timeline (a run's page)

The steps of a run as a table: how each ended, how long it took, and a bar on the clock of the run, so the drawing and
its figures are one thing. Each attempt of a step has its own bar; one still running ends now. A step made of
several units has one bar for all of them, and the units follow it as rows of their own; a unit that judges another is
a "Check". Below 64rem the bars are left out and the figures stay. It reads `activity.workflowRun`
(`src/lib/run-timeline.ts`).

| Limit | Why |
| --- | --- |
| A step's time is its units' | akm records no start time for a step. |
| The steps of a task have no bars | Its history has how long each step took and no start. |

## Searches by week (Activity, Insights)

The share of each week's searches that found something, as columns, from `activity.retrievalTrend`. It is drawn from five
weeks on: below that the sentence above it says all there is. A week that is not whole is lighter, a week with no
searches has no column and says "No data" in the table.

## Link map (Library, an asset's Related tab)

The asset in the middle, what links to it on the left and what it links to on the right, grouped by
kind of link, with an arrow pointing at the target. A target AKM could not find is named, dashed,
marked "(missing)" and is not a link, here and on the Connections tab. "Add similar content" adds
the nearest stored embeddings, dashed, because similarity is not a recorded link: a column that
holds only similar content is headed "Similar, not linked", and an asset already shown as a link is
not repeated (the page says how many were left out). Each asset shown is a link to its own page.

It reads `assets.links`, which has the declared links and the ones in the text, and `assets.related` when asked.

| Limit | Why |
| --- | --- |
| One step only | This view stays on one asset; the library map shows how the library's types and tags link. |
| At most 100 assets per kind and direction | `assets.links` returns 100 per group and a total; the rest are counted ("and N more"). |
| At most 20 similar assets | `assets.related` returns the 20 nearest. |

## Library map (Library, Map)

The whole library, or one bundle (the bundle picker, shown when there is more than one), under three questions:
Contents, Use and Problems. One row of controls stands over the map, and the map takes the rest of the window.

What the page shows is in its address, so a reload, a link and Back return to the same map. A choice is a step Back
undoes; typing in the find field and stepping with the arrow keys are not. The Map tab returns to the map as it was
left.

| In the address | What it is | Without it |
| --- | --- | --- |
| `view` | the question: `contents`, `use` or `problems` | Contents |
| `bundle` | the bundle's name | every bundle |
| `drawing` | `tags`, `2d` or `3d` | 2D with groups by meaning, Tags without |
| `by` | what 2D and 3D gather the points by | meaning, or type without groups by meaning |
| `show` | the filters ticked, joined by commas | none: every asset, or in Problems every asset with one |
| `in` | the type, tag or group chosen | none |
| `asset` | the ref of the asset chosen | none |
| `q` | what is typed in the find field | nothing |

`/library/map?select=<ref>` opens the map at an asset: the asset itself in 2D and 3D, the tag it is under on Tags.

### The drawing

Three drawings of the same assets, switched in the row of controls (Tags, 2D, 3D):

- **2D**, the default when the index holds groups by meaning (`assets.graph` `groups`, stored by `akm index`): every
  asset is a point, and each group is a disc of its points. No disc overlaps another, a disc's area is the number of
  assets in it, and the discs stand as near where their groups stand in akm's layout as room allows. Inside a disc
  the assets nearest the group's middle are at the disc's middle; a point's place there means nothing more.
- **3D**: the same, with each group a ball of its points; drag turns it. A ball in front hides one behind it until
  the view is turned. It needs WebGL (three.js, `src/lib/SimilarityMap.svelte`, which draws 2D too).
- **Tags**: the mind map of asset types and the tags their assets carry most (`src/lib/MindMap.svelte`). It is the
  default when the index has no groups by meaning. The bar under a tag is as long as the figure beside it: the reads in
  Use, else the assets. The bar has its type's colour; in Problems it is split by what is wrong. With filters ticked, and
  always in Problems, only the types and tags of the assets they find are drawn, with how many they are.

An index without embeddings has no groups by meaning. 2D and 3D then group the assets by type, Meaning cannot be
chosen, and a line under the map says so with a link to where embeddings are set up.

No text of the mind map is smaller than 12 px. Where it would be, the types and their tags are buttons
in a list with the same figures. A page with less than 1060 px for both has the panel under the map, so that the map is
still drawn at the window's default size. A window narrower than 48rem always has that list, and in its place the assets of the
one chosen or of the filters ticked; the controls that only change a drawing are not there.

**Group by**, in the row of controls in 2D and 3D, chooses what the points are gathered by:

| Group by | A group is | Asks |
| --- | --- | --- |
| Meaning (the default with embeddings) | one of akm's groups by meaning, named by the tags its assets carry far more than the rest of the library | What subject areas are there? |
| Type (the default without) | an asset type family (Knowledge, Skills, Memories and facts, …) | What kinds of thing are there? |
| Bundle (with more than one) | a bundle | What comes from which source? |
| Last edited | an age: the last 30 days, 1 to 6 months, 6 to 12 months, 1 to 2 years, over 2 years | What has gone stale? |
| Use (with usage history) | when it was last read: in the last 30 days, earlier in the window, not read | What gets used? |
| Problem | its worst problem, or none recorded | What is wrong, and how much of it? |

Group by sets where a point is; the question sets its colour and size; Show sets which points are lit. So Group by
Problem on Contents shows what types the outdated assets are, and Group by Use on Problems shows whether the
problems are in what is read. Counts on names, the list of groups beside the map, the filters' scope and the lines
between groups all follow the grouping chosen. The layout is `clusterPlace`, and the grouping `regroup`, in
`src/lib/library-overview.ts`.

A change of drawing or grouping moves every mark to its new place over 0.6 seconds, and choosing a point or a group
moves the view to it over 0.7; with reduced motion both happen at once. The map opens with every group and its name in
view; in 3D from the side the groups cover each other least from. A group's name stands over its points or, where
another point or name is in the way, under or beside them; on the points only when there is no other place. Zoom out,
zoom in and Reset view are one group of buttons in the map's corner. With the map focused, the left
and right arrow keys step through the assets of the chosen point's group, and in 3D the up and down keys and Shift
with left and right turn the view; + and − zoom, and 0 faces the front.

| Question | Point colour | Point size | Filters |
| --- | --- | --- | --- |
| Contents: what is in the library? | its asset type | declared links | one per asset type; Not linked to anything; Repeated across bundles (with more than one bundle) |
| Use: what is used, and what is dead weight? | when it was last read | reads | Not read, untouched 6+ months; Read, marked Not right |
| Problems: what is wrong or duplicated? | its worst problem | reads | Outdated, still read; Near-identical pairs; Marked Not right; Outdated, unread |

A key under the drawing names the colours and the sizes. When the points are gathered by what colours them (Contents by
type, Use by use, Problems by problem) each group's name says what its colour is, so there is no key of colours and the
list of groups has them. Only what the filters find is drawn to size; the rest is faint
and at one size.

The controls are one row over the map: the question, the bundle, the filters, the find field, then Group by, the
drawing and a button that hides the panel beside the map, so the map takes the window's width, and shows it again. The
panel has a heading (All assets, the filters ticked, or the group or asset chosen), then sections of rows. An asset goes
by its title (`nodes.title` of `assets.graph`, or its name as words), with its type and bundle under it ("Knowledge in
personal"), its figure at the end of the row and its ref in the tooltip. A figure of zero is left out. A long list scrolls with the page, and the map stays in view beside it.

### Filters

Each question has its own filters, in one menu in the row of controls, each with a tick box and how many
assets (or pairs) it finds. The menu says "All assets", the one filter ticked with its count, or how many are
ticked with the count of what they find together; the panel's heading spells those out. Any number can be ticked:
ticked types show the assets of any of them, ticked conditions show what any of them finds, and types ticked with
conditions show the assets of those types that meet one of the conditions ("Skills, Commands and scripts: Not linked
to anything"). Show all assets clears them. Each question opens with none ticked: Use lists what was read, the most read
first, and Problems every asset with a problem, the worst first. A filter akm has no figures for (use without usage
history, feedback or near-duplicates when unavailable) is not offered. Without usage history Problems offers one
Outdated filter, since whether an outdated asset is still read is not known. "Not read" means not read in the usage
window akm reports. What is ticked:

- narrows the mind map to the types and tags of what it finds; on the points, draws what it finds in full and fades
  the rest, which stay in place;
- puts how many of them a group holds after its name ("24 of 60");
- lists exactly those assets beside the map, each with the figure that decides it ("19 months" untouched,
  "superseded, 33 reads", "3 Not right"), in the order the heading says, eight to begin with and then Show more;
- lists under them where they are by group, the most first.

Each listed asset opens its page, where it is edited or archived. Near-identical pairs are listed as pairs with how
alike they are and a Compare link to the search page's comparison.

The find field narrows every filter to the assets whose title, name and tags hold each word typed, and says how many
match. Choosing a group (its name on the map, or in the list) narrows the filters to that group, flies to it, draws
lines to the groups it is joined to and lists them; the filter menu says which group it counts in ("In deploy"). Close
in the panel, Escape, or the name again leaves it.
A group's name on the points is plain text with no box, and the pointer passes through it: a drag that starts on a
name turns the map, a click on a point under a name chooses the point, and a click on a name over no point chooses
the group. The keyboard reaches each name as a button.

### A chosen asset

Choosing a point (from anywhere over its disc, the one in front where several overlap; the point under the pointer is
ringed and named with its figures) replaces the list with that asset: its type and bundle, Open, Most similar (the
nearest content by embedding from `assets.related`, each with how alike and a Compare link), what is wrong with it
(outdated, with a link to the asset that replaced or contradicts it; marked Not right, with how often; nearly the same as
another, with Compare), its reads, when it was last edited, and what it is joined to. On the map it is ringed with a
halo and named by a label that stays over every other mark, the rest fades, and what it is joined to is drawn up to
three steps out, each level in its own width and colour with its assets ringed to match:

| Level | Reaches | Drawn |
| --- | --- | --- |
| 1st | the assets joined to the chosen one | widest line, the highlight colour, largest ring |
| 2nd | the assets joined to those | thinner line, more muted, smaller ring |
| 3rd | the assets joined to those | thinnest line, most muted, dashed, smallest ring |

The joins are the ones `assets.graph` reports (declared links and near-duplicate pairs; in Problems only replacement
and contradiction links and near-duplicates), either way round. Each join is drawn once, at the nearest level it
belongs to. A level shows at most 300 assets, the most joined first; the panel lists the levels that reach
anything and says what a level left out. The walk is `reach` in `src/lib/link-levels.ts`; each level's colour is held
at 3:1 against the background in both themes by `tests/map-palette.test.mjs`. Escape clears the choice.

Use is reads by people and their agents inside the usage retention window (`use.since`), as `assets.graph` reports
them: scheduled tasks and Improve are not counted.

It reads `assets.graph` and, on Most similar, `assets.related`. The view model is `src/lib/library-overview.ts`, and
the page, with each question's filters, is `src/lib/LibraryMap.svelte`.

| Limit | Why |
| --- | --- |
| About 44 tags in all on Tags, at most 10 per type | More labels cannot all be drawn and read; a type gets tags in proportion to the square root of its size, and a tag carried by one asset is left out of a type with ten or more assets. |
| A level shows at most 300 assets | Three steps from a well-joined asset can reach most of the library; the panel says what a level left out. |
| Near-duplicates are pairs at a cosine of 0.96 or more, at most 2,000, and need stored embeddings | `assets.graph` compares only assets alike in meaning, to avoid comparing every pair; the threshold is set for akm's local embedding model. |
| Most similar needs stored embeddings | Without them `assets.related` says so, and the page shows its note. |
| A point's place inside its group says little | A disc or ball is filled evenly from its middle; the most typical assets of a group by meaning are at the middle, and nothing else is read from a place inside it. Most similar gives the measured similarity. |
| 3D with many groups needs turning | A ball in front hides the ones behind it; 2D shows every group at once. |
| Size is read roughly | Area is compared less exactly than position, and in 3D a nearer point also draws larger; the lists and labels give the figure. |
| "Untouched" is the file's modification time | akm records no edit date; in a Git checkout the time is when the file was last written there. |
| Use covers the retention window only | Usage events older than the window are deleted, so an asset last read before it reads as not read. |
| Archiving is done on the asset's page | The map lists what to archive and opens it; the archive action, with its checks, lives there. |

## Activity replay (Activity, Replay)

The searches, reads and feedback of a period (the last hour, 6 hours, 24 hours, 3 days, 7 days or 30 days), played
over the library map. It opens at the end of the period with every figure full, so the result is readable without
playing; Play starts again from the beginning and plays any period in about a minute (faster speeds are 4 and 16
times that). With reduced motion nothing flies, eases or grows in, and it stays paused at the end.

What the page shows is in its address, so a reload, a link and Back return to the same replay, and the Replay tab
returns to it as it was left:

| In the address | What it is | Without it |
| --- | --- | --- |
| `period` | `1h`, `6h`, `24h`, `3d`, `7d` or `30d` | the last 24 hours |
| `by` | `all`: the events of every source, including agents, scheduled tasks and Improve | the person's own events |
| `drawing` | `3d` | Tags |
| `at` | the playhead's time, once it rests anywhere but at the period's end | the end |

Two drawings, as on the library map:

- **Tags**, the default: the library mind map, or its list where there is no room for it, with the number of events on
  each type and tag so far. A type or tag is drawn, in its own place, once it has had an event, and it and its line grow
  in over 0.45 seconds when it arrives. The bars count events of every kind together, so their colour is neutral.
- **3D**: every asset is a point, laid out as on the library map: in its group by meaning or, in an index without
  embeddings, by its type, which a line under the map says with a link to where embeddings are set up. An asset used
  so far is in its type's colour and the rest are faint.

Refresh in the page's header reads the library and the events again. One row of controls stands over the map: the period, whose events, the drawing and a button that hides the panel. The
map and the timeline under it are one card that fits the window. The timeline has Play, the speed and the playhead's
time, with a key of the kinds of event in the period; then the bars of events by kind (reads, searches, searches with
no results, curates, Helpful, Not right). Each kind has one name and one colour, on the timeline, on the points and in
the lists: `KINDS` in `src/lib/replay-model.ts` and the `--event-*` tokens, held apart from each other, and those that
ring a point from the type colours too, by `tests/map-palette.test.mjs`. A click or a drag anywhere on the bars moves the playhead, and with the keyboard they
are a slider. With no events in the period, before they are read, or after an error, there is no map and no player.

On the points (`src/lib/SimilarityMap.svelte`, the renderer the library map uses) an asset is ringed, for the next 0.75
seconds of playing at the speed chosen, when an event reads it, a search returns it (a hit, which does not count as
use) or gives it feedback, in the colour that kind has on the timeline; an asset several events touched in that moment
takes the colour of the latest. At the end of the period, where the replay rests, nothing is ringed. A curate's results and other kinds of event light the asset as used without a ring. A point's
size is the number of events on its asset over the whole period, so it does not change as the replay plays. The key
under the drawing says what a size is, the colour of each type when the groups are not the types, the faint dot of an
asset not used yet, and what a ring is. Events on an asset the map does not draw, or that the index no longer lists, are counted under
the map ("2 events are not on this map.").

The lists beside the map have what to act on first: the searches with no results (and how many of the period's
searches that is), each a link that searches again, where the asset can be created; the feedback, Not right first, each
with its asset and when; the assets used most; and the latest events by day. A time of an earlier day has its day
beside it. A list shows its first four rows, then Show more.
Choosing a point, a group or a tag replaces these with what was chosen and its events, each linking to its asset. The
lists scroll with the page and the map stays in view beside them; a page with less than 1060 px for both has
them under it.

A window narrower than 48rem has no room to play it on: it lists the period's events by day, the latest first, each with
a link to its asset.

It reads `assets.graph` once and `activity.events` for each period.

| Limit | Why |
| --- | --- |
| At most 20,000 events in a period | `activity.events` keeps the latest 20,000; the page says so and from when the replay therefore starts. |
| Older events have no agent | akm records the harness and session on usage events from this release. |
| "No agent recorded" mixes a person with an agent akm did not recognise | Both record source `user` and no harness. |
| Pulses ring an asset for 0.75 seconds of playing | At 16 times speed a ring marks the events of about a fifth of the period at once. |
