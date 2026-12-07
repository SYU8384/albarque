const emailReplyTabId = "email";

export function approvalTabVisibility(activeTab: string) {
  const showingReplyDrafts = activeTab === emailReplyTabId;
  return {
    showEmailReplyPackets: activeTab === "all" || showingReplyDrafts,
    showWorkspaceProposals: !showingReplyDrafts,
  };
}

export function emailReplyTabLabel(count: number) {
  return count ? "Reply drafts (" + count + ")" : "Reply drafts";
}
