import { describe, expect, it, vi } from "vitest";
import { speechKind, tidy, transcribe } from "./transcribe";

function wav(bytes = 64) {
  const audio = new Uint8Array(bytes);
  audio.set(new TextEncoder().encode("RIFF"), 0);
  audio.set(new TextEncoder().encode("WAVE"), 8);
  return audio;
}
const target = (provider: string, baseUrl: string, model = "main-model") => ({ provider, connection: { baseUrl, apiKey: "sk-test" }, model });
const ok = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

describe("voice entries", () => {
  it("offers voice only for providers with speech input, at their own address", () => {
    expect(speechKind(target("openai", "https://api.openai.com/v1"))).toBe("openai");
    expect(speechKind(target("groq", "https://api.groq.com/openai/v1"))).toBe("groq");
    expect(speechKind(target("google", "https://generativelanguage.googleapis.com/v1beta/openai"))).toBe("google");
    expect(speechKind(target("anthropic", "https://api.anthropic.com/v1"))).toBeNull();
    expect(speechKind(target("openai", "https://proxy.example.com/v1"))).toBeNull();
    expect(speechKind(null)).toBeNull();
  });

  it("sends Whisper-style providers a file with a language hint", async () => {
    const fetcher = ok({ text: "  Walked to the river.\n\n\n\nGood coffee. " });
    const text = await transcribe(wav(), "ja", target("groq", "https://api.groq.com/openai/v1"), fetcher as unknown as typeof fetch);
    expect(text).toBe("Walked to the river.\n\nGood coffee.");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    const form = init.body as FormData;
    expect(form.get("model")).toBe("whisper-large-v3-turbo");
    expect(form.get("language")).toBe("ja");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
  });

  it("lets OpenAI find the language itself", async () => {
    const fetcher = ok({ text: "Hello" });
    await transcribe(wav(), "zh-CN", target("openai", "https://api.openai.com/v1"), fetcher as unknown as typeof fetch);
    const form = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    expect(form.get("model")).toBe("gpt-transcribe");
    expect(form.get("language")).toBeNull();
  });

  it("gives Gemini the audio inline, with the main model", async () => {
    const fetcher = ok({ candidates: [{ content: { parts: [{ text: "今日は雨。" }] } }] });
    const text = await transcribe(wav(), "ja", target("google", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3.5-flash-lite"), fetcher as unknown as typeof fetch);
    expect(text).toBe("今日は雨。");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    const body = JSON.parse(String(init.body));
    expect(body.contents[0].parts[1].inline_data.mime_type).toBe("audio/wav");
  });

  it("refuses anything but a WAV, and providers without speech", async () => {
    const fetcher = ok({ text: "x" });
    await expect(transcribe(new Uint8Array(100), "en", target("openai", "https://api.openai.com/v1"), fetcher as unknown as typeof fetch)).rejects.toMatchObject({ code: "invalid" });
    await expect(transcribe(wav(), "en", target("anthropic", "https://api.anthropic.com/v1"), fetcher as unknown as typeof fetch)).rejects.toMatchObject({ code: "unavailable" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps paragraph breaks but not runs of blank lines", () => {
    expect(tidy("a  \r\nb\n\n\n\nc")).toBe("a\nb\n\nc");
  });
});
