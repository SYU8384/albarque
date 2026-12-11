"use client";

import { useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import registry from "../../../../../../docs/feature-registry/features.json";
import { isLocalMode } from "@/lib/local-user";

export default function HelpPage() {
  const t = useTranslations("featureHelp");
  const [search, setSearch] = useState("");
  const mode = isLocalMode() ? "local" : "hosted";
  const query = search.trim().toLowerCase();
  const topics = registry
    .filter(feature => feature.status === "active" && (feature.availability === "all" || feature.availability === mode))
    .map(feature => ({
      ...feature,
      title: t(`topics.${feature.id}.title`),
      body: t(`topics.${feature.id}.body`),
    }))
    .filter(topic => `${topic.title} ${topic.body}`.toLowerCase().includes(query));

  return <section>
    <h2 className="om-section-title">{t("title")}</h2>
    <label className="om-label">{t("search")}
      <input type="search" className="om-input" value={search} onChange={event => setSearch(event.target.value)} />
    </label>
    {topics.map(topic => <article className="om-card" key={topic.id} id={topic.id}>
      <h3 className="om-card-title"><Link href={topic.route as Route}>{topic.title}</Link></h3>
      <p>{topic.body}</p>
    </article>)}
    {!topics.length && <p role="status">{t("empty")}</p>}
  </section>;
}
