"use client";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";

type Status =
  | { configured: false }
  | {
    configured: true; provider: string; providerName: string | null; baseUrl: string; model: string; toolCall: boolean | null;
    keyHint: string | null; health: string; checkedAt: string | null; errorCode: string | null;
  };
type CatalogProvider = { id: string; name: string; baseUrl: string; local: boolean; modelCount: number; doc?: string };
type CatalogModel = { id: string; name: string; toolCall: boolean; context?: number };

const ENDPOINT = "/api/workspace/ai-provider";
/** Sent on the window after the provider is saved or removed. */
export const AI_PROVIDER_CHANGED = "albarque:ai-provider-changed";
const CUSTOM = "compatible";
const ERROR_CODES = new Set([
  "invalid_provider", "invalid_model", "invalid_address", "key_required",
  "authentication_failed", "insufficient_balance", "rate_limited", "unreachable", "invalid_output",
]);

/**
 * Your own AI provider (desktop app, Phase 4f-ii). Providers and models come
 * from the models.dev catalog, refreshed daily; "Other address" takes any
 * OpenAI-compatible server. One model serves every AI feature. Renders
 * nothing outside the desktop app, where the routes answer 404.
 */
export function AiProviderSettings() {
  const t = useTranslations("aiProviderSettings");
  const [status, setStatus] = useState<Status | null>(null);
  const [providers, setProviders] = useState<CatalogProvider[]>([]);
  const [catalogDate, setCatalogDate] = useState<string | null>(null);
  const [models, setModels] = useState<{ provider: string; list: CatalogModel[] } | null>(null);
  const [hidden, setHidden] = useState(false);
  const [search, setSearch] = useState("");
  const [provider, setProvider] = useState("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "remove">("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  function show(value: Status) {
    setStatus(value);
    if (value.configured) {
      setProvider(value.provider);
      setBaseUrl(value.provider === CUSTOM ? value.baseUrl : "");
      setModel(value.model);
    }
    setApiKey("");
  }

  useEffect(() => {
    let active = true;
    Promise.all([fetch(ENDPOINT, { cache: "no-store" }), fetch(`${ENDPOINT}/catalog`)])
      .then(async ([statusResponse, catalogResponse]) => {
        if (!active) return;
        if (statusResponse.status === 404) { setHidden(true); return; }
        if (!statusResponse.ok) throw new Error("load");
        if (catalogResponse.ok) {
          const catalog = (await catalogResponse.json()) as { providers?: CatalogProvider[]; generatedAt?: string };
          setProviders(catalog.providers ?? []);
          setCatalogDate(typeof catalog.generatedAt === "string" ? catalog.generatedAt : null);
        }
        show(await statusResponse.json());
      })
      .catch(() => { if (active) setError(t("loadError")); });
    return () => { active = false; };
  }, [t]);

  // The chosen provider's models, for the model suggestions and the tool-call warning.
  useEffect(() => {
    if (provider === CUSTOM || models?.provider === provider || !providers.some((entry) => entry.id === provider)) return;
    let active = true;
    fetch(`${ENDPOINT}/catalog?provider=${encodeURIComponent(provider)}`)
      .then(async (response) => {
        if (active && response.ok) setModels({ provider, list: (await response.json()).models ?? [] });
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [provider, providers, models?.provider]);

  const chosen = providers.find((entry) => entry.id === provider);
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const matches = needle ? providers.filter((entry) => entry.name.toLowerCase().includes(needle) || entry.id.includes(needle)) : providers;
    // The chosen provider stays in the list while searching, so the select keeps its value.
    return chosen && !matches.includes(chosen) ? [chosen, ...matches] : matches;
  }, [providers, search, chosen]);
  const modelList = models?.provider === provider ? models.list : [];
  const modelEntry = modelList.find((entry) => entry.id === model.trim());

  function messageFor(code: unknown) {
    return typeof code === "string" && ERROR_CODES.has(code) ? t(`errors.${code}`) : t("saveError");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy("save"); setError(""); setSaved(false);
    try {
      const response = await fetch(ENDPOINT, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, model, apiKey, baseUrl: provider === CUSTOM ? baseUrl : undefined }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) { setError(messageFor(body?.error)); return; }
      show(body as Status);
      setSaved(true);
      window.dispatchEvent(new Event(AI_PROVIDER_CHANGED));
    } catch {
      setError(t("saveError"));
    } finally {
      setBusy("");
    }
  }

  async function remove() {
    if (!window.confirm(t("removeConfirm"))) return;
    setBusy("remove"); setError(""); setSaved(false);
    try {
      const response = await fetch(ENDPOINT, { method: "DELETE" });
      if (!response.ok) throw new Error("remove");
      setStatus({ configured: false });
      setModel(""); setApiKey(""); setBaseUrl("");
      window.dispatchEvent(new Event(AI_PROVIDER_CHANGED));
    } catch {
      setError(t("removeError"));
    } finally {
      setBusy("");
    }
  }

  if (hidden || (!status && !error)) return null;
  const custom = provider === CUSTOM;
  const localServer = custom ? /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(baseUrl.trim()) : Boolean(chosen?.local);
  // A saved key can be kept for the same provider, and for an entered address only while it is unchanged.
  const keyKept = status?.configured && status.keyHint !== null && status.provider === provider
    && (!custom || status.baseUrl === baseUrl.trim().replace(/\/$/, ""));
  const unhealthy = status?.configured && (status.health === "authentication_failed" || status.health === "insufficient_balance");
  const savedNoTools = status?.configured && status.toolCall === false;

  return (
    <section className="om-card" aria-labelledby="ai-provider-title" style={{ marginTop: "var(--space-4)" }}>
      <h3 id="ai-provider-title" className="om-card-title">{t("title")}</h3>
      <p className="om-hint">{t("description")}</p>
      {status?.configured ? (
        <p className="om-hint" role="status">
          {t("current", { provider: status.providerName ?? t("customProvider"), model: status.model })}
          {status.keyHint ? ` ${t("keyHint", { hint: status.keyHint })}` : ""}
        </p>
      ) : status ? <p className="om-hint" role="status">{t("notConfigured")}</p> : null}
      {unhealthy ? <p className="om-hint" role="alert">{t(`errors.${status.health}`)}</p> : null}
      {savedNoTools ? <p className="om-hint" role="note">{t("noToolCalls")}</p> : null}
      <form onSubmit={(event) => void save(event)} aria-label={t("title")}>
        {providers.length > 8 ? (
          <label className="om-field">
            <span className="om-label">{t("searchProviders")}</span>
            <input className="om-input" type="search" value={search} disabled={Boolean(busy)} placeholder={t("searchPlaceholder")}
              onChange={(event) => setSearch(event.target.value)} />
          </label>
        ) : null}
        <label className="om-field">
          <span className="om-label">{t("provider")}</span>
          <select className="om-select" value={provider} disabled={Boolean(busy)}
            onChange={(event) => { setProvider(event.target.value); setModel(""); }}>
            {visible.map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.local ? t("localProvider", { name: entry.name }) : entry.name}</option>
            ))}
            {/* An entered address stays reachable whatever the search says. */}
            <option value={CUSTOM}>{t("customProvider")}</option>
          </select>
          {chosen ? (
            <span className="om-hint">
              {t("providerAddress", { address: chosen.baseUrl })}
              {chosen.doc ? <> · <a href={chosen.doc} target="_blank" rel="noreferrer">{t("providerDoc")}</a></> : null}
            </span>
          ) : null}
        </label>
        {custom ? (
          <label className="om-field">
            <span className="om-label">{t("address")}</span>
            <input className="om-input" type="url" required value={baseUrl} disabled={Boolean(busy)} placeholder="https://api.example.com/v1"
              onChange={(event) => setBaseUrl(event.target.value)} />
            <span className="om-hint">{t("addressHint")}</span>
          </label>
        ) : null}
        <label className="om-field">
          <span className="om-label">{t("apiKey")}</span>
          <input className="om-input" type="password" autoComplete="off" value={apiKey} disabled={Boolean(busy)}
            required={!keyKept && !localServer}
            placeholder={keyKept ? t("keyKeptPlaceholder") : localServer ? t("keyOptionalPlaceholder") : ""}
            onChange={(event) => setApiKey(event.target.value)} />
        </label>
        <label className="om-field">
          <span className="om-label">{t("model")}</span>
          <input className="om-input" required value={model} disabled={Boolean(busy)} list={modelList.length ? "ai-provider-models" : undefined}
            placeholder={modelList.length ? t("modelPlaceholder") : ""}
            onChange={(event) => setModel(event.target.value)} />
          <span className="om-hint">{t("modelHint")}</span>
        </label>
        {modelList.length ? (
          <datalist id="ai-provider-models">
            {modelList.map((entry) => <option key={entry.id} value={entry.id}>{entry.toolCall ? entry.name : t("modelNoTools", { name: entry.name })}</option>)}
          </datalist>
        ) : null}
        {modelEntry && !modelEntry.toolCall ? <p className="om-hint" role="note">{t("noToolCalls")}</p> : null}
        <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
          <button type="submit" className="om-button om-button-primary" disabled={Boolean(busy)}>
            {busy === "save" ? t("testing") : t("save")}
          </button>
          {status?.configured ? (
            <button type="button" className="om-button om-button-danger" disabled={Boolean(busy)} onClick={() => void remove()}>
              {t("remove")}
            </button>
          ) : null}
        </div>
      </form>
      {saved ? <p className="om-hint" role="status">{t("saved")}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <p className="om-hint">{t("lunaNote")}</p>
      <p className="om-hint">{t("memoryNote")}</p>
      {providers.length ? <p className="om-hint">{catalogDate && !Number.isNaN(Date.parse(catalogDate)) ? t("catalogCreditDated", { date: new Date(catalogDate) }) : t("catalogCredit")}</p> : null}
    </section>
  );
}
