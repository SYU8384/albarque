type SupportedModel = { id: string; capabilities: string[] };

/** Choose from the installed catalog only; never invent a provider model ID. */
export function latestSupportedTextModel<T extends SupportedModel>(models: readonly T[], fallbackId?: string): T | undefined {
  const text = models.filter((m) => m.capabilities.includes("text"));
  const stable = text.filter((m) => !/(?:preview|experimental|\bexp\b|deprecated|legacy)/i.test(m.id));
  const candidates = stable.length ? stable : text;
  const alias = candidates.find((m) => m.id === "deepseek-flash" || /(?:^|[-_/])latest(?:$|[-_/])/i.test(m.id));
  if (alias) return alias;
  const version = (id: string) => {
    const parts = id.match(/\d+(?:[.-]\d+)*/)?.[0].split(/[.-]/).map(Number);
    // A dated snapshot suffix is not a newer major/minor model generation.
    return parts?.filter((part) => part < 10_000);
  };
  const versioned = candidates.filter((m) => version(m.id)?.length);
  if (versioned.length) return [...versioned].sort((a, b) => {
    const av = version(a.id)!, bv = version(b.id)!;
    for (let i = 0; i < Math.max(av.length, bv.length); i++) {
      const difference = (bv[i] ?? 0) - (av[i] ?? 0);
      if (difference) return difference;
    }
    return 0; // Keep the provider catalog's order for equivalent versions.
  })[0];
  return candidates.find((m) => m.id === fallbackId) ?? candidates[0];
}