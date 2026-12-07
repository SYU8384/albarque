import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INBOX_SHORTCUTS,
  adjacentConversationId,
  availableInboxShortcuts,
  handleInboxShortcutEvent,
  isEditableTarget,
  isOverlayOpen,
  resolveInboxShortcut,
  type ShortcutKeyEvent,
} from "./inbox-shortcuts";

function key(key: string, init: Partial<ShortcutKeyEvent> = {}) {
  return {
    key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, defaultPrevented: false,
    target: document.body, preventDefault: vi.fn<() => void>(), ...init,
  } satisfies ShortcutKeyEvent & { preventDefault(): void };
}

afterEach(() => { document.body.innerHTML = ""; });

describe("resolveInboxShortcut", () => {
  it("maps the documented keys", () => {
    expect(resolveInboxShortcut(key("j"))).toBe("next");
    expect(resolveInboxShortcut(key("k"))).toBe("previous");
    expect(resolveInboxShortcut(key("o"))).toBe("open");
    expect(resolveInboxShortcut(key("Enter"))).toBe("open");
    expect(resolveInboxShortcut(key("e"))).toBe("archive");
    expect(resolveInboxShortcut(key("#", { shiftKey: true }))).toBe("trash");
    expect(resolveInboxShortcut(key("!", { shiftKey: true }))).toBe("spam");
    expect(resolveInboxShortcut(key("s"))).toBe("flag");
    expect(resolveInboxShortcut(key("I", { shiftKey: true }))).toBe("markRead");
    expect(resolveInboxShortcut(key("U", { shiftKey: true }))).toBe("markUnread");
    expect(resolveInboxShortcut(key("b"))).toBe("snooze");
    expect(resolveInboxShortcut(key("m"))).toBe("mute");
    expect(resolveInboxShortcut(key("r"))).toBe("reply");
    expect(resolveInboxShortcut(key("a"))).toBe("replyAll");
    expect(resolveInboxShortcut(key("f"))).toBe("forward");
    expect(resolveInboxShortcut(key("c"))).toBe("compose");
    expect(resolveInboxShortcut(key("x"))).toBe("select");
    expect(resolveInboxShortcut(key("/"))).toBe("search");
    expect(resolveInboxShortcut(key("?", { shiftKey: true }))).toBe("help");
  });

  it("lists every action once in the help rows", () => {
    const actions = INBOX_SHORTCUTS.map(row => row.action);
    expect(new Set(actions).size).toBe(actions.length);
    expect(actions).toHaveLength(18);
  });

  it("separates plain and shifted letters", () => {
    expect(resolveInboxShortcut(key("i"))).toBeNull();
    expect(resolveInboxShortcut(key("u"))).toBeNull();
    expect(resolveInboxShortcut(key("J", { shiftKey: true }))).toBeNull();
    expect(resolveInboxShortcut(key("E", { shiftKey: true }))).toBeNull();
    // Caps Lock gives an upper-case key without Shift.
    expect(resolveInboxShortcut(key("J"))).toBe("next");
  });

  it("ignores Ctrl, Alt and Meta so browser and system shortcuts keep working", () => {
    for (const modifier of ["ctrlKey", "altKey", "metaKey"] as const) {
      expect(resolveInboxShortcut(key("e", { [modifier]: true }))).toBeNull();
      expect(resolveInboxShortcut(key("?", { [modifier]: true, shiftKey: true }))).toBeNull();
    }
    expect(resolveInboxShortcut(key("Enter", { shiftKey: true }))).toBeNull();
  });

  it("ignores IME composition for Japanese and Chinese input", () => {
    expect(resolveInboxShortcut(key("j", { isComposing: true }))).toBeNull();
    expect(resolveInboxShortcut(key("Process"))).toBeNull();
    expect(resolveInboxShortcut(key("e", { keyCode: 229 }))).toBeNull();
    expect(resolveInboxShortcut(key("Enter", { isComposing: true }))).toBeNull();
  });

  it("ignores keys another handler already took", () => {
    expect(resolveInboxShortcut(key("e", { defaultPrevented: true }))).toBeNull();
  });

  it("never fires from an input, textarea, select or contenteditable", () => {
    document.body.innerHTML = `
      <input id="input" /><input id="search" type="search" /><textarea id="area"></textarea>
      <select id="select"><option>a</option></select>
      <div contenteditable="true"><p id="rich">text</p></div>
      <div contenteditable="false"><span id="plain">text</span></div>`;
    for (const id of ["input", "search", "area", "select", "rich"]) {
      const target = document.getElementById(id);
      expect(isEditableTarget(target)).toBe(true);
      for (const typed of ["j", "e", "#", "/", "?", "Enter"]) expect(resolveInboxShortcut(key(typed, { target }))).toBeNull();
    }
    expect(resolveInboxShortcut(key("e", { target: document.getElementById("plain") }))).toBe("archive");
  });

  it("leaves Enter to a focused button or link", () => {
    document.body.innerHTML = `<button id="button">Open</button><a id="link" href="/x">x</a><div id="row" role="option">row</div>`;
    expect(resolveInboxShortcut(key("Enter", { target: document.getElementById("button") }))).toBeNull();
    expect(resolveInboxShortcut(key("Enter", { target: document.getElementById("link") }))).toBeNull();
    expect(resolveInboxShortcut(key("Enter", { target: document.getElementById("row") }))).toBe("open");
    expect(resolveInboxShortcut(key("e", { target: document.getElementById("button") }))).toBe("archive");
  });

  it("repeats only j and k while a key is held", () => {
    expect(resolveInboxShortcut(key("j", { repeat: true }))).toBe("next");
    expect(resolveInboxShortcut(key("k", { repeat: true }))).toBe("previous");
    expect(resolveInboxShortcut(key("e", { repeat: true }))).toBeNull();
    expect(resolveInboxShortcut(key("#", { repeat: true }))).toBeNull();
  });

  it("reaches letters through the physical key on non-Latin layouts", () => {
    expect(resolveInboxShortcut(key("о", { code: "KeyJ" }))).toBe("next");
    expect(resolveInboxShortcut(key("у", { code: "KeyE" }))).toBe("archive");
  });

  it("stays quiet while an overlay is open", () => {
    expect(resolveInboxShortcut(key("e"), true)).toBeNull();
  });
});

describe("isOverlayOpen", () => {
  it("counts open dialogs, modal dialogs and menus but not hidden or closed ones", () => {
    document.body.innerHTML = `<dialog></dialog><div hidden><div role="menu"></div></div>`;
    expect(isOverlayOpen(document)).toBe(false);
    document.body.innerHTML = `<dialog open></dialog>`;
    expect(isOverlayOpen(document)).toBe(true);
    document.body.innerHTML = `<div role="dialog" aria-modal="true"></div>`;
    expect(isOverlayOpen(document)).toBe(true);
    document.body.innerHTML = `<div role="menu"></div>`;
    expect(isOverlayOpen(document)).toBe(true);
    document.body.innerHTML = `<div role="dialog" aria-modal="false"></div>`;
    expect(isOverlayOpen(document)).toBe(false);
  });
});

describe("handleInboxShortcutEvent", () => {
  it("runs the handler and prevents the default", () => {
    const archive = vi.fn();
    const event = key("e");
    expect(handleInboxShortcutEvent(event, { archive }, () => false)).toBe("archive");
    expect(archive).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("leaves the key alone when no handler exists, such as m before mute ships", () => {
    const event = key("m");
    expect(handleInboxShortcutEvent(event, { mute: undefined }, () => false)).toBeNull();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("leaves the key alone when the handler cannot act", () => {
    const event = key("/");
    expect(handleInboxShortcutEvent(event, { search: () => false }, () => false)).toBeNull();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("does nothing while a dialog, menu or sheet is open", () => {
    const archive = vi.fn();
    expect(handleInboxShortcutEvent(key("e"), { archive }, () => true)).toBeNull();
    expect(archive).not.toHaveBeenCalled();
  });
});

describe("availableInboxShortcuts", () => {
  it("lists only actions with a handler, so the help never advertises a dead key", () => {
    const rows = availableInboxShortcuts({ next: vi.fn(), archive: vi.fn(), mute: undefined });
    expect(rows.map(row => row.action)).toEqual(["next", "archive"]);
  });
});

describe("adjacentConversationId", () => {
  const ids = ["a", "b", "c"];
  it("moves and stops at the ends", () => {
    expect(adjacentConversationId(ids, "a", 1)).toBe("b");
    expect(adjacentConversationId(ids, "c", 1)).toBe("c");
    expect(adjacentConversationId(ids, "b", -1)).toBe("a");
    expect(adjacentConversationId(ids, "a", -1)).toBe("a");
  });
  it("starts at the first conversation when none is current or the current one left", () => {
    expect(adjacentConversationId(ids, null, 1)).toBe("a");
    expect(adjacentConversationId(ids, "gone", -1)).toBe("a");
    expect(adjacentConversationId([], null, 1)).toBeNull();
  });
});
