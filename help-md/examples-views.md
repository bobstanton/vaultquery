---
id: examples-views
title: Custom View Examples
---

# Custom view examples

Use one `vaultquery-view` block per view. View names must be unique across the vault.

## Note organization

### Notes created in the last seven days

~~~vaultquery-view
CREATE VIEW new_notes AS
SELECT path, title, datetime(created / 1000, 'unixepoch', 'localtime') AS created_at
FROM notes
WHERE created >= unixepoch('now', '-7 days') * 1000
ORDER BY created DESC
~~~

### Notes by folder

~~~vaultquery-view
CREATE VIEW folder_stats AS
SELECT path_parent(path) AS folder, COUNT(*) AS note_count,
       SUM(size) AS total_size, MAX(modified) AS last_modified
FROM notes
GROUP BY folder
ORDER BY note_count DESC
~~~

### Notes larger than 10 KB

~~~vaultquery-view
CREATE VIEW large_notes AS
SELECT path, title, size, round(size / 1000.0, 1) AS size_kb
FROM notes
WHERE size > 10000
ORDER BY size DESC
~~~

## Headings and properties

### Heading outline

~~~vaultquery-view
CREATE VIEW heading_outline AS
SELECT path, level, heading_text, line_number,
       printf('%*s%s', (level - 1) * 2, '', heading_text) AS indented
FROM headings
ORDER BY path, line_number
~~~

~~~vaultquery
SELECT indented FROM heading_outline WHERE path = '{this.path}'
~~~

### Notes by status

~~~vaultquery-view
CREATE VIEW notes_by_status AS
SELECT path, title, value AS status
FROM notes JOIN properties USING (path)
WHERE key = 'status'
ORDER BY status, title
~~~

### Property value counts

~~~vaultquery-view
CREATE VIEW property_stats AS
SELECT key, value, COUNT(*) AS count
FROM properties
WHERE key IN ('status', 'type', 'category', 'priority')
GROUP BY key, value
ORDER BY key, count DESC
~~~

## Tags

### Tag occurrences and distinct notes

~~~vaultquery-view
CREATE VIEW tag_stats AS
SELECT tag_name, COUNT(*) AS usage_count, COUNT(DISTINCT path) AS note_count
FROM tags
GROUP BY tag_name COLLATE NOCASE
ORDER BY usage_count DESC
~~~

### Notes with multiple tags

~~~vaultquery-view
CREATE VIEW multi_tag_notes AS
SELECT path, COUNT(*) AS tag_count, group_concat(tag_name, ', ') AS all_tags
FROM note_tags
GROUP BY path
HAVING tag_count > 1
ORDER BY tag_count DESC
~~~

## Links

Under **Settings > VaultQuery > Indexing > Metadata-only indexing**, enable **Index links** for resolved links and **Index unresolved links** for broken links.

### Notes without incoming links

~~~vaultquery-view
CREATE VIEW orphan_notes AS
SELECT path, title, modified
FROM notes n
WHERE NOT EXISTS (SELECT 1 FROM links WHERE link_target_path = n.path)
ORDER BY modified DESC
~~~

### Most linked notes

~~~vaultquery-view
CREATE VIEW popular_notes AS
SELECT n.path, COUNT(*) AS incoming_links
FROM notes n JOIN links l ON l.link_target_path = n.path
GROUP BY n.path
ORDER BY incoming_links DESC
~~~

### Broken links

~~~vaultquery-view
CREATE VIEW broken_links AS
SELECT path AS source, link_target AS target, link_count
FROM unresolved_links
~~~

### Link graph between notes

~~~vaultquery-view
CREATE VIEW link_graph AS
SELECT DISTINCT l.path AS source, n.path AS target
FROM links l JOIN notes n ON n.path = l.link_target_path
~~~

## Tasks

### Open tasks by urgency

~~~vaultquery-view
CREATE VIEW open_tasks AS
SELECT path, task_text, priority, due_date, tags, section_heading,
       CASE
         WHEN due_date IS NULL THEN 'unscheduled'
         WHEN is_overdue THEN 'overdue'
         WHEN due_date = date('now') THEN 'today'
         WHEN due_date <= date('now', '+7 days') THEN 'next_seven_days'
         ELSE 'later'
       END AS urgency
FROM tasks_view
WHERE NOT is_complete
~~~

~~~vaultquery
SELECT * FROM open_tasks
WHERE urgency IN ('overdue', 'today')
ORDER BY due_date
~~~

### Task counts by project folder

~~~vaultquery-view
CREATE VIEW project_tasks AS
SELECT path_parent(path) AS project, status, COUNT(*) AS task_count
FROM tasks
GROUP BY project, status
~~~

~~~vaultquery
SELECT project,
       SUM(iif(status = 'DONE', task_count, 0)) AS done,
       SUM(iif(status = 'TODO', task_count, 0)) AS todo
FROM project_tasks
GROUP BY project
ORDER BY todo DESC
~~~

### Overdue tasks

~~~vaultquery-view
CREATE VIEW overdue_tasks AS
SELECT path, task_text, priority, due_date, -days_until_due AS days_overdue
FROM tasks_view
WHERE is_overdue
ORDER BY due_date
~~~

### High-priority overdue tasks

Define `overdue_tasks` first.

~~~vaultquery-view
CREATE VIEW high_priority_overdue AS
SELECT * FROM overdue_tasks
WHERE priority IN ('high', 'highest')
ORDER BY days_overdue DESC
~~~

## Daily notes

### Daily summary

~~~vaultquery-view
CREATE VIEW daily_notes AS
SELECT path, title, parse_date(title) AS date, size,
       (SELECT COUNT(*) FROM tasks t WHERE t.path = n.path) AS task_count
FROM notes n
WHERE (path LIKE 'Daily Notes/%' OR path LIKE 'Daily/%' OR path LIKE 'Journal/%')
  AND date IS NOT NULL
ORDER BY date DESC
~~~

### Weekly summary

Define `daily_notes` first. Each week starts on Monday.

~~~vaultquery-view
CREATE VIEW weekly_summary AS
SELECT date(date, '-6 days', 'weekday 1') AS week,
       COUNT(*) AS entries, SUM(size) AS total_size
FROM daily_notes
GROUP BY week
ORDER BY week DESC
~~~

## Office timeline

The sample vault already defines `office_timeline` in `10 - Views.md`. Skip to the final query there.

~~~vaultquery-view
CREATE VIEW office_timeline AS
SELECT path, title, date, 'event' AS source_type,
       event_type AS type, party_type, NULL AS incident_type
FROM notes_with_properties
WHERE path LIKE 'Events/%' AND date IS NOT NULL
UNION ALL
SELECT path, title, date, 'incident', incident_type, NULL, incident_type
FROM notes_with_properties
WHERE path LIKE 'Incident Reports/%' AND date IS NOT NULL
UNION ALL
SELECT path, title, date, 'prank', prank_type, NULL, NULL
FROM notes_with_properties
WHERE path LIKE 'Pranks/%' AND date IS NOT NULL
~~~

~~~vaultquery
SELECT source_type, COUNT(*) AS entries
FROM office_timeline
GROUP BY source_type
ORDER BY entries DESC
~~~
