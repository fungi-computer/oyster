/** SQL owned here; execution order and conditions stay with the caller. */
export const appRegionSchema = {
  createAppRegionWake:
    "CREATE TABLE IF NOT EXISTS app_region_wake (id INTEGER PRIMARY KEY CHECK (id = 1), wake_at INTEGER) STRICT",
};
