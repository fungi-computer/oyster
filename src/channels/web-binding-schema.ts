/** SQL owned here; execution order and conditions stay with the caller. */
export const webBindingSchema = {
  createOysterWebsiteBindings: `CREATE TABLE IF NOT EXISTS oyster_website_bindings (
      binding_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      site_key TEXT NOT NULL UNIQUE,
      request_id TEXT UNIQUE,
      input_json TEXT,
      payload TEXT NOT NULL
    ) STRICT`,
};
