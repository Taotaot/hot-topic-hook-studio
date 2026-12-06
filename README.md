# Hot Topic Hook Studio

A full-stack web app that aggregates three Chinese trending lists —
Weibo hot search, Toutiao hot list, and Baidu hot search (30 items
each, with rank, heat, and new/hot tags) — and turns any trending
item into short-form post drafts ("hooks") in one click.

## What it does

- **Three-source aggregation** — each refresh pulls all three lists
  with rank/heat/tag metadata; titles link back to the source.
- **Classification** — items are tagged 热点 (hot), 突发 (breaking),
  or 重大消息 (major). Breaking is decided by comparing against the
  previous refresh of the same day, not by a static threshold.
- **Hook generation** — every item has a "grind hooks" action that
  draws 6 of 8 angles (direct question, multiple-choice, hypothesis,
  cliffhanger, ranking, absolute statement, reversal, number-first)
  and saves labeled drafts.
- **Draft workflow** — drafts can be copied, edited, marked posted,
  discarded, and filtered by state for review. History is kept by date.

## Architecture

- `client/` — React 19 + TypeScript UI (Vite-style build via Bun)
- `server/src/actions.ts` — server actions: list fetching,
  classification, hook generation, draft CRUD
- `server/src/schema.ts` + `drizzle/` — Drizzle ORM schema and SQL
  migrations (SQLite)
- The app runs on a space runtime SDK (`@hatch/space-sdk`); the
  action layer in `server/src/actions.ts` is the core logic and can
  be ported to any RPC-style backend.

Hook templates are plain, configurable string mechanisms — no LLM is
required at runtime. Facts in generated drafts come only from list
titles/metadata; the generator never invents numbers.

## Privacy

This repository ships code only. The production database (drafts and
usage data) is not included; a fresh deployment starts empty.

MIT License.
