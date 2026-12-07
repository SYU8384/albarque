/**
 * Returns sorted unique recipient domains that differ from the sender's domain.
 * Used to warn users before sending from a work account to external recipients.
 */
export function externalRecipientDomains(
  fromEmail: string | undefined | null,
  recipients: Array<string | undefined | null>,
): string[] {
  const senderDomain = fromEmail?.trim().toLowerCase().split("@")[1];
  if (!senderDomain) return [];
  const external = new Set<string>();
  for (const address of recipients) {
    const domain = address?.trim().toLowerCase().split("@")[1];
    if (domain && domain !== senderDomain) {
      external.add(domain);
    }
  }
  return [...external].sort();
}
