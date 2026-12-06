import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

type Board = ApiResponse<typeof api, "getBoard">;
type HotItem = Board["sources"][number]["items"][number];
type Hook = ApiResponse<typeof api, "listHooks">["hooks"][number];
type SourceKey = "weibo" | "toutiao" | "baidu";
type HookStatus = "draft" | "used" | "dropped";
type CategoryKey = "hot" | "breaking" | "major";

const SOURCE_META: { key: SourceKey; name: string }[] = [
  { key: "weibo", name: "微博热搜" },
  { key: "toutiao", name: "头条热榜" },
  { key: "baidu", name: "百度热搜" },
];

const CATEGORY_META: { key: CategoryKey; name: string; hint: string }[] = [
  { key: "hot", name: "热点", hint: "全部三榜条目，照常看" },
  { key: "breaking", name: "突发", hint: "带「新」标签，或相对今天上一次刷新新进榜、排名骤升的条目" },
  { key: "major", name: "重大消息", hint: "各榜前 3 名，或热度特别高的条目" },
];

const STATUS_META: { key: HookStatus | "all"; name: string }[] = [
  { key: "all", name: "全部" },
  { key: "draft", name: "草稿" },
  { key: "used", name: "已发" },
  { key: "dropped", name: "已丢弃" },
];

function formatHot(value: number | null): string | null {
  if (value == null || value <= 0) return null;
  if (value >= 10000) return `${(value / 10000).toFixed(value >= 1000000 ? 0 : 1)}万`;
  return String(value);
}

function formatTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function labelChip(label: string): { text: string; hot: boolean } {
  const t = label.toLowerCase();
  if (label === "沸" || t === "boil") return { text: "沸", hot: true };
  if (label === "热" || t === "hot") return { text: "热", hot: true };
  if (label === "新" || t === "new") return { text: "新", hot: false };
  if (t === "onsite") return { text: "现场", hot: false };
  if (t === "refuterumors") return { text: "辟谣", hot: false };
  if (label === "商") return { text: "商", hot: false };
  return { text: label, hot: false };
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }
}

function HookCard({
  hook,
  fresh,
}: {
  hook: Hook;
  fresh?: boolean;
}) {
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(hook.text);
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing) setDraftText(hook.text);
  }, [hook.text, editing]);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["hooks"] });

  const update = useMutation({
    mutationFn: async (args: { text?: string; status?: HookStatus }) =>
      await api.updateHook({ id: hook.id, ...args }),
    onSuccess: () => {
      setEditing(false);
      setEditError(null);
      invalidate();
    },
    onError: (e) => setEditError(e instanceof Error ? e.message : String(e)),
  });

  const remove = useMutation({
    mutationFn: async () => await api.deleteHook({ id: hook.id }),
    onSuccess: invalidate,
    onError: (e) => setEditError(e instanceof Error ? e.message : String(e)),
  });

  const onCopy = async () => {
    if (await copyText(hook.text)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const statusName =
    hook.status === "used" ? "已发" : hook.status === "dropped" ? "已丢弃" : "草稿";

  return (
    <article
      className={`border p-4 ${fresh ? "border-[var(--accent)]" : "border-[var(--border)]"} bg-[var(--surface)]`}
      style={{ borderRadius: "var(--radius)" }}
    >
      <div className="flex items-center gap-2 text-xs text-[var(--dim)]">
        <span className="px-1.5 py-0.5 font-medium text-[var(--accent)] border border-[var(--accent)]" style={{ borderRadius: 4 }}>
          {hook.mechanism}
        </span>
        <span className="truncate">
          {SOURCE_META.find((s) => s.key === hook.topic_source)?.name} · {hook.topic_title}
        </span>
        <span className="ml-auto shrink-0">{statusName}</span>
      </div>

      {editing ? (
        <div className="mt-3">
          <label htmlFor={`hook-edit-${hook.id}`} className="sr-only">
            修改短贴
          </label>
          <textarea
            id={`hook-edit-${hook.id}`}
            {...FIELDS.updateHook.text}
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            rows={4}
            className="w-full border border-[var(--border)] bg-[var(--bg)] p-2 text-base text-[var(--text)]"
            style={{ borderRadius: 6 }}
          />
          {editError && <p className="mt-1 text-sm text-[var(--accent)]">{editError}</p>}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={update.isPending}
              onClick={() => {
                if (!draftText.trim()) {
                  setEditError("短贴不能为空");
                  return;
                }
                update.mutate({ text: draftText.trim() });
              }}
              className="px-4 py-1 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] disabled:opacity-50"
              style={{ borderRadius: 6 }}
            >
              保存
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setDraftText(hook.text);
                setEditError(null);
              }}
              className="px-4 py-1 text-sm text-[var(--dim)] border border-[var(--border)]"
              style={{ borderRadius: 6 }}
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <p className="mt-3 whitespace-pre-wrap text-base leading-relaxed text-[var(--text)]">
          {hook.text}
        </p>
      )}

      {!editing && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onCopy}
            className="px-3 py-1 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)]"
            style={{ borderRadius: 6 }}
          >
            {copied ? "已复制 ✓" : "复制"}
          </button>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="px-3 py-1 text-sm text-[var(--text)] border border-[var(--border)]"
            style={{ borderRadius: 6 }}
          >
            改一改
          </button>
          {hook.status !== "used" && (
            <button
              type="button"
              disabled={update.isPending}
              onClick={() => update.mutate({ status: "used" })}
              className="px-3 py-1 text-sm text-[var(--text)] border border-[var(--border)] disabled:opacity-50"
              style={{ borderRadius: 6 }}
            >
              标已发
            </button>
          )}
          {hook.status !== "dropped" && (
            <button
              type="button"
              disabled={update.isPending}
              onClick={() => update.mutate({ status: "dropped" })}
              className="px-3 py-1 text-sm text-[var(--dim)] border border-[var(--border)] disabled:opacity-50"
              style={{ borderRadius: 6 }}
            >
              丢弃
            </button>
          )}
          {hook.status !== "draft" && (
            <button
              type="button"
              disabled={update.isPending}
              onClick={() => update.mutate({ status: "draft" })}
              className="px-3 py-1 text-sm text-[var(--dim)] border border-[var(--border)] disabled:opacity-50"
              style={{ borderRadius: 6 }}
            >
              恢复草稿
            </button>
          )}
          <button
            type="button"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
            className="ml-auto px-3 py-1 text-sm text-[var(--dim)] disabled:opacity-50"
          >
            删除
          </button>
        </div>
      )}
      {!editing && editError && (
        <p className="mt-2 text-sm text-[var(--accent)]">{editError}</p>
      )}
    </article>
  );
}

function HotRow({
  item,
  sourceName,
  onGenerate,
  generating,
}: {
  item: HotItem;
  sourceName: string;
  onGenerate: (item: HotItem) => void;
  generating: boolean;
}) {
  const hot = formatHot(item.hot_value);
  const chip = item.hot_label ? labelChip(item.hot_label) : null;
  const top3 = item.rank <= 3;
  return (
    <li className="flex items-start gap-3 border-b border-[var(--border)] py-3 last:border-b-0">
      <span
        className={`font-display w-9 shrink-0 text-right text-3xl font-bold leading-none ${
          top3 ? "text-[var(--accent)]" : "text-[var(--dim)]"
        }`}
      >
        {item.rank}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          {item.url ? (
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="text-base font-medium leading-snug text-[var(--text)] underline-offset-2 hover:underline"
            >
              {item.title}
            </a>
          ) : (
            <span className="text-base font-medium leading-snug text-[var(--text)]">
              {item.title}
            </span>
          )}
          {chip && (
            <span
              className={`mt-0.5 shrink-0 px-1 text-xs font-bold ${
                chip.hot
                  ? "text-[var(--accent-ink)] bg-[var(--accent)]"
                  : "text-[var(--dim)] border border-[var(--border)]"
              }`}
              style={{ borderRadius: 3 }}
            >
              {chip.text}
            </span>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--dim)]">
          {hot && <span>热度 {hot}</span>}
          <span>{sourceName}</span>
          {item.is_breaking && (
            <span
              className="px-1 font-bold text-[var(--accent)] border border-[var(--accent)]"
              style={{ borderRadius: 3 }}
            >
              突发
            </span>
          )}
          {item.is_major && (
            <span
              className="px-1 font-bold text-[var(--accent-ink)] bg-[var(--text)]"
              style={{ borderRadius: 3 }}
            >
              重大消息
            </span>
          )}
        </div>
      </div>
      <button
        type="button"
        disabled={generating}
        onClick={() => onGenerate(item)}
        aria-label={`给「${item.title}」写爆贴`}
        className="shrink-0 px-4 py-2 text-sm font-bold text-[var(--accent-ink)] bg-[var(--accent)] disabled:opacity-50"
        style={{ borderRadius: 6 }}
      >
        {generating ? "写爆贴中…" : "写爆贴"}
      </button>
    </li>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [date, setDate] = useState<string | null>(null);
  const [category, setCategory] = useState<CategoryKey>("hot");
  const [source, setSource] = useState<SourceKey>("weibo");
  const [statusFilter, setStatusFilter] = useState<HookStatus | "all">("all");
  const [freshIds, setFreshIds] = useState<number[]>([]);
  const [generatingId, setGeneratingId] = useState<number | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);

  const board = useQuery({
    queryKey: ["board", date],
    queryFn: () => api.getBoard({ date }),
  });

  const hooks = useQuery({
    queryKey: ["hooks", statusFilter],
    queryFn: () => api.listHooks({ status: statusFilter, limit: 100 }),
  });

  const refresh = useMutation({
    mutationFn: async () => await api.refreshHot({}),
    onSuccess: (data) => {
      const failed = data.results.filter((r) => !r.ok);
      const okCount = data.results.reduce((n, r) => n + r.count, 0);
      setRefreshNote(
        failed.length === 0
          ? `已更新：三榜共 ${okCount} 条`
          : `部分更新：${failed
              .map((r) => SOURCE_META.find((s) => s.key === r.source)?.name ?? r.source)
              .join("、")} 拉取失败，其余已更新`,
      );
      setDate(data.date);
      queryClient.invalidateQueries({ queryKey: ["board"] });
    },
    onError: (e) =>
      setRefreshNote(`刷新失败：${e instanceof Error ? e.message : String(e)}`),
  });

  const generate = useMutation({
    mutationFn: async (item: HotItem) =>
      await api.generateHooks({ hotItemId: item.id }),
    onMutate: (item) => {
      setGeneratingId(item.id);
      setGenError(null);
    },
    onSuccess: (data) => {
      setFreshIds(data.hooks.map((h) => h.id));
      queryClient.invalidateQueries({ queryKey: ["hooks"] });
      requestAnimationFrame(() => {
        document
          .getElementById("fresh-hooks")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    },
    onError: (e) =>
      setGenError(e instanceof Error ? e.message : String(e)),
    onSettled: () => setGeneratingId(null),
  });

  const boardData = board.data;
  const activeGroup = useMemo(
    () => boardData?.sources.find((g) => g.source === source),
    [boardData, source],
  );
  const categoryCounts = useMemo(() => {
    const items = activeGroup?.items ?? [];
    return {
      hot: items.length,
      breaking: items.filter((i) => i.is_breaking).length,
      major: items.filter((i) => i.is_major).length,
    };
  }, [activeGroup]);
  const visibleItems = useMemo(() => {
    const items = activeGroup?.items ?? [];
    if (category === "breaking") return items.filter((i) => i.is_breaking);
    if (category === "major") return items.filter((i) => i.is_major);
    return items;
  }, [activeGroup, category]);
  const freshHooks = useMemo(() => {
    const all = hooks.data?.hooks ?? [];
    return all.filter((h) => freshIds.includes(h.id));
  }, [hooks.data, freshIds]);
  const restHooks = useMemo(() => {
    const all = hooks.data?.hooks ?? [];
    return all.filter((h) => !freshIds.includes(h.id));
  }, [hooks.data, freshIds]);

  const refreshedAt = activeGroup ? formatTime(activeGroup.refreshed_at) : null;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-16">
        {/* Masthead */}
        <header className="border-b-4 border-double border-[var(--text)] pb-4 pt-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="font-display text-4xl font-black leading-tight">
                今日热榜
              </h1>
              <p className="mt-1 text-sm text-[var(--dim)]">
                {boardData?.date ? `${boardData.date} · ` : ""}挑一条热点、突发或重大消息，点「写爆贴」一次出多版
              </p>
              <p className="mt-1 text-xs text-[var(--dim)]">
                写爆贴：双空格碎片句 · 先甩具体细节再提问 · 问句问到话题独有的利害上；角度从直问／选择题／假设题／断头／排名题／对比题／求证／反常识里轮换抽 6 版，每版标明角度，跟旧稿自动去重
              </p>
            </div>
            <div className="flex items-center gap-2">
              {boardData && boardData.dates.length > 1 && (
                <>
                  <label htmlFor="board-date" className="sr-only">
                    选择日期
                  </label>
                  <select
                    id="board-date"
                    value={boardData.date ?? ""}
                    onChange={(e) => setDate(e.target.value)}
                    className="border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm"
                    style={{ borderRadius: 6 }}
                  >
                    {boardData.dates.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <button
                type="button"
                disabled={refresh.isPending}
                onClick={() => refresh.mutate()}
                className="px-4 py-1.5 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] disabled:opacity-50"
                style={{ borderRadius: 6 }}
              >
                {refresh.isPending ? "刷新中…" : "刷新热榜"}
              </button>
            </div>
          </div>
          {refreshNote && (
            <p className="mt-2 text-sm text-[var(--dim)]">{refreshNote}</p>
          )}
        </header>

        {/* Category tabs */}
        <div className="mt-5 flex gap-2" role="tablist" aria-label="消息分类">
          {CATEGORY_META.map((c) => {
            const active = category === c.key;
            return (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(c.key)}
                className={`flex-1 px-4 py-2.5 font-display text-xl font-bold sm:flex-none sm:px-6 ${
                  active
                    ? "text-[var(--accent-ink)] bg-[var(--accent)]"
                    : "text-[var(--text)] bg-[var(--surface-alt)]"
                }`}
                style={{ borderRadius: 6 }}
              >
                {c.name}
                {activeGroup && categoryCounts[c.key] > 0 && (
                  <span className="ml-1.5 text-xs font-normal opacity-80">
                    {categoryCounts[c.key]}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]">
          {CATEGORY_META.find((c) => c.key === category)?.hint}
        </p>

        {/* Source tabs */}
        <div className="mt-5 flex gap-2" role="tablist" aria-label="热榜来源">
          {SOURCE_META.map((s) => {
            const group = boardData?.sources.find((g) => g.source === s.key);
            const active = source === s.key;
            return (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSource(s.key)}
                className={`px-4 py-2 text-base font-medium ${
                  active
                    ? "text-[var(--accent-ink)] bg-[var(--accent)]"
                    : "text-[var(--text)] bg-[var(--surface-alt)]"
                }`}
                style={{ borderRadius: 6 }}
              >
                {s.name}
                {group && group.items.length > 0 && (
                  <span className="ml-1 text-xs opacity-80">{group.items.length}</span>
                )}
              </button>
            );
          })}
        </div>
        {refreshedAt && (
          <p className="mt-2 text-xs text-[var(--dim)]">
            {SOURCE_META.find((s) => s.key === source)?.name}更新于 {refreshedAt}
            {activeGroup?.ok === false ? "（上次刷新失败，显示的是旧榜）" : ""}
          </p>
        )}

        {/* Board */}
        <section aria-label="热榜列表" className="mt-2">
          {board.isPending ? (
            <p className="py-10 text-center text-[var(--dim)]">正在取榜…</p>
          ) : board.isError ? (
            <div className="py-10 text-center">
              <p className="text-[var(--dim)]">榜单读取失败，刷新一下试试。</p>
              <button
                type="button"
                onClick={() => refresh.mutate()}
                disabled={refresh.isPending}
                className="mt-3 px-4 py-1.5 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] disabled:opacity-50"
                style={{ borderRadius: 6 }}
              >
                刷新热榜
              </button>
            </div>
          ) : !activeGroup || activeGroup.items.length === 0 ? (
            <div className="py-10 text-center">
              <p className="font-display text-xl">今天的榜还没到</p>
              <p className="mt-2 text-sm text-[var(--dim)]">
                点「刷新热榜」，直接从微博、头条、百度拉最新榜单。
              </p>
              <button
                type="button"
                onClick={() => refresh.mutate()}
                disabled={refresh.isPending}
                className="mt-4 px-5 py-2 font-medium text-[var(--accent-ink)] bg-[var(--accent)] disabled:opacity-50"
                style={{ borderRadius: 6 }}
              >
                {refresh.isPending ? "刷新中…" : "刷新热榜"}
              </button>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="py-10 text-center">
              <p className="font-display text-xl">
                这个榜里暂时没有
                {CATEGORY_META.find((c) => c.key === category)?.name}
              </p>
              <p className="mt-2 text-sm text-[var(--dim)]">
                {CATEGORY_META.find((c) => c.key === category)?.hint}——换个榜看看，或者切回「热点」看全部。
              </p>
              <button
                type="button"
                onClick={() => setCategory("hot")}
                className="mt-4 px-5 py-2 font-medium text-[var(--accent-ink)] bg-[var(--accent)]"
                style={{ borderRadius: 6 }}
              >
                看全部热点
              </button>
            </div>
          ) : (
            <ol>
              {visibleItems.map((item) => (
                <HotRow
                  key={item.id}
                  item={item}
                  sourceName={SOURCE_META.find((s) => s.key === source)?.name ?? ""}
                  onGenerate={(it) => generate.mutate(it)}
                  generating={generatingId === item.id}
                />
              ))}
            </ol>
          )}
          {genError && (
            <p className="mt-3 text-sm text-[var(--accent)]">生成失败：{genError}</p>
          )}
        </section>

        {/* Fresh hooks */}
        {freshHooks.length > 0 && (
          <section id="fresh-hooks" aria-label="刚写好的爆贴" className="mt-10 scroll-mt-4">
            <h2 className="font-display text-2xl font-bold">
              刚写好的爆贴
              <span className="ml-2 text-base font-normal text-[var(--dim)]">
                {freshHooks[0]?.topic_title}
              </span>
            </h2>
            <div className="mt-4 grid gap-3">
              {freshHooks.map((h) => (
                <HookCard key={h.id} hook={h} fresh />
              ))}
            </div>
          </section>
        )}

        {/* My hooks */}
        <section aria-label="我的短贴" className="mt-12">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-[var(--text)] pb-2">
            <h2 className="font-display text-2xl font-bold">我的短贴</h2>
            <div className="flex gap-1" role="tablist" aria-label="短贴状态筛选">
              {STATUS_META.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === s.key}
                  onClick={() => setStatusFilter(s.key)}
                  className={`px-3 py-1 text-sm ${
                    statusFilter === s.key
                      ? "font-bold text-[var(--accent)] underline underline-offset-4"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {s.name}
                </button>
              ))}
            </div>
          </div>
          {hooks.isPending ? (
            <p className="py-8 text-center text-[var(--dim)]">读取中…</p>
          ) : (hooks.data?.hooks.length ?? 0) === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--dim)]">
              还没有短贴。去上面的热榜挑一条，点「写爆贴」。
            </p>
          ) : (
            <div className="mt-4 grid gap-3">
              {freshHooks.length > 0 &&
                restHooks.map((h) => <HookCard key={h.id} hook={h} />)}
              {freshHooks.length === 0 &&
                (hooks.data?.hooks ?? []).map((h) => (
                  <HookCard key={h.id} hook={h} />
                ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
