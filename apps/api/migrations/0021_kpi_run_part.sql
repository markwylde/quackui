-- kpi-tiles: a KPI's earlier-period result is stored as its own query part.
ALTER TABLE run_queries DROP CONSTRAINT IF EXISTS run_queries_part_check;
ALTER TABLE run_queries ADD CONSTRAINT run_queries_part_check
  CHECK (part IN ('main', 'rowTotals', 'colTotals', 'grand', 'comparison'));
