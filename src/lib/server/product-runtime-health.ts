export type ProductRuntimeHealth = {
  status: "ok" | "missing_config" | "unavailable" | "unexpected";
  checkedAt: string;
  durationMs?: number;
  httpStatus?: number;
  error?: string;
};

type ProductRuntimeEnv = {
  ALBARQUE_RUNTIME_URL?: string;
  ALBARQUE_RUNTIME_TOKEN?: string;
};

export async function probeProductRuntimeHealth(
  env: ProductRuntimeEnv = process.env as ProductRuntimeEnv,
): Promise<ProductRuntimeHealth> {
  const checkedAt = new Date().toISOString();
  const gatewayUrl = env.ALBARQUE_RUNTIME_URL?.trim().replace(/\/+$/, "");
  const gatewayToken = env.ALBARQUE_RUNTIME_TOKEN;

  if (!gatewayUrl || !gatewayToken) {
    return {
      status: "missing_config",
      checkedAt,
      error: "Gateway URL or token is not configured.",
    };
  }

  const startedAt = Date.now();
  try {
    const response = await fetch(`${gatewayUrl}/health`, {
      headers: { Authorization: `Bearer ${gatewayToken}` },
      signal: AbortSignal.timeout(3000),
    });
    const durationMs = Date.now() - startedAt;
    if (!response.ok) {
      return {
        status: "unavailable",
        checkedAt,
        durationMs,
        httpStatus: response.status,
        error: "Gateway health probe returned an error.",
      };
    }

    const body = await response.json().catch(() => null) as { ok?: unknown } | null;
    if (body?.ok !== true) {
      return {
        status: "unexpected",
        checkedAt,
        durationMs,
        httpStatus: response.status,
        error: "Gateway health probe returned an unexpected response.",
      };
    }

    return { status: "ok", checkedAt, durationMs, httpStatus: response.status };
  } catch {
    return {
      status: "unavailable",
      checkedAt,
      durationMs: Date.now() - startedAt,
      error: "Gateway health probe failed.",
    };
  }
}
