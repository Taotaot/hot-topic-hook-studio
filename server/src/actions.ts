// Actions for 热点钩子短贴.
//
// Data flow:
//   refreshHot   — server-side fetch of 微博热搜 / 今日头条热榜 / 百度热搜 official
//                  board APIs; replaces today's batch per source and logs the
//                  attempt. Idempotent; a single source failing never blocks
//                  the others.
//   getBoard     — reads one day's stored board (default: latest day present).
//   generateHooks— takes one hot item, runs ctx.inference with the user's
//                  爆贴 style rules, stores 6 drafts (one per mechanism/angle).
//   listHooks / updateHook / deleteHook — the user's own short-post drafts.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, max, ne } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

type Source = "weibo" | "toutiao" | "baidu";
const SOURCES: Source[] = ["weibo", "toutiao", "baidu"];

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

/** Today as YYYY-MM-DD in Asia/Shanghai. */
function todayShanghai(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

interface FetchedItem {
  rank: number;
  title: string;
  hotValue: number | null;
  hotLabel: string | null;
  url: string | null;
}

async function fetchJson(url: string, headers: Record<string, string>) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, ...headers },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null
    ? (v as Record<string, unknown>)
    : null;
}

async function fetchWeibo(): Promise<FetchedItem[]> {
  const json = await fetchJson("https://weibo.com/ajax/statuses/hot_band", {
    Referer: "https://weibo.com/",
  });
  const data = asRecord(json.data);
  const list = Array.isArray(data?.band_list) ? data.band_list : [];
  const items: FetchedItem[] = [];
  for (const raw of list) {
    const row = asRecord(raw);
    if (!row) continue;
    const word = typeof row.word === "string" ? row.word.trim() : "";
    if (!word) continue;
    const scheme =
      typeof row.word_scheme === "string" && row.word_scheme
        ? row.word_scheme
        : word;
    items.push({
      rank: items.length + 1,
      title: word,
      hotValue: typeof row.num === "number" ? row.num : null,
      hotLabel:
        typeof row.icon_desc === "string" && row.icon_desc
          ? row.icon_desc
          : null,
      url: `https://s.weibo.com/weibo?q=${encodeURIComponent(scheme)}&Refer=top`,
    });
    if (items.length >= 30) break;
  }
  if (items.length === 0) throw new Error("微博热搜返回空榜单");
  return items;
}

async function fetchToutiao(): Promise<FetchedItem[]> {
  const json = await fetchJson(
    "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc",
    { Referer: "https://www.toutiao.com/" },
  );
  const list = Array.isArray(json.data) ? json.data : [];
  const items: FetchedItem[] = [];
  for (const raw of list) {
    const row = asRecord(raw);
    if (!row) continue;
    const title = typeof row.Title === "string" ? row.Title.trim() : "";
    if (!title) continue;
    items.push({
      rank: items.length + 1,
      title,
      hotValue: typeof row.HotValue === "number" ? row.HotValue : null,
      hotLabel:
        typeof row.Label === "string" && row.Label ? row.Label : null,
      url: typeof row.Url === "string" && row.Url ? row.Url : null,
    });
    if (items.length >= 30) break;
  }
  if (items.length === 0) throw new Error("头条热榜返回空榜单");
  return items;
}

async function fetchBaidu(): Promise<FetchedItem[]> {
  const json = await fetchJson(
    "https://top.baidu.com/api/board?platform=wise&tab=realtime",
    { Referer: "https://top.baidu.com/board" },
  );
  const data = asRecord(json.data);
  const cards = Array.isArray(data?.cards) ? data.cards : [];
  const items: FetchedItem[] = [];
  for (const rawCard of cards) {
    const card = asRecord(rawCard);
    const groups = Array.isArray(card?.content) ? card.content : [];
    for (const rawGroup of groups) {
      const group = asRecord(rawGroup);
      const rows = Array.isArray(group?.content) ? group.content : [];
      for (const raw of rows) {
        const row = asRecord(raw);
        if (!row) continue;
        const word = typeof row.word === "string" ? row.word.trim() : "";
        if (!word) continue;
        items.push({
          rank: items.length + 1,
          title: word,
          hotValue: typeof row.hotScore === "number" ? row.hotScore : null,
          hotLabel: null,
          url: typeof row.url === "string" && row.url ? row.url : null,
        });
        if (items.length >= 30) break;
      }
      if (items.length >= 30) break;
    }
    if (items.length >= 30) break;
  }
  if (items.length === 0) throw new Error("百度热搜返回空榜单");
  return items;
}

const FETCHERS: Record<Source, () => Promise<FetchedItem[]>> = {
  weibo: fetchWeibo,
  toutiao: fetchToutiao,
  baidu: fetchBaidu,
};

async function refreshSource(
  ctx: Ctx,
  source: Source,
  date: string,
): Promise<{ source: Source; ok: boolean; count: number; error: string | null }> {
  const db = ctx.db<typeof schema>();
  try {
    const items = await FETCHERS[source]();
    // The batch this refresh replaces becomes the movement baseline for
    // 突发 classification; anything older for the same (date, source) is
    // dropped so at most two batches per day/source are kept.
    const prevBatchRows = await db
      .select({ m: max(schema.hotItems.batchId) })
      .from(schema.hotItems)
      .where(
        and(
          eq(schema.hotItems.fetchedDate, date),
          eq(schema.hotItems.source, source),
        ),
      );
    const prevBatchId = prevBatchRows[0]?.m ?? null;
    const batchId = Date.now();
    const statements: BatchItem<"sqlite">[] = [
      ...(prevBatchId != null
        ? [
            db
              .delete(schema.hotItems)
              .where(
                and(
                  eq(schema.hotItems.fetchedDate, date),
                  eq(schema.hotItems.source, source),
                  ne(schema.hotItems.batchId, prevBatchId),
                ),
              ),
          ]
        : []),
      ...items.map((item) =>
        db.insert(schema.hotItems).values({
          fetchedDate: date,
          batchId,
          source,
          rank: item.rank,
          title: item.title,
          hotValue: item.hotValue,
          hotLabel: item.hotLabel,
          url: item.url,
        }),
      ),
      db.insert(schema.refreshLog).values({
        fetchedDate: date,
        source,
        ok: 1,
        itemCount: items.length,
      }),
    ];
    const [first, ...rest] = statements;
    if (first) await db.batch([first, ...rest]);
    return { source, ok: true, count: items.length, error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.insert(schema.refreshLog).values({
      fetchedDate: date,
      source,
      ok: 0,
      itemCount: 0,
      error: message.slice(0, 300),
    });
    return { source, ok: false, count: 0, error: message.slice(0, 300) };
  }
}

const hotItemShape = z.object({
  id: z.number(),
  rank: z.number(),
  title: z.string(),
  hot_value: z.number().nullable(),
  hot_label: z.string().nullable(),
  url: z.string().nullable(),
  is_breaking: z.boolean(),
  is_major: z.boolean(),
});

const hookShape = z.object({
  id: z.number(),
  topic_title: z.string(),
  topic_source: z.enum(["weibo", "toutiao", "baidu"]),
  text: z.string(),
  mechanism: z.string(),
  status: z.enum(["draft", "used", "dropped"]),
  created_at: z.string(),
});

const STYLE_SYSTEM = `你在替一位 X（推特）中文博主把热点话题磨成钩子短贴。下面这套写法是他本人给的样张、亲手确认过的定版口径，严格照这个磨，不要套通用模板：


- 每条先找到这个话题独有的电荷：谁的钱被动了、谁的权在变、最后谁买单、普通人被卡在哪一步。问句必须问到这上面，换一个话题就不成立的那种问题才算数。
- 立场从问句的角度里出来，不靠编造事实。放之四海皆准的空问句（单甩一句「你怎么看？」「这到底怎么了？」）算废稿——问句里必须带上这个话题具体的对象和利害。


- 惊呼开头（「卧槽！！！」「出大事了！！！」「突发！！！」可叠用）只是四种开头之一，一批 6 条里最多用 1 条。
- 其余从这几种里换着用：直甩事实或数字起句、直接点名对象起句、反差起句（先立常识再顶翻）、反问起句。
- 话题本身严肃平淡、惊呼明显不合时宜时，不用惊呼。


- 碎片短句，用双空格断句，一条就是一句（一行），不写成段落，不写通顺的书面长句。
- 先甩一个具体细节再提问：标题里已有的具体数字、时间、金额、比例、对象；标题里没有数字时，就拿标题里最反常、最扎眼的那个事实本身当细节，并可用所给材料（同榜相关标题、热度、排名、链接摘要）里真实的信息补足——给出的材料都能用，没给出的不许编。


- 除断头版外，结尾留一个钩子问句再挂 @grok。问句的味道从这类里学：「到底是不是真的？」「这笔账最后谁掏钱？」「你猜下一个是谁？」——必须按话题自拟，带上话题专属的词。


- 直问：碎片事实 + 一个问到利害上的尖锐问题。样张：「卧槽！！！ 政治局委员 上海一把手陈吉宁 24号晚上突然被查 62岁 曾被看好进常委 这到底怎么了？@grok」
- 选择题：编号选项必须是这个事件里真实对立的立场，个个有人会选、选完能吵起来。样张：「陈吉宁被查 你信哪一个： 1. 纯属反腐 2. 接班梯队出事 3. 2027年之前还要倒几个 @grok」。严禁「正常／不正常」「支持／反对（不带对象）」「围观／观望／等后续」这类换个话题也能用的万能选项。
- 假设题：「假设你是……」的身份必须是标题事件里真实的一方，处境必须是他真实面对的两难，问句问他最难的那一步。样张：「假设你是上海一把手 政治局委员 干到62岁 一夜之间被查 你猜下一个是谁？@grok」。严禁「你准备做什么？」「你最想做什么？」这类空问。
- 断头：只摆反常事实，最后一句断在半截戛然而止，不加问句、不挂 @grok。样张：「2006年以来 上海一把手第一次被查 两年内第四个政治局委员倒了 但最关键的一句 官方还没说」
- 排名题：让评论区给标题里的对象或说法排座次（谁最…、排第几），被排的对象必须全部来自标题或所给材料。
- 对比题：把标题里的两个对象或两种状态摆出来对撞，一句一边，最后一句问站哪边。
- 求证：把标题里的说法当成待核实的传闻来问：到底是不是真的、官方说了没有、证据在哪，挂 @grok 求证。
- 反常识：先甩一句大家默认的常识，紧接着用标题里的反常事实把它顶翻，再留问句。


- 「梁文锋成全球最富AI模型创始人 兄弟们我就问一句 模型是他做的 钱是他赚的 那天天用AI干活的我们 到底算什么？」
- 「拟加20%关税 评论区站队 1=美国消费者买单 2=中国出口商硬扛 3=最后还是普通人疼」

每条 100 字以内。不要加话题标签（#），不要加链接，不要用 emoji。


- 只能用所给材料（标题、同榜相关标题、热度排名、链接摘要）里已有的事实、数字、日期、人名；材料里没有的数字、日期、人名、引语一律不许编、不许补、不许推算。
- 提问、站队、假设里的立场词不算事实断言，可以放开问；但陈述部分只许复述材料里有的事实。
- 标题里是「拟议 / 计划 / 或将 / 暂停待批 / 尚未最终认证 / 据传」的，只能按这个未定状态写，不许写成「已落地 / 已断供 / 全国反转 / 已经定了」。
- 敏感话题只按标题给的通稿事实写，不加料、不延伸、不替官方下结论；钩子问句可以尖锐，但陈述部分只许复述已给的事实。
- 话题里有具体的人、公司、机构就直接写名字，不绕。
- 任务里若列了「已生成过的版本」，新写的跟它们逐条避开：换开头、换问句、换选项，不许只换几个字。`;

const MECHANISM_POOL = [
{ name: "直问", guide: "碎片事实加一个问到利害上的尖锐问题"},
{ name: "选择题", guide: "编号选项必须是事件里真实对立的立场，个个有人选、能吵起来"},
{ name: "假设题", guide: "把读者放进事件里真实一方的处境，问他最难的那一步"},
{ name: "断头", guide: "只摆反常事实，最后一句断在半截，不加问句、不挂 @grok"},
{ name: "排名题", guide: "让评论区给标题里的对象或说法排座次"},
{ name: "对比题", guide: "两个对象或两种状态对撞，最后一句问站哪边"},
{ name: "求证", guide: "把标题说法当待核实的传闻，问是不是真的、证据在哪"},
{ name: "反常识", guide: "先立一句常识，再用标题里的反常事实把它顶翻"},
] as const;

const ANGLE_POOL = [
"谁的钱被动了",
"最后谁买单",
"普通人被卡在哪一步",
"得利的是谁",
"为什么偏偏是现在",
"下一个会轮到谁",
"规矩是谁定的",
"数字背后的反差",
];

/** 万能填充：一出现就说明这条没写到话题本身上，生成后会被打回重磨。 */
const BANNED_FILLER = [
"不正常",
"准备做什么",
"准备做点什么",
"最想做什么",
"等后续",
"还不好说",
];

function shuffle<T>(arr: T[]): T[] {
return arr
.map((v) => ({ v, r: Math.random()}))
.sort((a, b) => a.r - b.r)
.map((o) => o.v);
}

function normalizeForCompare(s: string): string {
return s
.toLowerCase()
.replace(/@grok/g, "")
.replace(/[\s\p{P}\p{S}]/gu, "");
}

function bigramSet(s: string): Set<string> {
const set = new Set<string>();
for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2));
return set;
}

/** Character-bigram Jaccard similarity on punctuation-stripped text. */
function textSimilarity(a: string, b: string): number {
const A = bigramSet(normalizeForCompare(a));
const B = bigramSet(normalizeForCompare(b));
if (A.size === 0 || B.size === 0) return 0;
let inter = 0;
for (const g of A) if (B.has(g)) inter++;
return inter / (A.size + B.size - inter);
}

function findPostProblems(
posts: { mechanism: string; text: string}[],
existingTexts: string[],
): string[] {
const problems: string[] = [];
posts.forEach((p, i) => {
const filler = BANNED_FILLER.find((f) => p.text.includes(f));
if (filler) {
problems.push(`第 ${i + 1} 条（${p.mechanism}）用了万能填充「${filler}」`);
}
if (existingTexts.some((old) => textSimilarity(p.text, old) > 0.5)) {
problems.push(`第 ${i + 1} 条（${p.mechanism}）跟已生成过的版本太像`);
}
posts.forEach((q, j) => {
if (j > i && textSimilarity(p.text, q.text) > 0.5) {
problems.push(`第 ${i + 1} 条和第 ${j + 1} 条太像`);
}
});
});
return problems;
}

/**
* Best-effort summary of a hot item's linked page: only the page's own meta
* description, so the model gets real extra facts without page boilerplate.
* Any failure returns null and generation proceeds on title material alone.
*/
async function fetchSummary(url: string): Promise<string | null> {
try {
const res = await fetch(url, {
headers: { "User-Agent": UA, Referer: "https://www.toutiao.com/"},
signal: AbortSignal.timeout(8000),
});
if (!res.ok) return null;
const html = await res.text();
const m =
html.match(
/<meta[^>]+(?:name|property)="(?:description|og:description)"[^>]+content="([^"]+)"/i,
)??
html.match(
/<meta[^>]+content="([^"]+)"[^>]+(?:name|property)="(?:description|og:description)"/i,
);
const desc = m?.[1]?.trim();
if (!desc || desc.length < 20) return null;
return desc.slice(0, 400);
} catch {
return null;
}
}

export const Actions = {
  refreshHot: defineAction({
    description:
      "Fetches today's 微博热搜, 今日头条热榜 and 百度热搜 boards and stores them, replacing today's batch per source.",
    request: z.object({}),
    response: z.object({
      date: z.string(),
      results: z.array(
        z.object({
          source: z.enum(["weibo", "toutiao", "baidu"]),
          ok: z.boolean(),
          count: z.number(),
          error: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx) {
      const date = todayShanghai();
      const results = [];
      for (const source of SOURCES) {
        results.push(await refreshSource(ctx, source, date));
      }
      ctx.invalidateQueries();
      return { date, results };
    },
  }),

  getBoard: defineAction({
    description:
      "Returns the stored hot board for one date (default: the latest date present), grouped by source, plus the list of available dates and each source's last refresh status.",
    request: z.object({ date: z.string().nullable().default(null) }),
    response: z.object({
      date: z.string().nullable(),
      dates: z.array(z.string()),
      sources: z.array(
        z.object({
          source: z.enum(["weibo", "toutiao", "baidu"]),
          refreshed_at: z.string().nullable(),
          ok: z.boolean().nullable(),
          items: z.array(hotItemShape),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const dateRows = await db
        .select({ d: schema.hotItems.fetchedDate })
        .from(schema.hotItems)
        .groupBy(schema.hotItems.fetchedDate)
        .orderBy(desc(schema.hotItems.fetchedDate));
      const dates = dateRows.map((r) => r.d);
      const date = args.date ?? dates[0] ?? null;
      if (!date) return { date: null, dates: [], sources: [] };

      const sources = [];
      for (const source of SOURCES) {
        const allRows = await db
          .select()
          .from(schema.hotItems)
          .where(
            and(
              eq(schema.hotItems.fetchedDate, date),
              eq(schema.hotItems.source, source),
            ),
          )
          .orderBy(asc(schema.hotItems.rank));

        // The displayed board is the latest refresh batch of the day. The
        // batch it replaced (kept by refreshSource) is the movement
        // baseline for 突发. The baseline must be intra-day: these boards
        // turn over almost completely overnight, so comparing against the
        // previous *day* marks nearly every row as a "new entry" and the
        // 突发 filter degenerates into a copy of 热点. Batch ids are the
        // refresh's ms-epoch timestamp, so the baseline's age is readable
        // from the ids themselves: "new entry" only counts when the
        // previous batch is at most ~3h old — after a longer gap the board
        // has turned over wholesale and "new since then" again describes
        // nearly everything. A rank surge (≥8) only ever applies to rows
        // present in both batches, so it stays selective at any gap. With
        // no earlier batch today, only the source's own 「新」 label
        // marks 突发.
        let latestBatch = -1;
        for (const r of allRows) {
          if (r.batchId > latestBatch) latestBatch = r.batchId;
        }
        const rows = allRows.filter((r) => r.batchId === latestBatch);
        let prevBatch: number | null = null;
        for (const r of allRows) {
          if (
            r.batchId !== latestBatch &&
            (prevBatch == null || r.batchId > prevBatch)
          ) {
            prevBatch = r.batchId;
          }
        }
        const prevRankByTitle = new Map<string, number>();
        if (prevBatch != null) {
          for (const pr of allRows) {
            if (pr.batchId === prevBatch) {
              prevRankByTitle.set(pr.title, pr.rank);
            }
          }
        }
        const NEW_ENTRY_WINDOW_MS = 3 * 60 * 60 * 1000;
        const hasFreshBaseline =
          prevBatch != null && latestBatch - prevBatch <= NEW_ENTRY_WINDOW_MS;
        const maxHot = rows.reduce(
          (m, r) => (r.hotValue != null && r.hotValue > m ? r.hotValue : m),
          0,
        );

        const logs = await db
          .select()
          .from(schema.refreshLog)
          .where(
            and(
              eq(schema.refreshLog.fetchedDate, date),
              eq(schema.refreshLog.source, source),
            ),
          )
          .orderBy(desc(schema.refreshLog.id))
          .limit(1);
        const log = logs[0];
        sources.push({
          source,
          refreshed_at: log ? log.createdAt.toISOString() : null,
          ok: log ? log.ok === 1 : null,
          items: rows.map((row) => {
            const labelLower = row.hotLabel?.toLowerCase() ?? "";
            const isNewLabel =
              row.hotLabel === "新" || labelLower === "new";
            const prevRank = prevRankByTitle.get(row.title);
            const isNewEntry = hasFreshBaseline && prevRank === undefined;
            const rankSurge =
              prevRank !== undefined && prevRank - row.rank >= 8;
            const isBreaking = isNewLabel || isNewEntry || rankSurge;
            const isBoil =
              row.hotLabel === "沸" || labelLower === "boil";
            const isHighHeat =
              row.hotValue != null &&
              maxHot > 0 &&
              row.hotValue >= maxHot * 0.7;
            const isMajor = row.rank <= 3 || isBoil || isHighHeat;
            return {
              id: row.id,
              rank: row.rank,
              title: row.title,
              hot_value: row.hotValue,
              hot_label: row.hotLabel,
              url: row.url,
              is_breaking: isBreaking,
              is_major: isMajor,
            };
          }),
        });
      }
      return { date, dates, sources };
    },
  }),

  generateHooks: defineAction({
    description:
      "Generates 6 hook short-posts (爆贴) for one hot item in the user's confirmed style — 碎片句、先甩具体细节、问句问到话题独有的利害上；机关从 8 种里每批轮换抽 6 种不同角度，结合热度、同榜相关标题、链接摘要等真实材料生成，并与同话题旧稿比对去重、雷同或出现万能填充时自动重磨一次 — and saves them as drafts, each labelled with its angle/mechanism.",
    request: z.object({ hotItemId: z.number().int().positive() }),
    response: z.object({ hooks: z.array(hookShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.hotItems)
        .where(eq(schema.hotItems.id, args.hotItemId))
        .limit(1);
      const item = rows[0];
      if (!item) throw new Error("这条热点已经不在榜单里了，刷新一下再试");

      const sourceName =
        item.source === "weibo"
          ? "微博热搜"
          : item.source === "toutiao"
            ? "今日头条热榜"
            : "百度热搜";

      // Real extra material from the same fetched batch: sibling titles on
      // the same board/day that share wording with this title (e.g. for
      // 「国考」: 「国考今天开考」「国考图推好难」).
      const siblings = await db
        .select()
        .from(schema.hotItems)
        .where(
          and(
            eq(schema.hotItems.fetchedDate, item.fetchedDate),
            eq(schema.hotItems.batchId, item.batchId),
            eq(schema.hotItems.source, item.source),
          ),
        );
      const titleGrams = bigramSet(normalizeForCompare(item.title));
      const related = siblings
        .filter((s) => s.id !== item.id)
        .filter((s) => {
          const g = bigramSet(normalizeForCompare(s.title));
          for (const x of g) if (titleGrams.has(x)) return true;
          return false;
        })
        .slice(0, 5)
        .map((s) => s.title);

      // Existing drafts for this topic, fed to the model and used by the
      // similarity guard so a re-grind never returns near-copies.
      const existingRows = await db
        .select()
        .from(schema.hooks)
        .where(eq(schema.hooks.topicTitle, item.title))
        .orderBy(desc(schema.hooks.id))
        .limit(12);
      const existingTexts = existingRows.map((r) => r.text);

      // Only 头条 items link to a content page; 微博/百度 links are search
      // pages, so no summary is attempted for them.
      const summary =
        item.source === "toutiao" && item.url
          ? await fetchSummary(item.url)
          : null;

      const picked = shuffle([...MECHANISM_POOL]).slice(0, 6);
      const angles = shuffle([...ANGLE_POOL]).slice(0, 2);
      const hotText =
        item.hotValue != null && item.hotValue > 0
          ? item.hotValue >= 10000
            ? `约 ${Math.round(item.hotValue / 10000)} 万`
            : `${item.hotValue}`
          : null;

      const postSchema = z.object({
        posts: z
          .array(
            z.object({
              mechanism: z.enum([
                "直问",
                "选择题",
                "假设题",
                "断头",
                "排名题",
                "对比题",
                "求证",
                "反常识",
              ]),
              text: z.string().min(4).max(200),
            }),
          )
          .min(1)
          .max(6),
      });

      const buildPrompt = (problems: string[]): string =>
        [
          `热点话题（来自${sourceName}第 ${item.rank} 位）：「${item.title}」`,
          hotText
            ? `当前热度：${hotText}${item.hotLabel ? `，榜单标签：${item.hotLabel}` : ""}`
            : item.hotLabel
              ? `榜单标签：${item.hotLabel}`
              : "",
          related.length > 0
            ? `同榜同日相关标题（同一批榜单里的真实信息，可以引用）：${related.map((t) => `「${t}」`).join("、")}`
            : "",
          summary
            ? `标题链接页摘要（只能引用其中明确写出的事实）：${summary}`
            : "",
          existingTexts.length > 0
            ? `这个话题已生成过的版本（新写的必须逐条避开，不许雷同）：\n${existingTexts.map((t) => `- ${t}`).join("\n")}`
            : "",
          `本批指定机关（按顺序各写一条）：${picked.map((m) => `${m.name}——${m.guide}`).join("；")}`,
          `本批切入角度提示（挑顺手的用）：${angles.join("、")}`,
          problems.length > 0
            ? `上一批被打回的问题，这次必须改掉：${problems.join("；")}`
            : "",
          `写 6 条，mechanism 依次填：${picked.map((m) => m.name).join("、")}。六条的角度各不相同、开头方式必须互不相同，惊呼开头最多 1 条。记住事实纪律：只能用上面给出的材料，材料里没有的数字、日期、人名一律不许编；材料写的是未定状态就按未定状态写。`,
        ]
          .filter((s) => s.length > 0)
          .join("\n\n");

      let result = await ctx.inference.complete(buildPrompt([]), {
        system: STYLE_SYSTEM,
        schema: postSchema,
        timeout_secs: 120,
      });
      let problems = findPostProblems(result.posts, existingTexts);
      if (problems.length > 0) {
        const retry = await ctx.inference.complete(buildPrompt(problems), {
          system: STYLE_SYSTEM,
          schema: postSchema,
          timeout_secs: 120,
        });
        const retryProblems = findPostProblems(retry.posts, existingTexts);
        if (retryProblems.length <= problems.length) {
          result = retry;
          problems = retryProblems;
        }
      }

      // Final guard: drop anything still carrying banned filler or sitting
      // too close to an old draft; if that would empty the batch, keep the
      // generated posts rather than failing the grind.
      let posts = result.posts.filter(
        (p) =>
          !BANNED_FILLER.some((f) => p.text.includes(f)) &&
          !existingTexts.some((old) => textSimilarity(p.text, old) > 0.6),
      );
      if (posts.length === 0) posts = result.posts;
      const kept: typeof posts = [];
      for (const p of posts) {
        if (!kept.some((k) => textSimilarity(k.text, p.text) > 0.6)) {
          kept.push(p);
        }
      }
      if (kept.length > 0) posts = kept;

      const inserted = await db
        .insert(schema.hooks)
        .values(
          posts.map((p) => ({
            topicTitle: item.title,
            topicSource: item.source,
            text: p.text,
            mechanism: p.mechanism,
          })),
        )
        .returning();
      ctx.invalidateQueries();
      return {
        hooks: inserted.map((row) => ({
          id: row.id,
          topic_title: row.topicTitle,
          topic_source: row.topicSource,
          text: row.text,
          mechanism: row.mechanism,
          status: row.status,
          created_at: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  listHooks: defineAction({
    description:
      "Lists the user's saved hook posts, newest first, optionally filtered by status.",
    request: z.object({
      status: z.enum(["draft", "used", "dropped", "all"]).default("all"),
      limit: z.number().int().positive().max(200).default(100),
    }),
    response: z.object({ hooks: z.array(hookShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const base = db.select().from(schema.hooks);
      const rows =
        args.status === "all"
          ? await base.orderBy(desc(schema.hooks.id)).limit(args.limit)
          : await base
              .where(eq(schema.hooks.status, args.status))
              .orderBy(desc(schema.hooks.id))
              .limit(args.limit);
      return {
        hooks: rows.map((row) => ({
          id: row.id,
          topic_title: row.topicTitle,
          topic_source: row.topicSource,
          text: row.text,
          mechanism: row.mechanism,
          status: row.status,
          created_at: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  updateHook: defineAction({
    description: "Edits a hook post's text and/or status (draft/used/dropped).",
    request: z.object({
      id: z.number().int().positive(),
      text: z.string().trim().min(1).max(500).optional(),
      status: z.enum(["draft", "used", "dropped"]).optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const patch: { text?: string; status?: "draft" | "used" | "dropped" } =
        {};
      if (args.text !== undefined) patch.text = args.text;
      if (args.status !== undefined) patch.status = args.status;
      if (Object.keys(patch).length > 0) {
        await db
          .update(schema.hooks)
          .set(patch)
          .where(eq(schema.hooks.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteHook: defineAction({
    description: "Deletes one hook post permanently.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.hooks).where(eq(schema.hooks.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
