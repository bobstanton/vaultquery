---
id: vaultquery-trigger-help
title: VaultQuery Trigger Reference
---

# Triggers

Use a uniquely named `vaultquery-trigger` block to run actions when indexed data changes. Triggers can edit files without a preview.

> [!important] Requirements
> Set **Indexing mode** to **Real-time (as notes change)** and turn on **Enable write operations**.
> Turn on **Settings > VaultQuery > Changes and automation > Scripts and triggers > Enable triggers**.

Triggers support `notes`, `properties`, `tasks`, `headings`, `links`, `tags`, `list_items` and `table_cells`. Use `AFTER INSERT ON table_rows` for SQL inserts through that view.

~~~vaultquery-trigger
CREATE TRIGGER set_high_priority_icon
AFTER INSERT ON properties
WHEN NEW.key = 'priority' AND NEW.value = 'high'
BEGIN
  SELECT vq_set_property(NEW.path, 'icon', 'alert-triangle');
END;
~~~

`{this.path}` identifies the note containing the trigger. Use `NEW.path = '{this.path}'` to limit the trigger to that note or `NEW.path != '{this.path}'` to exclude it.

## Set a property by tag

~~~vaultquery-trigger
CREATE TRIGGER ensure_project_status
AFTER INSERT ON tags
WHEN NEW.tag_name = '#project'
  AND NOT EXISTS (SELECT 1 FROM properties WHERE path = NEW.path AND key = 'status')
BEGIN
  SELECT vq_set_property(NEW.path, 'status', 'active');
END;
~~~

## Rename untitled notes

~~~vaultquery-trigger
CREATE TRIGGER auto_rename_untitled
AFTER INSERT ON notes
WHEN NEW.path LIKE 'Daily Notes/%'
  AND NEW.title = 'Untitled'
BEGIN
  SELECT vq_rename_note(NEW.path, date('now', 'localtime'));
END;
~~~

## Replace date placeholders

Enable **Index note content**. Use `AFTER UPDATE OF content ON notes` for edits to existing notes.

~~~vaultquery-trigger
CREATE TRIGGER replace_today_on_create
AFTER INSERT ON notes
WHEN instr(NEW.content, '{{today}}') > 0
  AND NEW.path != '{this.path}'
BEGIN
  SELECT vq_replace_content(NEW.path, '{{today}}', date('now', 'localtime'));
END;
~~~

## Notify on task completion

### Show a notice

~~~vaultquery-trigger
CREATE TRIGGER task_completed_notify
AFTER UPDATE OF status ON tasks
WHEN OLD.status != 'DONE' AND NEW.status = 'DONE'
BEGIN
  SELECT vq_notify('Task completed: ' || substr(NEW.task_text, 1, 50));
END;
~~~

<!-- site: ![A task is checked off, and an Obsidian notice reads Task completed: Order the Dundie trophies.](/images/screenshots/trigger-notice.svg) -->

For debug output, replace `vq_notify` with `vq_log`.

## Move completed tasks to the bottom

Place this trigger in the same note as a list of consecutive, unindented `- [ ]` tasks. The list must end at a blank line, a heading or the end of the file.

~~~vaultquery-trigger
CREATE TRIGGER completed_task_to_bottom
AFTER UPDATE OF status ON tasks
WHEN NEW.path = '{this.path}'
  AND OLD.status IN ('TODO', 'IN_PROGRESS')
  AND NEW.status = 'DONE'
BEGIN
  SELECT vq_move_completed_tasks(NEW.path, NEW.line_number);
END;
~~~

<!-- site: ![Two tasks move to the bottom of an Obsidian checklist as each is checked](/images/screenshots/task-trigger.svg) -->

## Debounce triggers

### Per-path debounce

Show at most one notice per note every five seconds when the `title` property changes. For a vault-wide limit, use a fixed key such as `'report_title_edit'`.

~~~vaultquery-trigger
CREATE TRIGGER report_title_edit
AFTER UPDATE OF value ON properties
WHEN NEW.key = 'title' AND OLD.value IS NOT NEW.value
  AND vq_debounce('report_title_edit:' || NEW.path, 5000)
BEGIN
  SELECT vq_notify('Title edited in ' || NEW.path);
END;
~~~

### Wait until edits stop

Call `vq_defer` first. Each call with the same key replaces the pending actions and restarts the timer. `vq_log` always runs immediately.

~~~vaultquery-trigger
CREATE TRIGGER report_property_edit
AFTER UPDATE OF value ON properties
WHEN OLD.value IS NOT NEW.value
BEGIN
  SELECT vq_defer('report_property_edit:' || NEW.path, 2000);
  SELECT vq_notify('Properties edited in ' || NEW.path);
END;
~~~

## Trigger functions

Line numbers start at 1. Set `after_line` to 0 to insert at the start of the file.

### General functions

| Function               | Description                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `vq_notify(message)`   | Show an Obsidian notice                                                             |
| `vq_log(message)`      | Write to the debug log immediately                                                  |
| `vq_debounce(key, ms)` | In `WHEN`, return 1 on the first call and 0 for the next `ms` milliseconds per key  |
| `vq_defer(key, ms)`    | Delay subsequent notices and file edits until the key is idle for `ms` milliseconds |

### Note functions

| Function                                        | Description                                                                 |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| `vq_create_note(path, content)`                 | Create a note and missing folders. Skip existing files                      |
| `vq_rename_note(path, new_name)`                | Rename in the same folder. Omit the extension                               |
| `vq_set_property(path, key, value)`             | Set a frontmatter property, preserving its type                             |
| `vq_remove_property(path, key)`                 | Remove a frontmatter property                                               |
| `vq_set_content(path, content)`                 | Replace the note body, preserving frontmatter                               |
| `vq_replace_content(path, search, replacement)` | Replace all literal matches, including in frontmatter                       |
| `vq_sync_content(path)`                         | Write the indexed note body to disk. Check `content_status = 'ready'` first |

New properties follow the same type rules as `notes_with_properties` writes.

### Task functions

| Function                                        | Description                                                    |
| ----------------------------------------------- | -------------------------------------------------------------- |
| `vq_move_completed_tasks(path, line_number)`    | Move checked tasks below all other tasks in the same flat list |
| `vq_complete_task(path, line_number)`           | Set status to `DONE`                                           |
| `vq_uncomplete_task(path, line_number)`         | Set status to `TODO`                                           |
| `vq_set_task_status(path, line_number, status)` | Set `TODO`, `IN_PROGRESS`, `DONE` or `CANCELLED`               |
| `vq_set_task_text(path, line_number, text)`     | Replace task text, preserving the checkbox                     |
| `vq_add_task(path, text, after_line)`           | Insert an unchecked task                                       |
| `vq_delete_task(path, line_number)`             | Delete the task line                                           |

Changing status preserves the task text, links and metadata. Leaving `DONE` removes the completion date. Leaving `CANCELLED` removes the cancellation date.

### Heading functions

| Function                                         | Description                                     |
| ------------------------------------------------ | ----------------------------------------------- |
| `vq_set_heading_text(path, line_number, text)`   | Replace heading text, preserving its level      |
| `vq_set_heading_level(path, line_number, level)` | Set the heading level (1-6)                     |
| `vq_add_heading(path, level, text, after_line)`  | Insert a heading (level 1-6)                    |
| `vq_delete_heading(path, line_number)`           | Delete the heading, keeping the section content |

### List item functions

| Function                                         | Description                              |
| ------------------------------------------------ | ---------------------------------------- |
| `vq_set_list_item_text(path, line_number, text)` | Replace item text, preserving the marker |
| `vq_add_list_item(path, text, after_line)`       | Insert a bullet item                     |
| `vq_delete_list_item(path, line_number)`         | Delete the item, keeping nested items    |

### Table functions

`table_index` and `row_index` start at 0. Row 0 is the first data row.

| Function                                                              | Description                                                                        |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `vq_add_table_row(path, table_index, values_json)`                    | Append a row using a JSON object such as `'{"Name":"Jim Halpert","Role":"Sales"}'` |
| `vq_set_table_cell(path, table_index, row_index, column_name, value)` | Update a cell                                                                      |
| `vq_delete_table_row(path, table_index, row_index)`                   | Delete a data row                                                                  |

## Direct SQL

Direct SQL updates to these columns are written back to files:

| Table         | Writable columns        |
| ------------- | ----------------------- |
| `properties`  | `value`                 |
| `tasks`       | `status`, `task_text`   |
| `headings`    | `level`, `heading_text` |
| `list_items`  | `content`               |
| `table_cells` | `cell_value`            |

Triggers cannot update `notes.content` directly. Use `vq_set_content` or `vq_replace_content`. Reindexing discards changes made only to the database.

# Registered triggers

{{dynamic:triggers}}
