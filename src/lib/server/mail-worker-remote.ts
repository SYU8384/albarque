export class RemoteMailBatchError extends Error {
  constructor(message: string, readonly reason: "http" | "transport" | "timeout" | "invalid_response" | "disabled", readonly status?: number) {
    super(message);
  }
}

// The private scheduler can use server-resident credentials without exporting
// Vercel sensitive variables. This endpoint only imports mail; it cannot send.
export async function runRemoteMailBatch(
  origin: string,
  token: string,
  fetcher: typeof fetch = fetch,
) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.username || url.password || !token.trim())
    throw new Error("Private mail worker configuration is invalid.");
  let processed = 0;
  for (let index = 0; index < 20; index++) {
    const signal = AbortSignal.timeout(55000);
    let response: Response;
    try {
      response = await fetcher(new URL("/api/internal/mail-sync", url.origin), {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ operation: "sync" }),
        redirect: "error",
        signal,
      });
    } catch (error) {
      const reason = signal.aborted || (typeof error === "object" && error !== null && "name" in error && error.name === "TimeoutError") ? "timeout" : "transport";
      throw new RemoteMailBatchError("Private mailbox synchronization failed.", reason);
    }
    if (!response.ok)
      throw new RemoteMailBatchError("Private mailbox synchronization failed.", "http", response.status);
    const body = await response.json().catch(() => null);
    if (body?.enabled === false)
      throw new RemoteMailBatchError("Private mailbox synchronization is not enabled.", "disabled");
    if (!Array.isArray(body?.results))
      throw new RemoteMailBatchError("Private mailbox synchronization returned an invalid response.", "invalid_response");
    if (!body.results.length) break;
    processed += body.results.length;
  }
  return processed;
}
