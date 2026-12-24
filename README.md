# VaultQuery

Query and edit notes, properties, tasks, tables, CSV and JSON files, and SQLite databases using SQL. Display results as tables, charts, calendars, or Markdown.

- [Online sandbox vault](https://sandbox.vaultquery.md)
- [Detailed documentation](https://docs.vaultquery.md)

## Query notes

````sql
```vaultquery
SELECT path, title, date, event_type, party_type, michael_invited
FROM notes_with_properties
WHERE path LIKE 'Events/%'
ORDER BY date
LIMIT 10
```
````

![Query results in an interactive grid](images/grid.svg)

Modify data with [`INSERT`, `UPDATE` or `DELETE`](https://docs.vaultquery.md/data-modification/write-operations/) statements, or enable [inline editing](https://docs.vaultquery.md/data-modification/edit-results/) to make changes directly in the grid.


## Display results

Render results as interactive grids with [SlickGrid](https://github.com/6pac/SlickGrid), charts with [Chart.js](https://github.com/chartjs/Chart.js) or [Pele](https://github.com/obsidianmd/pele), and calendars with [FullCalendar](https://github.com/fullcalendar/fullcalendar). Results can also appear as Markdown tables or in custom JavaScript templates.


````sql
```vaultquery-chart
SELECT TRIM(Speaker, '[]') AS label, COUNT(*) AS value
FROM transcripts_table
GROUP BY label
ORDER BY value DESC
LIMIT 20;

config:
type: bar
title: Lines Per Character
datasetLabel: Lines
```
````

![Bar chart of lines per character](images/chart.svg)

````sql
```vaultquery-calendar
SELECT date, title, path,
       iif(path LIKE 'Pranks/%', '#f59e0b', '#2563eb') AS backgroundColor,
       iif(path LIKE 'Pranks/%', '#222222', '#ffffff') AS color
FROM notes_with_properties
WHERE path LIKE 'Events/%' OR path LIKE 'Pranks/%'
ORDER BY date

config:
visibleWeeks: 2
initialDate: first
```
````

![Events and pranks from March 20 to April 2, 2005](images/calendar.svg)

## Hierarchical grids

Display nested lists and parent-child relationships as collapsible trees.

````sql
```vaultquery
SELECT item_index, parent_index, content AS item
FROM list_items
WHERE path = 'Events/Robert California Lunch.md'
ORDER BY item_index

config:
tree: item_index, parent_index
markdown: item
```
````

![Lunch orders nested under each person in a collapsible grid](images/grid-tree.svg)

## Preview changes

`vaultquery-write` previews changes to notes, data files and image metadata before applying them.

````sql
```vaultquery-write
UPDATE headings
SET heading_text = 'Updated heading for Write Operations'
WHERE path = '{this.path}'
  AND heading_text = 'Write Operations'
```
````

![Write preview with current and proposed values](images/write.svg)

## Add rows with forms

Inline buttons can generate a form based on VaultQuery table, then create and execute an INSERT or UPDATE statements on submission.

````markdown
`vq[Add costume]{insert: halloween_costumes_table, fields: {Character*: note Personnel, Costume*: text}}`
````

![The Halloween 2005 note shows its costume table as plain Markdown in source mode, then in reading view with an Add costume button. The button opens an Insert row form, where choosing Toby Flenderson as Character and clicking Insert shows Required under the empty Costume field. With Costume set to Ghost, Insert adds the row to the table, and source mode shows it as a new Markdown table row.](images/insert-form.svg)

## Automate changes with triggers

SQL triggers respond to changes in the vault. This trigger moves checked tasks below unfinished tasks in the same list.

````sql
```vaultquery-trigger
CREATE TRIGGER completed_task_to_bottom
AFTER UPDATE OF status ON tasks
WHEN NEW.path = '{this.path}'
  AND OLD.status IN ('TODO', 'IN_PROGRESS')
  AND NEW.status = 'DONE'
BEGIN
  SELECT vq_move_completed_tasks(NEW.path, NEW.line_number);
END;
```
````

![Two tasks move to the bottom of an Obsidian checklist as each is checked](images/task-trigger.svg)

## Built-in file viewers

### CSV

Filter rows and edit cells directly in the grid. 

![Paper orders in the CSV grid with filters for each column](images/csv-viewer.svg)

### JSON

Explore nested objects and arrays in a collapsible tree. 

![JSON tree with one location expanded and summaries for two others](images/json-viewer.svg)

### SQLite

Inspect columns, keys, and indexes without attaching the database. 

![SQLite schema for warehouse pickups, including column types, constraints, and indexes](images/sqlite-viewer.svg)

## Features

- **Indexed content:** [notes and properties](https://docs.vaultquery.md/querying/notes-properties/), [tags](https://docs.vaultquery.md/querying/notes-properties/#find-notes-by-tag), [tasks and lists](https://docs.vaultquery.md/querying/tasks-lists/), [links and headings](https://docs.vaultquery.md/querying/links-headings/), [Markdown tables](https://docs.vaultquery.md/querying/markdown-tables/), [image metadata](https://docs.vaultquery.md/querying/image-metadata/), and [other file contents](https://docs.vaultquery.md/querying/other-files/).
- **Data files:** [CSV and JSON files](https://docs.vaultquery.md/querying/csv-files/), [attached SQLite databases](https://docs.vaultquery.md/querying/attached-databases/), [external folders](https://docs.vaultquery.md/querying/external-folders/), and [remote CSV and JSON](https://docs.vaultquery.md/querying/remote-csv/).
- **Output:** [interactive grids](https://docs.vaultquery.md/output/grid/), [Markdown](https://docs.vaultquery.md/output/markdown/), [charts](https://docs.vaultquery.md/output/charts/), [calendars](https://docs.vaultquery.md/output/calendar/), [JavaScript templates](https://docs.vaultquery.md/output/javascript-templates/), and [inline values](https://docs.vaultquery.md/output/inline-values/).
- **Changes:** [write operations](https://docs.vaultquery.md/data-modification/write-operations/), [inline edits](https://docs.vaultquery.md/data-modification/edit-results/), [inline buttons](https://docs.vaultquery.md/output/inline-buttons/), and [triggers](https://docs.vaultquery.md/data-modification/triggers/).
- **Extensions:** [views](https://docs.vaultquery.md/querying/views/), [custom functions](https://docs.vaultquery.md/data-modification/custom-functions/), [query parameters](https://docs.vaultquery.md/querying/query-parameters/), and [natural language queries](https://docs.vaultquery.md/querying/natural-language/).
- **Integrations:** the [Obsidian CLI](https://docs.vaultquery.md/reference/cli/) and a [plugin API](https://docs.vaultquery.md/reference/api/).

## Network use

| Service                                                                | When                                                                                                | Purpose and data sent                                                                                                             |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| jsDelivr (`cdn.jsdelivr.net`)                                          | Database startup when a download is needed                                                          | Downloads the sql.js WebAssembly runtime. **Local only** prevents downloads.                                                      |
| GitHub Releases (`github.com`, `release-assets.githubusercontent.com`) | First CR3 read or image edit with exifkit enabled                                                   | Downloads and verifies exifkit WASM. **Local only** prevents downloads.                                                           |
| GitHub (`api.github.com`)                                              | Startup                                                                                             | Checks for a newer release. **Check for new releases** turns this request off.                                                    |
| The configured model server, such as Kilo or a local Ollama            | Natural language requests, off by default                                                           | Sends the request, database schema, property names, and any configured API key. Retries include the failed SQL and error message. |
| The URL in a `vaultquery-remote-csv` or `vaultquery-remote-json` block | Remote CSV and JSON, off by default                                                                 | Downloads the data as a read-only table. Sends the URL, headers, and body defined in the block.                                   |

## Files outside the vault

- **External folders** index selected file types in folders outside the vault without copying the files into it. Indexed external files are read-only. Disabled by default.
- **Attached databases** open SQLite files by vault-relative or absolute path, including databases that other applications maintain. Writes to attached databases need a separate setting, and applying a preview replaces the entire file. Disabled by default.

See [external folders](https://docs.vaultquery.md/querying/external-folders/) and [attached SQLite databases](https://docs.vaultquery.md/querying/attached-databases/) for more details.

## Dependencies

| Library                                                                        | Purpose                                               |
| ------------------------------------------------------------------------------ | ----------------------------------------------------- |
| [Chart.js](https://github.com/chartjs/Chart.js)                                | Charts for query results                              |
| [@codemirror/lang-json](https://github.com/codemirror/lang-json)               | Syntax highlighting and folding in the JSON viewer    |
| [exifkit](https://github.com/martsokha/exifkit)                                | Image metadata editing                                |
| [exifkit-wasm](https://github.com/bobstanton/exifkit-wasm)                     | WebAssembly bindings for exifkit                      |
| [ExifReader](https://github.com/mattiasw/ExifReader)                           | Camera settings, capture dates, and GPS coordinates   |
| [FullCalendar](https://github.com/fullcalendar/fullcalendar)                   | Month, week, and day views for calendar results       |
| [markdown-table](https://github.com/wooorm/markdown-table)                     | Markdown table formatting when applying edits         |
| [obsidian-debug-logger](https://github.com/bobstanton/obsidian-debug-logger)   | Debug logging                                         |
| [obsidian-file-view](https://github.com/bobstanton/obsidian-file-view)         | Shared controls for the CSV, JSON, and SQLite viewers |
| [obsidian-update-notice](https://github.com/bobstanton/obsidian-update-notice) | Release checks and update notices                     |
| [Papa Parse](https://github.com/mholt/PapaParse)                               | CSV parsing and export                                |
| [placeholder-resolver](https://github.com/bobstanton/placeholder-resolver)     | Placeholder substitution in queries and templates     |
| [SlickGrid](https://github.com/6pac/SlickGrid)                                 | Interactive grids for query results and file previews |
| [sql.js](https://github.com/sql-js/sql.js)                                     | SQLite query engine compiled to WebAssembly           |
| [@xmldom/xmldom](https://github.com/xmldom/xmldom)                             | XML parsing for image metadata                        |
