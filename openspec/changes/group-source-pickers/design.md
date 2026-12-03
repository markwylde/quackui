# Design

## Shared order

Both pickers reuse `buildSourceTree` from #120 with nothing collapsed and no filter, so folders and files appear in the same order as File › Sources: data folders (natural, case-insensitive), top-level data files, then `uploads/`.

## New › Model

The checkbox list renders the tree rows. A folder row is a heading (folder icon, `name/`, indented by depth) and is not interactive. A source row is today's checkbox, label and alias field, indented one step deeper than its folder. Sources that aren't ready stay listed and disabled, as now.

## Model editor menus

Native `<select>` cannot nest, so each directory becomes one `<optgroup>` labelled with its full path: `data/silver/dnb/country=BE/`, `data/` for top-level files, and `uploads/`. A helper `sourceGroups(sources)` returns `{ label, sources }[]` in tree order and skips empty groups, so a folder that holds only subfolders adds no group. Options keep the file name as their text; the group carries the path. Only ready sources that aren't attached are offered, as now.
