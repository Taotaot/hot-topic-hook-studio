DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE hot_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fetched_date TEXT NOT NULL,
  source TEXT NOT NULL,
  rank INTEGER NOT NULL,
  title TEXT NOT NULL,
  hot_value INTEGER,
  hot_label TEXT,
  url TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE hooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_title TEXT NOT NULL,
  topic_source TEXT NOT NULL,
  text TEXT NOT NULL,
  mechanism TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE refresh_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fetched_date TEXT NOT NULL,
  source TEXT NOT NULL,
  ok INTEGER NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_hot_items_date_source ON hot_items (fetched_date, source, rank);
--> statement-breakpoint
CREATE INDEX idx_hooks_status ON hooks (status, id);
