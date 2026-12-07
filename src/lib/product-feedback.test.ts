import { describe, expect, it } from "vitest";
import {
  PRODUCT_FEEDBACK_MAX_IMAGE_BYTES,
  isAcceptedProductFeedbackImage,
  isProductFeedbackCategory,
  productFeedbackImageError,
} from "./product-feedback";

describe("product feedback input rules", () => {
  it("accepts only the three product-feedback categories", () => {
    expect(isProductFeedbackCategory("suggestion")).toBe(true);
    expect(isProductFeedbackCategory("bug")).toBe(true);
    expect(isProductFeedbackCategory("other")).toBe(true);
    expect(isProductFeedbackCategory("feature")).toBe(false);
  });

  it("allows safe raster screenshots within the stated size limit", () => {
    expect(isAcceptedProductFeedbackImage({ type: "image/png", size: PRODUCT_FEEDBACK_MAX_IMAGE_BYTES })).toBe(true);
    expect(isAcceptedProductFeedbackImage({ type: "image/gif", size: 100 })).toBe(false);
    expect(productFeedbackImageError({ name: "too-large.png", type: "image/png", size: PRODUCT_FEEDBACK_MAX_IMAGE_BYTES + 1 })).toMatch(/10 MB/);
  });
});
