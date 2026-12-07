export type AccessRequestAction = "approve" | "reject" | "retry" | "renew";
export type AccessRequestRow = {
  email: string; requestedAt: string; status: string; version: number;
  reviewedBy: string | null; reviewedAt: string | null;
  invitation: null | { expiresAt: string; redeemedAt: string | null; revokedAt: string | null };
  delivery: null | { status: string; sentAt: string | null; leaseUntil: string | null; error: string | null };
};
export type AccessRequestList = { requests: AccessRequestRow[]; page: number; totalPages: number; total: number };
