---
id: api-guide
title: VaultQuery API Guide
---

# VaultQuery API guide

## Getting the API

~~~bash
npm install --save-dev github:bobstanton/vaultquery
~~~

~~~typescript
import { waitForVaultQueryAPI } from 'vaultquery/api';

const api = await waitForVaultQueryAPI(this.app, { waitForReady: true });
if (!api) return;

const notes = await api.query('SELECT path, title FROM notes ORDER BY modified DESC LIMIT 10');
~~~

Use `getVaultQueryAPI(app)` for immediate access. Both helpers return `null` when the API is unavailable. `waitForVaultQueryAPI` waits up to `timeoutMs` (default 10 seconds) for startup, returning immediately if VaultQuery is disabled. Check `isVaultQueryEnabled(app)` to distinguish a startup delay from a disabled or missing plugin.

### Waiting for indexing

`query()` can return partial results during indexing. `waitForReady: true` also waits for indexing, outside the API startup timeout.

For a separate deadline, call `await api.waitForIndexing(timeoutMs, signal)`. Both arguments are optional. Without a timeout the wait is unbounded. A timeout rejects with code `VAULTQUERY_INDEX_TIMEOUT`.

## Checking capabilities

`api.getCapabilities()` reports settings. Check the relevant flags before offering an operation.

| Property                                                    | Meaning                                                                                                                                   |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `writeEnabled`                                              | General write permission                                                                                                                  |
| `fileDeleteEnabled`                                         | Additional permission for `DELETE FROM notes`                                                                                             |
| `thirdPartyProviderTablesEnabled`, `sources.providerTables` | Third-party provider registration                                                                                                         |
| `sources.csv`                                               | CSV and JSON tables                                                                                                                       |
| `sources.remoteData`                                        | Remote CSV and JSON sources                                                                                                               |
| `sources.images`                                            | Image metadata indexing                                                                                                                   |
| `sources.otherFiles`                                        | At least one file type selected for content indexing                                                                                      |
| `sources.externalRoots`                                     | At least one external folder configured                                                                                                   |
| `indexing`                                                  | Flags for `content`, `frontmatter`, `tables`, `tasks`, `headings`, `links`, `unresolvedLinks`, `embeds`, `tags`, `blocks` and `listItems` |

## Schema information

Await each method.

| Method                        | Returns                                                              |
| ----------------------------- | -------------------------------------------------------------------- |
| `getSchemaInfo()`             | Markdown schema and disabled tables                                  |
| `getSchemaTables()`           | Table and column definitions                                         |
| `getAutocompleteSchema()`     | Names for editor autocomplete                                        |
| `getQueryRelations(sql)`      | `relations` and `complete`. An incomplete list can omit dependencies |
| `getQueryProviderStatus(sql)` | Status of provider tables referenced by the SQL                      |

## SQL completions and highlighting

`getSqlCompletions()` uses offsets relative to the SQL string. For CodeMirror, subtract the query's starting position (`sqlFrom`) from the cursor and add it back to the replacement range.

~~~typescript
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete';

async function sqlSource(context: CompletionContext, sql: string, sqlFrom: number): Promise<CompletionResult | null> {
  const found = await api.getSqlCompletions({ sql, cursor: context.pos - sqlFrom, explicit: context.explicit });

  if (!found) return null;

  return {
    from: sqlFrom + found.from,
    to: sqlFrom + found.to,
    options: found.items.map(({ cursorOffset, ...item }) => ({
      ...item,
      apply: cursorOffset === undefined ? item.apply : (view, _completion, from, to) => view.dispatch({
        changes: { from, to, insert: item.apply },
        selection: { anchor: from + cursorOffset },
      }),
    })),
  };
}
~~~

Set `explicit: true` for suggestions at an empty position and `scope: 'trigger'` to include `vq_*` actions. The default scope is `query`. The method returns `null` inside string literals or when no items match. An item's `cursorOffset` positions the cursor within its inserted text.

`api.highlightSql(sql)` returns `{ from, to, kind }` tokens. Kinds are `comment`, `string`, `number`, `keyword`, `function`, `type`, `name` and `operator`.

## Read queries

`await api.query(sql, noteSource?, options?)` returns rows for one `SELECT` or `WITH` query. Use `execute()` for VaultQuery actions.

### Placeholders

Pass a note path or `TFile` as `noteSource` for `{this.*}` placeholders.

<!-- site: See [placeholders](https://docs.vaultquery.md/concepts/placeholders/) for more details. -->

~~~typescript
const file = this.app.workspace.getActiveFile();
if (!file) return;

const siblings = await api.query(`
  SELECT path, title FROM notes
  WHERE path_parent(path) = path_parent({h.sqlLiteral(this.path)})
    AND path != {h.sqlLiteral(this.path)}
`, file);
~~~

Pass `options.bindings` to `query()` or `iterateQueryBatches()` for plugin values. Braces inside supplied values stay literal. With `options.scope`, `api.parameters` supplies the `parameter` bindings from that scope.

~~~typescript
const rows = await api.query(
  "SELECT {h.sqlLiteral(this.title)} AS note, {h.sqlLiteral(parameter.label)} AS label",
  sourcePath,
  { bindings: { parameter: { label: "O'Brien {this.title}" } } },
);
~~~

### Watching a query

`watchQuery()` waits for indexing, runs once and groups relevant changes within 150 ms. If dependencies are unknown, any table change triggers a refresh. In a Markdown processor, bind the subscription to the block's lifetime.

~~~typescript
import { MarkdownRenderChild } from 'obsidian';

const child = new MarkdownRenderChild(container);
ctx.addChild(child);
const subscription = api.watchQuery(
  "SELECT task_text FROM tasks WHERE status = 'TODO'",
  {
    sourcePath: ctx.sourcePath,
    onResults(rows) {
      container.setText(rows.map(row => row.task_text).join('\n'));
    },
    onError(error) {
      container.setText(String(error));
    },
  },
);
child.register(() => subscription.dispose());
~~~

`sourcePath` supplies the note for placeholders. In async `onResults(rows, signal)` callbacks, check `signal.aborted` after each wait before rendering.

Use `refresh()` to rerun immediately. Pair `pause()` with `resume()` in a `finally` block to combine changes into one refresh. Query errors leave the subscription active. Database recovery triggers a refresh. `dispose()` removes listeners and cancels pending results.

### Iterating query batches

`iterateQueryBatches(sql, noteSource?, options?)` returns an async iterator of row arrays.

~~~typescript
const controller = new AbortController();
for await (const rows of api.iterateQueryBatches(
  'SELECT path, title FROM notes ORDER BY path',
  undefined,
  { signal: controller.signal }
)) {
  for (const row of rows) console.log(row.path);
}
~~~

- Cancel with `controller.abort()`. `AbortError` can arrive after the current read finishes. Unloading VaultQuery cancels active iterations. Call `return()` when ending manual iteration early.
- On `QueryIterationInvalidatedError`, discard partial results and retry. Indexing, saving or other database changes can interrupt a read.
- `snapshot: true` buffers all rows before the first batch. Later changes cannot interrupt delivery. `onSnapshotRead` runs after preparation, before the read.
- With a snapshot, pass `snapshotTimings` to collect milliseconds in `templateMs`, `prepareMs`, `mirrorSyncMs`, `providerReadyMs`, `databaseMs`, `workerQueueMs` and `workerSqlMs`.

### Binary values

`QueryResult` values are `string`, `number`, `boolean`, `null` or `Uint8Array`. Binary values are independent copies.

<!-- site: See [binary values](https://docs.vaultquery.md/output/exporting/#binary-values) for more details. -->

### Background query status

`api.getQueryMirrorStatus()` returns `active` and an optional `reason`. Queries fall back to the main database when background execution is unavailable.

## Write operations

> [!important] Requirements
> Set **Indexing mode** to **Real-time (as notes change)** and turn on **Settings > VaultQuery > Changes and automation > Write permissions > Enable write operations**.

Use `await api.previewQuery(sql, params?, noteSource?)` for `INSERT`, `UPDATE` and `DELETE` on notes, CSV and JSON records, other files and attached databases. `DELETE FROM notes` and `DELETE FROM other_files` also require **Allow file deletion**.

<!-- site: See [how writes work](https://docs.vaultquery.md/concepts/writing/) for more details. -->

### Preview and apply pattern

Show `before` and `after` for review. For a multi-operation preview, inspect `multiResults`. The caller supplies a `confirm` callback. `applyPreview()` returns the affected paths.

~~~typescript
import type { IVaultQueryAPI, PreviewResult } from 'vaultquery/api';

async function completeTask(
  api: IVaultQueryAPI,
  path: string,
  line: number,
  confirm: (preview: PreviewResult) => Promise<boolean>,
) {
  const caps = api.getCapabilities();
  if (!caps.writeEnabled || !caps.indexing.tasks) return [];

  const preview = await api.previewQuery(
    'UPDATE tasks SET status = ? WHERE path = ? AND line_number = ? AND status = ?',
    ['DONE', path, line, 'TODO'],
  );
  try {
    if (!preview.before.length || !(await confirm(preview))) return [];
    return await api.applyPreview(preview);
  } finally {
    if (preview.planId) api.discardPreview(preview.planId);
  }
}
~~~

### Preview lifetime and conflict checks

A `planId` identifies a single-use plan. Editing the preview cannot change the plan. Fabricated previews are rejected. Discard unused plans on cancellation or close.

Plans expire after five minutes. Relevant settings changes, database replacement and plugin unload invalidate them. Generate a new preview after a rejection or expiration.

Body edits and deletions check the complete original text. Property-only edits check frontmatter and preserve unrelated body changes. External edits can still race with binary replacements and deletions during Apply.

## Error handling

| Error code                 | Response                                      |
| -------------------------- | --------------------------------------------- |
| `VAULTQUERY_INDEX_TIMEOUT` | Retry the indexing wait or report the timeout |
| `FILE_PREVIEW_STALE`       | Generate and review a new preview             |
| `FILE_WRITE_APPLY_FAILED`  | Check the affected paths before retrying      |

`FilePreviewStaleError` identifies a stale or invalid plan. `FileWriteApplyError` reports `phase` (`preflight`, `write`, `verify`, `index` or `save`), `completedPaths`, `unknownPaths`, `untouchedPaths` and an optional `failedPath`. Check files in `unknownPaths` directly. Completed writes can still fail during indexing or saving. Recovery reindexes current files without repeating writes.

## Indexing

`api.getIndexingStatus()` returns `isIndexing` and optional `progress` with `current`, `total` and `currentFile`. Check `isIndexing` even when progress is unavailable.

| Method                            | Effect                                              |
| --------------------------------- | --------------------------------------------------- |
| `shouldIndexFile(file)`           | Synchronous eligibility check for a `TFile`         |
| `await needsIndexing(file)`       | Check whether an eligible file needs an update      |
| `await indexNote(file, content?)` | Index a `TFile`, optionally using supplied text     |
| `await reindexNote(path)`         | Reindex one path                                    |
| `await reindexVault()`            | Update changed files                                |
| `await forceReindexVault()`       | Rebuild the index                                   |
| `await getIndexedFiles()`         | Return indexed note paths and `modified` timestamps |
| `await deindex(path)`             | Remove the index entry without deleting the file    |

## Events

Use `this.registerEvent()` for plugin cleanup or `api.off(ref)` to unsubscribe earlier.

~~~typescript
const ref = api.on('vault-indexed', ({ filesIndexed, filesRemoved }) => {
  console.log(filesIndexed, filesRemoved);
});
this.registerEvent(ref);
~~~

`source` is `note`, `other-file`, `image` or `csv` (CSV and JSON). Note batches omit `tables`.

| Event                     | Payload                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `file-indexed`            | `path`, `isUpdate`, `source` and optional `tables`                                                            |
| `files-indexed`           | `paths`, `isUpdate`, `source` and optional `tables` per batch                                                 |
| `index-sweep-complete`    | `table` after the last batch of an `image_files` or `other_files` scan                                        |
| `file-removed`            | Removed indexed `path`                                                                                        |
| `vault-indexed`           | `filesIndexed`, `filesRemoved`, and `isForced` after vault indexing completes                                 |
| `provider-tables-changed` | `providerId`, `definitionId`, and changed `tables`. Attached databases report provider ID `vaultquery-sqlite` |
| `external-roots-changed`  | Current external-folder status records in `roots`                                                             |
| `database-changed`        | Attached database `id` and changed `tables`, such as `warehouse.pickups`                                      |
| `database-lost`           | `error` and `timestamp`                                                                                       |
| `database-restored`       | `timestamp`                                                                                                   |

## Executing schema statements and actions

`execute(sql, params?, noteSource?)` runs schema statements and explicit VaultQuery actions. It returns the number of rows changed, or `0` for a `SELECT` action. Schema statements remain available with file writes disabled.

~~~typescript
await api.execute(`
  CREATE VIEW IF NOT EXISTS recent_notes AS
  SELECT path, title, modified FROM notes
  WHERE modified >= unixepoch('now', '-7 days') * 1000
`);
const recent = await api.query('SELECT * FROM recent_notes ORDER BY modified DESC');
~~~

File actions require write access and real-time indexing. They bypass the preview. `execute()` waits for immediate actions. `vq_defer()` retains its delay.

~~~typescript
await api.execute('SELECT vq_set_property(?, ?, ?)', [
  'Personnel/Jim Halpert.md', 'status', 'active'
]);
~~~

## Custom SQL functions

> [!important] Requirements
> Turn on **Settings > VaultQuery > Changes and automation > Scripts and triggers > Enable JavaScript SQL functions** only for trusted code.

~~~typescript
await api.registerCustomFunction('reverse_text', `
  function reverse_text(text) {
    return text == null ? null : Array.from(String(text)).reverse().join('');
  }
`);
const rows = await api.query('SELECT title, reverse_text(title) AS reversed FROM notes');
~~~

## Third-party provider tables

Provider tables are SQL tables populated by another plugin. The third-party plugin registers the tables with VaultQuery, and a definition block in a note can specify how those tables should be populated. Queries read provider tables like any other table, including joins with notes.

> [!important] Requirements
> Turn on **Settings > VaultQuery > Integrations > Plugin integrations > Third-party provider tables**.

### Reading provider tables

Add a definition block to a note. Once VaultQuery indexes it, query the table from any note. [Places - Wikipedia](https://github.com/bobstanton/places-wikipedia) publishes nearby articles in `wiki_places`.

~~~places-wikipedia-vaultquery
id: scranton
storage: disk
storageName: wikipedia
location: 41.408, -75.662
radius: 5mi
limit: 20
~~~

~~~vaultquery
SELECT wiki.title, wiki.distance_m, wiki.url, note.path AS place_note
FROM wiki_places AS wiki
LEFT JOIN notes_with_properties AS note ON note.title = wiki.title
WHERE wiki.search_id = 'scranton'
ORDER BY wiki.search_rank
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>title</th><th>distance_m</th><th>url</th><th>place_note</th></tr></thead><tbody><tr><td>Scranton, Pennsylvania</td><td>477.7</td><td>https://en.wikipedia.org/wiki/Scranton,_Pennsylvania</td><td></td></tr><tr><td>University of Scranton</td><td>735.6</td><td>https://en.wikipedia.org/wiki/University_of_Scranton</td><td></td></tr><tr><td>Lackawanna County, Pennsylvania</td><td>5592.7</td><td>https://en.wikipedia.org/wiki/Lackawanna_County,_Pennsylvania</td><td></td></tr><tr><td>Steamtown National Historic Site</td><td>757.2</td><td>https://en.wikipedia.org/wiki/Steamtown_National_Historic_Site</td><td></td></tr><tr><td>WGGY</td><td>7407.1</td><td>https://en.wikipedia.org/wiki/WGGY</td><td></td></tr><tr><td>Marywood University</td><td>3649.5</td><td>https://en.wikipedia.org/wiki/Marywood_University</td><td></td></tr><tr><td>Lackawanna Heritage Valley National and State Heritage Area</td><td>1190.2</td><td>https://en.wikipedia.org/wiki/Lackawanna_Heritage_Valley_National_and_State_Heritage_Area</td><td></td></tr><tr><td>Leach Creek</td><td>3844.7</td><td>https://en.wikipedia.org/wiki/Leach_Creek</td><td></td></tr><tr><td>Lackawanna College</td><td>422.9</td><td>https://en.wikipedia.org/wiki/Lackawanna_College</td><td></td></tr><tr><td>Dunmore, Pennsylvania</td><td>3316.3</td><td>https://en.wikipedia.org/wiki/Dunmore,_Pennsylvania</td><td></td></tr><tr><td>Roaring Brook (Lackawanna River tributary)</td><td>1175.4</td><td>https://en.wikipedia.org/wiki/Roaring_Brook_(Lackawanna_River_tributary)</td><td></td></tr><tr><td>Scranton State School for the Deaf</td><td>2993.7</td><td>https://en.wikipedia.org/wiki/Scranton_State_School_for_the_Deaf</td><td></td></tr><tr><td>Scranton Preparatory School</td><td>1294.3</td><td>https://en.wikipedia.org/wiki/Scranton_Preparatory_School</td><td></td></tr><tr><td>Diocese of Scranton</td><td>163.8</td><td>https://en.wikipedia.org/wiki/Diocese_of_Scranton</td><td></td></tr><tr><td>Moosic, Pennsylvania</td><td>5789.2</td><td>https://en.wikipedia.org/wiki/Moosic,_Pennsylvania</td><td></td></tr><tr><td>Scranton Miners</td><td>3087.9</td><td>https://en.wikipedia.org/wiki/Scranton_Miners</td><td></td></tr><tr><td>Penn State Scranton</td><td>4747.7</td><td>https://en.wikipedia.org/wiki/Penn_State_Scranton</td><td></td></tr><tr><td>The Peach Music Festival</td><td>6777.8</td><td>https://en.wikipedia.org/wiki/The_Peach_Music_Festival</td><td></td></tr><tr><td>The Pavilion (Scranton, Pennsylvania)</td><td>6750.3</td><td>https://en.wikipedia.org/wiki/The_Pavilion_(Scranton,_Pennsylvania)</td><td></td></tr><tr><td>Pennsylvania Anthracite Heritage Museum</td><td>4301.4</td><td>https://en.wikipedia.org/wiki/Pennsylvania_Anthracite_Heritage_Museum</td><td></td></tr></tbody></table></div>
-->

### Choosing a registration model

| Feature   | Shared tables                           | Per-definition tables                 |
| --------- | --------------------------------------- | ------------------------------------- |
| Ownership | Definitions contribute to common tables | Each definition owns its tables       |
| Names     | Provider declares `tables`              | Definition reserves `requestedTables` |
| Columns   | Fixed at registration                   | Supplied with each full snapshot      |
| Refresh   | Upsert or replace matching rows         | Replace or revalidate entire tables   |

Set `loadMode` to `eager` or `lazy` on the provider. A definition can override it. Lazy tables refresh on first read, including reads through views.

Omit `storage` to use the vault database. Use `disk` to persist separately across restarts or `memory` for the current session. VaultQuery reads `storage` and the optional disk subfolder `storageName` before calling the provider's parser.

With separate storage, shared definitions must agree on both settings. Their tables and indexes share one database named after the first table. Per-definition providers use one database per definition.

### Registering shared tables

Use a unique provider ID, block language and table name. The [Wikipedia provider](https://github.com/bobstanton/places-wikipedia/blob/main/src/WikipediaProvider.ts) includes `search_id` in its primary key. A refresh replaces only one search's articles. See [its registration](https://github.com/bobstanton/places-wikipedia/blob/main/src/main.ts) for the plugin lifecycle.

This example uses the same pattern for branch rosters. Each `branch-roster` block starts with a branch ID followed by one name per line.

~~~branch-roster
scranton
Jim Halpert
Pam Beesly
~~~

~~~typescript
import { Plugin } from 'obsidian';
import { registerVaultQueryTableProviders, type VaultQueryTableProvider } from 'vaultquery/api';

const roster: VaultQueryTableProvider<{ names: string[] }> = {
  id: 'scranton.rosters',
  displayName: 'Branch rosters',
  tables: [{
    name: 'branch_staff',
    primaryKey: ['branch', 'name'],
    columns: [
      { name: 'branch', type: 'TEXT', nullable: false },
      { name: 'name', type: 'TEXT', nullable: false },
    ],
  }],
  definitionBlock: {
    language: 'branch-roster',
    parse(source) {
      const [id, ...names] = source.trim().split(/\r?\n/).map(line => line.trim());
      if (!id) throw new Error('Missing branch ID');
      return { id, request: { names: names.filter(Boolean) } };
    },
  },
  async refresh({ definitionId: branch, request }) {
    return {
      tables: {
        branch_staff: {
          replaceWhere: { branch },
          rows: request.names.map(name => ({ branch, name })),
        },
      },
    };
  },
};

export default class RosterPlugin extends Plugin {
  onload() {
    const registration = registerVaultQueryTableProviders(this.app, {
      pluginId: this.manifest.id,
      providers: [roster],
    });
    this.register(() => { void registration.then(handle => handle.dispose()); });
  }
}
~~~

Return every primary key column in each row. `replaceWhere` deletes matching rows before the upsert in the same transaction. Omit it to keep unmatched rows.

### Registering per-definition tables

Set `tables: []` and `definitionTables.format` to `json` or `csv`. Each report below reserves its own read-only table.

~~~typescript
import { Plugin } from 'obsidian';
import { registerVaultQueryTableProviders, type VaultQueryTableProvider } from 'vaultquery/api';

const reports = new Map<string, Record<string, string>[]>([
  ['branch_contacts', [
    { branch: 'Scranton', contact: 'Personnel/Michael Scott.md' },
    { branch: 'Stamford', contact: 'Personnel/Josh Porter.md' }
  ]],
  ['client_orders', [
    { client: 'Lackawanna County', order_id: '0001', status: 'Pending' },
    { client: 'Blue Cross', order_id: '0002', status: 'Delivered' }
  ]]
]);

const provider: VaultQueryTableProvider = {
  id: 'scranton.reports',
  displayName: 'Branch reports',
  loadMode: 'lazy',
  tables: [],
  definitionTables: { format: 'json' },
  definitionBlock: {
    language: 'branch-report',
    parse(source) {
      const id = source.trim();
      if (!reports.has(id)) throw new Error('Unknown report.');
      return { id, requestedTables: [id], request: {} };
    }
  },
  async refresh({ definitionId: table }) {
    const records = reports.get(table);
    if (!records?.[0]) throw new Error('Missing report data.');
    const names = Object.keys(records[0]);
    const source = JSON.stringify(records);
    const now = Date.now();
    return {
      tables: {},
      snapshots: [{
        kind: 'table',
        table,
        revision: '1',
        asOf: now,
        expiresAt: now + 3_600_000,
        document: {
          path: table,
          columns: names.map(name => ({ name, type: 'TEXT' })),
          rows: records.map(record => names.map(name => record[name] ?? null)),
          source,
          sourceBytes: new TextEncoder().encode(source).length,
          format: {
            kind: 'json', root: null, scalarRows: false, unsafeIntegers: false,
            bom: false, indent: '', newline: '\n', terminalNewline: false
          }
        }
      }]
    };
  }
};

export default class BranchReportsPlugin extends Plugin {
  onload() {
    const registration = registerVaultQueryTableProviders(this.app, {
      pluginId: this.manifest.id,
      providers: [provider],
    });
    this.register(() => { void registration.then(handle => handle.dispose()); });
  }
}
~~~

Add one `branch-report` block per report.

~~~branch-report
branch_contacts
~~~

~~~branch-report
client_orders
~~~

~~~vaultquery
SELECT branch, contact
FROM branch_contacts
ORDER BY branch
~~~

~~~vaultquery
SELECT client, order_id
FROM client_orders
WHERE status = 'Pending'
ORDER BY order_id
~~~

Table names must start with a letter and contain only ASCII letters, digits and underscores. The `sqlite_` prefix is reserved.

Return one result per reserved name.

- `snapshots` replaces rows and columns together. Set `document.path` to the table name. Change `revision` when the data changes.
- `unchangedSnapshots` requires the table name, matching revision, original `asOf`, new `validatedAt` and `expiresAt`. VaultQuery saves validation details on the next database save without rerunning queries.

Snapshots inherit the data file size limit. Set `maxSnapshotBytes` on a full snapshot to a positive integer or `null` for no byte cap. VaultQuery checks `document.sourceBytes` on import and restore. Enforce the limit during download or assembly. Column limits still apply.

Built-in `vaultquery-remote-csv` and `vaultquery-remote-json` blocks require **Remote CSV and JSON** independently of **Third-party provider tables**.

### Foreign keys

Declare `foreignKeys` on a shared table or alongside `document` on a full snapshot. Both tables must belong to the same registration for shared tables or the same definition for snapshots.

Match child `columns` to `references.columns` in parent key order. Reference a primary key or a unique index with default collation. Snapshot parents require a unique index.

VaultQuery checks references at the end of the refresh. Return tables in either order. Update or remove children in the same refresh as a parent deletion. Missing parents roll back the refresh.

### Definition and refresh options

`registerVaultQueryTableProviders()` registers available providers and listens for `VAULTQUERY_API_READY_EVENT`. Its promise can resolve before VaultQuery starts. Failed registrations retry once after five seconds. Dispose the handle on unload. For manual registration, pair `api.registerTableProvider(provider)` with `api.unregisterTableProvider(provider.id)`.

`definitionBlock.parse(source, context)` receives `path`, `blockIndex` and `blockHash`. Return an `id` unique within the provider and a serializable `request` containing every input that affects the rows. Keep IDs, requested tables and inputs stable across restarts to reuse snapshots.

- Set `definitionBlock.noteParameters: true` to use `context.resolveNoteText`. Lazy definition tables can read note-scoped values such as `{parameter.viewWest}`. Declared controls supply their coerced values, including defaults, to both remote definitions and SQL. Supply a fallback until the declaration is available. Changes resolve on the next read.
- VaultQuery resolves top-level `id` and `storageName` before parsing when note parameters are enabled. Remote CSV and JSON also support placeholders in `table`. Query parameters cannot set identifiers.
- `id: "{this.title}"` turns `New Hampshire` into `new_hampshire`. A leading digit adds an `n_` prefix. Literal IDs keep their spelling. Use a fixed ID to retain the definition across renames.
- Use `definitionBlock.completions` for key and value suggestions, `apply` for insertion text and `multiValueKeys` for keys that accept multiple values.

| Refresh context     | Contents                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `providerId`        | Registered provider ID                                                                   |
| `definitionId`      | Definition ID returned by `parse()`                                                      |
| `requestedTables`   | Optional list for shared tables, required for per-definition tables                      |
| `request`           | Request returned by `parse()`                                                            |
| `existingStatus`    | Current table status records                                                             |
| `existingSnapshots` | Saved revision, columns and optional `etag` and `lastModified` for per-definition tables |
| `forceRefresh`      | Optional request to bypass cached results                                                |
| `signal`            | Optional abort signal. Pass it to network requests                                       |

Use Unix milliseconds for `asOf` and `expiresAt`. Shared tables accept `defaultStaleAfterMs` and rows containing strings, numbers, booleans or `null`.

Declare `indexes` on shared tables or full snapshots, for example `[{ name: "by_branch", columns: ["branch"] }]`. Use exact column names in lookup order. Set `unique: true` only for unique values. Snapshot index names are table-specific. Index failures roll back replacement. Send a full snapshot to change indexes.

VaultQuery discards per-definition results if the definition changes or disappears during refresh. `getDataFileColumnNames()` supports ready snapshots and saved views selecting only CSV or JSON columns.

### Status and cleanup

`await api.getTableProviderStatus(providerId?)` reports tables, row counts, refresh times, expiration and errors. `await api.getQueryProviderStatus(sql)` filters by query.

~~~typescript
console.table(await api.getTableProviderStatus('places-wikipedia'));
console.table(await api.getQueryProviderStatus('SELECT * FROM wiki_places'));
~~~

Per-definition tables also report `lastValidatedAt`, `snapshotRevision`, `schemaChanged` and `snapshotState`.

| `snapshotState` | Description                                     |
| --------------- | ----------------------------------------------- |
| `pending`       | Waiting for the first snapshot                  |
| `refreshing`    | A refresh is running                            |
| `stale`         | The snapshot expired or its last refresh failed |
| `ready`         | The snapshot is current                         |
| `unavailable`   | No valid snapshot is available                  |

Shared rows remain queryable after unregistration. Per-definition tables stay hidden until registration and validation succeed again. Deleting or excluding a definition removes its tables. A forced reindex removes vault snapshots and restores matching provider databases on this device.

Separate storage adds `storage`, `storageName` and `storageBytes` where applicable. Size includes all tables and indexes in the database. Queries and `provider-tables-changed` events use the same names across storage modes.

`await api.clearProviderDiskStorage()` deletes all separate provider databases in this vault's plugin storage folder. The vault index remains intact.

## Attached SQLite databases

Enable **Other databases**. Use a `vaultquery-sqlite` block or register a vault-relative or absolute path. External folder indexing is optional. IDs are case-insensitive and shared with note definitions.

~~~typescript
const registration = await api.registerDatabase({
  id: 'dispatch',
  path: 'Data/warehouse.sqlite',
  loadMode: 'lazy',
  refresh: 'watch',
});
this.register(() => registration.unregister());
this.registerEvent(api.on('database-changed', ({ id, tables }) => {
  if (id === 'dispatch') console.log(tables);
}));
const rows = await api.query('SELECT * FROM dispatch.pickups');
~~~

`getDatabases()` and `getDatabaseStatus(id)` report status without loading the database. Await `getDatabaseSchema(id)` for tables, views, columns and indexes. Reload with `await registration.refresh()` or `await api.refreshDatabase(id)`. Events and query relations use qualified names such as `dispatch.pickups`.

<!-- site: See [definition settings](https://docs.vaultquery.md/querying/attached-databases/#definition) for more details. -->

In addition to real-time indexing and general write access, enable **Allow writes to attached databases**. Back up the file and close other writers. Preview one qualified statement against a standalone database. Apply replaces the entire file. File, registration or permission changes require a fresh preview.

~~~typescript
const preview = await api.previewQuery(
  'UPDATE dispatch.pickups SET dock = ? WHERE order_id = ?', [2, '0001']
);
~~~

## CSV and JSON files

> [!important] Requirements
> Turn on **Settings > VaultQuery > Indexing > Other files > Index CSV and JSON files**.

~~~typescript
const rows = await api.query('SELECT order_id, client FROM "Data/paper-orders.csv"');
const columns = await api.getDataFileColumnNames(rows);
const preview = await api.previewQuery(
  'UPDATE "Data/paper-orders.csv" SET delivery_note = ? WHERE order_id = ?',
  ['Use the loading entrance', '0001']
);
~~~

| Method                               | Purpose                                                                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `getDataFileSources()`               | Indexed paths, columns, revisions, status and errors                                                                               |
| `await getDataFileColumnNames(rows)` | Display columns without internal IDs. Pass the original query result or iterator batch. Returns `undefined` for default visibility |
| `invalidateDataFile(path)`           | Mark a source for reindexing and invalidate previews without starting a refresh                                                    |

Query `SELECT path, status, error FROM _vq_data_files` for source status (`ready`, `unvalidated` or `unavailable`).

Nested arrays appear as views such as `"Data/scranton-locations.json#details.tags"`. Join on `_vq_parent_id` and use `_vq_index` for the zero-based position. Editable arrays accept one `UPDATE` per preview. The parent table returns nested values as JSON text.

## Other file contents

> [!important] Requirements
> Select file types under **Settings > VaultQuery > Indexing > Other files > Index other file content**.

~~~typescript
const rows = await api.query(`
  SELECT path, content, content_status FROM other_files
  WHERE folder = 'Files'
`);
~~~

`other_files` includes metadata, millisecond timestamps, `content_bytes` and `content_status`. For `ready` rows, `content` is text for UTF-8 with no control characters except TAB, LF and CR. Other bytes return as `Uint8Array`. VaultQuery does not extract PDF or office document text.

`too_large` and `read_error` rows retain metadata and `content_error` with `NULL` content. See [events](#events) for change notifications.

### Other-file writes

Paths must match the selected types and exclusions. Raw CSV writes do not require **Index CSV and JSON files**.

| Operation                      | Effect                                                           |
| ------------------------------ | ---------------------------------------------------------------- |
| `INSERT (path, content)`       | Creates a new file and any missing parent folders                |
| `UPDATE ... SET content = ...` | Replaces the complete contents, including frontmatter or headers |
| `DELETE`                       | Trashes the file using Obsidian's deletion preference            |

Only `content` is editable. Pass text or `Uint8Array`. Use binary values for NUL bytes. Updates and deletions require ready indexed contents. Source and output must fit the per-file size limit.

~~~typescript
const preview = await api.previewQuery(
  'INSERT INTO other_files(path, content) VALUES (?, ?)',
  ['Files/Dispatch copy.txt', new Uint8Array([0, 255, 13, 10])]
);
~~~

Review `before` and `after` for `path` and `content`. Binary values display as byte counts. Follow the [preview and apply pattern](#preview-and-apply-pattern).

Repeated changes to a path produce one file operation. Mixed operations use `multiResults` grouped by `INSERT`, `UPDATE` or `DELETE`.

Batches support CTEs and `INSERT SELECT`. VaultQuery rejects `REPLACE`, conflict clauses, mixed target tables, custom triggers and user-defined JavaScript functions.

Replacing a CSV or JSON file with invalid contents makes its record table unavailable until corrected.
