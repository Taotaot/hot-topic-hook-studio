// Drizzle schema for this space.
//
// Tables:
//   hot_items   — one day's hot-list rows from 微博热搜 / 今日头条热榜 / 百度热搜.
//                 Each refresh inserts a new batch (batch_id); the previous
//                 same-day batch is kept alongside so getBoard can measure
//                 intra-day movement (新进榜 / 排名骤升) for the 突发 category,
//                 and older batches for the same (date, source) are dropped.
//   hooks       — generated hook posts (草稿/已发/已丢弃), each tied to a topic
//                 snapshot (title + source) so they survive board refreshes.
//   refresh_log — one row per source per refresh attempt, for the page's
//                 per-source 更新时间 / 成败 display.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const hotItems = sqliteTable("hot_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fetchedDate: text("fetched_date").notNull(), // YYYY-MM-DD, Asia/Shanghai
  batchId: integer("batch_id").notNull().default(0), // refresh batch (ms epoch); 0 = pre-batch legacy rows
  source: text("source", { enum: ["weibo", "toutiao", "baidu"] }).notNull(),
  rank: integer("rank").notNull(),
  title: text("title").notNull(),
  hotValue: integer("hot_value"),
  hotLabel: text("hot_label"),
  url: text("url"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const hooks = sqliteTable("hooks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  topicTitle: text("topic_title").notNull(),
  topicSource: text("topic_source", {
    enum: ["weibo", "toutiao", "baidu"],
  }).notNull(),
  text: text("text").notNull(),
  mechanism: text("mechanism").notNull(), // 直问 / 选择题 / 假设题 / 断头
  status: text("status", { enum: ["draft", "used", "dropped"] })
    .notNull()
    .default("draft"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const refreshLog = sqliteTable("refresh_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fetchedDate: text("fetched_date").notNull(),
  source: text("source", { enum: ["weibo", "toutiao", "baidu"] }).notNull(),
  ok: integer("ok").notNull(), // 1 / 0
  itemCount: integer("item_count").notNull().default(0),
  error: text("error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
