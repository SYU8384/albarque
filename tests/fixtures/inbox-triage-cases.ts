import type { TriageAssessment } from "../../src/lib/email-triage-evidence";
import type { AgentEmailTriageResult } from "../../src/lib/types";

type Case = [
  name: string, quote: string, relationship: TriageAssessment["relationship"],
  consequence: TriageAssessment["consequence"], next: TriageAssessment["next"],
  resolution: TriageAssessment["resolution"], urgency: TriageAssessment["urgency"],
  queue: AgentEmailTriageResult["queue"], priority: AgentEmailTriageResult["priority"],
];

export const inboxTriageCases: Case[] = [
  ["confirmed performance", "Your paid seats are confirmed for tomorrow at 17:30.", "commitment", "material", "none", "resolved", "high", "review", "high"],
  ["optional conference travel", "Book travel by Friday to take advantage of our group rate.", "general", "routine", "none", "resolved", "low", "fyi", "low"],
  ["changed placement exam", "Your assigned exam room has changed. Confirm attendance today.", "directed", "material", "reply", "open", "high", "needs_reply", "high"],
  ["appointment moved", "Your appointment moved to Tuesday at 16:00.", "commitment", "material", "none", "resolved", "medium", "review", "medium"],
  ["Spanish reservation", "Su reserva está confirmada para mañana a las 20:00.", "commitment", "material", "none", "resolved", "high", "review", "high"],
  ["Japanese payroll", "給与振込先の変更手続きは明日までに提出してください。", "directed", "material", "act", "open", "high", "to_do", "high"],
  ["Chinese grant result", "您的研究基金申请已获批，下一步将由基金会另行通知。", "directed", "material", "none", "resolved", "medium", "review", "medium"],
  ["unexpected security change", "Your recovery email changed from a device we haven't seen before.", "directed", "material", "act", "open", "high", "to_do", "high"],
  ["unsolicited one-time code", "This code expires in 10 minutes. If you didn't request it, ignore it.", "directed", "uncertain", "none", "unknown", "high", "review", "medium"],
  ["contract change", "Please sign the revised payment terms before the current agreement expires.", "commitment", "material", "act", "open", "medium", "to_do", "medium"],
  ["personal RSVP", "Can you confirm whether you will join our dinner on Saturday?", "directed", "material", "reply", "open", "medium", "needs_reply", "medium"],
  ["receipt with no follow-up", "Your monthly subscription renewed at the same rate.", "commitment", "routine", "none", "resolved", "low", "fyi", "low"],
  ["routine tracking", "Your package is on schedule and is expected on Wednesday.", "commitment", "routine", "none", "resolved", "low", "fyi", "low"],
  ["shipment exception", "Collection is required by Tuesday or your parcel will be returned.", "commitment", "material", "act", "open", "high", "to_do", "high"],
  ["generic discount", "The promotional discount expires at midnight tonight.", "general", "routine", "none", "resolved", "high", "fyi", "low"],
  ["newsletter application deadline", "Applications are open to any interested student until Friday.", "general", "routine", "none", "resolved", "low", "fyi", "low"],
  ["automated review progress", "The review bot started analysis and will post its findings here.", "relevant", "routine", "none", "resolved", "low", "fyi", "low"],
  ["direct manuscript request", "Could you send your comments on the attached paper by noon?", "directed", "material", "reply", "open", "high", "needs_reply", "high"],
  ["broad incident with unclear exposure", "Some customers may have been affected by the security incident.", "general", "material", "none", "unknown", "high", "review", "medium"],
  ["cancellation with outstanding claim", "Your booked session was cancelled. Claim a refund by Friday.", "commitment", "material", "act", "open", "medium", "to_do", "medium"],
  ["old obligation explicitly fulfilled", "Your final revised file is accepted and no further revisions are needed.", "directed", "material", "none", "resolved", "medium", "review", "medium"],
  ["acknowledgement of message", "Thank you for sending the update. Received with thanks.", "directed", "routine", "none", "resolved", "low", "fyi", "low"],
];
