---
id: examples-functions
title: Custom Function Examples
---

# Custom function examples


> [!important] Requirements
> Turn on **Settings > VaultQuery > Changes and automation > Scripts and triggers > Enable JavaScript SQL functions** only for trusted definitions.

## Text formatting

### Capitalize each word

~~~vaultquery-function
function title_case(text) {
  return text?.toLowerCase().replace(/(^|\s)\p{L}/gu, s => s.toUpperCase()) ?? null;
}
~~~

~~~vaultquery
SELECT title_case('dunder mifflin paper company') AS company
~~~

### First word

~~~vaultquery-function
function first_word(text) {
  return text?.match(/\S+/)?.[0] ?? null;
}
~~~

~~~vaultquery
SELECT first_word(title) AS first_name, title
FROM notes
WHERE path LIKE 'Personnel/%'
ORDER BY first_name
~~~

### Truncate with an ellipsis

~~~vaultquery-function
function truncate(text, maxLen) {
  if (text == null || !Number.isInteger(maxLen) || maxLen < 0) return null;
  const chars = Array.from(text);
  if (chars.length <= maxLen) return text;
  if (maxLen <= 3) return '.'.repeat(maxLen);
  return chars.slice(0, maxLen - 3).join('') + '...';
}
~~~

~~~vaultquery
SELECT title, truncate(title, 20) AS short_title
FROM notes
WHERE length(title) > 20
ORDER BY title
LIMIT 10
~~~

### Strip common Markdown formatting

~~~vaultquery-function
function strip_markdown(text) {
  if (text == null) return null;
  return text
    .replace(/^(?:#{1,6}|[-*+])[ \t]+/gm, '')
    .replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, target, alias) => alias ?? target)
    .replace(/\[([^\]\n]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*{1,2})([^*\n]+)\1/g, '$2');
}
~~~

~~~vaultquery
SELECT strip_markdown('# **Scranton** and *Schrute Farms*') AS plain_text
~~~

## Tasks

### Percentage by status

~~~vaultquery-function
function percentage(part, total) {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total === 0) return null;
  return Math.round(100 * part / total);
}
~~~

~~~vaultquery
SELECT status, COUNT(*) AS tasks,
       percentage(COUNT(*), SUM(COUNT(*)) OVER ()) AS percent
FROM tasks
GROUP BY status
~~~

### Custom priority markers

Use `tasks.priority` for indexed priorities. This function recognizes custom markers such as `!high`, `@medium` and `#urgent`.

~~~vaultquery-function
function extract_priority(text) {
  const match = text?.match(/(?:^|\s)[!@#](high|medium|low|urgent)(?![\w/-])/i);
  return match?.[1].toLowerCase() ?? null;
}
~~~

~~~vaultquery
SELECT extract_priority('!high Call the client') AS priority
~~~

## Built-in SQL alternatives

These queries run with JavaScript SQL functions disabled.

### Clamp and round

~~~vaultquery
SELECT min(100, max(0, 120)) AS clamped, round(123.4567, 2) AS rounded
~~~

### Days until or since a date (UTC)

~~~vaultquery
SELECT task_text, due_date, days_until_due
FROM tasks_view
WHERE due_date IS NOT NULL
ORDER BY due_date
~~~

~~~vaultquery
SELECT CAST(julianday(date('now')) - julianday('2005-03-24') AS INTEGER) AS days_since_start
~~~

### ISO week

~~~vaultquery
SELECT strftime('%G-W%V', '2005-09-20') AS week
~~~

### Tags on notes with a specific tag

`note_tags` includes frontmatter and inline tags once per note.

~~~vaultquery
SELECT path, group_concat(tag_name, ' ') AS tags
FROM note_tags
GROUP BY path
HAVING MAX(tag_name = '#sales')
~~~

### JSON properties

~~~vaultquery
SELECT json_extract(row_json, '$.Status') AS status, COUNT(*) AS row_count
FROM table_rows
WHERE status IS NOT NULL
GROUP BY status
~~~

~~~vaultquery
SELECT json_extract('{"branch":{"name":"Scranton"}}', '$.branch.name') AS branch
~~~
