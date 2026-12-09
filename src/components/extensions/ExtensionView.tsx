"use client";

import { useEffect, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import { MessageCircle, Trash2 } from "lucide-react";
import type { ExtensionCollection, ExtensionField, ExtensionManifest } from "@/lib/extensions/manifest";
import type { ResolvedBlock } from "@/lib/server/extensions/runtime";
import type { RecordData } from "@/lib/extensions/records";
import { announceExtensionsChanged, askAlbaHref, extensionsApi, useGo } from "./extensions-client";
import { text, type Copy } from "./copy";
import styles from "./extensions.module.css";

type Ctx = { manifest: ExtensionManifest; locale: string; copy: Copy; reload: () => void };

function collectionOf(manifest: ExtensionManifest, id: string) {
  return manifest.collections.find((c) => c.id === id)!;
}
function fieldOf(collection: ExtensionCollection, name: string) {
  return collection.fields.find((f) => f.name === name)!;
}

function formatNumber(value: number, locale: string, decimals?: number, signed?: boolean) {
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: decimals ?? (Math.abs(value) >= 100 ? 0 : 1), signDisplay: signed ? "exceptZero" : "auto" }).format(value);
  return formatted.replace(/^-/, "\u2212");
}

function formatValue(field: ExtensionField, value: RecordData[string], locale: string) {
  if (value === null || value === undefined || value === "") return "";
  if (field.type === "enum") return text(field.optionLabels?.[String(value)], locale) || String(value);
  if (typeof value === "number") return `${formatNumber(value, locale)}${field.unit ? ` ${field.unit}` : ""}`;
  if (field.type === "date" && typeof value === "string") {
    return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
  }
  if (typeof value === "boolean") return value ? "✓" : "";
  return String(value);
}

export function Blocks({ blocks, ctx }: { blocks: ResolvedBlock[]; ctx: Ctx }) {
  return <>{blocks.map((block, index) => <Block key={index} block={block} ctx={ctx} />)}</>;
}

function Block({ block, ctx }: { block: ResolvedBlock; ctx: Ctx }) {
  switch (block.type) {
    case "row": return <div className={styles.row}>{block.blocks.map((b, i) => <Block key={i} block={b} ctx={ctx} />)}</div>;
    case "stat": return <Stat block={block} ctx={ctx} />;
    case "ring": return <Ring block={block} ctx={ctx} />;
    case "chart": return <Chart block={block} ctx={ctx} />;
    case "list": return <List block={block} ctx={ctx} />;
    case "form": return <Form block={block} ctx={ctx} />;
    case "markdown": return <div className={`${styles.panel} ${styles.markdown}`}><ReactMarkdown>{block.text}</ReactMarkdown></div>;
    case "prompts": return <Prompts block={block} ctx={ctx} />;
    case "callout": return <p className={styles.callout} data-tone={block.tone}>{block.text}</p>;
    case "quick": return <Quick block={block} ctx={ctx} />;
    case "breakdown": return <Breakdown block={block} ctx={ctx} />;
    case "mail": return <MailPanel block={block} ctx={ctx} />;
  }
}

function Stat({ block, ctx }: { block: Extract<ResolvedBlock, { type: "stat" }>; ctx: Ctx }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{block.label}</span>
      <span className={styles.statValue}>{block.value === null ? "—" : formatNumber(block.value, ctx.locale, block.decimals, block.signed)}{block.value !== null && block.unit ? <small> {block.unit}</small> : null}</span>
      {block.caption ? <span className={styles.statCaption}>{block.caption}</span> : null}
    </div>
  );
}

function Ring({ block, ctx }: { block: Extract<ResolvedBlock, { type: "ring" }>; ctx: Ctx }) {
  const value = block.value ?? 0;
  const target = block.target;
  const share = target ? Math.min(value / target, 1.5) : 0;
  const over = target ? value > target * 1.05 : false;
  const r = 34, c = 2 * Math.PI * r;
  const left = target ? Math.round(target - value) : null;
  const unit = block.unit ? ` ${block.unit}` : "";
  return (
    <div className={styles.ring}>
      <svg viewBox="0 0 84 84" width="84" height="84" role="img" aria-label={`${block.label}: ${formatNumber(value, ctx.locale)}${target ? ` / ${formatNumber(target, ctx.locale)}` : ""}${unit}`}>
        <circle cx="42" cy="42" r={r} className={styles.ringTrack} />
        {target ? <circle cx="42" cy="42" r={r} className={over ? styles.ringOver : styles.ringFill} strokeDasharray={`${Math.min(share, 1) * c} ${c}`} transform="rotate(-90 42 42)" /> : null}
        <text x="42" y="46" textAnchor="middle" className={styles.ringText}>{target ? `${Math.round(share * 100)}%` : "—"}</text>
      </svg>
      <div className={styles.ringCaption}>
        <span className={styles.statLabel}>{block.label}</span>
        <span className={styles.ringNumbers}>{formatNumber(value, ctx.locale)}{target ? ` / ${formatNumber(target, ctx.locale)}` : ""}{unit}</span>
        {left !== null ? <span className={over ? styles.over : styles.muted}>{left >= 0
          ? ctx.copy(`${formatNumber(left, ctx.locale)}${unit} left`, `还剩 ${formatNumber(left, ctx.locale)}${unit}`, `残り ${formatNumber(left, ctx.locale)}${unit}`)
          : ctx.copy(`${formatNumber(-left, ctx.locale)}${unit} over`, `超出 ${formatNumber(-left, ctx.locale)}${unit}`, `${formatNumber(-left, ctx.locale)}${unit} 超過`)}</span>
          : <span className={styles.muted}>{ctx.copy("Set up your profile for a target", "完善资料后显示目标", "目標を出すにはプロフィールを設定")}</span>}
      </div>
    </div>
  );
}

/** Round axis steps (1, 2, 2.5 or 5 times a power of ten) covering lo..hi. */
function niceTicks(lo: number, hi: number, count = 4) {
  const span = Math.max(hi - lo, 1e-9);
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
  const start = Math.floor(lo / step) * step, end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2 && ticks.length < 12; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

function Chart({ block, ctx }: { block: Extract<ResolvedBlock, { type: "chart" }>; ctx: Ctx }) {
  const W = 640, H = 200, L = 44, R = 16, T = 10, B = 28;
  const points = block.points;
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 864e5;
  const values = points.map((p) => p.value);
  const days = Math.max(1, day(block.to) - day(block.from) + 1);
  // Bars sit in day slots; a line runs from the first day to the last.
  const slot = (W - L - R) / days;
  const barW = Math.max(3, Math.min(18, slot * 0.68));
  const X = (d: string) => block.chart === "bar" ? L + (day(d) - day(block.from) + 0.5) * slot : L + ((day(d) - day(block.from)) / Math.max(1, days - 1)) * (W - L - R);
  const ref = block.reference?.value;
  const dataLo = Math.min(...values, ...(ref !== undefined ? [ref] : [])), dataHi = Math.max(...values, ...(ref !== undefined ? [ref] : []), 0.0001);
  const ticks = block.chart === "bar" ? niceTicks(0, dataHi || 1) : niceTicks(dataLo - (dataHi - dataLo || 1) * 0.15, dataHi + (dataHi - dataLo || 1) * 0.15);
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const Y = (v: number) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  const fmtDate = (d: string) => new Intl.DateTimeFormat(ctx.locale, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const decimals = hi - lo < 5 ? 1 : 0;
  const label = (p: { date: string; value: number }) => `${fmtDate(p.date)}: ${formatNumber(p.value, ctx.locale)}${block.unit ? ` ${block.unit}` : ""}`;
  return (
    <figure className={styles.panel}>
      <figcaption className={styles.chartHead}>
        <span className={styles.panelTitle}>{block.label}{block.unit ? <span className={styles.muted}> · {block.unit}</span> : null}</span>
        {block.reference && points.length ? <span className={styles.legend}><span className={styles.legendSwatch} aria-hidden="true" />{`${block.reference.label} ${formatNumber(block.reference.value, ctx.locale)}${block.unit ? ` ${block.unit}` : ""}`}</span> : null}
      </figcaption>
      {points.length === 0 ? <p className={styles.empty}>{ctx.copy("No entries in this period yet.", "这段时间还没有记录。", "この期間の記録はまだありません。")}</p> : (
        <svg viewBox={`0 0 ${W} ${H}`} className={styles.chart} role="img" aria-label={`${block.label}. ${points.slice(-1).map(label).join("")}`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={Y(t)} y2={Y(t)} className={styles.gridLine} />
              <text x={L - 8} y={Y(t) + 4} textAnchor="end" className={styles.axis}>{formatNumber(t, ctx.locale, decimals)}</text>
            </g>
          ))}
          <text x={L} y={H - 6} className={styles.axis}>{fmtDate(block.from)}</text>
          <text x={W - R} y={H - 6} textAnchor="end" className={styles.axis}>{fmtDate(block.to)}</text>
          {block.chart === "line" ? (
            <>
              <polyline points={points.map((p) => `${X(p.date)},${Y(p.value)}`).join(" ")} className={styles.line} />
              {points.map((p) => <circle key={p.date} cx={X(p.date)} cy={Y(p.value)} r={points.length > 40 ? 2 : 3} className={styles.dot}><title>{label(p)}</title></circle>)}
            </>
          ) : points.map((p) => (
            <rect key={p.date} x={X(p.date) - barW / 2} y={Y(p.value)} width={barW} height={Math.max(0, Y(lo) - Y(p.value))} rx="2" className={styles.bar}>
              <title>{label(p)}</title>
            </rect>
          ))}
          {block.reference ? <line x1={L} x2={W - R} y1={Y(block.reference.value)} y2={Y(block.reference.value)} className={styles.reference} /> : null}
        </svg>
      )}
    </figure>
  );
}

function List({ block, ctx }: { block: Extract<ResolvedBlock, { type: "list" }>; ctx: Ctx }) {
  const collection = collectionOf(ctx.manifest, block.collection);
  const remove = async (id: string) => {
    await extensionsApi.deleteRecord(ctx.manifest.id, block.collection, id).catch(() => undefined);
    announceExtensionsChanged();
    ctx.reload();
  };
  return (
    <section className={styles.panel}>
      <h3 className={styles.panelTitle}>{block.label}</h3>
      {block.rows.length === 0 ? <p className={styles.empty}>{block.empty ?? ctx.copy("Nothing here yet.", "这里还没有内容。", "まだ何もありません。")}</p> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr>{block.columns.map((c) => {
              const field = fieldOf(collection, c);
              return <th key={c} className={field.type === "number" || field.type === "integer" ? styles.num : undefined}>{text(field.label, ctx.locale)}</th>;
            })}<th aria-label={ctx.copy("Actions", "操作", "操作")} /></tr></thead>
            <tbody>{block.rows.map((row) => (
              <tr key={row.id}>
                {block.columns.map((c) => {
                  const field = fieldOf(collection, c);
                  return <td key={c} className={field.type === "number" || field.type === "integer" ? styles.num : undefined}>{formatValue(field, row.data[c], ctx.locale)}</td>;
                })}
                <td className={styles.rowActions}><button type="button" className={styles.iconButton} onClick={() => remove(row.id)} aria-label={ctx.copy("Delete", "删除", "削除")} title={ctx.copy("Delete", "删除", "削除")}><Trash2 size={14} /></button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Form({ block, ctx }: { block: Extract<ResolvedBlock, { type: "form" }>; ctx: Ctx }) {
  const collection = collectionOf(ctx.manifest, block.collection);
  const blank = () => Object.fromEntries(block.fields.map((f) => [f, block.initial?.[f] === null || block.initial?.[f] === undefined ? "" : String(block.initial[f])]));
  const [values, setValues] = useState<Record<string, string>>(blank);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [problems, setProblems] = useState<string[]>([]);
  const [open, setOpen] = useState(block.single && !block.initial);
  useEffect(() => { setValues(blank()); }, [block.initial]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState("saving"); setProblems([]);
    const data: Record<string, unknown> = block.single ? { ...(block.initial ?? {}) } : {};
    for (const name of block.fields) {
      const field = fieldOf(collection, name);
      const raw = values[name];
      data[name] = raw === "" ? null : field.type === "number" || field.type === "integer" ? Number(raw) : field.type === "boolean" ? raw === "true" : raw;
    }
    try {
      await extensionsApi.addRecord(ctx.manifest.id, block.collection, data);
      setState("saved");
      if (!block.single) setValues(Object.fromEntries(block.fields.map((f) => [f, ""])));
      announceExtensionsChanged();
      ctx.reload();
      setTimeout(() => setState("idle"), 1800);
    } catch (error) {
      setState("idle");
      const body = (error as { body?: { problems?: string[] } }).body;
      setProblems(body?.problems?.length ? body.problems : [ctx.copy("It could not be saved. Check the values and try again.", "保存失败，请检查后重试。", "保存できませんでした。値を確認してもう一度お試しください。")]);
    }
  };
  const fields = (
    <form className={styles.form} onSubmit={submit}>
      <div className={styles.formGrid}>
        {block.fields.map((name) => {
          const field = fieldOf(collection, name);
          const id = `${block.collection}-${name}`;
          const label = `${text(field.label, ctx.locale)}${field.unit ? ` (${field.unit})` : ""}`;
          return (
            <label key={name} htmlFor={id} className={field.type === "text" ? styles.wide : undefined}>
              <span>{label}{field.required ? <span aria-hidden="true"> *</span> : null}</span>
              {field.type === "enum" ? (
                <select id={id} value={values[name]} required={field.required} onChange={(e) => setValues({ ...values, [name]: e.target.value })}>
                  <option value="">{ctx.copy("Choose…", "请选择…", "選択…")}</option>
                  {field.options!.map((o) => <option key={o} value={o}>{text(field.optionLabels?.[o], ctx.locale) || o}</option>)}
                </select>
              ) : (
                <input id={id} value={values[name]} required={field.required && !(field.type === "date" && !block.single)}
                  type={field.type === "number" || field.type === "integer" ? "number" : field.type === "date" ? "date" : "text"}
                  step={field.type === "integer" ? 1 : field.type === "number" ? "any" : undefined}
                  min={field.min} max={field.max} maxLength={field.maxLength}
                  onChange={(e) => setValues({ ...values, [name]: e.target.value })} />
              )}
            </label>
          );
        })}
      </div>
      <div className={styles.formActions}>
        <button type="submit" className="om-button om-button-primary" disabled={state === "saving"}>{block.submit ?? ctx.copy("Save", "保存", "保存")}</button>
        {state === "saved" ? <span className={styles.saved} role="status">{ctx.copy("Saved", "已保存", "保存しました")}</span> : null}
      </div>
      {problems.length ? <ul className={styles.error} role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
    </form>
  );
  return (
    <section className={styles.panel}>
      {block.single ? <h3 className={styles.panelTitle}>{block.label}</h3> : (
        <button type="button" className={styles.disclosure} aria-expanded={open} onClick={() => setOpen(!open)}>{block.label}</button>
      )}
      {block.single || open ? fields : null}
    </section>
  );
}

function defaultChoice(field: ExtensionField) {
  // Meals default by the time of day; other choices start empty.
  if (field.name === "meal" && field.options?.includes("breakfast")) {
    const hour = new Date().getHours();
    return hour < 11 ? "breakfast" : hour < 15 ? "lunch" : hour < 21 ? "dinner" : "snack";
  }
  return field.options?.[0] ?? "";
}

function Quick({ block, ctx }: { block: Extract<ResolvedBlock, { type: "quick" }>; ctx: Ctx }) {
  const from = collectionOf(ctx.manifest, block.from), into = collectionOf(ctx.manifest, block.into);
  const [picked, setPicked] = useState<string | null>(null);
  const [servings, setServings] = useState("1");
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const item = block.items.find((i) => i.id === picked);
  const open = (id: string) => {
    setPicked(id === picked ? null : id);
    setServings("1");
    setChoices(Object.fromEntries(block.choose.map((f) => [f, defaultChoice(fieldOf(into, f))])));
  };
  const log = async () => {
    if (!item) return;
    const factor = Number(servings) > 0 ? Number(servings) : 1;
    const data: Record<string, unknown> = { ...choices };
    for (const [target, source] of Object.entries(block.map)) {
      const v = item.data[source];
      data[target] = typeof v === "number" && block.scale.includes(target) ? Math.round(v * factor * 10) / 10 : v;
    }
    if (into.fields.some((f) => f.name === "source" && f.options?.includes("saved"))) data.source = "saved";
    try {
      await extensionsApi.addRecord(ctx.manifest.id, block.into, data);
      setSaved(String(item.data[block.title] ?? ""));
      setPicked(null);
      announceExtensionsChanged();
      ctx.reload();
      setTimeout(() => setSaved(null), 2500);
    } catch { /* the form below can still log by hand */ }
  };
  return (
    <section className={styles.panel}>
      <h3 className={styles.panelTitle}>{block.label}</h3>
      {block.items.length === 0 ? <p className={styles.muted}>{block.empty}</p> : (
        <div className={styles.quickItems}>
          {block.items.map((i) => (
            <button key={i.id} type="button" className={styles.quickItem} aria-expanded={picked === i.id} onClick={() => open(i.id)}>
              <span>{String(i.data[block.title] ?? "")}</span>
              {block.scale[0] && typeof i.data[block.map[block.scale[0]]] === "number" ? <small>{formatValue(fieldOf(from, block.map[block.scale[0]]), i.data[block.map[block.scale[0]]], ctx.locale)}</small> : null}
            </button>
          ))}
        </div>
      )}
      {item ? (
        <div className={styles.quickPanel}>
          {block.choose.map((name) => {
            const field = fieldOf(into, name);
            return (
              <label key={name}><span>{text(field.label, ctx.locale)}</span>
                <select value={choices[name] ?? ""} onChange={(e) => setChoices({ ...choices, [name]: e.target.value })}>
                  {field.options!.map((o) => <option key={o} value={o}>{text(field.optionLabels?.[o], ctx.locale) || o}</option>)}
                </select>
              </label>
            );
          })}
          {block.scale.length ? (
            <label><span>{ctx.copy("Servings", "份数", "人前")}</span>
              <input type="number" min="0.25" max="20" step="0.25" value={servings} onChange={(e) => setServings(e.target.value)} />
            </label>
          ) : null}
          <button type="button" className="om-button om-button-primary" onClick={log}>{ctx.copy("Log it", "记录", "記録する")}</button>
        </div>
      ) : null}
      {saved ? <p className={styles.saved} role="status">{ctx.copy(`Logged ${saved}`, `已记录 ${saved}`, `${saved}を記録しました`)}</p> : null}
    </section>
  );
}

function Prompts({ block, ctx }: { block: Extract<ResolvedBlock, { type: "prompts" }>; ctx: Ctx }) {
  const go = useGo();
  return (
    <div className={styles.prompts}>
      {block.label ? <span className={styles.muted}>{block.label}</span> : null}
      {block.items.map((item) => (
        <a key={item.label} className={styles.prompt} href={askAlbaHref(item.ask)} onClick={(e) => { e.preventDefault(); go(askAlbaHref(item.ask)); }}>
          <MessageCircle size={14} aria-hidden="true" />{item.label}
        </a>
      ))}
    </div>
  );
}

function Breakdown({ block, ctx }: { block: Extract<ResolvedBlock, { type: "breakdown" }>; ctx: Ctx }) {
  const rows = block.rows.filter((r) => r.value !== 0 || r.limit !== null);
  const scale = Math.max(1, ...rows.map((r) => Math.max(r.value, r.limit ?? 0)));
  const money = (v: number) => `${formatNumber(v, ctx.locale, 0)}${block.unit ? ` ${block.unit}` : ""}`;
  return (
    <section className={styles.panel}>
      <div className={styles.chartHead}>
        <h3 className={styles.panelTitle}>{block.label}</h3>
        {rows.length ? <span className={styles.muted}>{ctx.copy("Total", "合计", "合計")} <strong className={styles.breakdownTotal}>{money(block.total)}</strong></span> : null}
      </div>
      {rows.length === 0 ? <p className={styles.empty}>{block.empty ?? ctx.copy("Nothing in this period yet.", "这段时间还没有记录。", "この期間の記録はまだありません。")}</p> : (
        <ul className={styles.breakdown}>
          {rows.map((r) => {
            const over = r.limit !== null && r.value > r.limit;
            const share = block.total > 0 ? Math.round((r.value / block.total) * 100) : 0;
            return (
              <li key={r.key} data-over={over || undefined}>
                <span className={styles.breakdownLabel}>{r.label}</span>
                <span className={styles.breakdownTrack} aria-hidden="true">
                  <span className={styles.breakdownBar} style={{ inlineSize: `${Math.max(0, (r.value / scale) * 100)}%` }} />
                  {r.limit !== null ? <span className={styles.breakdownLimit} style={{ insetInlineStart: `${(r.limit / scale) * 100}%` }} /> : null}
                </span>
                <span className={styles.breakdownValue}>
                  {money(r.value)}
                  <small>{r.limit !== null
                    ? (over ? ctx.copy(`${money(r.value - r.limit)} over`, `超出 ${money(r.value - r.limit)}`, `${money(r.value - r.limit)} 超過`) : ctx.copy(`of ${money(r.limit)}`, `上限 ${money(r.limit)}`, `上限 ${money(r.limit)}`))
                    : `${share}%`}</small>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function MailPanel({ block, ctx }: { block: Extract<ResolvedBlock, { type: "mail" }>; ctx: Ctx }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [days, setDays] = useState(30);
  const [estimate, setEstimate] = useState<{ messages: number; tokens: number } | null>(null);
  const [progress, setProgress] = useState<{ read: number; imported: number } | null>(null);
  const failure = (error?: "ai_unavailable" | "failed") => error === "ai_unavailable"
    ? ctx.copy("Connect an AI provider in Settings to read card emails.", "请先在设置中连接 AI 服务，才能读取刷卡邮件。", "カードのメールを読むには、設定で AI プロバイダーを接続してください。")
    : ctx.copy("Some emails couldn't be read. They'll be tried again on the next check.", "部分邮件读取失败，下次检查时会重试。", "一部のメールを読めませんでした。次回の確認で再試行します。");
  const check = async () => {
    setBusy(true); setMessage(null);
    try {
      const result = await extensionsApi.mailRun(ctx.manifest.id, { action: "check" });
      setMessage(result.error ? failure(result.error) : result.imported
        ? ctx.copy(`Added ${result.imported} from ${result.read} new emails.`, `从 ${result.read} 封新邮件中添加了 ${result.imported} 笔。`, `新着メール ${result.read} 通から ${result.imported} 件を追加しました。`)
        : ctx.copy("No new card emails.", "没有新的刷卡邮件。", "新しいカードのメールはありません。"));
      ctx.reload();
    } catch { setMessage(failure()); }
    setBusy(false);
  };
  const preview = async (value: number) => {
    setDays(value); setEstimate(null); setProgress(null);
    try { setEstimate((await extensionsApi.mailEstimate(ctx.manifest.id, value)).estimate); } catch { setEstimate(null); }
  };
  const backfill = async () => {
    setBusy(true); setMessage(null);
    let after: string | undefined, read = 0, imported = 0;
    try {
      for (let i = 0; i < 40; i++) {
        const result = await extensionsApi.mailRun(ctx.manifest.id, { action: "backfill", days, after });
        read += result.read; imported += result.imported;
        setProgress({ read, imported });
        if (result.error) { setMessage(failure(result.error)); break; }
        if (!result.next) { setMessage(ctx.copy(`Done: ${imported} expenses from ${read} emails.`, `完成：从 ${read} 封邮件中添加了 ${imported} 笔支出。`, `完了：${read} 通のメールから ${imported} 件の支出を追加しました。`)); break; }
        after = result.next;
      }
    } catch { setMessage(failure()); }
    setEstimate(null); setBusy(false); ctx.reload();
  };
  const last = block.lastCheckedAt ? new Intl.DateTimeFormat(ctx.locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(block.lastCheckedAt)) : null;
  return (
    <section className={styles.panel}>
      <div className={styles.chartHead}>
        <h3 className={styles.panelTitle}>{block.label}</h3>
        <button type="button" className="om-button om-button-secondary" onClick={check} disabled={busy || block.senders === 0}>{ctx.copy("Check now", "立即检查", "今すぐ確認")}</button>
      </div>
      <p className={styles.muted}>{block.senders === 0
        ? ctx.copy("Add a sender below and new emails from it become expenses within a few minutes.", "在下方添加发件人后，新邮件会在几分钟内变成支出记录。", "下で送信元を追加すると、新しいメールが数分で支出として記録されます。")
        : ctx.copy(
          `Watching ${block.senders} ${block.senders === 1 ? "sender" : "senders"}. ${block.imported} expenses added from email so far.${last ? ` Last checked ${last}.` : ""}`,
          `正在关注 ${block.senders} 个发件人，已从邮件添加 ${block.imported} 笔支出。${last ? `上次检查：${last}。` : ""}`,
          `${block.senders} 件の送信元を確認中です。これまでにメールから ${block.imported} 件の支出を追加しました。${last ? `最終確認：${last}。` : ""}`)}</p>
      {block.error ? <p className={styles.callout} data-tone="warn">{failure(block.error === "ai_unavailable" ? "ai_unavailable" : "failed")}</p> : null}
      {block.senders > 0 ? (
        <div className={styles.backfill}>
          <span className={styles.muted}>{ctx.copy("Import older emails:", "导入更早的邮件：", "過去のメールを取り込む：")}</span>
          {[7, 30, 90].map((d) => (
            <button key={d} type="button" className={styles.quickItem} aria-pressed={estimate !== null && days === d} disabled={busy} onClick={() => preview(d)}>
              {ctx.copy(`Last ${d} days`, `近 ${d} 天`, `過去${d}日`)}
            </button>
          ))}
        </div>
      ) : null}
      {estimate ? (
        <div className={styles.confirm}>
          <p>{estimate.messages === 0
            ? ctx.copy("No emails from these senders in that period.", "这段时间内没有来自这些发件人的邮件。", "この期間にこれらの送信元からのメールはありません。")
            : ctx.copy(
              `${estimate.messages} emails. Reading them sends about ${formatNumber(estimate.tokens, ctx.locale, 0)} tokens to your AI provider, which may cost a little on a paid plan.`,
              `共 ${estimate.messages} 封邮件。读取它们大约会向你的 AI 服务发送 ${formatNumber(estimate.tokens, ctx.locale, 0)} 个 token，付费方案可能会产生少量费用。`,
              `${estimate.messages} 通のメールです。読み取ると約 ${formatNumber(estimate.tokens, ctx.locale, 0)} トークンが AI プロバイダーに送られ、有料プランでは少し費用がかかる場合があります。`)}</p>
          {estimate.messages > 0 ? (
            <div className={styles.formActions}>
              <button type="button" className="om-button om-button-primary" onClick={backfill} disabled={busy}>{ctx.copy("Import", "导入", "取り込む")}</button>
              <button type="button" className="om-button om-button-quiet" onClick={() => setEstimate(null)} disabled={busy}>{ctx.copy("Cancel", "取消", "キャンセル")}</button>
            </div>
          ) : null}
        </div>
      ) : null}
      {busy && progress ? <p className={styles.muted} role="status">{ctx.copy(`Read ${progress.read} emails, added ${progress.imported}…`, `已读取 ${progress.read} 封，添加 ${progress.imported} 笔…`, `${progress.read} 通を読み、${progress.imported} 件を追加…`)}</p> : null}
      {message ? <p className={styles.muted} role="status">{message}</p> : null}
    </section>
  );
}
