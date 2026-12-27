# Visualizations

Desktop draws five pictures of what AKM records. None adds a metric: every mark is a recorded run, a
recorded event, a recorded link or an indexed asset. Each reads `akm-cli/workspace` operations only,
and each has the same information as text beside it (a table or a list). The design behind them is
in [prototypes](prototypes/README.md).

## Outcomes and the run views (Activity, Runs)

Above the timeline, one bar per kind of run (Improve, Tasks, Workflows) shows how its recorded runs of the window
ended: completed, failed or unknown, with the counts as text. A run with no recorded end (a task or workflow run still
active, blocked, or never finished) is unknown, never completed. "Terminated" is shown for an improve run whose record
says it was stopped (a signal or an exception, `activity.improveRun`'s `terminated`); a workflow run records no such thing
and an abandoned one is failed.

Each run opens in a view of its own, by its mark on the timeline, its row in a table, or an address:

| Run | Address | What it shows | Matched how |
| --- | --- | --- | --- |
| Workflow run | `?view=runs&run=<id>` | outcome, the failed attempts in the order they ended with their recorded reasons, tokens by execution target, then the trace | everything by run id |
| Task run | `?view=runs&task=<id>&at=<start>` | outcome, how long, who started it, the recorded reason, error and exit code; a link to the workflow run it ran | the workflow run by run id (`detail.runId`); an improve run started within five minutes, by time |
| Improve run | `?view=runs&improve=<id>` | outcome, times, usage by process, execution target and model (calls, failures, reported tokens), processes that made no call, whether it was terminated and why, the failed actions' recorded errors, sync and triage, and the error detail of the scheduled task run around it | the task run by time only (an `akm-improve*` or `improve` task within five minutes, the rule `akm doctor` uses); nothing carries an improve run's id |

| Limit | Why |
| --- | --- |
| An improve run is read by id when it is not among the latest 10 | `activity.overview` returns the latest 10; `activity.improveRun({ id })` returns any one. The "Improve run ID" field opens it. |
| An improve run's usage is its persisted report only | a run recorded before the report existed, or terminated before it, shows no usage: akm does not rebuild it from events, which carry no run id. A call that reported no tokens is "Not reported", not zero. |
| The error detail of the scheduled task run is matched by time | no record carries an improve run's id; the view says so, and a run started by hand has none. The run's own errors (failed actions, termination message) are read from its record. |
| A task run is identified by its task and start time | `activity.taskHistory` rows carry no id. |
| A workflow run shows the target of each unit, not its model | `activity.workflowRun` returns each unit's engine. |
| A workflow that failed with no failed attempt is not called terminated | akm records an abandoned run as failed; the view says it cannot tell which happened. |

## Run timeline (Activity, Runs)

A row per scheduled task, a row per workflow, then Improve and Index builds, on one clock: the
metrics window chosen on the page. A mark is where a run started. A green circle completed, a red triangle
failed, a grey diamond is unknown (blocked, still active, or no outcome recorded); a key sits above the chart. A gap is a time
with no recorded run; nothing says whether a run was expected then. A task run's tooltip says
whether the schedule or a person started it. Selecting a task's mark opens its recorded runs;
selecting a workflow run's mark opens its trace. Table gives each row's counts and latest run.

It reads `activity.taskRuns` and `activity.workflowRuns` for the window, and `activity.overview` for
improve runs and index builds.

| Limit | Why |
| --- | --- |
| At most 20,000 task runs in a window | `activity.taskRuns` stops there and says so. |
| Improve shows its latest 10 runs, Index its latest 20 builds | `activity.overview` returns `improveRuns` (latest 10, all time) and `metrics.index.recent`. |
| A mark has no width | The vendored chart (bar, line, scatter) has no interval mark. A run's duration is in its tooltip. |
| A task run says schedule or by hand, not which workflow or script | akm records `trigger` (`schedule` or `manual`); a task started by a workflow step is `manual`. Runs recorded before this release say nothing. |
| Child workflow runs have no row | They are part of their parent's trace, which links to them. |

## Workflow run trace (Activity, Runs, a workflow run)

One run: its steps in order, then every unit on one clock, with a bar per attempt. A failed attempt
is hatched, a gate check by a judge has its own colour, and a running attempt ends at now. Selecting
a unit lists its attempts and what it reported. The Runs page also lists the window's workflow runs
as a table, each linking to its trace.

It reads `activity.workflowRun`, which is `akm workflow status --units` with each unit's attempts.

| Limit | Why |
| --- | --- |
| A step's span is its units' | akm records no start time for a step. |
| A run with no units shows its steps only | Units are journaled by the workflow engine as it dispatches them. |

## Link map (Library, an asset's Related tab)

The asset in the middle, what links to it on the left and what it links to on the right, grouped by
kind of link, with an arrow pointing at the target. A target AKM could not find is named, dashed,
marked "(missing)" and is not a link, here and on the Connections tab. "Add similar content" adds
the nearest stored embeddings, dashed, because similarity is not a recorded link: a column that
holds only similar content is headed "Similar, not linked", and an asset already shown as a link is
not repeated (the page says how many were left out). Each asset shown is a link to its own page.

It reads the `links` of `assets.show`, which the page already has, and `assets.related` when asked.

| Limit | Why |
| --- | --- |
| One step only | This view stays on one asset; the library map shows how the library's types and tags link. |
| At most 10 assets per kind and direction | `assets.show` returns ten refs per group and a total; the rest are counted ("and N more"). |
| At most 20 similar assets | `assets.related` returns the 20 nearest. |

## Library map (Library, Map)

The whole library, or one bundle (the bundle picker, shown when there is more than one), under three questions:
Contents, Use and Problems. The questions sit on the Library's own tab row, and the map takes the rest of the window.
`/library/map?select=<ref>` opens with that asset's tag chosen. While the app is open the page remembers its question,
filter, bundle, drawing and chosen group, so opening an asset and coming back returns to the same place.

### The drawing

Three drawings of the same assets, switched on the map (Tags, 2D, 3D):

- **2D**, the default when the index holds groups by meaning (`assets.graph` `groups`, stored by `akm index`): every
  asset is a point, and each group is a disc of its points. No disc overlaps another, a disc's area is the number of
  assets in it, and the discs stand as near where their groups stand in akm's layout as room allows. Inside a disc
  the assets nearest the group's middle are at the disc's middle; a point's place there means nothing more.
- **3D**: the same, with each group a ball of its points; drag turns it. A ball in front hides one behind it until
  the view is turned. It needs WebGL (three.js, `src/lib/SimilarityMap.svelte`, which draws 2D too).
- **Tags**: the mind map of asset types and the tags their assets carry most, each tag with a bar for the question's
  figure (`src/lib/MindMap.svelte`). It is the only drawing when the index has no groups by meaning.

**Group by**, on the map's row of tools in 2D and 3D, chooses what the points are gathered by:

| Group by | A group is | Asks |
| --- | --- | --- |
| Meaning (the default) | one of akm's groups by meaning, named by the tags its assets carry far more than the rest of the library | What subject areas are there? |
| Type | an asset type family (Knowledge, Skills, Memories and facts, …) | What kinds of thing are there? |
| Bundle (with more than one) | a bundle | What comes from which source? |
| Last edited | an age: the last 30 days, 1 to 6 months, 6 to 12 months, 1 to 2 years, over 2 years | What has gone stale? |
| Use (with usage history) | when it was last read: in the last 30 days, earlier in the window, not read | What gets used? |
| Problem | its worst problem, or none recorded | What is wrong, and how much of it? |

Group by sets where a point is; the question sets its colour and size; Show sets which points are lit. So Group by
Problem on Contents shows what types the outdated assets are, and Group by Use on Problems shows whether the
problems are in what is read. Counts on names, the list of groups beside the map, the "In …" scope and the lines
between groups all follow the grouping chosen. The layout is `clusterPlace`, and the grouping `regroup`, in
`src/lib/library-overview.ts`.

A change of drawing or grouping moves every mark to its new place over 0.6 seconds, and choosing a point or a group
moves the view to it over 0.7; with reduced motion both happen at once. The map opens with its points filling the
frame. Zoom out, zoom in and Reset view are one group of buttons in the map's corner. With the map focused, the left
and right arrow keys step through the assets of the chosen point's group, and in 3D the up and down keys and Shift
with left and right turn the view; + and − zoom, and 0 faces the front.

| Question | Point colour | Point size | Filters |
| --- | --- | --- | --- |
| Contents: what is in the library? | its asset type | declared links | one per asset type; Not linked to anything; Repeated across bundles (with more than one bundle) |
| Use: what is used, and what is dead weight? | when it was last read | reads | Not read, untouched 6+ months; Read but disliked; Most read |
| Problems: what is wrong or duplicated? | its worst problem | reads | Outdated, still read; Near-identical pairs; Disliked; Outdated, unread |

A key in the map's corner names the colours and the sizes; choosing its name, Key, folds it to that word and opens it
again, on every map until the app closes. Only what Show finds is drawn to size; the rest is faint and at one size.

Every control on the map is one height, in one row that never wraps: the drawing, Find, Group by, Show and, with a
group chosen, its "In …" scope. A button in the map's top corner beside the panel hides the panel, so the map takes
the window's width, and shows it again from the same place; the page remembers which. The panel is as tall as the
map at most and scrolls inside that. It has a heading (All assets, the filters ticked, or the group or asset
chosen), then sections of one-line rows: a name, cut where it is long with the whole of it in its title, and its
figure at the end of the row.

### Filters

Each question has its own filters, in the Show menu on the map's one row of tools, each with a tick box and how many
assets (or pairs) it finds. The row says "Show: All assets", the one filter ticked with its count, or how many are
ticked with the count of what they find together; the panel's heading spells those out. Any number can be ticked:
ticked types show the assets of any of them, ticked conditions show what any of them finds, and types ticked with
conditions show the assets of those types that meet one of the conditions ("Skills, Commands and scripts: Not linked
to anything"). Show all assets clears them. Use and Problems open on their first filter that finds anything, which
is the work the question is asked for; Contents opens with none. A filter akm has no figures for (use without usage
history, feedback or near-duplicates when unavailable) is not offered. Without usage history Problems offers one
Outdated filter, since whether an outdated asset is still read is not known. "Not read" means not read in the usage
window akm reports. What is ticked:

- draws what it finds in full and fades the rest, which stay in place;
- adds to each group's name how many of them it holds ("24 to archive", or "6 shown" for several filters);
- lists exactly those assets beside the map, each with the figure that decides it ("19 months" untouched,
  "superseded · 33 reads", "3 negative, 0 positive"), in the order the heading says, eight at a time with Show all;
- lists under them where they are by group, the most first.

Each listed asset opens its page, where it is edited or archived. Near-identical pairs are listed as pairs with how
alike they are and a Compare link to the search page's comparison.

Find by name or tag narrows every filter to the assets whose name and tags hold each word typed, and says how many
match. Choosing a group (its name on the map, or in the list) narrows the filters to that group, flies to it, draws
lines to the groups it is joined to and lists them; a button beside Show names the group ("In …") and leaves it.
A group's name on the points is plain text with no box, and the pointer passes through it: a drag that starts on a
name turns the map, a click on a point under a name chooses the point, and a click on a name over no point chooses
the group. The keyboard reaches each name as a button.

### A chosen asset

Choosing a point (from anywhere over its disc, the one in front where several overlap; the point under the pointer is
ringed and named with its figures) replaces the list with that asset: its type and bundle, Open, Most similar (the
nearest content by embedding from `assets.related`, each with how alike and a Compare link), what is wrong with it
(outdated, with a link to the asset that replaced or contradicts it; disliked, with its feedback; nearly the same as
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
belongs to. A level shows at most 300 assets, the most joined first; the key on the map lists the levels that reach
anything and says what a level left out. The walk is `reach` in `src/lib/link-levels.ts`; each level's colour is held
at 3:1 against the background in both themes by `tests/map-palette.test.mjs`. Escape clears the choice.

Use is reads by people and their agents inside the usage retention window (`use.since`), as `assets.graph` reports
them: scheduled tasks and Improve are not counted.

It reads `assets.graph` and, on Most similar, `assets.related`. The view model is `src/lib/library-overview.ts`, and
the page, with each question's filters, is `src/lib/LibraryMap.svelte`.

| Limit | Why |
| --- | --- |
| About 44 tags in all on Tags, at most 10 per type | More labels cannot all be drawn and read; a type gets tags in proportion to the square root of its size, and a tag carried by one asset is left out of a type with ten or more assets. |
| A level shows at most 300 assets | Three steps from a well-joined asset can reach most of the library; the key says what a level left out. |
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

The map is drawn in 2D, the default, or in 3D (the switch on the map; the choice is kept until the app closes):

- **2D**: the library mind map, with the number of events on each type and tag so far. A type or tag is drawn, in
  its own place, once it has had an event, and it and its line grow in over 0.45 seconds when it arrives.
- **3D**: every asset with a group by meaning is a point at the place akm gave it; an asset used so far is in its
  type's colour and the rest are faint.

The page has no title row: the map starts under the Activity tabs and, with the panel beside it and the timeline
under it, fits one window. The drawing switch, the period and whose events are replayed are one row on the map. The
timeline is one strip at the foot of the window: Play, the speed and the playhead's time, said there and nowhere
else; beside them the bars of events by kind (reads, searches, searches that found nothing, curates, feedback; a kind
with no events in the period has no key entry) with the slider under them; and under both the period's start and end
with the key between them. The panel stays beside the map down to a window 1,000 px wide, and goes under it below
that; a button in the map's top corner hides and shows it.

On the points (`src/lib/SimilarityMap.svelte`, the renderer Library, Map uses) an asset is ringed, for the next 0.75
seconds of playing at the speed chosen, when an event reads it, a search returns it (a hit, which does not count as
use) or gives it feedback, each in its own colour (the `--pulse-*` tokens, held apart from each other and from the
type colours by `tests/map-palette.test.mjs`); an asset the latest of several events touched in that moment takes the
colour of the latest. A curate's results and other kinds of event light the asset as used without a ring. A point's
size is the number of events on its asset over the whole period, so it does not change as the replay plays. A key
in the map's corner, which folds to its name, says what a size is, the colour of each type of used asset, the faint
dot of one not used yet, and that a ring is the current event, one colour per kind. An asset with no group by
meaning has no place on the points; its events still count, and the page says how many events so far touched assets
with no place, and how many touched assets the index no longer lists. Without stored embeddings the points cannot be
drawn, and the page says so.

The panel beside the map lists what to act on first: the searches that found nothing (with how many of the period's
searches that is), each with Search again and Create; the feedback, negative first, each with its asset and when;
the assets used most; and the latest events. A list shows its first four rows, with Show all. Choosing a point, a
group or a tag replaces these with what was chosen and its events, each linking to its asset. The panel is as tall
as the map at most and scrolls inside that.

Below, a lane per agent harness (or, where none was recorded, the event's source), with a lane for
searches that found nothing. Lanes run from the most events to the fewest and share one scale, which
is printed with the size of a slice; each lane shows its total. The time axis is labelled at its
start, middle and end, and the slider is as wide as the lanes. Every source is shown here, including
scheduled tasks and Improve, which the library map's use figures leave out.

It reads `assets.graph` once and `activity.events` for each period.

| Limit | Why |
| --- | --- |
| At most 20,000 events in a period | `activity.events` keeps the latest 20,000; the page says so and from when the replay therefore starts. |
| Older events have no agent | akm records the harness and session on usage events from this release. |
| "No agent recorded" mixes a person with an agent akm did not recognise | Both record source `user` and no harness. |
| Pulses ring an asset for 0.75 seconds of playing | At 16 times speed a ring marks the events of about a fifth of the period at once. |
