/** SQL owned here; execution order and conditions stay with the caller. */
export const computerSchema = {
  createOysterComputerSize:
    "CREATE TABLE IF NOT EXISTS oyster_computer_size (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), size TEXT NOT NULL CHECK (size IN ('small','default','large'))) STRICT",
};
