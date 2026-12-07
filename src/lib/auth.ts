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
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isAlreadyRegisteredAuthError(message: string) {
  return /already registered|already been registered|already exists/i.test(message);
}

export function workspaceStorageKeyForUser(userId: string) {
  return `albarque.workspace.v1.${userId}`;
}
