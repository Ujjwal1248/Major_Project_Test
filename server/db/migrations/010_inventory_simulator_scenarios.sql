CREATE TABLE IF NOT EXISTS inventory_simulator_scenarios (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  configuration JSONB NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS inventory_simulator_scenarios_user_created_idx
  ON inventory_simulator_scenarios (user_id, created_at DESC);
