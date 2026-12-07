/** Conservative rescue for a clearly addressed work request that a model dismissed as routine.
 * Other skip reasons, incomplete thread state, and any later reply remain model-owned. */
export function protectedPersonalRequest(input: {
 queue: string | null; disposition: string | null; reason: string; excerpts: string[];
 incomingAt: string; latestIncomingId?: string | null; messageId: string;
 latestOutgoingAt?: string | null; complete: boolean;
}): {excerpt:number; quote:string} | undefined {
 if (input.queue !== "needs_reply" || input.disposition !== "inbox" || !input.complete ||
     input.latestIncomingId !== input.messageId || !/routine request|no_material_change|not (?:a )?material (?:update|change)/i.test(input.reason) ||
     /(?:already|previously|duplicate|resolved|handled|expired|superseded)/i.test(input.reason)) return;
 const incoming=Date.parse(input.incomingAt), outgoing=input.latestOutgoingAt ? Date.parse(input.latestOutgoingAt) : -Infinity;
 if (!Number.isFinite(incoming) || Number.isNaN(outgoing) || outgoing>=incoming) return;
 const body=input.excerpts.join(" ");
 if (/\b(?:dear subscribers|unsubscribe|newsletter|mailing list|bulk mail|verify your email|activation code)\b/i.test(body)) return;
 const excerpt=input.excerpts.findIndex(text => /\b(?:could|would|can) you\s+(?:please\s+)?(?:look over|review|give (?:me |us )?(?:your |some )?(?:feedback|comments)|share your (?:view|expertise|feedback))\b/i.test(text));
 if(excerpt<0)return;
 return {excerpt,quote:input.excerpts[excerpt]};
}