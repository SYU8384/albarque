import { randomBytes } from "node:crypto";

export function generateRouteKey() {
  return `rte_${randomBytes(12).toString("hex")}`;
}

export function generateVerificationToken() {
  return `om-verify-${randomBytes(4).toString("hex")}`;
}

export function buildAgentEmail(routeKey: string, domain: string) {
  return `om-${routeKey}@${domain}`;
}

export function extractRouteKeyFromAddress(address: string, domain: string) {
  const email = extractEmailAddress(address);
  const [local, actualDomain] = email.toLowerCase().split("@");

  if (actualDomain !== domain.toLowerCase()) {
    return undefined;
  }

  const match = /^om-(rte_[a-f0-9]{24})$/.exec(local);
  return match?.[1];
}

export function findRouteKey(addresses: string[], domain: string) {
  for (const address of addresses) {
    const routeKey = extractRouteKeyFromAddress(address, domain);

    if (routeKey) {
      return routeKey;
    }
  }

  return undefined;
}

export function extractEmailAddress(value: string) {
  const angleMatch = /<([^>]+)>/.exec(value);
  return (angleMatch?.[1] ?? value).trim().replace(/^mailto:/i, "");
}

export function parseReferencesHeader(value?: string | null) {
  if (!value) {
    return [];
  }

  return value
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}
