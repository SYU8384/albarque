import { Suspense } from "react";
import { ProductGuideFrame } from "@/components/product-guide/product-guide-frame";
export const metadata = { robots: { index: false, follow: false } };
export default function ProductGuidePage() {
  return <Suspense><ProductGuideFrame /></Suspense>;
}
