import { expect, it } from "vitest";
import { parsePdfRequest, printOptions } from "./pdf.mjs";

it("keeps the file name plain and the page size to the known ones", () => {
  expect(parsePdfRequest({ fileName: "../../Diary 2026", pageSize: "A5" })).toEqual({ fileName: "Diary 2026.pdf", pageSize: "A5", pageNumbers: true });
  expect(parsePdfRequest({ fileName: 'C:\\x\\y:"z".PDF', pageSize: "Tabloid", pageNumbers: false })).toEqual({ fileName: "C x y z.pdf", pageSize: "A4", pageNumbers: false });
  expect(parsePdfRequest(null)).toEqual({ fileName: "Diary.pdf", pageSize: "A4", pageNumbers: true });
});

it("adds page numbers only when asked", () => {
  expect(printOptions({ pageSize: "A4", pageNumbers: true }).footerTemplate).toContain("pageNumber");
  expect(printOptions({ pageSize: "A4", pageNumbers: false }).displayHeaderFooter).toBe(false);
});
