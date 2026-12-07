"use client";
import React from "react";
import { PageHelp } from "@/components/primitives/PageHelp";

export function WorkspacePageHeader({
  actions,
  className,
  eyebrow,
  title,
}: {
  actions?: React.ReactNode;
  className?: string;
  eyebrow: string;
  title?: string;
}) {
  return (
    <div
      className={className ? `om-main-header ${className}` : "om-main-header"}
    >
      <div>
        {title ? (
          <>
            <h1 className="om-main-header-title">{eyebrow}</h1>
            <p className="om-main-header-description">{title}</p>
          </>
        ) : (
          <h1 className="om-main-header-eyebrow om-main-header-single-title">
            {eyebrow}
          </h1>
        )}
      </div>
      <div className="om-main-header-spacer" />
      <div className="om-main-header-actions">
        <PageHelp />
        {actions}
      </div>
    </div>
  );
}
