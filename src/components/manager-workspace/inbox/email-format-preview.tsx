import { renderBasicEmailFormatting } from "@/lib/email-basic-format";

export default function EmailFormatPreview({ text }: { text: string }) {
  const formatted = renderBasicEmailFormatting(text);
  return formatted
    ? <div dangerouslySetInnerHTML={{ __html: formatted.html }} />
    : <div style={{ whiteSpace: "pre-wrap" }}>{text}</div>;
}
