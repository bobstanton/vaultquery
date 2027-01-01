---
id: vaultquery-function-help
title: VaultQuery Function Reference
---

# Built-in function reference

## Link functions

Links follow Obsidian's link settings. Unresolved targets use wikilinks. `display` overrides the link text.

| Function                                 | Links to                                            |
| ---------------------------------------- | --------------------------------------------------- |
| `link(path[, display])`                  | A note                                              |
| `link_heading(path, heading[, display])` | A heading in a note                                 |
| `link_block(path, block_id[, display])`  | A block with or without a leading `^` in `block_id` |

~~~vaultquery
SELECT link(path, title) AS note, link_heading(path, heading_text) AS section
FROM headings JOIN notes USING (path)
WHERE level = 2
LIMIT 10
~~~

## `resolve_link(wikilink[, sourcePath])`

Returns the vault path for a note name or wikilink, or `NULL` for an unresolved target. Ignores aliases and fragments. Pass the source note's path for relative links.

~~~vaultquery
SELECT path, link_text
FROM links
WHERE resolve_link(link_text, path) IS NULL
~~~

## Path functions

| Function                            | Result for `Data/Reports/Stock.CSV` |
| ----------------------------------- | ----------------------------------- |
| `filename(path)`, `path_name(path)` | `Stock.CSV`                         |
| `path_basename(path)`               | `Stock`                             |
| `path_extension(path)`              | `CSV`                               |
| `path_parent(path)`                 | `Data/Reports`                      |

`path_parent` returns an empty string for files in the vault root.

## `parse_date(text)`

Extracts a date from text as `YYYY-MM-DD`. Returns `NULL` if no valid date matches.

| Format        | Examples                                                   |
| ------------- | ---------------------------------------------------------- |
| Year first    | `2005-09-20`, `2005/09/20`, `20050920`                     |
| Month first   | `09/20/2005`, `09-20-2005`                                 |
| Day first     | `20.09.2005`                                               |
| English month | `September 20, 2005`, `20 September 2005`, `20th Sep 2005` |

## `format_date(date, format)`

Accepts `YYYY-MM-DD` or `YYYYMMDD` text. Invalid dates return `NULL`. Examples use `2005-09-20`.

| Specifier | Output                 | Example     |
| --------- | ---------------------- | ----------- |
| `%Y`      | 4-digit year           | `2005`      |
| `%y`      | 2-digit year           | `05`        |
| `%B`      | Full month name        | `September` |
| `%b`      | Abbreviated month      | `Sep`       |
| `%m`      | Month (zero-padded)    | `09`        |
| `%d`      | Day (zero-padded)      | `20`        |
| `%e`      | Day (no padding)       | `20`        |
| `%A`      | Full weekday name      | `Tuesday`   |
| `%a`      | Abbreviated weekday    | `Tue`       |
| `%w`      | Weekday number (0=Sun) | `2`         |
| `%j`      | Day of year (001-366)  | `263`       |
| `%%`      | Literal %              | `%`         |

~~~vaultquery
SELECT format_date(parse_date('Meeting on 20th Sep 2005'), '%A, %B %e')
~~~

## `parse_number(value)`

Reads one signed number with optional decimals, thousands separators, exponent or unit. Units do not change the scale. Invalid values, ranges and compound measurements return `NULL`.

~~~vaultquery
SELECT parse_number('1,046 ft') AS feet, parse_number('25%') AS percent
~~~

## `convert_distance(value, target_unit[, bare_unit])`

Accepts `mm`, `cm`, `m`, `km`, `in`, `ft`, `yd`, `mi` and full names such as `feet` or `meters`. A suffix overrides `bare_unit`. Missing or unknown units and invalid values return `NULL`.

~~~vaultquery
SELECT convert_distance('1,000 ft', 'm') AS meters,
       convert_distance(5280, 'mi', 'ft') AS miles
~~~

## `regexp(pattern, text)`

`text REGEXP pattern` uses JavaScript regular expressions. Returns 1 for a match and 0 for a mismatch or invalid pattern.

Both regex functions treat numbers as text and return `NULL` for `NULL` or binary arguments.

## `regexp_replace(text, pattern, replacement)`

Replaces every match. An invalid pattern leaves the text unchanged. Replacement text accepts `\n`, `\t`, `\r` and `\\`.

~~~vaultquery
SELECT regexp_replace(title, '^S0?', 'Season ') AS label
FROM notes
WHERE title REGEXP '^S[0-9]{2} Transcript$'
ORDER BY title
~~~

## Geolocation functions

Coordinate pairs accept a comma or whitespace between latitude and longitude. Invalid pairs return `NULL`.

| Function                                                       | Description                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `geo_lat(text)`, `geo_lng(text)`                               | Latitude or longitude from a coordinate pair such as `'41.408, -75.662'` |
| `geo_distance_mi(lat1, lng1, lat2, lng2)`                      | Great-circle distance in miles                                           |
| `geo_distance_km(lat1, lng1, lat2, lng2)`                      | Great-circle distance in kilometers                                      |
| `geo_within_radius_mi(lat, lng, centerLat, centerLng, radius)` | Default radius unit is miles                                             |
| `geo_within_radius_km(lat, lng, centerLat, centerLng, radius)` | Default radius unit is kilometers                                        |
| `geo_within_radius(lat, lng, centerLat, centerLng, radius)`    | Alias for `geo_within_radius_km`                                         |

Radius checks return 1 inside or on the boundary and 0 otherwise. An explicit unit such as `'15 mi'` overrides the default.

~~~vaultquery
SELECT path, title
FROM notes_with_properties
WHERE geo_within_radius(geo_lat(Location), geo_lng(Location), 41.408, -75.662, '15 mi')
~~~

<!-- site: Custom functions use `vaultquery-function` blocks. See [custom functions](https://docs.vaultquery.md/data-modification/custom-functions/) for more details. -->

# Custom functions

Use `vaultquery-function` to define a named JavaScript function for SQL queries. Arrow functions are unsupported.

> [!important] Requirements
> Turn on **Settings > VaultQuery > Changes and automation > Scripts and triggers > Enable JavaScript SQL functions**.

> [!warning]
> This setting runs JavaScript stored in the vault. Enable it only for trusted definitions.

## Create a function

~~~vaultquery-function
function word_count(text) {
  return text ? (text.match(/\S+/g) || []).length : 0;
}
~~~

## Use a function

~~~vaultquery
SELECT title, word_count(content) AS words
FROM notes
WHERE path LIKE 'Transcripts/%' AND content_status = 'ready'
ORDER BY words DESC
~~~

<!-- site: Sandbox: [11 - Functions](https://sandbox.vaultquery.md/vaultquery/11%20-%20Functions.md) -->

Use JavaScript built-ins. Background queries have no access to Obsidian APIs. See `vaultquery-examples` for more functions.

# Trigger functions

See [Trigger functions](https://docs.vaultquery.md/data-modification/triggers/#trigger-functions) or `vaultquery-trigger-help` for trigger-only functions.

# Registered functions

{{dynamic:functions}}
