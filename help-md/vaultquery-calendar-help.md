---
id: vaultquery-calendar-help
title: VaultQuery Calendar Help
---

# Calendar

Use `vaultquery-calendar` with a `date` column. Add `title` for the event label and `path` to open the note on click.

~~~vaultquery-calendar
SELECT date, title, path
FROM notes_with_properties
WHERE path LIKE 'Events/%' AND date IS NOT NULL
ORDER BY date, title;

config:
initialView: day
skipBlankPeriods: true
~~~

<!-- site: ![A day view steps from March 24 to March 29 to April 5, 2005, skipping days without events, as the next button is clicked.](/images/screenshots/calendar-events.svg) -->

See the [calendar reference](#calendar-reference) for columns and options.

## Task calendar

~~~vaultquery-calendar
SELECT due_date AS date, task_text AS title, path
FROM tasks
WHERE due_date IS NOT NULL
ORDER BY due_date;

config:
initialDate: last
~~~

<!-- site: ![A September 2005 month view with tasks due September 9 and September 12 through 16.](/images/screenshots/calendar-tasks.svg) -->

## Weekly calendar

~~~vaultquery-calendar
SELECT due_date AS date, task_text AS title, path, status AS description
FROM tasks
WHERE due_date IS NOT NULL
ORDER BY due_date;

config:
initialView: week
initialDate: last
~~~

<!-- site: ![A week view of September 11 to 17, 2005, with tasks on each weekday.](/images/screenshots/calendar-week.svg) -->

## Daily calendar

~~~vaultquery-calendar
SELECT due_date AS date, task_text AS title, path, status AS description
FROM tasks
WHERE due_date IS NOT NULL
ORDER BY due_date;

config:
initialView: day
initialDate: last
~~~

<!-- site: ![A day view of September 16, 2005, with two tasks.](/images/screenshots/calendar-day.svg) -->

## Calendar with colors and descriptions

~~~vaultquery-calendar
SELECT
  due_date AS date, done_date AS end_date, task_text AS title, path,
  status AS description,
  CASE WHEN status = 'DONE' THEN '#22c55e'
       WHEN priority = 'high' THEN '#ef4444'
       ELSE '#3b82f6' END AS backgroundColor,
  iif(status = 'DONE' AND priority IS NOT 'high', '#052e16', '#ffffff') AS color
FROM tasks
WHERE due_date IS NOT NULL
ORDER BY due_date;

config:
initialDate: last
weekNumbers: true
~~~

<!-- site: ![A September 2005 month view with week numbers, completed tasks in green, high-priority tasks in red, and other tasks in blue.](/images/screenshots/calendar-colors.svg) -->

# Calendar reference

## Result columns

| Column            | Description                                                   |
| ----------------- | ------------------------------------------------------------- |
| `date`            | Required. Event start                                         |
| `end_date`        | Inclusive for all-day date ranges. Exclusive for timed events |
| `title`           | Event label. Defaults to the start date                       |
| `description`     | Tooltip text                                                  |
| `path`            | Note to open on click                                         |
| `sort_order`      | Numeric display order, lowest first                           |
| `backgroundColor` | Event background and default border color                     |
| `borderColor`     | Border override                                               |
| `color`           | Text color                                                    |
| `allDay`          | Set to `1` for all-day events or `0` for timed events         |

Dates accept ISO dates, datetimes, other parseable date strings and Unix timestamps in seconds or milliseconds. VaultQuery swaps reversed dates.

Without `allDay`, a time in either endpoint makes the event timed. Week and day views show an hour axis only for calendars with timed events.

## Config options

| Setting             | Description                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| `initialView`       | `month` (default), `week` or `day`. Also accepts `dayGridMonth`, `timeGridWeek` and `timeGridDay` |
| `initialDate`       | Earliest start (`first`, default), latest start (`last`) or a date such as `2005-09-20`           |
| `firstDay`          | First weekday, from Sunday (`0`, default) to Saturday (`6`)                                       |
| `weekNumbers`       | Show week numbers. Default `false`                                                                |
| `visibleWeeks`      | Weeks per page in month view (1-6). Omit for the full month                                       |
| `mobileVisibleDays` | Page size in days for month and week views on narrow screens (1-7)                                |
| `skipBlankPeriods`  | Skip empty periods with Previous and Next. Default `false`                                        |
| `autoRefresh`       | `true` or `false` to override the global refresh setting                                          |

### Size and overflow

| Setting           | Description                                                                            |
| ----------------- | -------------------------------------------------------------------------------------- |
| `height`          | Total height including toolbar. Accepts `auto` (default), pixels or CSS units          |
| `contentHeight`   | Height excluding toolbar, such as `500` or `60vh`. Omit `height`                       |
| `aspectRatio`     | Width divided by height, such as `1.5`. Omit both height settings                      |
| `expandRows`      | Set to `true` to fill the available height                                             |
| `dayMinHeight`    | Minimum month cell height in pixels (default 120, minimum 40)                          |
| `dayMaxEvents`    | Events per cell before overflow, such as `3`. Default `true` fits the available height |
| `dayMaxEventRows` | Rows per cell including the overflow link. Use instead of `dayMaxEvents`               |

### Timed events

| Setting                      | Description                                                           |
| ---------------------------- | --------------------------------------------------------------------- |
| `eventMaxStack`              | Maximum overlapping events before overflow                            |
| `slotMinTime`, `slotMaxTime` | Start and exclusive end of visible hours, such as `08:00` and `18:00` |
| `slotDuration`               | Time per row, such as `00:30:00`                                      |

See [query parameters](https://docs.vaultquery.md/querying/query-parameters/) for `queryParametersLayout` and `queryParametersCollapsed`.
