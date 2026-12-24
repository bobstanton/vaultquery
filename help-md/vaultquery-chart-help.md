---
id: vaultquery-chart-help
title: VaultQuery Chart Help
---

# Charts

Use `vaultquery-chart` to chart `label` and `value` columns. Scatter charts use `x` and `y`.

This example requires **Index image metadata** and photos with capture dates.

~~~vaultquery-chart
SELECT substr(captured_local, 1, 4) AS label, COUNT(*) AS value
FROM image_files
WHERE captured_local IS NOT NULL
GROUP BY label
ORDER BY label;

config:
type: bar
title: Photos by year
datasetLabel: Photos
~~~

<!-- site: ![Scranton photos taken during the original run of The Office, grouped by year.](/images/screenshots/photo-chart.svg) -->

See the [chart reference](#chart-reference) for columns and options.

## Line chart with axis labels

~~~vaultquery-chart
SELECT done_date AS label, COUNT(*) AS value
FROM tasks
WHERE status = 'DONE' AND done_date IS NOT NULL
GROUP BY label
ORDER BY label;

config:
type: line
xLabel: Date
yLabel: Completed
datasetLabel: Tasks completed
~~~

<!-- site: ![A line chart of completed tasks by done date.](/images/screenshots/chart-line.svg) -->

## Scatter chart

~~~vaultquery-chart
SELECT size AS x, length(content) AS y
FROM notes
WHERE content_status = 'ready'
ORDER BY size DESC
LIMIT 25;

config:
type: scatter
xLabel: File size
yLabel: Content length
~~~

<!-- site: ![A scatter chart of note file size against content length.](/images/screenshots/chart-scatter.svg) -->

## Bar chart with custom color

~~~vaultquery-chart
SELECT tag_name AS label, COUNT(*) AS value
FROM tags
GROUP BY tag_name
ORDER BY value DESC LIMIT 5;

config:
type: bar
datasetBackgroundColor: rgba(75, 192, 192, 0.8)
datasetBorderColor: rgba(75, 192, 192, 1)
~~~

<!-- site: ![A teal bar chart of the five most used tags, led by #sales.](/images/screenshots/chart-bar-color.svg) -->

## Per-bar colors via SQL

~~~vaultquery-chart
SELECT tag_name AS label, COUNT(*) AS value,
       iif(tag_name = '#sales', 'rgba(255, 99, 132, 0.8)', 'rgba(54, 162, 235, 0.8)') AS backgroundColor
FROM tags
GROUP BY tag_name
ORDER BY value DESC LIMIT 5;

config:
type: bar
~~~

<!-- site: ![A bar chart of the five most used tags, with the #sales bar in red and the others in blue.](/images/screenshots/chart-bar-per-row.svg) -->

## Multi-series bar chart

~~~vaultquery-chart
SELECT status AS label, priority AS series, COUNT(*) AS value
FROM tasks
GROUP BY status, priority;

config:
type: bar
title: Tasks by status and priority
~~~

<!-- site: ![A bar chart of task counts by status, with one bar for each priority.](/images/screenshots/chart-multi-series.svg) -->

## Mixed chart

~~~vaultquery-chart
WITH sales(label, value, series, chartType, backgroundColor) AS (
  VALUES ('Jan', 10, 'Sales', 'bar',  'rgba(54, 162, 235, 0.8)'),
         ('Jan',  8, 'Trend', 'line', 'rgba(255, 99, 132, 1)'),
         ('Feb', 15, 'Sales', 'bar',  'rgba(54, 162, 235, 0.8)'),
         ('Feb', 12, 'Trend', 'line', 'rgba(255, 99, 132, 1)')
)
SELECT * FROM sales;

config:
type: bar
title: Sales vs Trend
~~~

<!-- site: ![Sales bars for January and February with a red Trend line in front of them.](/images/screenshots/chart-mixed.svg) -->

## Pele renderer

~~~vaultquery-chart
SELECT status AS label, COUNT(*) AS value
FROM tasks
GROUP BY status;

config:
renderer: pele
type: bar
title: Tasks by status
datasetLabel: Tasks
~~~

<!-- site: ![A bar chart of tasks by status drawn by the Pele renderer.](/images/screenshots/chart-pele.svg) -->

# Chart reference

## Result columns

| Column            | Description                                                       |
| ----------------- | ----------------------------------------------------------------- |
| `label`, `value`  | Category and numeric value for bar, line, pie and doughnut charts |
| `x`, `y`          | Numeric coordinates for scatter charts                            |
| `series`          | Dataset name. Missing names appear as `Unknown`                   |
| `chartType`       | Chart type per series for mixed charts                            |
| `backgroundColor` | Fill color (Chart.js)                                             |
| `borderColor`     | Border or line color (Chart.js)                                   |

For grouped bars and lines, return one row per (`label`, `series`) pair. Missing pairs appear as gaps in Chart.js and zeros in Pele.

## Config options

| Setting                  | Description                                              |
| ------------------------ | -------------------------------------------------------- |
| `type`                   | Required. `bar`, `line`, `pie`, `doughnut` or `scatter`  |
| `renderer`               | `chartjs` (default) or `pele`                            |
| `title`                  | Chart title                                              |
| `datasetLabel`           | Dataset name when the query omits `series`               |
| `xLabel`, `yLabel`       | Axis titles for bar, line and scatter charts             |
| `datasetBackgroundColor` | Fill color for a single dataset (Chart.js)               |
| `datasetBorderColor`     | Border or line color for a single dataset (Chart.js)     |
| `autoRefresh`            | `true` or `false` to override the global refresh setting |

See [query parameters](https://docs.vaultquery.md/querying/query-parameters/) for `queryParametersLayout` and `queryParametersCollapsed`.

With `series`, Chart.js reads colors and `chartType` from each series' first row. Otherwise, row colors override dataset colors. Single-series scatter charts use only the colors in `config:`.

## Native charts in Obsidian

Pele requires Obsidian 1.15 or later and uses theme colors. Use Chart.js for custom colors or scatter charts.

- **Mixed charts** require `series` and one `chartType` per series (`bar` or `line`).
- **Pie and doughnut charts** require one dataset with unique labels and non-negative values. Omit `chartType`, `xLabel`, `yLabel` and `datasetLabel`.
