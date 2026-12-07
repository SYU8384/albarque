import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CalendarColorSchemePanel } from "./calendar-color-scheme-panel";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { calendarSchemePreset, reviewCalendarScheme, type CalendarScheme, type SavedCalendarScheme } from "@/lib/calendar-scheme";
import { DEFAULT_GOOGLE_EVENT_COLORS } from "@/lib/google-calendar-colors";

const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterAll(() => {
  for (const [key, descriptor] of [["showModal", originalShow], ["close", originalClose]] as const) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, key, descriptor);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, key);
  }
});
function fixture(options: { failSave?: boolean; stale?: boolean; scheme?: CalendarScheme } = {}) {
  let saved: SavedCalendarScheme = { scheme: options.scheme ?? calendarSchemePreset("simple"), version: null, legacyVersion: null, source: "default" }, failed = false;
  const calls: Array<{ body: any }> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined; calls.push({ body });
    if (body?.action === "confirm") {
      if ((options.failSave || options.stale) && !failed) {
        failed = true;
        if (options.stale) saved = { ...saved, version: "11111111-1111-1111-1111-111111111111", source: "saved" };
        return new Response(JSON.stringify({ error: options.stale ? "Saved scheme changed" : "Temporary save failure" }), { status: options.stale ? 409 : 503 });
      }
      saved = { scheme: body.scheme, version: "22222222-2222-2222-2222-222222222222", legacyVersion: null, source: "saved" };
    }
    return new Response(JSON.stringify(!body ? saved : body.action === "review" ? reviewCalendarScheme(body.scheme, saved.scheme, body.events, body.resolutions) : saved));
  }));
  return calls;
}
async function edit() {
  await waitFor(() => expect(screen.getByRole("button", { name: "Edit scheme" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Edit scheme" }));
  return screen.getByRole("dialog");
}
function render(onSaved = vi.fn()) {
  return renderWithIntl(<CalendarColorSchemePanel eventColors={DEFAULT_GOOGLE_EVENT_COLORS} events={[{ id: "1", title: "Coffee" }, { id: "2", title: "Doctor appointment" }]} monthLabel="October 2026" onSaved={onSaved} />);
}
const keywords = () => screen.getByLabelText("Keywords (comma separated)", { selector: "#scheme-keywords-family" });
const review = () => fireEvent.click(screen.getByRole("button", { name: "Review changes" }));

describe("simplified calendar scheme editor", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    ["en", "concert"], ["ja", "コンサート"], ["zh-CN", "演唱会"]
  ] as const)("shows concert aliases only in the %s display language", async (locale, expected) => {
    fixture();
    renderWithIntl(<CalendarColorSchemePanel eventColors={DEFAULT_GOOGLE_EVENT_COLORS} events={[]} monthLabel="October 2026" onSaved={vi.fn()} />, { locale });
    await waitFor(() => expect(screen.getByRole("button", { name: locale === "en" ? "Edit scheme" : locale === "ja" ? "配色を編集" : "编辑方案" })).toBeEnabled());
    const row = screen.getByText("Personal & leisure", { selector: "strong" }).closest(".om-calendar-scheme-rule")!;
    const words = row.querySelector("p")!.textContent!.split(", ");
    expect(words).toContain(expected);
    for (const alias of ["concert", "コンサート", "演唱会", "音楽会"]) {
      if (alias !== expected) expect(words).not.toContain(alias);
    }
  });
  it("preserves custom Japanese keywords and all stored matching aliases through review and save", async () => {
    const scheme = calendarSchemePreset("simple");
    scheme.categories[0].keywords.push("日本語の研究");
    const original = structuredClone(scheme);
    const calls = fixture({ scheme });
    render(); await edit();
    expect(screen.getByLabelText("Keywords (comma separated)", { selector: "#scheme-keywords-personal" })).toHaveValue(original.categories.at(-1)!.keywords.join(", "));
    review();
    await screen.findByRole("button", { name: "Confirm final scheme" });
    const finalRow = within(screen.getByRole("dialog")).getByText("Personal & leisure", { selector: "strong" }).closest(".om-calendar-scheme-rule")!;
    expect(finalRow.querySelector("p")).toHaveTextContent("personal project, concert");
    expect(finalRow.querySelector("p")).not.toHaveTextContent("コンサート");
    fireEvent.click(screen.getByRole("button", { name: "Confirm final scheme" }));
    await screen.findByText("Color scheme saved.");
    expect(calls.find(call => call.body?.action === "confirm")!.body.scheme).toEqual(original);
    expect(screen.getByText(/日本語の研究/)).toBeInTheDocument();
  });
  it("keeps edits inactive through review and confirms exactly the displayed proposal", async () => {
    const calls = fixture(), onSaved = vi.fn(); render(onSaved); await edit();
    fireEvent.change(keywords(), { target: { value: "family, coffee" } }); review();
    await screen.findByRole("button", { name: "Confirm final scheme" });
    expect(screen.queryByText(/^Preset:/)).not.toBeInTheDocument();
    expect(onSaved).toHaveBeenCalledTimes(1); expect(calls.some((call) => call.body?.action === "confirm")).toBe(false);
    expect(screen.getByRole("dialog").querySelectorAll(".om-calendar-scheme-preview-event")).toHaveLength(1);
    expect(screen.queryByText("Doctor appointment")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show all loaded events (2)" }));
    expect(screen.getByText("Doctor appointment")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to editing" }));
    expect(keywords()).toHaveValue("family, coffee");
    review(); fireEvent.click(await screen.findByRole("button", { name: "Confirm final scheme" }));
    await screen.findByText("Color scheme saved.");
    const confirmation = calls.find((call) => call.body?.action === "confirm")!.body;
    const proposal = reviewCalendarScheme(calls.filter((call) => call.body?.action === "review").at(-1)!.body.scheme, calendarSchemePreset("simple"));
    expect(confirmation.scheme).toEqual(proposal.scheme);
    expect(onSaved).toHaveBeenCalledTimes(2);
    // Focus restoration is effect-driven and gated on !busy; wait for it.
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit scheme" })).toHaveFocus());
  });
  it("supports intentional shared keywords and shows the review resolution", async () => {
    fixture(); render(); await edit(); fireEvent.change(keywords(), { target: { value: "family, coffee" } }); review();
    const choice = await screen.findByRole("combobox", { name: "Keep keyword only in “coffee”" });
    fireEvent.change(choice, { target: { value: "shared" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm final scheme" })).toBeEnabled());
    expect(choice).toHaveValue("shared");
  });
  it("retains a failed save proposal and allows retry", async () => {
    fixture({ failSave: true }); render(); await edit(); review();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm final scheme" }));
    await screen.findByText("Temporary save failure");
    fireEvent.click(screen.getByRole("button", { name: "Confirm final scheme" }));
    await screen.findByText("Color scheme saved.");
  });
  it("reloads stale active data while preserving edits and requiring a new review", async () => {
    const calls = fixture({ stale: true }); render(); await edit();
    fireEvent.change(screen.getByLabelText("Category name", { selector: "#scheme-name-family" }), { target: { value: "My family" } }); review();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm final scheme" }));
    await screen.findByText("Saved scheme changed");
    expect(screen.getByRole("button", { name: "Confirm final scheme" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Reload saved scheme and keep draft" }));
    await screen.findByRole("button", { name: "Review changes" });
    expect(screen.getByLabelText("Category name", { selector: "#scheme-name-family" })).toHaveValue("My family");
    review(); await screen.findByRole("button", { name: "Confirm final scheme" });
    expect(calls.filter((call) => call.body?.action === "review").at(-1)?.body.expectedVersion).toBe("11111111-1111-1111-1111-111111111111");
  });
  it("adds, disables and removes categories without writing before final confirmation", async () => {
    const calls = fixture(); render(); const dialog = await edit();
    fireEvent.click(screen.getByRole("button", { name: /\+ Add category/ }));
    const name = within(dialog).getAllByLabelText("Category name").at(-1)!;
    expect(name).toHaveFocus(); fireEvent.change(name, { target: { value: "Music" } });
    const row = name.closest("[data-category-id]") as HTMLElement;
    fireEvent.change(within(row).getByLabelText("Keywords (comma separated)"), { target: { value: "piano" } });
    fireEvent.click(within(row).getByText("Options", { selector: "summary" }));
    fireEvent.click(within(row).getByRole("button", { name: "Disable category" }));
    expect(within(row).getByText("Disabled")).toBeInTheDocument();
    fireEvent.click(within(row).getByText("Options", { selector: "summary" }));
    fireEvent.click(within(row).getByRole("button", { name: "Remove category" }));
    expect(within(dialog).queryByDisplayValue("Music")).not.toBeInTheDocument();
    expect(calls.some((call) => call.body?.action)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("lets unfinished categories be removed while another draft field is invalid", async () => {
    fixture(); render(); const dialog = await edit();
    fireEvent.click(screen.getByRole("button", { name: /\+ Add category/ }));
    fireEvent.click(screen.getByRole("button", { name: /\+ Add category/ }));
    let rows = dialog.querySelectorAll("[data-category-id]");
    expect(rows).toHaveLength(9);
    const unfinished = rows[7] as HTMLElement;
    fireEvent.click(within(unfinished).getByText("Options", { selector: "summary" }));
    fireEvent.click(within(unfinished).getByRole("button", { name: "Remove category" }));
    rows = dialog.querySelectorAll("[data-category-id]"); expect(rows).toHaveLength(8);
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review changes" })).toBeDisabled();
  });
  it("preserves drafts on close and Escape; Cancel explicitly discards them", async () => {
    fixture(); render(); let dialog = await edit();
    fireEvent.change(keywords(), { target: { value: "family, coffee" } });
    fireEvent.click(screen.getByRole("button", { name: "Close editor" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    dialog = await edit(); expect(keywords()).toHaveValue("family, coffee");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await edit(); expect(keywords()).toHaveValue("family, coffee");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await edit(); expect(keywords()).toHaveValue("family, childcare, caregiving");
  });
  it("stages one default reset while preserving the active scheme until confirmation", async () => {
    const scheme = calendarSchemePreset("detailed"); scheme.categories[0].name = "My work";
    const calls = fixture({ scheme }); render(); const dialog = await edit();
    expect(within(dialog).queryByText("Starting preset")).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Group")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(within(dialog).getAllByLabelText("Category name")).toHaveLength(7);
    expect(calls.some((call) => call.body?.action)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("My work", { selector: "strong" })).toBeInTheDocument();
  });
  it("retains saved grouping, IDs, disabled flags and order when editing a flat list", async () => {
    const scheme = calendarSchemePreset("detailed"); scheme.categories[0].enabled = false;
    const calls = fixture({ scheme }); render(); const dialog = await edit();
    expect(within(dialog).getAllByLabelText("Category name")).toHaveLength(9);
    fireEvent.change(keywords(), { target: { value: "family, childcare" } }); review();
    await screen.findByRole("button", { name: "Confirm final scheme" });
    const body = calls.find((call) => call.body?.action === "review")!.body;
    expect(body.scheme.categories.map(({ id, parentId, enabled }: any) => ({ id, parentId, enabled }))).toEqual(scheme.categories.map(({ id, parentId, enabled }) => ({ id, parentId, enabled })));
  });
  it("shows named swatches and allows choosing a color without saving", async () => {
    const calls = fixture(); render(); await edit();
    const row = screen.getByLabelText("Category name", { selector: "#scheme-name-family" }).closest("[data-category-id]") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Color Banana" }));
    const tomato = within(row).getByRole("radio", { name: "Tomato" });
    expect(tomato.querySelector(".om-scheme-swatch")).toHaveStyle({ backgroundColor: "#d50000" });
    fireEvent.click(tomato);
    expect(within(row).getByRole("button", { name: "Color Tomato" }).querySelector(".om-scheme-swatch")).toHaveStyle({ backgroundColor: "#d50000" });
    expect(within(row).queryByRole("radiogroup")).not.toBeInTheDocument();
    expect(calls.some((call) => call.body?.action)).toBe(false);
  });
  it("invalidates a review when the loaded month changes", async () => {
    fixture(); const onSaved = vi.fn(), result = render(onSaved); await edit(); review();
    await screen.findByRole("button", { name: "Confirm final scheme" });
    result.rerender(<CalendarColorSchemePanel eventColors={DEFAULT_GOOGLE_EVENT_COLORS} events={[]} monthLabel="November 2026" onSaved={onSaved} />);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm final scheme" })).not.toBeInTheDocument());
  });
});