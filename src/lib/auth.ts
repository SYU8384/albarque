export function parseAllowedEmails(value: string | undefined) {
  return new Set(
    (value ?? "")
      .split(",")
      .map((email) => normalizeEmailAddress(email))
      .filter(Boolean)
  );
}

export function isEmailAllowed(email: string, allowedEmails: Set<string>) {
  return allowedEmails.has(normalizeEmailAddress(email));
}

export function normalizeEmailAddress(email: string | null | undefined) {
  return (email ?? "").trim().toLowerCase();
}

export function isValidEmailAddress(email: string) {
  // Same rule as /^[^\s@]+@[^\s@]+\.[^\s@]+$/, without the backtracking:
  // no spaces, one "@" with text before it, and a dot after it with text on each side.
  if (/\s/.test(email)) return false;
  const parts = email.split("@");
  if (parts.length !== 2 || !parts[0]) return false;
  return parts[1].slice(1, -1).includes(".");
}

export function isAlreadyRegisteredAuthError(message: string) {
  return /already registered|already been registered|already exists/i.test(message);
}

export function workspaceStorageKeyForUser(userId: string) {
  return `albarque.workspace.v1.${userId}`;
}
