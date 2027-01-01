---
id: vaultquery-help
title: VaultQuery Help
---

# Code block types

| Block                                                            | Purpose                                           |
| ---------------------------------------------------------------- | ------------------------------------------------- |
| `vaultquery`                                                     | Interactive grid or JavaScript template           |
| `vaultquery-markdown`, `vaultquery-chart`, `vaultquery-calendar` | Markdown table, chart or calendar                 |
| `vaultquery-parameters`                                          | Shared controls for queries in a note             |
| `vaultquery-write`                                               | Preview and apply file changes                    |
| `vaultquery-nl`                                                  | Generate a query, visualization or write preview  |
| `vaultquery-view`, `vaultquery-function`, `vaultquery-trigger`   | Define a view, JavaScript SQL function or trigger |
| `vaultquery-remote-csv`, `vaultquery-remote-json`                | Define an HTTPS data source                       |
| `vaultquery-sqlite`                                              | Attach a SQLite database                          |
| `vaultquery-schema`                                              | Indexed tables and columns                        |
| `vaultquery-examples`                                            | Function and view examples                        |
| `vaultquery-help`, `vaultquery-api-help`                         | General help and plugin API reference             |

Output and SQL references use `vaultquery-chart-help`, `vaultquery-calendar-help`, `vaultquery-markdown-help`, `vaultquery-function-help` and `vaultquery-trigger-help`.

# Notes and properties

## List recent notes

~~~vaultquery
SELECT path, title, modified
FROM notes
ORDER BY modified DESC
LIMIT 5;
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>title</th><th>modified</th></tr></thead><tbody><tr><td><span class="vq-link">Events/The 8th Annual Dundies.md</span></td><td>The 8th Annual Dundies</td><td>1368698400000</td></tr><tr><td><span class="vq-link">Events/Office Olympics.md</span></td><td>Office Olympics</td><td>1368698400000</td></tr><tr><td><span class="vq-link">Events/Halloween 2005.md</span></td><td>Halloween 2005</td><td>1368698400000</td></tr><tr><td><span class="vq-link">Events/Goodbye Toby.md</span></td><td>Goodbye Toby</td><td>1368698400000</td></tr><tr><td><span class="vq-link">Events/Conflict Resolution Session.md</span></td><td>Conflict Resolution Session</td><td>1368698400000</td></tr></tbody></table></div>
-->

## Filter by a checkbox

`notes_with_properties` stores checkbox values as the text `'true'` or `'false'`.

~~~vaultquery
SELECT path, title, michael_invited, party_type
FROM notes_with_properties
WHERE path LIKE 'Events/%'
  AND michael_invited = 'false'
LIMIT 20
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>title</th><th>michael_invited</th><th>party_type</th></tr></thead><tbody><tr><td><span class="vq-link">Events/Wilderness Retreat.md</span></td><td>Wilderness Retreat</td><td>false</td><td>corporate-retreat</td></tr><tr><td><span class="vq-link">Events/Website Launch Party.md</span></td><td>Website Launch Party</td><td>false</td><td>launch-party</td></tr><tr><td><span class="vq-link">Events/Office Olympics.md</span></td><td>Office Olympics</td><td>false</td><td></td></tr><tr><td><span class="vq-link">Events/BBQ at Jim&#x27;s.md</span></td><td>BBQ at Jim&#x27;s</td><td>false</td><td>barbecue</td></tr></tbody></table></div>
-->

<!-- site: Sandbox: [03 - Properties](https://sandbox.vaultquery.md/vaultquery/03%20-%20Properties.md) -->

## Filter by a list property

List properties are JSON arrays in `notes_with_properties`.

~~~vaultquery
SELECT path, title
FROM notes_with_properties
WHERE EXISTS (SELECT 1 FROM json_each(tags) WHERE value = 'office');
~~~

`note_properties` includes only the note path and property columns. Use `properties` for one row per scalar value or list item.

## Find notes by tag

`note_tags` counts each tag once per note, ignoring ASCII case. It includes frontmatter and body tags.

~~~vaultquery
SELECT tag_name, COUNT(*) AS note_count
FROM note_tags
GROUP BY tag_name
ORDER BY note_count DESC, tag_name;
~~~

Use `tags` for individual occurrences and edits. Only inline tags have a `line_number`.

## Search note bodies

~~~vaultquery
SELECT path, title
FROM notes
WHERE content_status = 'ready'
  AND regexp('\bObsidian\b', content)
ORDER BY path;
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>title</th></tr></thead><tbody><tr><td><span class="vq-link">01 - Schema reference.md</span></td><td>01 - Schema reference</td></tr><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>04 - Tasks</td></tr><tr><td><span class="vq-link">08 - Tables and Inline Buttons.md</span></td><td>08 - Tables and Inline Buttons</td></tr><tr><td><span class="vq-link">09 - JavaScript Rendering.md</span></td><td>09 - JavaScript Rendering</td></tr><tr><td><span class="vq-link">11 - Functions.md</span></td><td>11 - Functions</td></tr><tr><td><span class="vq-link">12 - Triggers.md</span></td><td>12 - Triggers</td></tr><tr><td><span class="vq-link">13 - CLI and Query Plans.md</span></td><td>13 - CLI and Query Plans</td></tr><tr><td><span class="vq-link">18 - External Folders.md</span></td><td>18 - External Folders</td></tr></tbody></table></div>
-->

`notes.content` excludes frontmatter. With content indexing off, `content` is empty and `content_status` is `not_indexed`.

<!-- site: See [other file contents](/querying/other-files/) for more details. -->

# Tasks and lists

## Read a checklist

`tasks_view` adds `is_complete`, `is_overdue`, `days_until_due`, `status_order` and `priority_order`. Overdue status, days until due and the default creation date for inserts through this view use the local calendar day.

~~~vaultquery
SELECT task_text, status, priority
FROM tasks_view
WHERE path = '{this.path}'
ORDER BY status_order, priority_order
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>task_text</th><th>status</th><th>priority</th></tr></thead><tbody><tr><td>Organizing company picnic</td><td>IN_PROGRESS</td><td></td></tr><tr><td>Finalize Dundies award categories ⏫ 📅 2005-09-09</td><td>TODO</td><td>high</td></tr><tr><td>Review quarterly sales report 🔼 📅 2005-04-12</td><td>TODO</td><td>medium</td></tr><tr><td>Submit expense reports 🔽 📅 2005-03-24</td><td>TODO</td><td>low</td></tr><tr><td>Get Stanley cake before he dies 🔁 every week</td><td>TODO</td><td></td></tr><tr><td>Plan office birthday party 🆔 task-main ⛔ task-blocker</td><td>TODO</td><td></td></tr><tr><td>Pick up a peach cobbler 🆔 task-blocker</td><td>TODO</td><td></td></tr><tr><td>Order pizza from Pizza By Alfredo</td><td>TODO</td><td></td></tr><tr><td>Put the hot circle of garbage where it belongs</td><td>TODO</td><td></td></tr><tr><td>Schedule conference room for meeting</td><td>TODO</td><td></td></tr><tr><td>Prepare client presentation for Dunder Mifflin Infinity</td><td>TODO</td><td></td></tr><tr><td>Plan branch merger celebration</td><td>TODO</td><td></td></tr><tr><td>Shred confidential documents</td><td>TODO</td><td></td></tr><tr><td>Update client contact info</td><td>TODO</td><td></td></tr><tr><td>Send appreciation cards to clients</td><td>TODO</td><td></td></tr><tr><td>Anchor for task inserts</td><td>TODO</td><td></td></tr><tr><td>Task list anchor</td><td>TODO</td><td></td></tr><tr><td>Invest in Serenity by Jan</td><td>TODO</td><td></td></tr><tr><td>Migrate to new copier system ❌ 2005-04-19</td><td>CANCELLED</td><td></td></tr></tbody></table></div>
-->

<!-- site: Sandbox: [04 - Tasks](https://sandbox.vaultquery.md/vaultquery/04%20-%20Tasks.md) -->

## Find overdue tasks

~~~vaultquery
SELECT path, task_text, due_date, priority
FROM tasks_view
WHERE is_overdue = 1

ORDER BY due_date
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>task_text</th><th>due_date</th><th>priority</th></tr></thead><tbody><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>Submit expense reports 🔽 📅 2005-03-24</td><td>2005-03-24</td><td>low</td></tr><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>Review quarterly sales report 🔼 📅 2005-04-12</td><td>2005-04-12</td><td>medium</td></tr><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>Finalize Dundies award categories ⏫ 📅 2005-09-09</td><td>2005-09-09</td><td>high</td></tr><tr><td><span class="vq-link">06 - Calendar.md</span></td><td>Send the Dundies invitations ⏫ 📅 2005-09-13</td><td>2005-09-13</td><td>high</td></tr><tr><td><span class="vq-link">06 - Calendar.md</span></td><td>Rehearse the opening song 🔼 📅 2005-09-14</td><td>2005-09-14</td><td>medium</td></tr><tr><td><span class="vq-link">06 - Calendar.md</span></td><td>Print the Dundies programs 🔽 📅 2005-09-15</td><td>2005-09-15</td><td>low</td></tr><tr><td><span class="vq-link">12 - Triggers.md</span></td><td>Pick up the Dundies trophies ⏫ 📅 2005-09-16</td><td>2005-09-16</td><td>high</td></tr><tr><td><span class="vq-link">06 - Calendar.md</span></td><td>Set up the karaoke machine 📅 2005-09-16</td><td>2005-09-16</td><td></td></tr></tbody></table></div>
-->

<!-- site: Sandbox: [01 - Schema reference](https://sandbox.vaultquery.md/vaultquery/01%20-%20Schema%20reference.md) -->

## Search list items

Nested items share the enclosing list's `list_index`. Reindexing can change list numbers.

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Metadata-only indexing > Index list items**.

~~~vaultquery
SELECT path, content
FROM list_items
WHERE content LIKE '%pizza%'
ORDER BY item_index

config:
height: 200px
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>content</th></tr></thead><tbody><tr><td><span class="vq-link">Events/Website Launch Party.md</span></td><td>Pizza</td></tr><tr><td><span class="vq-link">Events/Website Launch Party.md</span></td><td>Pizza with mushrooms</td></tr><tr><td><span class="vq-link">Events/Website Launch Party.md</span></td><td>Pizza without mushrooms</td></tr><tr><td><span class="vq-link">Events/Website Launch Party.md</span></td><td>White pizza</td></tr></tbody></table></div>
-->

<!-- site: Sandbox: [07 - List Items](https://sandbox.vaultquery.md/vaultquery/07%20-%20List%20Items.md) -->

## Show parent items

`list_items_view.parent_content` contains the parent item's text.

~~~vaultquery
SELECT content, indent_level, parent_content
FROM list_items_view
WHERE path = '{this.path}'
ORDER BY item_index;
~~~

# Links and headings

## Find notes linking to the current note

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Metadata-only indexing > Index links**.

~~~vaultquery
SELECT path AS source_path, COUNT(*) AS link_count
FROM links
WHERE link_target_path = '{this.path}'
GROUP BY path
ORDER BY path;
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>source_path</th><th>link_count</th></tr></thead><tbody><tr><td><span class="vq-link">12 - Triggers.md</span></td><td>1</td></tr><tr><td><span class="vq-link">Incident Reports/Chilis Incident Appendix.md</span></td><td>1</td></tr></tbody></table></div>
-->

Use [`{this.outgoingLinks}`](#placeholders) for links from the current note.

## Find broken wikilinks

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Metadata-only indexing > Index unresolved links**.

`unresolved_links` counts occurrences per source and target.

~~~vaultquery
SELECT path, link_target, link_count
FROM unresolved_links
ORDER BY path, link_target
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>link_target</th><th>link_count</th></tr></thead><tbody><tr><td><span class="vq-link">00 - Getting started.md</span></td><td>wiki-links</td><td>1</td></tr></tbody></table></div>
-->

For the original markup and location of each broken link, query `links`.

~~~vaultquery
SELECT path, original, line_number, frontmatter_key
FROM links
WHERE link_target_path IS NULL
ORDER BY path, line_number;
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>original</th><th>line_number</th><th>frontmatter_key</th></tr></thead><tbody><tr><td><span class="vq-link">00 - Getting started.md</span></td><td>[[wiki-links]]</td><td>19</td><td></td></tr></tbody></table></div>
-->

## Find links stored in frontmatter

`frontmatter_key` includes list positions such as `related.0`. Line numbers and offsets are `NULL`. Edit these links through [properties](#common-writable-targets).

~~~vaultquery
SELECT path, frontmatter_key, link_target, link_target_path
FROM links
WHERE link_type = 'frontmatter'
ORDER BY path, frontmatter_key
LIMIT 5;

~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>frontmatter_key</th><th>link_target</th><th>link_target_path</th></tr></thead><tbody><tr><td><span class="vq-link">Committees/Committee to Plan Parties.md</span></td><td>chair</td><td>Pam Beesly</td><td><span class="vq-link">Personnel/Pam Beesly.md</span></td></tr><tr><td><span class="vq-link">Committees/Committee to Plan Parties.md</span></td><td>members.0</td><td>Pam Beesly</td><td><span class="vq-link">Personnel/Pam Beesly.md</span></td></tr><tr><td><span class="vq-link">Committees/Committee to Plan Parties.md</span></td><td>members.1</td><td>Karen Filippelli</td><td><span class="vq-link">Personnel/Karen Filippelli.md</span></td></tr><tr><td><span class="vq-link">Committees/Finer Things Club.md</span></td><td>chair</td><td>Pam Beesly</td><td><span class="vq-link">Personnel/Pam Beesly.md</span></td></tr><tr><td><span class="vq-link">Committees/Finer Things Club.md</span></td><td>members.0</td><td>Pam Beesly</td><td><span class="vq-link">Personnel/Pam Beesly.md</span></td></tr></tbody></table></div>
-->

## List embedded files and notes

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Metadata-only indexing > Index embeds**.

~~~vaultquery
SELECT path, embed_target, embed_target_path, line_number
FROM embeds
ORDER BY path, line_number;
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>embed_target</th><th>embed_target_path</th><th>line_number</th></tr></thead><tbody><tr><td><span class="vq-link">Locations/Scranton.md</span></td><td>Electric City Sign.jpg</td><td>Images/Electric City Sign.jpg</td><td>9</td></tr></tbody></table></div>
-->

## List block references

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Metadata-only indexing > Index blocks**.

~~~vaultquery
SELECT path, block_id, line_number, section_type
FROM blocks
ORDER BY path, line_number
LIMIT 5;
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>block_id</th><th>line_number</th><th>section_type</th></tr></thead><tbody><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>order-pizza</td><td>121</td><td>list</td></tr><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>trash-pizza-by-alfredo</td><td>134</td><td>list</td></tr><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>task-conference</td><td>145</td><td>list</td></tr><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>task-celebration</td><td>170</td><td>list</td></tr><tr><td><span class="vq-link">04 - Tasks.md</span></td><td>task-shred</td><td>182</td><td>list</td></tr></tbody></table></div>
-->

## List section headings

~~~vaultquery
SELECT path, heading_text, line_number
FROM headings_view
WHERE path LIKE 'Events/%'
  AND level = 2
ORDER BY path, line_number
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>heading_text</th><th>line_number</th></tr></thead><tbody><tr><td><span class="vq-link">Events/Assemble Dream Team.md</span></td><td>Action Items</td><td>7</td></tr><tr><td><span class="vq-link">Events/Beach Games.md</span></td><td>Teams</td><td>7</td></tr><tr><td><span class="vq-link">Events/Beach Games.md</span></td><td>Funtivities</td><td>27</td></tr><tr><td><span class="vq-link">Events/Classy Christmas.md</span></td><td>Classy Party Requirements</td><td>9</td></tr><tr><td><span class="vq-link">Events/Conflict Resolution Session.md</span></td><td>Five Styles of Conflict Resolution</td><td>7</td></tr><tr><td><span class="vq-link">Events/Goodbye Toby.md</span></td><td>Michael&#x27;s Party Requests</td><td>9</td></tr><tr><td><span class="vq-link">Events/Office Olympics.md</span></td><td>Games</td><td>8</td></tr><tr><td><span class="vq-link">Events/The 8th Annual Dundies.md</span></td><td>Awards</td><td>7</td></tr><tr><td><span class="vq-link">Events/Website Launch Party.md</span></td><td>Party Demands</td><td>9</td></tr></tbody></table></div>
-->

<!-- site: Sandbox: [02 - Querying Notes](https://sandbox.vaultquery.md/vaultquery/02%20-%20Querying%20Notes.md) -->

# Markdown tables

VaultQuery indexes tables recognized by Obsidian, including compact tables. It skips fenced examples. Reindexing can change `table_index`. Give every column a unique heading before editing. Table writes and Markdown exports encode line breaks within cells as `<br>`.

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Content-dependent indexing > Index tables**.

~~~md
| Character           | Costume              |
| ------------------- | -------------------- |
| [[Michael Scott]]   | Two Headed Michael   |
| [[Dwight Schrute]]  | Sith Lord            |
| [[Jim Halpert]]     | Three Hole Punch Jim |

^halloween-costumes
~~~

<!-- site: Sandbox: [Halloween 2005](https://sandbox.vaultquery.md/vaultquery/Events/Halloween%202005.md) -->

## Read table rows

`row_json` contains the cells of a row as a JSON object.

~~~vaultquery
SELECT row_index, row_json
FROM table_rows
WHERE path = 'Events/Halloween 2005.md'
ORDER BY row_index
LIMIT 3
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>row_index</th><th>row_json</th></tr></thead><tbody><tr><td>0</td><td>{&quot;Character&quot;:&quot;[[Michael Scott]]&quot;,&quot;Costume&quot;:&quot;Two Headed Michael&quot;}</td></tr><tr><td>1</td><td>{&quot;Character&quot;:&quot;[[Dwight Schrute]]&quot;,&quot;Costume&quot;:&quot;Sith Lord&quot;}</td></tr><tr><td>2</td><td>{&quot;Character&quot;:&quot;[[Jim Halpert]]&quot;,&quot;Costume&quot;:&quot;Three Hole Punch Jim&quot;}</td></tr></tbody></table></div>
-->

<!-- site: Sandbox: [08 - Tables and Inline Buttons](https://sandbox.vaultquery.md/vaultquery/08%20-%20Tables%20and%20Inline%20Buttons.md) -->

## Query table cells

`table_cells` contains one row per cell.

~~~vaultquery
SELECT row_index, column_name, cell_value
FROM table_cells
WHERE path = 'Events/Halloween 2005.md'
ORDER BY row_index, column_name
LIMIT 6
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>row_index</th><th>column_name</th><th>cell_value</th></tr></thead><tbody><tr><td>0</td><td>Character</td><td>[[Michael Scott]]</td></tr><tr><td>0</td><td>Costume</td><td>Two Headed Michael</td></tr><tr><td>1</td><td>Character</td><td>[[Dwight Schrute]]</td></tr><tr><td>1</td><td>Costume</td><td>Sith Lord</td></tr><tr><td>2</td><td>Character</td><td>[[Jim Halpert]]</td></tr><tr><td>2</td><td>Costume</td><td>Three Hole Punch Jim</td></tr></tbody></table></div>
-->

## Join table cells to notes

Use `resolve_link` with the source path to match a wikilink to its note.

~~~vaultquery
SELECT p.title AS character, t.row_json ->> '$.Costume' AS costume, p.role, p.path
FROM table_rows t
JOIN notes_with_properties p
  ON p.path = resolve_link(t.row_json ->> '$.Character', t.path)
WHERE t.path = 'Events/Halloween 2005.md'
ORDER BY p.title
LIMIT 3
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>character</th><th>costume</th><th>role</th><th>path</th></tr></thead><tbody><tr><td>Angela Martin</td><td>Kitten</td><td>Accountant</td><td><span class="vq-link">Personnel/Angela Martin.md</span></td></tr><tr><td>Creed Bratton</td><td>Dracula</td><td>Quality Assurance Representative</td><td><span class="vq-link">Personnel/Creed Bratton.md</span></td></tr><tr><td>Devon White</td><td>Bum</td><td>Supplier Relations Representative</td><td><span class="vq-link">Personnel/Devon White.md</span></td></tr></tbody></table></div>
-->

### Using a dynamic table view

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Content-dependent indexing > Enable dynamic table views**.

The block ID `^halloween-costumes` names the view `halloween_costumes_table`. Tables with matching columns share a view. Filter by `path` to select one note.

~~~vaultquery
SELECT p.title AS person, p.role, c.Costume AS costume

FROM halloween_costumes_table AS c
JOIN notes_with_properties AS p
  ON p.path = resolve_link(c.Character, c.path)
WHERE c.path = 'Events/Halloween 2005.md'
ORDER BY p.role, p.title
LIMIT 3
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>person</th><th>role</th><th>costume</th></tr></thead><tbody><tr><td>Angela Martin</td><td>Accountant</td><td>Kitten</td></tr><tr><td>Kevin Malone</td><td>Accountant</td><td>Dunder Mifflin Man</td></tr><tr><td>Oscar Martinez</td><td>Accountant</td><td>A woman</td></tr></tbody></table></div>
-->

<!-- site: Sandbox: [02 - Querying Notes](https://sandbox.vaultquery.md/vaultquery/02%20-%20Querying%20Notes.md) -->

See [writable views](#insert-rows-into-table-views) to insert a row or edit a named table.

# Placeholders

Placeholders are replaced before SQL runs.

| Placeholder                | Type   | Description                                  | Example                         |
| -------------------------- | ------ | -------------------------------------------- | ------------------------------- |
| `{this.path}`              | String | Current note's full path                     | `folder/note.md`                |
| `{this.folder}`            | String | Current note's folder (trailing slash)       | `folder/`                       |
| `{this.title}`             | String | Filename without extension                   | `VaultQuery Help`               |
| `{this.name}`              | String | Filename including extension                 | `note.md`                       |
| `{this.extension}`         | String | File extension without the dot               | `md`                            |
| `{this.content}`           | String | Full Markdown content, including frontmatter |                                 |
| `{this.created}`           | Number | Creation timestamp (milliseconds)            | `1127210400000`                 |
| `{this.modified}`          | Number | Modified timestamp (milliseconds)            | `1131444000000`                 |
| `{this.size}`              | Number | File size in bytes                           | `2048`                          |
| `{this.vault}`             | String |                                              | `Vault`                         |
| `{this.today}`             | String | UTC date                                     | `2005-12-06`                    |
| `{this.now}`               | String | UTC date and time                            | `2005-12-06T10:30:00Z`          |
| `{this.localToday}`        | String | Local date                                   | `2005-12-06`                    |
| `{this.localNow}`          | String | Local date and time                          | `2005-12-06T05:30:00`           |
| `{this.year}`              | Number | Current year                                 | `2005`                          |
| `{this.month}`             | Number | Current month (1-12)                         | `12`                            |
| `{this.day}`               | Number | Current day of month                         | `6`                             |
| `{this.outgoingLinks}`     | List   | Resolved paths of linked notes               | `'folder/Note1.md', 'Note2.md'` |
| `{this.tags}`              | List   | Frontmatter tags only (without #)            | `'project', 'todo'`             |
| `{this.bodyTags}`          | List   | Body tags only (without #)                   | `'project', 'todo'`             |
| `{this.headings}`          | List   | Heading text as a SQL list                   | `'Intro', 'Summary'`            |
| `{this.<key>}`             | Varies | Frontmatter property unless built-in         | `{this.status}`                 |
| `{this.frontmatter.<key>}` | Varies | Frontmatter property by original name        | `{this.frontmatter.title}`      |

## Quoting placeholders

| Value             | SQL                           |
| ----------------- | ----------------------------- |
| Text              | `'{this.Favorite}'`           |
| Typed SQL literal | `{h.sqlLiteral(this.rating)}` |
| List              | `IN ({this.outgoingLinks})`   |

VaultQuery escapes apostrophes in text. Use quoted text for checkbox properties. `h.sqlLiteral` returns a number, `1` or `0`, `NULL`, or quoted text.

~~~vaultquery
SELECT title FROM notes WHERE path IN ({this.outgoingLinks})
~~~

<!-- site: See [helpers](/output/javascript-templates/#helpers) for more details. -->

Triggers, chart titles, dataset labels, axis labels and calendar `initialDate` accept `{this.*}`. Use `{parameter.name}` for [query parameters](#query-parameters).

# Views

Define a view in one note and query it from any note.

~~~vaultquery-view
CREATE VIEW parties AS
SELECT path, title, date, host
FROM notes_with_properties
WHERE event_type = 'party'
~~~

~~~vaultquery
SELECT title, date FROM parties
ORDER BY date, title
LIMIT 3
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>title</th><th>date</th></tr></thead><tbody><tr><td>Meredith Birthday Party</td><td>2005-04-19</td></tr><tr><td>Christmas Party 2005</td><td>2005-12-06</td></tr><tr><td>Michael&#x27;s Convention Hotel Party</td><td>2006-09-28</td></tr></tbody></table></div>
-->

<!-- site: Sandbox: [10 - Views](https://sandbox.vaultquery.md/vaultquery/10%20-%20Views.md) -->

**View preview limit** defaults to 10 rows. Set it to `0` to hide the preview. For the office timeline, enter `views` in a `vaultquery-examples` block.

# Query parameters

Declare controls under `queryParameters:` and reference values with `{parameter.name}`. Changes rerun the query. Restarting Obsidian resets the values. Write blocks also accept `queryParameters:`. Changing a referenced parameter replaces the preview. Inline queries, buttons and generated SQL can use note-scoped parameters. An undeclared SQL parameter produces an error before execution.

~~~vaultquery
SELECT title, date
FROM notes_with_properties
WHERE path LIKE 'Events/%'
  AND event_type = '{parameter.type}'
ORDER BY date
LIMIT {parameter.limit}

queryParameters:
  - name: type
    type: enum
    default: party
    optionsQuery: SELECT DISTINCT event_type FROM notes_with_properties WHERE path LIKE 'Events/%' AND event_type IS NOT NULL ORDER BY event_type
    label: Event type
  - name: limit
    type: int
    min: 1
    max: 20
    default: 10
    label: Events shown
~~~

<!-- site: ![The Event type list opens and training is chosen, then Events shown moves from 10 to 3, and the table of events updates after each change.](/images/screenshots/params.svg) -->

<!-- site: Sandbox: [21 - Query Parameters](https://sandbox.vaultquery.md/vaultquery/21%20-%20Query%20Parameters.md) -->

| Setting            | Description                                                                                             | Examples                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`             | Required identifier for parameter references                                                            | `limit` - reference with `{parameter.limit}`                                                                                                           |
| `type`             | How to interpret the input                                                                              | **string**, int, float, boolean, date, datetime, time, enum, list                                                                                      |
| `control`          | How to enter the value                                                                                  | slider, range, number, text, combobox, dropdown, segmented, toggle, multiselect, date, datetime, time<br>Omitted - infer from the parameter definition |
| `default`          | Initial selection or input                                                                              | `10` - number<br>`20, 60` - range endpoints<br>`all` - select every list option                                                                        |
| `min`/`max`/`step` | Numeric bounds and step size                                                                            | `1`<br>`range: 0, 100` - shorthand for both bounds                                                                                                     |
| `scale`            | Spacing along the range slider                                                                          | **`linear`** - equal steps<br>`log` - equal ratios, with more room near the minimum                                                                    |
| `showValue`        | Display the selected bounds beside the range slider                                                     | **`true`**, `false`                                                                                                                                    |
| `options`          | Choices available in the control                                                                        | `[open, done]`<br>Restrict enums and lists, suggest entries in a combobox                                                                              |
| `optionsQuery`     | SQL whose first column supplies the options. On a range, its smallest and largest number set the limits | `SELECT DISTINCT status ...`                                                                                                                           |
| `label`            | Text beside the control                                                                                 | `Workplace`<br>Omitted - use the parameter name                                                                                                        |
| `width`            | Space reserved for the parameter control                                                                | `240px` - fixed input width<br>`50%` - half the control strip                                                                                          |

| Placeholder                                    | Value in SQL                                         |
| ---------------------------------------------- | ---------------------------------------------------- |
| `{parameter.limit}`                            | The value; text needs quotes: `'{parameter.folder}'` |
| `{parameter.on}`                               | Booleans as `1` or `0`                               |
| `IN ({parameter.tags})`                        | A list as a quoted sequence; `NULL` when empty       |
| `{parameter.size.min}`, `{parameter.size.max}` | The ends of a range                                  |

`optionsQuery` can reference earlier parameters and reruns when they change.

Set the layout under `config:`.

| Setting                    | Description                                          | Examples                                                               |
| -------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------- |
| `queryParametersLayout`    | Arrangement of parameter controls                    | **`horizontal`** - arrange in a row<br>`vertical` - stack one per line |
| `queryParametersCollapsed` | Initial visibility of collapsible parameter controls | `true` - start collapsed<br>`false` - start expanded                   |

## Parameters across the note

`vaultquery-parameters` shares controls across the note, including compatible blocks from other plugins. Local declarations override shared names.

~~~vaultquery-parameters
queryParameters:
  - name: from
    type: date
    default: 2005-03-24
    label: From
  - name: to
    type: date
    default: 2007-12-31
    label: To
~~~

~~~vaultquery-chart
SELECT event_type AS label, COUNT(*) AS value
FROM notes_with_properties
WHERE path LIKE 'Events/%'
  AND date BETWEEN '{parameter.from}' AND '{parameter.to}'
GROUP BY event_type
ORDER BY value DESC;
config:
type: bar
title: Events by Type
datasetLabel: Events
~~~

<!-- site: ![From and To date fields above a bar chart of events by type from 2005 through 2007.](/images/screenshots/params-note.svg) -->

# How writes work

`vaultquery-write` and natural language writes show a before-and-after preview. **Apply** writes the files. Previews expire after five minutes or one use. Auto-refresh never applies changes.

Inline buttons, CLI writes, triggers and [grid edits](#edit-query-results) bypass the preview.

## Conflict checks

If a source or write setting changes, generate a new preview. Property edits check only frontmatter and preserve unrelated body edits. Binary replacements and deletions can conflict with external edits during **Apply**.

## Completion and failures

Multi-file writes can partially complete. Check completed, unknown and untouched paths before retrying. VaultQuery has no undo or version history.

<!-- site: See [API write errors](https://docs.vaultquery.md/reference/api/#preview-lifetime-and-conflict-checks) for more details. -->

# Write operations

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Changes and automation > Write permissions > Enable write operations**.
> **Also requires:** Real-time indexing.

## Preview a property change

~~~vaultquery-write
UPDATE properties
SET value = 'true'
WHERE path = 'Events/BBQ at Jim''s.md'
  AND key = 'michael_invited'
  AND value = 'false';
~~~

<!-- site: ![A preview of michael_invited changing from false to true in BBQ at Jim's, above the Apply changes and Cancel buttons.](/images/screenshots/write-property.svg) -->

See [how writes work](#how-writes-work) for preview limits and conflict checks.

## Common writable targets

| Target                           | Operations             | Details                                                                                              |
| -------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `notes`, `notes_with_properties` | Insert, update, delete | The view also writes frontmatter                                                                     |
| `properties`                     | Insert, update, delete | `value_type` sets the type. Use `array_index` to target a list item                                  |
| `tasks`, `tasks_view`            | Insert, update, delete | View inserts default to `TODO` and today's `created_date`                                            |
| `headings`, `headings_view`      | Insert, update, delete | The view defaults to level 1 and appends without `line_number`                                       |
| `list_items`, `list_items_view`  | Insert, update, delete | The view defaults to a bullet at indent 0. Deleting through the view also removes descendants        |
| `tags`                           | Insert, update, delete | Omit `line_number` to add a frontmatter tag. Use `line_number` and `insert_position` for inline tags |
| `links`                          | Insert, update, delete | Body links only. Use `line_number` and `insert_position` for placement                               |
| `table_cells`                    | Insert, update, delete | Use `cell_value` to change a cell                                                                    |
| `table_rows`                     | Insert                 | Supply column values in `row_json`                                                                   |
| Dynamic `*_table` views          | Insert, update, delete | Named columns in Markdown tables                                                                     |
| CSV and JSON files               | Insert, update, delete | One existing file per batch                                                                          |
| `other_files`                    | Insert, update, delete | Complete files of selected types                                                                     |

`blocks`, `unresolved_links`, `embeds` and `note_properties` are read-only. See [writable views](#writable-views) for examples.

## Rename a note

Set `title` to the new filename without its extension. The folder stays the same. Obsidian's link update settings apply.

~~~vaultquery-write
UPDATE notes
SET title = 'Office Olympics results'
WHERE path = 'Events/Office Olympics.md';
~~~

## Set the modification time

Set `modified` to a Unix timestamp in milliseconds. This writes the file even if the content stays unchanged.

~~~vaultquery-write
UPDATE notes
SET modified = unixepoch('2005-10-04 17:00:00Z') * 1000
WHERE path = 'Events/Office Olympics.md';
~~~

`created`, `size`, and `path` are read-only in updates.

## Update note content

Updating `content` replaces the note body and preserves frontmatter. For notes with frontmatter, a nonempty replacement without leading or trailing whitespace keeps the original whitespace on that side. An empty replacement clears the body. Backslashes in the SQL result are saved literally. Use `char(10)` for a line break.

~~~vaultquery-write
UPDATE notes
SET content = '## Snacks' || char(10) || char(10) || '- Popcorn'
WHERE path = 'Events/Viewing Party.md';
~~~

<!-- site: ![A preview of the Viewing Party note body changing from empty to a Snacks heading and list.](/images/screenshots/write-update-content.svg) -->

## Delete old notes

Deleted notes move to the trash.

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Changes and automation > Write permissions > Allow file deletion**.

~~~vaultquery-write
DELETE FROM notes
WHERE path LIKE 'Incident Reports/%'
  AND path IN (
    SELECT path
    FROM properties
    WHERE key = 'date'
      AND value < '2006-01-01'
  );
~~~

<!-- site: ![A preview of two incident reports to be deleted, with 2 rows will be deleted from table notes.](/images/screenshots/write-delete-notes.svg) -->

## Typed properties

~~~vaultquery-write
INSERT INTO properties (path, key, value, value_type)
VALUES ('Events/The 8th Annual Dundies.md', 'attendance', '42', 'number');
~~~

<!-- site: ![A preview of an attendance property with value 42 and value_type number being added to The 8th Annual Dundies.](/images/screenshots/write-typed-property.svg) -->

`value_type` accepts `string`, `number`, `boolean`, `array` and `object`. Supply arrays and objects as JSON.

<!-- site: See [CSV and JSON records](https://docs.vaultquery.md/querying/csv-files/#write-csv-and-json-records) and [other-file contents](https://docs.vaultquery.md/querying/other-files/#write-file-contents) for file-specific write restrictions. -->

## Multi-statement operation

~~~vaultquery-write
INSERT INTO notes (path, title, content)
VALUES
  ('Events/Dundies 2006.md', 'Dundies 2006', '# Dundies 2006'),
  ('Events/Dundies 2006 Tasks.md', 'Dundies 2006 Tasks', '- [ ] Reserve a table at Chili''s');

INSERT INTO properties (path, key, value)
VALUES
  ('Events/Dundies 2006.md', 'event_type', 'awards'),
  ('Events/Dundies 2006.md', 'michael_invited', 'true');
~~~

<!-- site: ![A preview listing two operations, notes and properties inserts, with Multi-statement operation affecting 4 rows across 2 operations.](/images/screenshots/write-multi-statement.svg) -->

# Writable views

See [writable targets](#common-writable-targets) for supported operations, defaults and deletion behavior.

## Create a note with properties

~~~vaultquery-write
INSERT INTO notes_with_properties (path, title, content, date, event_type, host)
VALUES (
  'Events/Scranton Strangler Trial.md',
  'Scranton Strangler Trial',
  '',
  '2010-12-09',
  'legal',
  '[[Toby Flenderson]]'
)
~~~

<!-- site: Sandbox: [03 - Properties](https://sandbox.vaultquery.md/vaultquery/03%20-%20Properties.md) -->

## Update properties through a view

~~~vaultquery-write
UPDATE notes_with_properties
SET host = '[[Committee to Plan Parties]]'
WHERE path LIKE 'Events/%'
  AND host = '[[Party Planning Committee]]'
~~~

<!-- site: ![A preview of eight events changing host from Party Planning Committee to Committee to Plan Parties.](/images/screenshots/view-update-host.svg) -->

For lists, supply a JSON array or comma-separated text. New properties infer numbers, booleans and lists. Other values default to text.

~~~vaultquery-write
UPDATE notes_with_properties
SET Address = '1725 Slough Avenue, Scranton, PA 18505', tags = json_array('office', 'branch', 'sales')
WHERE path = 'Locations/Dunder Mifflin Scranton.md';
~~~

<!-- site: ![A preview of the Dunder Mifflin Scranton note with new address and tags values, with 2 fields changed.](/images/screenshots/view-update-list.svg) -->

Set a scalar property to `NULL` to remove it.

~~~vaultquery-write
UPDATE notes_with_properties
SET party_type = NULL
WHERE path = 'Events/Website Launch Party.md'
~~~

<!-- site: ![A preview of party_type changing from launch-party to empty in Website Launch Party.](/images/screenshots/view-remove-property.svg) -->

## Insert rows into table views

Enable **Index tables** before editing a Markdown table with SQL. If the table differs from its index, wait for indexing and generate a new preview. `row_json` maps column names to cell values. Omit `row_index` to append a row, or specify a zero-based insertion position.

~~~vaultquery-write
INSERT INTO table_rows (path, table_index, row_index, row_json)
SELECT
  path,
  table_index,
  2,
  json_object('Activity', 'Paper airplane toss', 'Management Test', 'Accuracy')
FROM tables
WHERE path = 'Events/Beach Games.md'
  AND block_id = 'beach-games-funtivities';
~~~

<!-- site: ![A preview of a Paper airplane toss row being added at row 2 of the Beach Games table.](/images/screenshots/view-table-row-position.svg) -->

## Dynamic table views

~~~vaultquery-write
UPDATE beach_games_funtivities_table
SET "Management Test" = 'Courage and follow-through'
WHERE path = 'Events/Beach Games.md'
  AND table_name = 'beach-games-funtivities'
  AND Activity = 'Coal walk';
~~~

<!-- site: ![A preview of the Coal walk management test changing from Courage to Courage and follow-through.](/images/screenshots/view-dynamic-table.svg) -->

Use `table_cells` for individual cells. To delete a row, use the dynamic view.

# Edit query results

> [!important] Requirements
> Set **Indexing mode** to **Real-time (as notes change)** and turn on **Enable write operations**.

Set `editingMode` under `config:`. Select column names or `*` from one source. Only `WHERE`, `ORDER BY` and `LIMIT` may follow. Editing is unavailable with [`group` or `tree`](#grid-options).

~~~vaultquery
SELECT path, role, workplace
FROM notes_with_properties
WHERE path IN (
  'Personnel/Dwight Schrute.md',
  'Personnel/Jim Halpert.md',
  'Personnel/Pam Beesly.md'
)
ORDER BY path

config:
editingMode: apply
~~~

<!-- site: ![A role cell in a table of three people is edited to Office Administrator, then underlined as pending, with 1 pending change above the Apply changes and Cancel buttons.](/images/screenshots/edit-results.svg) -->

<!-- site: Sandbox: [22 - Editing grid cells](https://sandbox.vaultquery.md/vaultquery/22%20-%20Editing%20grid%20cells.md) -->

| Editing mode | Behavior                                                                         |
| ------------ | -------------------------------------------------------------------------------- |
| **`none`**   | Read-only                                                                        |
| `apply`      | **Apply changes** saves pending edits. Closing the table discards unsaved edits. |
| `realtime`   | Checkbox changes save immediately. Other edits save when the cell loses focus.   |

Edits save without a preview.

Click a checkbox or press `Space` to toggle it. A dash means `NULL`. Dates and times use Obsidian's display format.

**Edit row** suggests indexed values for text properties. Separate frontmatter tags with spaces or commas.

**Insert row** saves immediately, even in `apply` mode. Apply or discard pending edits first.

- **Notes** - Enter a new vault-relative path such as `Personnel/Jim Halpert.md`. The file name sets the title.
- **Tasks** - Select an existing note. Include `task_text` in the query.
- **Markdown tables** - Select a table from the results to append a row.
- **CSV** - The query selects the destination file.

## Field settings

Append `*` to require a value. Use `text`, `number`, `checkbox`, `date`, `datetime`, `note Personnel` for note links in a folder, or a list of choices such as `[Open, Closed]`. Use `list` for tags. Omit the type to keep the inferred control. An explicit type overrides the inferred control in the grid and forms. Saved values must still match the source type.

~~~vaultquery
SELECT path, table_index, row_index, Character, Costume
FROM halloween_costumes_table
WHERE path = 'Events/Halloween 2005.md'
ORDER BY row_index

config:
editingMode: apply
fields:
  Character*: note Personnel
  Costume*: text
~~~

Insert forms resolve `defaults` each time the dialog opens. Selected fields remain editable. Omitted fields use their defaults on save.

~~~vaultquery
SELECT path, date, party_type, michael_invited
FROM notes_with_properties
WHERE event_type = 'party'

config:
editingMode: apply
fields:
  date*:
  party_type*:
defaults:
  date: "{this.localToday}"
  event_type: party
  michael_invited: false
~~~

## Editable columns

| Source                          | Editable columns                                                                                         | Required columns                   |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `notes`                         | `title`, `content`                                                                                       | `path`                             |
| `notes_with_properties`         | `title`, `content`, scalar properties, nested values and `tags`                                          | `path`                             |
| `properties`                    | `key` for scalar properties, `value` for scalars and individual list items                               | `path`, `key`, `array_index`       |
| `tasks`, `tasks_view`           | `task_text`, `status`, `priority`, dates, `recurrence`, `on_completion`, `tags`, `task_id`, `depends_on` | `path`, `id`                       |
| `headings`                      | `heading_text`, `level`                                                                                  | `path`, `id`                       |
| `headings_view`                 | `heading_text`, `level`                                                                                  | `path`, `line_number`              |
| `list_items`, `list_items_view` | `content`                                                                                                | `path`, `id`                       |
| `tags`                          | `tag_name`                                                                                               | `path`, `id`                       |
| `links`                         | `link_target`, `link_text` for links in the note body                                                    | `path`, `id`                       |
| Dynamic `*_table` views         | Markdown table columns                                                                                   | `path`, `table_index`, `row_index` |
| `table_cells`                   | `cell_value`                                                                                             | `path`, `id`                       |
| `other_files`                   | `content` for indexed text files                                                                         | `path`                             |
| Vault CSV file                  | Every data column                                                                                        | None                               |
| Vault JSON file                 | Existing text, number and boolean values in scalar columns                                               | None                               |

Editing `title` [renames the note](#rename-a-note). Editing `content` requires content indexing and preserves frontmatter.

A dotted key such as `owner.name` identifies a nested property. Renaming a key requires an unused name. Use SQL to change `modified` or `properties.value_type`.

Use **Edit row** to set a task's status and date together. `done_date` requires `DONE`. `cancelled_date` requires `CANCELLED`.

## Keys

| Key                   | Action                                                              |
| --------------------- | ------------------------------------------------------------------- |
| Insert                | Opens the insert dialog when available                              |
| Shift+Enter           | Opens a multi-line editor for text cells                            |
| Ctrl+Enter, Cmd+Enter | Saves the multi-line cell editor, or opens the row editor on a cell |

Right-click a cell for **Edit row** or **Insert row**. Empty grids show an **Insert row** button when available.

If the source changes, reload the results before retrying. In `realtime` mode, **Discard and reload** clears a failed edit.

# Interactive tables

To open notes from a grid, render the `link(path, title)` column as [Markdown](#markdown-output).

~~~vaultquery
SELECT link(path, title) AS note, length(content) AS characters
FROM notes_with_properties
WHERE Favorite = 'true'
ORDER BY title;

config:
markdown: note
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>note</th><th>characters</th></tr></thead><tbody><tr><td><span class="vq-link">Alfredos Pizza Cafe</span></td><td>89</td></tr><tr><td><span class="vq-link">Lake Scranton</span></td><td>301</td></tr></tbody></table></div>
-->

See [copying and exporting](#copying-and-exporting) for result formats and binary values.

## Grid options

~~~vaultquery
SELECT workplace, role, title, path
FROM notes_with_properties
WHERE path LIKE 'Personnel/%'
ORDER BY COUNT(*) OVER (PARTITION BY workplace) DESC, workplace, role, title

config:
group: workplace
totals: count
filters: true
pin: title
widths: title=200
~~~

<!-- site: ![A personnel grid grouped by workplace, with a filter row and a total count of 71. The Dunder Mifflin group of 48 people collapses, bringing the Sabre and Other groups into view.](/images/screenshots/grid-group.svg) -->

| Option      | Value                                       | Result                                                            |
| ----------- | ------------------------------------------- | ----------------------------------------------------------------- |
| `alignment` | `left, right, center`                       | Align headers and cells in displayed column order                 |
| `group`     | Columns, outermost first                    | A collapsible row per value, in `ORDER BY` order                  |
| `tree`      | ID column, parent column                    | Each row under its parent; a missing parent makes a top-level row |
| `totals`    | `count`, `sum(column)`, `avg`, `min`, `max` | A totals row per group and a footer row                           |
| `filters`   | `true`                                      | A filter box per column; totals follow the filters                |
| `pin`       | Columns                                     | Columns stay at the left edge while scrolling                     |
| `widths`    | `column=pixels`, comma-separated            | Fixed widths; other columns size to their content                 |

The grid hides grouping and tree keys. Column names ignore case. Unknown names and invalid values are ignored.

~~~vaultquery
SELECT item_index, parent_index, content AS item
FROM list_items
WHERE path = 'Events/Robert California Lunch.md'
ORDER BY item_index

config:
tree: item_index, parent_index
markdown: item
~~~

<!-- site: ![A tree grid of lunch orders, with each order nested under the person who placed it. Jim Halpert's orders collapse, and Robert California's move up.](/images/screenshots/grid-tree.svg) -->

<!-- site: Sandbox: [20 - Grouping and Trees](https://sandbox.vaultquery.md/vaultquery/20%20-%20Grouping%20and%20Trees.md) -->

Table cells can also be [edited](#edit-query-results).

## Refresh and sizing

~~~vaultquery
SELECT title, path FROM notes ORDER BY modified DESC LIMIT 20;

config:
autoRefresh: true
maxHeight: 400px
~~~

`height`, `minHeight`, and `maxHeight` accept CSS sizes or a number of pixels.

# Markdown output

~~~vaultquery-markdown
SELECT path, link(path, title) AS note, length(content) AS characters
FROM notes_with_properties
WHERE path LIKE 'Transcripts/%'
ORDER BY title;

config:
columns: note, characters
alignment: left, right
markdown: note
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>note</th><th class="vq-right">characters</th></tr></thead><tbody><tr><td><span class="vq-link vq-link--underline">S01 Transcript</span></td><td class="vq-right">154781</td></tr><tr><td><span class="vq-link vq-link--underline">S02 Transcript</span></td><td class="vq-right">602895</td></tr><tr><td><span class="vq-link vq-link--underline">S04 Transcript</span></td><td class="vq-right">516914</td></tr><tr><td><span class="vq-link vq-link--underline">S05 Transcript</span></td><td class="vq-right">785335</td></tr><tr><td><span class="vq-link vq-link--underline">S06 Transcript</span></td><td class="vq-right">767378</td></tr><tr><td><span class="vq-link vq-link--underline">S08 Transcript</span></td><td class="vq-right">681433</td></tr><tr><td><span class="vq-link vq-link--underline">S09 Transcript</span></td><td class="vq-right">718817</td></tr></tbody></table></div>
-->

| Setting     | Description                                                           | Examples                                                                 |
| ----------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `columns`   | Comma-separated names; chooses the displayed columns and their order  | `note, characters`                                                       |
| `alignment` | Comma-separated alignments, applied to the displayed columns in order | **`left`**, `center`, `right`                                            |
| `markdown`  | SQL aliases of columns to render as Markdown                          | `note` - one column<br>`all` - every text column<br>Omitted - plain text |

[Interactive tables](#interactive-tables) also support `markdown` and `alignment`.

# JavaScript templates

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Changes and automation > Scripts and triggers > Enable JavaScript rendering**.

> [!warning]
> Templates execute JavaScript stored in the vault. Enable JavaScript rendering only for trusted vault content.

End the SQL query with `;` before `template:`. Templates receive `results` (rows), `count` (row count), `query` (SQL) and [helpers](#helpers) in `h`.

~~~vaultquery
SELECT path, title, role
FROM notes_with_properties
WHERE path LIKE 'Personnel/%' AND role IS NOT NULL
ORDER BY title LIMIT 3;
template:
return `<p>Staff shown: ${count}</p><ul>
  ${results.map(r => `<li>${h.link(r.path, r.title)} - ${h.escape(r.role)}</li>`).join('')}
</ul>`
~~~

<!-- site
<div class="vq-result not-content"><p>Staff shown: 3</p><ul><li><span class="vq-link vq-link--underline">Andy Bernard</span> - Sales Representative / Regional Manager</li><li><span class="vq-link vq-link--underline">Angela Martin</span> - Accountant</li><li><span class="vq-link vq-link--underline">Billy Merchant</span> - Property Manager</li></ul></div>
-->

<!-- site: Sandbox: [09 - JavaScript Rendering](https://sandbox.vaultquery.md/vaultquery/09%20-%20JavaScript%20Rendering.md) -->

## Helpers

### Obsidian helpers

| Helper                                       | Description                                     |
| -------------------------------------------- | ----------------------------------------------- |
| `h.link(path, text?)`                        | Create HTML internal link                       |
| `h.wikilink(path, alias?)`                   | Create wikilink `[[path]]` or `[[path\|alias]]` |
| `h.wikilinkHeading(path, heading, display?)` | Link to heading `[[path#heading]]`              |
| `h.wikilinkBlock(path, blockId, display?)`   | Link to block `[[path#^id]]`                    |
| `h.pathToTitle(path)`                        | Extract display title from path                 |
| `h.markdownLink(label, url)`                 | Build a Markdown link with an encoded URL       |
| `h.hasTag(tags, tag)`                        | Match tags with or without a leading `#`        |
| `h.joinPresent(values, delimiter?)`          | Join only non-empty values                      |
| `h.renderWikilinks(text)`                    | Render wikilinks as HTML                        |

### String manipulation

| Helper                                                          | Description                                        |
| --------------------------------------------------------------- | -------------------------------------------------- |
| `h.escape(text)`                                                | HTML escape                                        |
| `h.lower(text)`, `h.upper(text)`                                |                                                    |
| `h.capitalize(text)`                                            | Capitalize first letter                            |
| `h.trim(text)`                                                  | Trim whitespace                                    |
| `h.truncate(text, length?, suffix?)`                            | Truncate with ellipsis; defaults to 200 characters |
| `h.slugify(text)`                                               | URL-safe slug                                      |
| `h.replace(text, search, replacement)`                          | Replace all occurrences                            |
| `h.regexReplace(text, pattern, replacement)`                    |                                                    |
| `h.split(text, delimiter)`                                      | Split to array                                     |
| `h.before(text, delimiter)`, `h.after(text, delimiter)`         | First delimiter                                    |
| `h.beforeLast(text, delimiter)`, `h.afterLast(text, delimiter)` | Last delimiter                                     |
| `h.unquote(text)`                                               | Remove surrounding quotes                          |
| `h.isBlank(text)`                                               | Check if empty/whitespace                          |
| `h.stripHtml(text)`                                             | Remove HTML tags                                   |
| `h.nl2br(text)`                                                 | Newlines to `<br>`                                 |

### Path helpers

| Helper                  | Description                |
| ----------------------- | -------------------------- |
| `h.filename(path)`      | Filename with extension    |
| `h.pathBasename(path)`  | Filename without extension |
| `h.pathExtension(path)` | Extension without dot      |
| `h.pathParent(path)`    | Parent folder path         |

### Formatting

| Helper                                  | Description                                    |
| --------------------------------------- | ---------------------------------------------- |
| `h.formatDate(timestamp, format?)`      | Format date (tokens: YYYY, MM, DD, HH, mm, ss) |
| `h.formatNumber(num, decimals?)`        | Format with locale separators                  |
| `h.formatBytes(bytes, decimals?)`       | Human-readable file size                       |
| `h.pluralize(count, singular, plural?)` |                                                |

### Arrays and objects

| Helper                             | Description        |
| ---------------------------------- | ------------------ |
| `h.join(array, delimiter?)`        |                    |
| `h.first(array)`, `h.last(array)`  |                    |
| `h.unique(array)`                  | Remove duplicates  |
| `h.sortBy(array, key, direction?)` | Sort by property   |
| `h.groupBy(array, key)`            | Group by property  |
| `h.sum(array)`, `h.avg(array)`     |                    |
| `h.min(array)` / `h.max(array)`    |                    |
| `h.keys(obj)`, `h.values(obj)`     |                    |
| `h.entries(obj)`                   | Key-value pairs    |
| `h.pick(obj, ...keys)`             | Select properties  |
| `h.omit(obj, ...keys)`             | Exclude properties |
| `h.json(value, pretty?)`           | Stringify to JSON  |
| `h.parseJson(text)`                | Parse JSON string  |

### SQL and null handling

| Helper                           | Description                           |
| -------------------------------- | ------------------------------------- |
| `h.sqlIn(array)`                 | Format for IN clause: `'a', 'b', 'c'` |
| `h.sqlEscape(value)`             | Escape single quotes                  |
| `h.sqlLiteral(value)`            | Format as SQL literal                 |
| `h.default(value, defaultValue)` | Fallback for null/undefined           |
| `h.ifEmpty(value, replacement)`  | Replace empty strings                 |

# Inline values

Use `vq{...}` inside inline code with `SELECT` or `WITH`. The first column of the first row supplies the value. Empty results and SQL `NULL` display as blank.

~~~text
I have `vq{SELECT COUNT(*) FROM tasks WHERE path = '{this.path}' AND status = 'TODO'}` open tasks.
~~~

<!-- site: ![The sentence I have 3 open tasks, with the count filled in by the query.](/images/screenshots/inline-value.svg) -->

Visible values refresh automatically when auto-refresh is enabled. In Live Preview, `{this.*}` refers to the note in that pane.

# Inline buttons

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Changes and automation > Inline actions > Enable inline buttons**.

Use `insert:` or `edit:` inside an inline button to open a form. SQL runs on click.

| Syntax                               | Description                        |
| ------------------------------------ | ---------------------------------- |
| ``vq[Label]{SQL}``                   | Button with the accent color       |
| ``vq.[Label]{SQL}``                  | Plain button without accent color  |
| ``vq.danger[Label]{SQL}``            | Button with the CSS class `danger` |
| ``vq.mod-warning.large[Label]{SQL}`` | Button with multiple CSS classes   |

`SELECT` copies results as Markdown. `INSERT`, `UPDATE`, and `DELETE` change files immediately, without a preview.

~~~text
`vq[Copy favorites]{SELECT title FROM notes_with_properties WHERE Favorite = 'true' ORDER BY title}`
~~~

~~~text
`vq.mod-warning[Complete all]{UPDATE tasks SET status = 'DONE' WHERE path = '{this.path}' AND status = 'TODO'}`
~~~

<!-- site: ![A Complete all button above three open tasks is clicked, and all three tasks are checked off.](/images/screenshots/inline-button.svg) -->

> [!tip] Tip
> If button clicks lose edits, increase **Settings > VaultQuery > Changes and automation > Inline actions > Inline button debounce**.

## Insert forms

Use the grid's [field settings](#field-settings) and `defaults` without a grid. List fields in display order or omit `fields` for all insertable columns. Only **Insert** writes the row.

~~~text
`vq[Add task]{insert: tasks, fields: {task_text*: text, due_date: date}, defaults: {status: TODO, due_date: "{this.localToday}"}}`
~~~

Tasks default to the containing note. Set `path` for another note. For `notes` and `notes_with_properties`, enter a new note path. For CSV, use the vault-relative file path as `insert`.

~~~text
`vq[Add costume]{insert: halloween_costumes_table, fields: {Character*: note Personnel, Costume*: text}}`
~~~

<!-- site: ![The Halloween 2005 note shows its costume table as plain Markdown in source mode, then in reading view with an Add costume button. The button opens an Insert row form, where choosing Toby Flenderson as Character and clicking Insert shows Required under the empty Costume field. With Costume set to Ghost, Insert adds the row to the table, and source mode shows it as a new Markdown table row.](/images/screenshots/insert-form.svg) -->

For Markdown tables, narrow the destinations with `path` or `blockId`. If several tables match, choose one in the form.

~~~text
`vq.[Add supplies]{insert: daily_supplies_table, blockId: daily-supplies, fields: {Date*: date, Item*: text, Quantity*: number}, defaults: {Quantity: 1}}`
~~~

## Edit forms

`edit:` opens **Edit row** with the current values. **Save** applies changes immediately. Use the grid's [field settings](#field-settings) or omit `fields` to show all editable fields. Only insert forms accept `defaults`.

Notes, properties and tasks default to the containing note. Set `path` to target another note.

~~~text
`vq[Edit event]{edit: notes_with_properties, fields: {date*: date, party_type: text, michael_invited: checkbox, tags: list}}`
~~~

Use `where` to match exactly one row. All conditions must match. Values support [placeholders](#placeholders).

~~~text
`vq[Edit task]{edit: tasks, path: "04 - Tasks.md", where: {block_id: order-pizza}, fields: {task_text*: text, due_date: date}}`
~~~

For Markdown tables, use `path` or `blockId` to narrow the search. For CSV, use the file path as the source.

~~~text
`vq[Edit costume]{edit: halloween_costumes_table, blockId: halloween-costumes, where: {Character: "[[Jim Halpert]]"}, fields: {Costume*: text}}`

`vq[Edit order]{edit: "Data/paper-orders.csv", where: {order_id: "0001"}, fields: {client*: text, reams*: number}}`
~~~

# Copying and exporting

**Copy or export** includes all rows in the displayed sort and column order. Markdown, CSV and JSON exports use the visible columns. Internal comparison flags stay out of write preview exports.

<!-- site: ![A menu with Copy as Markdown, Copy as CSV, Copy as JSON, Save as Markdown, Save as CSV, and Save as JSON.](/images/screenshots/export-menu.svg) -->

## Save destinations

Desktop exports open a save dialog. Android exports use Downloads when Obsidian has All Files access. Other environments save under **Settings > VaultQuery > Queries and output > Result display > Export folder**.

The default vault-relative folder is `VaultQuery Exports`. Generated filenames contain a timestamp.

## Clipboard limits

| Platform | Maximum copied output |
| -------- | --------------------- |
| Desktop  | 50 MiB                |
| Mobile   | 512 KiB               |

## Binary values

Grids show the byte count for binary values. Convert them to text before exporting.

~~~vaultquery
SELECT path, hex(content) AS content_hex
FROM other_files
WHERE typeof(content) = 'blob'
ORDER BY path;
~~~

# CSV and JSON files

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Other files > Index CSV and JSON files**.

Quote the vault-relative file path as the table name. [External files](#external-folders) use absolute paths.

~~~vaultquery
SELECT name, category, latitude, longitude, active
FROM "Data/scranton-locations.json"
ORDER BY name
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>name</th><th>category</th><th>latitude</th><th>longitude</th><th>active</th></tr></thead><tbody><tr><td>Dunder Mifflin Scranton</td><td>office</td><td>41.41472829789666</td><td>-75.65665155860694</td><td>1</td></tr><tr><td>Lake Scranton</td><td>outdoors</td><td>41.3834</td><td>-75.6335</td><td>1</td></tr><tr><td>Schrute Farms</td><td>farm</td><td>41.59454698172476</td><td>-75.23881097072153</td><td>1</td></tr></tbody></table></div>

Sandbox: [14 - CSV and JSON Files](https://sandbox.vaultquery.md/vaultquery/14%20-%20CSV%20and%20JSON%20Files.md)
-->

## CSV values

~~~vaultquery
SELECT
  order_id,
  client,
  CAST(reams AS INTEGER) AS reams,
  ROUND(CAST(reams AS INTEGER) * CAST(unit_price AS REAL), 2) AS total,
  sales_rep,
  delivery_note
FROM "Data/paper-orders.csv"
WHERE status = 'Pending'
ORDER BY total DESC
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>order_id</th><th>client</th><th>reams</th><th>total</th><th>sales_rep</th><th>delivery_note</th></tr></thead><tbody><tr><td>0003</td><td>Dunmore High School</td><td>150</td><td>975</td><td>Personnel/Jim Halpert.md</td><td>Keep the art room order separate</td></tr><tr><td>0001</td><td>Lackawanna County</td><td>100</td><td>650</td><td>Personnel/Jim Halpert.md</td><td>Deliver to reception</td></tr><tr><td>0006</td><td>Pennsylvania Paper</td><td>60</td><td>435</td><td>Personnel/Pam Beesly.md</td><td>Call before delivery.
Use the loading entrance.</td></tr><tr><td>0004</td><td>Local Library</td><td>40</td><td>320</td><td>Personnel/Pam Beesly.md</td><td></td></tr></tbody></table></div>
-->

CSV files require UTF-8, comma separators, a header and a consistent field count. Cast numeric fields before calculations.

## JSON values

Each object in a root array becomes a row. For a root object with exactly one array property, that array provides the rows. Other root objects become a single row. Scalar arrays use one `value` column.

~~~vaultquery
SELECT name,
       details ->> '$.address' AS address,
       details ->> '$.tags[0]' AS first_tag
FROM "Data/scranton-locations.json"
ORDER BY name
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>name</th><th>address</th><th>first_tag</th></tr></thead><tbody><tr><td>Dunder Mifflin Scranton</td><td>1725 Slough Avenue, Scranton, Pennsylvania</td><td>office</td></tr><tr><td>Lake Scranton</td><td>Scranton, Pennsylvania</td><td>lake</td></tr><tr><td>Schrute Farms</td><td>Scranton, Pennsylvania</td><td>farm</td></tr></tbody></table></div>
-->

## JSON arrays

Nested arrays have views named `file#path.to.array`. Join `_vq_parent_id` to the parent's `_vq_row_id`. Objects expose their fields as columns. Scalars use `value`. Order by the zero-based `_vq_index`.

~~~vaultquery
SELECT l.name AS location, t.value AS tag
FROM "Data/scranton-locations.json" AS l
JOIN "Data/scranton-locations.json#details.tags" AS t
  ON t._vq_parent_id = l._vq_row_id
ORDER BY l.name, t._vq_index
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>location</th><th>tag</th></tr></thead><tbody><tr><td>Dunder Mifflin Scranton</td><td>office</td></tr><tr><td>Dunder Mifflin Scranton</td><td>branch</td></tr><tr><td>Lake Scranton</td><td>lake</td></tr><tr><td>Lake Scranton</td><td>recreation</td></tr><tr><td>Schrute Farms</td><td>farm</td></tr><tr><td>Schrute Farms</td><td>bed-and-breakfast</td></tr></tbody></table></div>
-->

## Result columns

`_vq_row_id` distinguishes duplicate records. Row IDs and array positions can change after reindexing. The grid hides `_vq_row_id` by default. In mixed results, alias hidden underscore-prefixed columns to display them.

## Write CSV and JSON records

~~~vaultquery-write
UPDATE "Data/scranton-locations.json"
SET details = json_set(details, '$.featured', 1)
WHERE name = 'Schrute Farms'
~~~

Each batch targets one existing file. Triggers cannot write data files. Among data-file views, only JSON arrays accept writes.

CSV inserts require a column list or `DEFAULT VALUES`. Omitted fields become `''`. CSV rejects `NULL` and binary values.

~~~vaultquery-write
INSERT INTO "Data/paper-orders.csv" (order_id, client)
VALUES ('DOCS-001', 'Schrute Farms');
~~~

In JSON, `NULL` clears an existing value and leaves missing keys absent. Use `1` or `0` for booleans and JSON text for nested values. Files with integers outside JavaScript's safe range are read-only.

JSON array views accept one `UPDATE` per preview.

~~~vaultquery-write
UPDATE "Data/scranton-locations.json#details.contacts"
SET role = 'Assistant to the Regional Manager'
WHERE role = 'Assistant Regional Manager'
~~~

Add or remove items through the parent record.

~~~vaultquery-write
UPDATE "Data/scranton-locations.json"
SET details = json_insert(details, '$.contacts[#]', json_object('name', 'Pam Beesly', 'role', 'Receptionist'))
WHERE name = 'Dunder Mifflin Scranton'
~~~

Arrays outside the records, such as other arrays in a root object, are read-only.

Deleting all records retains the file. Use [other-file writes](#write-file-contents) to create or delete files.

<!-- site: See [how writes work](/concepts/writing/) for more details. -->

## Built-in file viewers

CSV and JSON viewers require no indexing. Edits save directly, even with write operations disabled. Change viewer settings under **Settings > VaultQuery > Indexing > Other files**, then reload VaultQuery.

### Open JSON files

**Tree** summarizes collapsed objects and shows array counts. Large branches expand in groups of 100. Select a line number to reveal it in **Source**.

**Edit source** supports folding, highlighting and search. Use it to correct invalid JSON.

### Open CSV files

Filter columns or edit cells directly. Leaving a cell saves the edit. **Edit source** opens the file as text.

After an external change, **CSV changed elsewhere** indicates unsaved edits. Copy them before closing the view.

<!-- site: See [edit query results](/data-modification/edit-results/) for more details. -->

### Open SQLite files

The [SQLite browser](#browse-a-sqlite-file) is read-only and requires no attachment.

## Diagnostics

Blank or duplicate CSV headers, reserved row names, `_vq_` headers, malformed records, unsupported JSON shapes, and names that collide under SQLite identifier comparison make a source unavailable.

~~~vaultquery
SELECT path, status, error
FROM _vq_data_files
WHERE path LIKE 'Data/%'
ORDER BY path
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>status</th><th>error</th></tr></thead><tbody><tr><td>Data/branches.csv</td><td>ready</td><td></td></tr><tr><td>Data/paper-orders.csv</td><td>ready</td><td></td></tr><tr><td>Data/scranton-locations.json</td><td>ready</td><td></td></tr><tr><td>Data/transcript-files.csv</td><td>ready</td><td></td></tr></tbody></table></div>
-->

Correct the source and reindex to restore the table.

## Limits

| Limit        | Value          |
| ------------ | -------------- |
| Source file  | 50 MiB         |
| User columns | 1,999 per file |

`dataFileMaxSizeMiB` in the plugin's `data.json` overrides the source-file limit. Disable the plugin before editing this setting. The Markdown file-size setting does not control data-file tables.

# Attached SQLite databases

## Browse a SQLite file

Open a standalone `.sqlite`, `.sqlite3` or `.db` file without enabling **Other databases**. The [attachment size and journal limits](#definition) apply.

- **Schema** lists columns, keys, defaults and indexes. Copy one or all schemas as Markdown tables.
- **Data** sorts and filters all rows. The count reflects the filters. Long values appear shortened.
- **Reload database** loads a fresh snapshot.

**Copy attachment block** and **Copy query** use the same filename-based ID. Change both IDs if a name conflicts. To switch viewers, disable **Open SQLite files in VaultQuery** and reload VaultQuery.

## Attach a database to query it

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Other files > Other databases**.

Define the attachment in a `vaultquery-sqlite` block. Prefix table names with its ID.

~~~vaultquery-sqlite
id: warehouse
path: Data/warehouse.sqlite
~~~

~~~vaultquery
SELECT dock, pickup_time, order_id, assigned_to
FROM warehouse.dock_schedule
ORDER BY dock, pickup_time
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>dock</th><th>pickup_time</th><th>order_id</th><th>assigned_to</th></tr></thead><tbody><tr><td>1</td><td>08:00</td><td>0001</td><td>Personnel/Darryl Philbin.md</td></tr><tr><td>1</td><td>09:00</td><td>0004</td><td>Personnel/Lonny Collins.md</td></tr><tr><td>2</td><td>08:30</td><td>0003</td><td>Personnel/Roy Anderson.md</td></tr><tr><td>2</td><td>09:30</td><td>0006</td><td>Personnel/Darryl Philbin.md</td></tr></tbody></table></div>

Sandbox: [24 - Attached SQLite databases](https://sandbox.vaultquery.md/vaultquery/24%20-%20Attached%20SQLite%20databases.md)
-->

Attached tables can join vault tables and data files.

~~~vaultquery-markdown
SELECT
  p.pickup_time,
  p.dock,
  o.client,
  o.reams,
  link(n.path, n.title) AS warehouse_staff,
  o.delivery_note
FROM warehouse.pickups AS p
JOIN "Data/paper-orders.csv" AS o ON o.order_id = p.order_id
JOIN notes AS n ON n.path = p.assigned_to
WHERE o.status = 'Pending'
ORDER BY p.pickup_time
config:
markdown: warehouse_staff
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>pickup_time</th><th>dock</th><th>client</th><th>reams</th><th>warehouse_staff</th><th>delivery_note</th></tr></thead><tbody><tr><td>08:00</td><td>1</td><td>Lackawanna County</td><td>100</td><td><span class="vq-link">Darryl Philbin</span></td><td>Deliver to reception</td></tr><tr><td>08:30</td><td>2</td><td>Dunmore High School</td><td>150</td><td><span class="vq-link">Roy Anderson</span></td><td>Keep the art room order separate</td></tr><tr><td>09:00</td><td>1</td><td>Local Library</td><td>40</td><td><span class="vq-link">Lonny Collins</span></td><td></td></tr><tr><td>09:30</td><td>2</td><td>Pennsylvania Paper</td><td>60</td><td><span class="vq-link">Darryl Philbin</span></td><td>Call before delivery.
Use the loading entrance.</td></tr></tbody></table></div>
-->

## Definition

| Setting          | Description                                                                            | Examples                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `id`             | Required unique alias starting with a letter. Use letters, digits and underscores only | `warehouse`                                                                                                          |
| `path`           | Vault-relative or absolute path                                                        | `Data/warehouse.sqlite`                                                                                              |
| `loadMode`       | When to load the database                                                              | **`lazy`** - on first use, including schema completion<br>`eager` - during indexing                                  |
| `refresh`        | When to check for a new file version                                                   | **`watch`** - follow file changes<br>`interval` - check every `refreshMinutes` minutes<br>`manual` - use **Refresh** |
| `refreshMinutes` | Minutes between scheduled checks                                                       | **`15`**                                                                                                             |

IDs cannot be `main`, `temp`, or start with `sqlite_`.

Absolute paths can point to any database Obsidian can read, regardless of external folders, selected file types or exclusions.

Each file loads fully into memory. Nonempty WAL or rollback journals prevent attachment. **Maximum provider database size on disk** defaults to 256 MiB per database or disk-backed provider table, including indexes. A query can use up to ten such sources.

<!-- site: See [settings](/concepts/settings-permissions/#schedule-and-storage) for more details. -->

## Write attached databases

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Changes and automation > Write permissions > Allow writes to attached databases**.
>
> **Also requires:** **Enable write operations** and real-time indexing.

~~~vaultquery-write
UPDATE warehouse.pickups
SET dock = CASE dock WHEN 1 THEN 2 ELSE 1 END
WHERE order_id = '0001'
~~~

Preview one qualified `INSERT`, `UPDATE` or `DELETE` on a private copy. Joins to other databases or vault tables are unavailable. Changes beyond the preview, including cascading deletes, can block the write.

**Apply** replaces the entire file and requires space for a temporary copy. Close other writers and back up the database. VaultQuery checks for conflicts but cannot lock out apps or sync clients. If replacement is interrupted, the adjacent `.backup` file holds the original until replacement succeeds.

The setting covers every attached database, in the vault or an external folder. A note cannot grant itself write access.

# Image metadata

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Other files > Index image metadata**.

Exclude patterns apply to images in the vault and [external folders](#external-folders).

~~~vaultquery
SELECT basename, width, height, camera_model, captured
FROM image_files
WHERE path LIKE 'Images/%'
ORDER BY basename
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>basename</th><th>width</th><th>height</th><th>camera_model</th><th>captured</th></tr></thead><tbody><tr><td>Dunder Mifflin Billboard</td><td>1920</td><td>1080</td><td></td><td></td></tr><tr><td>Dunder Mifflin Scranton</td><td>5184</td><td>3456</td><td>Canon EOS REBEL T2i</td><td>1278776471000</td></tr><tr><td>Electric City Sign</td><td>6817</td><td>4732</td><td></td><td></td></tr><tr><td>Lake Scranton</td><td>10250</td><td>1804</td><td>COOLPIX S230</td><td>1341194769000</td></tr><tr><td>Pennsylvania Paper and Supply</td><td>1810</td><td>1594</td><td>KODAK C340 ZOOM DIGITAL CAMERA</td><td>1193494386000</td></tr><tr><td>Poor Richards</td><td>800</td><td>531</td><td></td><td></td></tr><tr><td>Schrute Farms</td><td>1920</td><td>1280</td><td>Canon EOS 5D Mark II</td><td>1338823869000</td></tr><tr><td>Steamtown Mall</td><td>1932</td><td>2576</td><td>KODAK C340 ZOOM DIGITAL CAMERA</td><td>1193482855000</td></tr></tbody></table></div>

Sandbox: [17 - Image Metadata](https://sandbox.vaultquery.md/vaultquery/17%20-%20Image%20Metadata.md)
-->

## Normalized fields

<!-- site: See [`image_files`](/concepts/schema/#image_files) for more details. -->

Use `captured_local` for calendar dates. `captured` is in milliseconds and represents UTC when an offset is available. `location` contains signed decimal degrees as `latitude, longitude`. Use `oriented_width` and `oriented_height` for display dimensions.

~~~vaultquery
SELECT basename, location, captured, camera_model
FROM image_files
WHERE location IS NOT NULL
ORDER BY captured DESC
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>basename</th><th>location</th><th>captured</th><th>camera_model</th></tr></thead><tbody><tr><td>Lake Scranton</td><td>41.383, -75.633</td><td>1341194769000</td><td>COOLPIX S230</td></tr><tr><td>Schrute Farms</td><td>41.5947, -75.2385</td><td>1338823869000</td><td>Canon EOS 5D Mark II</td></tr><tr><td>Dunder Mifflin Scranton</td><td>41.41445, -75.65705</td><td>1278776471000</td><td>Canon EOS REBEL T2i</td></tr><tr><td>Pennsylvania Paper and Supply</td><td>41.41361, -75.6625</td><td>1193494386000</td><td>KODAK C340 ZOOM DIGITAL CAMERA</td></tr><tr><td>Steamtown Mall</td><td>41.40833, -75.66806</td><td>1193482855000</td><td>KODAK C340 ZOOM DIGITAL CAMERA</td></tr><tr><td>Dunder Mifflin Billboard</td><td>41.41005, -75.660372</td><td></td><td></td></tr><tr><td>Electric City Sign</td><td>41.408889, -75.661944</td><td></td><td></td></tr><tr><td>Poor Richards</td><td>41.401122, -75.673516</td><td></td><td></td></tr></tbody></table></div>
-->

## Read embedded tags

`image_metadata` contains one row per embedded tag.

~~~vaultquery
SELECT section, tag, value
FROM image_metadata
WHERE path = 'Images/Schrute Farms.jpg'
ORDER BY section, tag
LIMIT 10
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>section</th><th>tag</th><th>value</th></tr></thead><tbody><tr><td>Thumbnail</td><td>Compression</td><td>6</td></tr><tr><td>Thumbnail</td><td>JPEGInterchangeFormat</td><td>1180</td></tr><tr><td>Thumbnail</td><td>JPEGInterchangeFormatLength</td><td>5621</td></tr><tr><td>Thumbnail</td><td>ResolutionUnit</td><td>inches</td></tr><tr><td>Thumbnail</td><td>XResolution</td><td>72</td></tr><tr><td>Thumbnail</td><td>YResolution</td><td>72</td></tr><tr><td>Thumbnail</td><td>type</td><td>image/jpeg</td></tr><tr><td>composite</td><td>FieldOfView</td><td>26.3 deg</td></tr><tr><td>composite</td><td>FocalLength35efl</td><td>77.08078736347034 mm</td></tr><tr><td>composite</td><td>ScaleFactorTo35mmEquivalent</td><td>2.9</td></tr></tbody></table></div>

See [`image_metadata`](/concepts/schema/#image_metadata) for more details.
-->

## Formats and status

Supported formats include JPEG, PNG, GIF, WebP, AVIF, HEIC, TIFF, JPEG XL, and camera raw files. BMP, ICO, and SVG provide dimensions only. Turning off **Enable exifkit** skips Canon CR3 files and disables all image metadata edits.

| `metadata_status` | Meaning                                                            |
| ----------------- | ------------------------------------------------------------------ |
| `ready`           | Metadata was read                                                  |
| `no_metadata`     | No supported embedded metadata was present                         |
| `unsupported`     | No parser reads the format, or its embedded metadata is incomplete |
| `read_error`      | The source could not be read                                       |

## Edit image metadata

`UPDATE image_files` edits embedded metadata in vault images. Requires **Enable exifkit**, **Enable write operations** and real-time indexing. External images are read-only.

~~~vaultquery-write
UPDATE image_files
SET title = 'Scranton office', rating = 4,
    keywords = json_array('Paper', 'Scranton')
WHERE path = 'Images/Dunder Mifflin Scranton.jpg';
~~~

JPEG, PNG, WebP, HEIC, HEIF, AVIF, JPEG XL, TIFF and Olympus ORF support EXIF edits. Canon CR3 and other RAW formats are read-only.

- **Location** includes `latitude`, `longitude`, `altitude`, `gps_direction` and `gps_direction_ref` (`T` or `M`). Set both coordinates to `NULL` to remove the EXIF coordinate pair. Other location tags remain.
- **Capture time** uses `captured_local` (`2005-03-24 12:00:00`) and `captured_offset` (`-05:00`). VaultQuery calculates `captured` in milliseconds.
- **Camera** fields include `camera_make`, `camera_model`, `lens_model`, `software`, `orientation`, `iso`, `exposure_time`, `f_number`, `focal_length` and `focal_length_35mm`.
- **Attribution** includes `description`, `creator` and `copyright`. JPEG stores these in XMP and also supports `title`, `rating` (0 to 5), `label`, `keywords` (a JSON array), `city`, `state`, `country` and `sublocation`.

VaultQuery checks each edited value before saving. A conflicting tag, such as an existing IPTC city, can prevent an edit. Back up originals before bulk changes.

## Edit individual tags

Use `image_metadata` to target a specific tag. An EXIF artist and an XMP creator can have different values. Use the exact section and tag names below.

~~~vaultquery-write
UPDATE image_metadata
SET value = 'Pam Beesly'
WHERE path = 'Images/Schrute Farms.jpg'
  AND section = 'exif' AND tag = 'Artist';
~~~

`INSERT` adds a missing tag. `DELETE` removes the selected tags and keeps the image.

~~~vaultquery-write
INSERT INTO image_metadata (path, section, tag, value)
VALUES ('Images/Schrute Farms.jpg', 'xmp', 'Label', 'Green');
~~~

~~~vaultquery-write
DELETE FROM image_metadata
WHERE path = 'Images/Schrute Farms.jpg'
  AND section = 'gps' AND tag IN ('Latitude', 'Longitude');
~~~

- `exif` supports `Make`, `Model`, `LensModel`, `Software`, `Artist`, `Copyright`, `ImageDescription`, `ISOSpeedRatings`, `DateTimeOriginal` (`2005:03:24 12:00:00`) and `OffsetTimeOriginal`.
- `gps` supports `Latitude`, `Longitude` and `Altitude`. Add or remove coordinates as a pair.
- `xmp` supports `title`, `description`, `creator`, `rights`, `Rating`, `Label`, `City`, `State`, `Country` and `Location` in JPEG files.

Only `value` can be updated. Keep `image_metadata` and `image_files` writes in separate batches.

## Match photos to a GPS track

This query fills missing coordinates from the closest CSV timestamp within 30 seconds of each photo. For other windows, replace `30` with `10`, `60` or `90`. The CSV needs `timestamp` (ISO 8601 with a UTC offset), `latitude` and `longitude`. Photos without a recorded offset are skipped.

~~~vaultquery-write
WITH matches AS (
  SELECT i.path, t.latitude, t.longitude,
    row_number() OVER (
      PARTITION BY i.path
      ORDER BY abs(i.captured - unixepoch(t.timestamp) * 1000),
               t.timestamp, t.latitude, t.longitude
    ) AS rn
  FROM image_files AS i
  JOIN "Data/track.csv" AS t
    ON abs(i.captured - unixepoch(t.timestamp) * 1000) <= 30 * 1000
  WHERE i.source = 'vault' AND i.folder = 'Images'
    AND i.captured_offset IS NOT NULL
    AND i.latitude IS NULL AND i.longitude IS NULL
    AND t.latitude IS NOT NULL AND t.longitude IS NOT NULL
)
UPDATE image_files
SET latitude = m.latitude, longitude = m.longitude
FROM matches AS m
WHERE image_files.path = m.path AND m.rn = 1;
~~~

# Other file contents

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Other files > Index other file content**.

`other_files` stores complete files, including Markdown frontmatter and CSV headers. File extensions ignore case. Vault files must be tracked by Obsidian. Hidden paths and excluded files are skipped.

[External folders](#external-folders) are read-only.

## Search text

~~~vaultquery
SELECT path, content
FROM other_files
WHERE folder = 'Files'
  AND typeof(content) = 'text'
  AND regexp('\bcoffee\b', content)
ORDER BY path
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>content</th></tr></thead><tbody><tr><td>Files/Future Dwight fax.txt</td><td>Dwight, at 8 A.M. today, someone poisons the coffee. Do not drink the coffee. More instructions will follow. Cordially, Future Dwight.
</td></tr></tbody></table></div>

Sandbox: [16 - File Contents](https://sandbox.vaultquery.md/vaultquery/16%20-%20File%20Contents.md)
-->

## Text and binary values

PDF and document formats retain their original bytes without text extraction.

~~~vaultquery
SELECT path, extension, size, typeof(content) AS content_type,
       content_status, content_error
FROM other_files
WHERE path LIKE 'Files/%'
ORDER BY path
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>path</th><th>extension</th><th>size</th><th>content_type</th><th>content_status</th><th>content_error</th></tr></thead><tbody><tr><td>Files/Future Dwight fax.txt</td><td>txt</td><td>135</td><td>text</td><td>ready</td><td></td></tr><tr><td>Files/Pretzel Day.txt</td><td>txt</td><td>213</td><td>text</td><td>ready</td><td></td></tr><tr><td>Files/Prison Mike.txt</td><td>txt</td><td>198</td><td>text</td><td>ready</td><td></td></tr></tbody></table></div>
-->

<!-- site: See [binary values](/output/exporting/#binary-values) and [binary values in the API](/reference/api/#binary-values) for more details. -->

## Unavailable contents

Files exceeding a limit retain their metadata with `NULL` content. `content_status` is `ready`, `too_large`, or `read_error`, and `content_error` describes a failed read.

<!-- site: See [`other_files`](/concepts/schema/#other_files) for more details. -->

## Write file contents

Every target path must match the selected types and exclusions.

~~~vaultquery-write
INSERT INTO other_files (path, content)
SELECT 'Files/Future Dwight fax copy.txt', content
FROM other_files
WHERE path = 'Files/Future Dwight fax.txt'
~~~

| Operation                      | File change                                           |
| ------------------------------ | ----------------------------------------------------- |
| `INSERT (path, content)`       | Creates a file and missing parent folders             |
| `UPDATE ... SET content = ...` | Replaces complete contents                            |
| `DELETE`                       | Trashes the file using Obsidian's deletion preference |

Use text or binary values. Updating or deleting a file requires `content_status = 'ready'`.

A batch can contain multiple `other_files` statements. Mixed table targets, conflict clauses, custom triggers, and JavaScript SQL functions are unsupported.

<!-- site: See [how writes work](/concepts/writing/) for more details. -->

## File size limit

**Settings > VaultQuery > Indexing > Schedule and storage > Maximum file size (KB)** limits file reads and writes. The default is 1000 KB, shared with Markdown indexing.

# External folders

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > External folders**.

Each folder entry takes an absolute path, a comma-separated list of file types (`*` for every supported type), and a refresh mode.

| File                  | Required setting                   | Result                                           |
| --------------------- | ---------------------------------- | ------------------------------------------------ |
| CSV or JSON           | Index CSV and JSON files           | Table named by the absolute path                 |
| Image                 | Index image metadata               | Row in `image_files`                             |
| Selected content type | Index other file content           | Row in `other_files`                             |
| Markdown              | Index other file content with `md` | Row in `other_files`; will not appear in `notes` |

External files are read-only and use absolute paths. In `image_files` and `other_files`, `source` is the configured folder path or `vault`. [SQLite attachments](#attached-sqlite-databases) have separate permissions and require no external folder.

~~~vaultquery
SELECT path, source, camera_model
FROM image_files
WHERE source != 'vault'
ORDER BY captured DESC;
~~~

## Refresh modes

| Mode              | Behavior                                                    |
| ----------------- | ----------------------------------------------------------- |
| When files change | Uses recursive file notifications when the platform permits |
| On a schedule     | Rescans after the configured number of minutes              |
| Manual            | Rescans from the folder setting or during explicit refresh  |

Folders are scanned at startup, after settings changes, and on request. Android requires Obsidian's All Files access and uses scheduled scans for **When files change**. External folders are unavailable on iOS.

Paths with hidden segments are skipped. Exclude patterns apply. Overlapping roots use the most specific configured folder.

## Check folder status

~~~vaultquery
SELECT path, file_types, refresh_mode, refresh_minutes,
       state, scanning, files_found, files_indexed,
       files_skipped, failures, error
FROM external_folders
ORDER BY path
~~~

<!-- site: See [`external_folders`](/concepts/schema/#external_folders) for more details. -->

`files_skipped` counts files not selected by an enabled indexing feature. `failures` counts files that could not be read or indexed.

| `state`                | Meaning                                                               |
| ---------------------- | --------------------------------------------------------------------- |
| `ready`                |                                                                       |
| `missing`              | The folder does not exist; indexed rows remain                        |
| `unreadable`           | The folder could not be read; indexed rows remain                     |
| `inside-vault`         | The folder is inside the vault or contains it                         |
| `unsupported-platform` | The device cannot read folders outside the vault; indexed rows remain |
| `invalid`              | The path is not absolute                                              |

A later successful scan updates retained rows. Removing a folder or narrowing its types removes the affected rows.

# Remote CSV and JSON

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Indexing > Other files > Remote CSV and JSON**.

Define a public HTTPS source in a note.

~~~vaultquery-remote-csv
id: office_ratings
url: https://raw.githubusercontent.com/rfordatascience/tidytuesday/master/data/2020/2020-03-17/office_ratings.csv
table: office_ratings
cache: 1d
loadMode: lazy
storage: disk
~~~

~~~vaultquery
SELECT season, episode, title, CAST(imdb_rating AS REAL) AS imdb_rating
FROM office_ratings
ORDER BY imdb_rating DESC, season, episode
LIMIT 5
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>season</th><th>episode</th><th>title</th><th>imdb_rating</th></tr></thead><tbody><tr><td>7</td><td>21</td><td>Goodbye, Michael</td><td>9.7</td></tr><tr><td>9</td><td>23</td><td>Finale</td><td>9.7</td></tr><tr><td>5</td><td>13</td><td>Stress Relief</td><td>9.6</td></tr><tr><td>2</td><td>22</td><td>Casino Night</td><td>9.3</td></tr><tr><td>3</td><td>23</td><td>The Job</td><td>9.3</td></tr></tbody></table></div>

Sandbox: [15 - Remote CSV and JSON](https://sandbox.vaultquery.md/vaultquery/15%20-%20Remote%20CSV%20and%20JSON.md)
-->

~~~vaultquery-remote-json
id: episodes
url: https://api.tvmaze.com/shows/526/episodes
cache: 1d
loadMode: lazy
storage: disk
storageName: scranton
~~~

~~~vaultquery
SELECT season,
       COUNT(*) AS episodes,
       ROUND(AVG(rating ->> '$.average'), 2) AS average_rating
FROM remote_json_episodes
GROUP BY season
ORDER BY season
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>season</th><th>episodes</th><th>average_rating</th></tr></thead><tbody><tr><td>1</td><td>6</td><td>8.02</td></tr><tr><td>2</td><td>22</td><td>8.35</td></tr><tr><td>3</td><td>25</td><td>8.38</td></tr><tr><td>4</td><td>19</td><td>8.15</td></tr><tr><td>5</td><td>28</td><td>8.27</td></tr><tr><td>6</td><td>26</td><td>8.03</td></tr><tr><td>7</td><td>27</td><td>8.04</td></tr><tr><td>8</td><td>24</td><td>7.41</td></tr><tr><td>9</td><td>25</td><td>7.63</td></tr></tbody></table></div>
-->

JSON sources use the [same row structure as local JSON files](#json-values), or a `rowProperty`. Nested arrays have read-only [array views](#json-arrays). `vaultquery-web-json` blocks are also accepted.

## Definition

| Setting       | Description                                                                                           | Examples                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `id`          | Required unique source ID                                                                             | `episodes`                                                                                                 |
| `url`         | Required HTTPS address without credentials or a fragment                                              | `https://api.tvmaze.com/shows/526/episodes`                                                                |
| `table`       | SQL table name                                                                                        | `episodes`<br>Omitted - `remote_csv_<id>` or `remote_json_<id>`                                            |
| `storage`     | Table persistence                                                                                     | `disk` - persist across restarts<br>`memory` - discard on restart<br>Omitted - follow **Database storage** |
| `storageName` | Subfolder for disk storage                                                                            | `scranton`                                                                                                 |
| `cache`       | Age at which a read or indexing event requests a refresh                                              | **`1h`**, `30s`, `30m`, `1w`, `2 days`                                                                     |
| `loadMode`    | When to download the source                                                                           | **`eager`** - during indexing<br>`lazy` - on first read, which waits if no data is cached                  |
| `method`      |                                                                                                       | **`GET`**, `POST`                                                                                          |
| `headers`     | One indented name and value per line                                                                  | `Authorization: "Bearer YOUR_KEY"`                                                                         |
| `body`        | JSON for a POST request, inline or as an indented block                                               | `{"date": "{this.date}"}`                                                                                  |
| `rowProperty` | JSON only. Property path to an array of rows or one object; an exact key takes precedence over a path | `data.results`                                                                                             |
| `paging`      | GET only. Fetches every page into one table                                                           | `offset: resultOffset`                                                                                     |

IDs and table names start with a letter and contain letters, digits, or underscores. Table names must be unique.

Remote tables are read-only. Refreshes replace their rows and columns.

## Note properties in requests

`{this.property}` reads frontmatter in URL path segments, query values, header values and JSON body strings. VaultQuery encodes URL values, leaves headers unchanged and joins list items with commas.

~~~vaultquery-remote-json
id: aired
url: https://api.tvmaze.com/shows/526/episodesbydate?date={this.date}
table: aired_episode
loadMode: lazy
cache: 1d
~~~

~~~vaultquery
SELECT season, number, name, rating ->> '$.average' AS rating
FROM aired_episode
~~~

<!-- site
<div class="vq-result not-content"><table><thead><tr><th>season</th><th>number</th><th>name</th><th>rating</th></tr></thead><tbody><tr><td>2</td><td>11</td><td>Booze Cruise</td><td>8.4</td></tr></tbody></table></div>

Sandbox: [Booze Cruise](https://sandbox.vaultquery.md/vaultquery/Events/Booze%20Cruise.md)
-->

After a property edit is indexed, a lazy table downloads the updated request on its next read.

## POST requests and headers

~~~yaml
method: POST
headers:
  Content-Type: application/json
body: |
  {"date": "{this.date}"}
~~~

Use the service's final HTTPS URL. The service must allow cross-origin requests from Obsidian. The note stores header values as written, including credentials.

## Paging

~~~vaultquery-remote-json
id: park_restrooms
url: https://mapservices.nps.gov/arcgis/rest/services/NationalDatasets/NPS_Public_POIs/FeatureServer/0/query?where=POITYPE='Restroom'&outFields=POINAME,UNITNAME&resultRecordCount=2000&f=geojson
rowProperty: features
paging:
  offset: resultOffset
  maxPages: 5
~~~

| Paging   | Sends                                                     | Stops at                                    |
| -------- | --------------------------------------------------------- | ------------------------------------------- |
| `offset` | Count of rows already received                            | An empty page or one shorter than the first |
| `page`   | `1`, `2`, `3`                                             | An empty page or one shorter than the first |
| `cursor` | The previous response's `next` property, e.g. `meta.next` | A response without `next`. JSON only        |

`maxPages` caps the page count. The file size limit applies across all pages.

## Refresh and persistence

Queries use cached rows during refresh. `cache` does not schedule downloads. **Refresh** starts one immediately.

Network errors retain valid cached data with a stale status. A downloaded body that fails validation makes the table unavailable until a valid refresh succeeds.

Changing the source request requires a new download. Deleting or excluding a definition removes its table.

## Disk storage

Without a `storage` override, rebuilding the index requires a new download. Forced reindexing preserves matching provider databases.

The storage folder is `plugins/vaultquery/storage/` under the vault configuration folder. The vault index uses `database.db`. Each provider database uses its first table name. Set `storageName` for a subfolder, such as `scranton/remote_json_episodes.db`. Keep each `.db.json` beside its database. Exclude the folder from sync and backups to keep databases local.

`storageName` is case-insensitive, starts with a letter, and contains up to 48 letters, digits, underscores, or hyphens. With `storage` set, `-` indicates an omitted `storageName`.

The [database size limit](#attached-sqlite-databases) covers all tables and indexes in a definition. Large refreshes can temporarily require several times the file size in memory.

**Clear disk storage** in **Settings > VaultQuery > Indexing > Provider disk storage** deletes these files and keeps the vault index. A later refresh or read can recreate them.

<!-- site: See [settings](/concepts/settings-permissions/#schedule-and-storage) for more details. -->

Remote sources share the [local size and column limits](#limits).

<!-- site: See [network access](/reference/security-privacy/#network-access) for more details. -->

# Natural language queries

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Natural language > Access and providers > Enable natural language queries**.

The server must accept chat-completions requests.

~~~vaultquery-nl
List unchecked tasks in the order they appear in each note.
~~~

The model receives all documented tables and views, plus frontmatter keys. Note contents and property values are not sent to the model.

<!-- site: See [network access](/reference/security-privacy/#network-access) for more details. -->

## Natural language output

Generated SQL and output settings appear above results by default.

~~~vaultquery-nl
Count events by event_type for notes in Events.

config:
output: chart
type: bar
title: Events by type
showSql: true
~~~

<!-- site: ![The generated SQL counting events by event_type and its output settings above a bar chart of events by type, led by party with 15 events.](/images/screenshots/nl-chart.svg) -->

<!-- site: Sandbox: [19 - Natural Language](https://sandbox.vaultquery.md/vaultquery/19%20-%20Natural%20Language.md) -->

| Setting    | Description                                       | Examples                                                                                      |
| ---------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `output`   | How to display query results                      | **`auto`** - choose from the request<br>`table`, `markdown`, `chart`, `calendar`              |
| `showSql`  | Overrides **Show generated query** for this block | `true`, `false`                                                                               |
| `renderer` | How to draw the chart                             | **`chartjs`** - built-in chart library<br>`pele` - native charts in app version 1.15 or later |

<!-- site: See [charts](/reference/charts/), [calendars](/reference/calendar/), and [Markdown output](/output/markdown/) for more details. -->

Saved queries read current indexed data. **Regenerate** requests new SQL. Panes generating the same question share one request.

## Write with natural language

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Natural language > Access and providers > Allow natural language changes**.

Generated `INSERT`, `UPDATE`, and `DELETE` statements open the shared write preview.

~~~vaultquery-nl
Add the tag review to the current note.
~~~

<!-- site: See [how writes work](/concepts/writing/) for more details. -->

# Obsidian CLI

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Integrations > Obsidian CLI > Enable CLI**.

`vaultquery:query` waits for indexing to finish. It returns query results or write status.

## Read queries

~~~bash
obsidian vaultquery:query sql="SELECT title, path FROM notes ORDER BY title LIMIT 5"
~~~

| Argument | Description                          | Examples                                                         |
| -------- | ------------------------------------ | ---------------------------------------------------------------- |
| `sql`    | Required SQL statement               | `SELECT title FROM notes`                                        |
| `path`   | Required for `{this.*}` placeholders | `Locations/Lake Scranton.md`                                     |
| `format` | Read output                          | **`json`**, `csv`, `tsv`, `md` (Markdown), `scalar` (first cell) |

~~~bash
obsidian vaultquery:query \
  path="Locations/Lake Scranton.md" \
  sql="SELECT '{this.path}' AS current_note" \
  format=scalar
~~~

## CLI writes

> [!important] Requirements
> **Setting:** **Settings > VaultQuery > Integrations > Obsidian CLI > Enable CLI write operations**.

~~~bash
obsidian vaultquery:query \
  sql="UPDATE tasks SET status = 'DONE' WHERE path = '04 - Tasks.md' AND block_id = 'task-conference'"
~~~

CLI writes apply immediately without a preview and return JSON.

~~~json
{
  "applied": true,
  "affectedPaths": ["04 - Tasks.md"]
}
~~~

`SELECT` and `WITH` statements must run separately from `INSERT`, `UPDATE`, and `DELETE`. Deleting notes or files from `other_files` also requires **Allow file deletion**.

## Debug log

~~~bash
obsidian vaultquery:debug-log
~~~

The in-memory log includes all captured entries regardless of console log level. Add `clear=true` to clear the in-memory log after export.
