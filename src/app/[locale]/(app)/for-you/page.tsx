import { redirect } from "next/navigation";

/** Compatibility URL; Updates is the canonical destination. */
export default function LegacyUpdatesRedirect() { redirect("/updates"); }
