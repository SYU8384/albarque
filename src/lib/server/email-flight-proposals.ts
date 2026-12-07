import { normalizeFullEmailBody } from "@/lib/email-body-text";
import { latestEmailText } from "@/lib/email-latest-text";

type FlightEmail = {
  subject: string;
  text_body?: string | null;
  html_body?: string | null;
  direction?: "incoming" | "outgoing" | null;
};

const confirmation = /\b(?:tickets? (?:have been |has been |(?:are|is) )?issued|e-?ticket confirmation|(?:flight|airline|air travel) (?:booking |reservation |ticket )?(?:is |has been )?(?:confirmed|confirmation))\b/i;
const nonConfirmation = /^(?:re|fw|fwd)\s*:|\b(?:cancel(?:led|ed|lation)?|refund(?:ed)?|void(?:ed)?|not (?:yet )?(?:confirmed|issued)|pending|unconfirmed|on hold|payment required)\b/i;
const departure = /\bdepart(?:s|ure|ing)?\b.{0,100}\b\d{1,2}:\d{2}\b/i;
const arrival = /\barriv(?:e|es|al|ing)\b.{0,100}\b\d{1,2}:\d{2}\b/i;
const flightDetail = /\b(?:airports?|airlines?|flight (?:number|no\.?))\b|\b[A-Z][A-Z0-9]\s?\d{2,4}[A-Z]?\b/;

/** Require an issued ticket and timed itinerary before bypassing the usual FYI gate. */
export function confirmedFlightEmailText(email: FlightEmail): string | undefined {
  const subject = email.subject.normalize("NFKC");
  if (email.direction === "outgoing" || nonConfirmation.test(subject)) return;
  const confirmedSubject = confirmation.test(subject);
  const itinerary = (body: string) => {
    const text = latestEmailText(body);
    const searchable = text.normalize("NFKC").replace(/\s+/g, " ");
    if (
      (confirmedSubject || confirmation.test(searchable.slice(0, 1000))) &&
      departure.test(searchable) && arrival.test(searchable) && flightDetail.test(searchable)
    ) return text;
  };
  const plain = itinerary(normalizeFullEmailBody({ textBody: email.text_body }));
  if (plain) return plain;
  const html = email.html_body?.split(/<blockquote\b|<[^>]+(?:gmail_quote|yahoo_quoted|divRplyFwdMsg)/i)[0];
  return itinerary(normalizeFullEmailBody({ htmlBody: html }));
}

export const flightProposalInstructions = [
  "The primary email contains a confirmed flight ticket. Return only calendar proposals, one independent calendar_item per upcoming confirmed leg, including every connection and the return.",
  "Use the flight number and route in each title, the departure airport in location, and the arrival airport and any terminals in notes. Use kind other and allDay false.",
  "Use the local departure date and time at the departure airport and local arrival date and time at the arrival airport. Return startsAt and endsAt as ISO timestamps with each airport's own offset on that date. Resolve omitted years from the ticket dates and its received date when unambiguous, including year rollover. Preserve overnight dates. Skip a leg if its timing or time zone cannot be established.",
  "Cite the exact departure and arrival times and itinerary details from the primary email in evidence. Set endsAtQuote to an exact primary-email quote for the arrival time. Do not use quoted correspondence, request a booking, or include tentative or cancelled legs.",
].join("\n");
