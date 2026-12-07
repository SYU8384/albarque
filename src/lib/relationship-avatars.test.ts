import { describe, expect, it } from "vitest";
import { RELATIONSHIP_AVATAR_MAX_BYTES, relationshipAvatarImageType } from "./relationship-avatars";

describe("relationship avatar validation", () => {
  it("accepts PNG, JPEG and WebP signatures", () => {
    expect(relationshipAvatarImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(relationshipAvatarImageType(Uint8Array.from([0xff, 0xd8, 0xff]))).toBe("image/jpeg");
    expect(relationshipAvatarImageType(Uint8Array.from([...Buffer.from("RIFFxxxxWEBP")]))).toBe("image/webp");
  });

  it("rejects SVG, empty, oversized, and MIME-only content", () => {
    expect(relationshipAvatarImageType(Buffer.from("<svg/>"))).toBeNull();
    expect(relationshipAvatarImageType(new Uint8Array())).toBeNull();
    expect(relationshipAvatarImageType(new Uint8Array(RELATIONSHIP_AVATAR_MAX_BYTES + 1))).toBeNull();
  });
});
