"use client";

import { useState } from "react";
import type { ExtensionManifest } from "@/lib/extensions/manifest";
import type { OptionTip, TipShop } from "@/lib/extensions/option-tips";
import type { ResolvedBlock } from "@/lib/server/extensions/runtime";
import { announceExtensionsChanged, extensionsApi } from "./extensions-client";
import type { Copy } from "./copy";
import { formatNumber } from "./format";
import styles from "./extensions.module.css";

type Ctx = { manifest: ExtensionManifest; locale: string; copy: Copy; reload: () => void };
type Block = Extract<ResolvedBlock, { type: "optionTips" }>;
type Act = (body: Parameters<typeof extensionsApi.tips>[1], done?: (result: Awaited<ReturnType<typeof extensionsApi.tips>>) => string | null) => Promise<void>;

const NEW = "\u0000new";

/** A list in the reader's language: "A, B and C". */
function listOf(items: string[], locale: string) {
  try { return new Intl.ListFormat(locale, { type: "conjunction" }).format(items); } catch { return items.join(", "); }
}

/**
 * Suggestions for tidying categories from the last 90 days: shown at most once a month, and
 * nothing changes until the user taps. Counting only, no AI.
 */
export function OptionTips({ block, ctx }: { block: Block; ctx: Ctx }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const money = (v: number) => `${formatNumber(v, ctx.locale, 0)}${block.unit ? ` ${block.unit}` : ""}`;
  const act: Act = async (body, done) => {
    setBusy(true); setProblem(null); setMessage(null);
    try {
      const result = await extensionsApi.tips(ctx.manifest.id, body);
      setMessage(done?.(result) ?? null);
      announceExtensionsChanged();
      ctx.reload();
    } catch {
      setProblem(ctx.copy("That didn't work. Try again.", "操作失败，请重试。", "うまくいきませんでした。もう一度お試しください。"));
    }
    setBusy(false);
  };
  const labelOf = (key: string) => block.choices.find((c) => c.key === key)?.label ?? key;
  return (
    <section className={`${styles.panel} ${styles.tips}`}>
      <div className={styles.chartHead}>
        <h3 className={styles.panelTitle}>{block.label}</h3>
        <button type="button" className="om-button om-button-quiet" disabled={busy} onClick={() => void act({ action: "later" })}>
          {ctx.copy("Not now", "以后再说", "あとで")}
        </button>
      </div>
      <p className={styles.muted}>{ctx.copy(
        "From your last 90 days of spending. Nothing changes until you tap, and these come back at most once a month.",
        "根据你近 90 天的支出。点按之前不会做任何更改，这些建议每月最多出现一次。",
        "過去90日の支出から。タップするまで何も変わりません。この提案は多くても月に1回です。",
      )}</p>
      <ul className={styles.tipList}>
        {block.tips.map((tip) => (
          <li key={tip.id} className={styles.tip}>
            {tip.kind === "unused" ? <Unused tip={tip} ctx={ctx} busy={busy} act={act} />
              : tip.kind === "catchAll" ? <CatchAll tip={tip} block={block} ctx={ctx} busy={busy} act={act} money={money} labelOf={labelOf} />
              : <Shop tip={tip} ctx={ctx} busy={busy} act={act} money={money} />}
          </li>
        ))}
      </ul>
      {message ? <p className={styles.saved} role="status">{message}</p> : null}
      {problem ? <p className={styles.error} role="alert">{problem}</p> : null}
    </section>
  );
}

function Unused({ tip, ctx, busy, act }: { tip: Extract<OptionTip, { kind: "unused" }>; ctx: Ctx; busy: boolean; act: Act }) {
  const names = listOf(tip.options.map((o) => o.label), ctx.locale);
  const keys = tip.options.map((o) => o.key);
  return (
    <>
      <p className={styles.tipText}>{ctx.copy(
        `Not used in 90 days: ${names}. Hide ${keys.length === 1 ? "it" : "them"} to keep the list short? Old expenses stay, and you can show ${keys.length === 1 ? "it" : "them"} again below.`,
        `近 90 天没有用过：${names}。要隐藏以精简列表吗？以前的支出会保留，之后也可以在下方重新显示。`,
        `90日間使っていないカテゴリ：${names}。隠して一覧を短くしますか？過去の支出はそのまま残り、下からいつでも表示に戻せます。`,
      )}</p>
      <div className={styles.formActions}>
        <button type="button" className="om-button om-button-primary" disabled={busy}
          onClick={() => void act({ action: "hide", keys }, (r) => ctx.copy(`Hid ${r.hidden ?? keys.length}.`, `已隐藏 ${r.hidden ?? keys.length} 个。`, `${r.hidden ?? keys.length} 件を非表示にしました。`))}>
          {keys.length === 1 ? ctx.copy("Hide it", "隐藏", "隠す") : ctx.copy(`Hide all ${keys.length}`, `全部隐藏（${keys.length}）`, `${keys.length} 件すべて隠す`)}
        </button>
        <button type="button" className="om-button om-button-quiet" disabled={busy} onClick={() => void act({ action: "keep", ids: keys.map((k) => `unused:${k}`) })}>
          {ctx.copy("Keep them", "保留", "そのままにする")}
        </button>
      </div>
    </>
  );
}

/** Where a shop's entries should go: an existing category, or a new one named after the shop. */
function MoveShop({ from, shop, ctx, busy, act, money, choices }: { from: string; shop: TipShop; ctx: Ctx; busy: boolean; act: Act; money: (v: number) => string; choices: { key: string; label: string }[] }) {
  const [to, setTo] = useState("");
  const [name, setName] = useState(shop.text.slice(0, 40));
  const move = () => {
    const target = to === NEW ? { name: name.trim() } : { to };
    void act({ action: "move", from, shop: shop.match, ...target }, (r) => {
      const where = to === NEW ? name.trim() : choices.find((c) => c.key === r.to)?.label ?? "";
      return ctx.copy(`Moved ${r.moved ?? 0} from ${shop.text} to ${where}. Its next card emails go there too.`,
        `已将 ${shop.text} 的 ${r.moved ?? 0} 笔移到“${where}”。之后来自它的刷卡邮件也会归到这里。`,
        `${shop.text} の ${r.moved ?? 0} 件を「${where}」に移しました。次からのカードのメールもここに入ります。`);
    });
  };
  return (
    <div className={styles.tipShop}>
      <span className={styles.optionName}>{shop.text}</span>
      <span className={styles.muted}>{ctx.copy(`${shop.count}× · ${money(shop.total)}`, `${shop.count} 次 · ${money(shop.total)}`, `${shop.count} 回 · ${money(shop.total)}`)}</span>
      <span className={styles.optionEdit}>
        <select value={to} onChange={(e) => setTo(e.target.value)} aria-label={ctx.copy(`Move ${shop.text} to`, `将 ${shop.text} 移到`, `${shop.text} の移動先`)}>
          <option value="">{ctx.copy("Move to…", "移到…", "移動先…")}</option>
          <option value={NEW}>{ctx.copy("A new category", "新类别", "新しいカテゴリ")}</option>
          {choices.filter((c) => c.key !== from).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
        {to === NEW ? <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} aria-label={ctx.copy("New category name", "新类别名称", "新しいカテゴリ名")} /> : null}
        <button type="button" className="om-button om-button-secondary" disabled={busy || !to || (to === NEW && !name.trim())} onClick={move}>{ctx.copy("Move", "移动", "移動")}</button>
      </span>
    </div>
  );
}

function CatchAll({ tip, block, ctx, busy, act, money, labelOf }: { tip: Extract<OptionTip, { kind: "catchAll" }>; block: Block; ctx: Ctx; busy: boolean; act: Act; money: (v: number) => string; labelOf: (key: string) => string }) {
  const share = Math.round(tip.share * 100);
  const name = labelOf(tip.key);
  return (
    <>
      <p className={styles.tipText}>{ctx.copy(
        `${name} is ${share}% of your spending (${money(tip.total)}), so the report can't say much about it. These shops fill it most; move any of them to a better category:`,
        `“${name}”占你支出的 ${share}%（${money(tip.total)}），报告很难看出钱花在哪里。下面这些商家占得最多，可以把它们移到更合适的类别：`,
        `「${name}」が支出の ${share}%（${money(tip.total)}）を占めていて、レポートから内訳が見えにくくなっています。多いお店はこちらです。合うカテゴリに移せます：`,
      )}</p>
      {tip.shops.map((shop) => <MoveShop key={shop.match} from={tip.key} shop={shop} ctx={ctx} busy={busy} act={act} money={money} choices={block.choices} />)}
      <div className={styles.formActions}>
        <button type="button" className="om-button om-button-quiet" disabled={busy} onClick={() => void act({ action: "keep", ids: [tip.id] })}>
          {ctx.copy(`Keep ${name} as it is`, `“${name}”保持不变`, `「${name}」はこのままにする`)}
        </button>
      </div>
    </>
  );
}

function Shop({ tip, ctx, busy, act, money }: { tip: Extract<OptionTip, { kind: "shop" }>; ctx: Ctx; busy: boolean; act: Act; money: (v: number) => string }) {
  const [name, setName] = useState(tip.shop.text.slice(0, 40));
  return (
    <>
      <p className={styles.tipText}>{ctx.copy(
        `You paid ${tip.shop.text} ${tip.shop.count} times (${money(tip.shop.total)}), and it lands in ${tip.label}. Give it a category of its own?`,
        `你在 ${tip.shop.text} 付款 ${tip.shop.count} 次（${money(tip.shop.total)}），都归到了“${tip.label}”。要给它单独建一个类别吗？`,
        `${tip.shop.text} で ${tip.shop.count} 回（${money(tip.shop.total)}）支払い、「${tip.label}」に入っています。専用のカテゴリを作りますか？`,
      )}</p>
      <div className={styles.optionEdit}>
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} aria-label={ctx.copy("Category name", "类别名称", "カテゴリ名")} />
        <button type="button" className="om-button om-button-primary" disabled={busy || !name.trim()}
          onClick={() => void act({ action: "move", from: tip.key, shop: tip.shop.match, name: name.trim() }, (r) => ctx.copy(
            `Added ${name.trim()} and moved ${r.moved ?? 0} there. Its next card emails go there too.`,
            `已添加“${name.trim()}”，并移入 ${r.moved ?? 0} 笔。之后来自它的刷卡邮件也会归到这里。`,
            `「${name.trim()}」を追加し、${r.moved ?? 0} 件を移しました。次からのカードのメールもここに入ります。`))}>
          {ctx.copy("Add category", "添加类别", "カテゴリを追加")}
        </button>
        <button type="button" className="om-button om-button-quiet" disabled={busy} onClick={() => void act({ action: "keep", ids: [tip.id] })}>
          {ctx.copy(`Keep in ${tip.label}`, `留在“${tip.label}”`, `「${tip.label}」のままにする`)}
        </button>
      </div>
    </>
  );
}
