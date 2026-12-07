import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import { SuggestedTodosReview } from "./SuggestedTodosReview";
import type { ProactiveAction } from "@/lib/proactive-actions";

const translate = (key: string, values?: Record<string, number>) => {
  const text = (en.managerConversation.updates.actions as Record<string, unknown>)[key];
  return typeof text === "string" ? text.replace("{count}", String(values?.count ?? "")) : key;
};
vi.mock("next-intl", () => ({ useTranslations: () => translate, useLocale: () => "en" }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const actions: ProactiveAction[] = ["Rotate credentials", "Check activity", "Review remediation"].map((title, i) => ({ id: String(i), mutationId: String(i), kind: "task", operation: "create", title, state: "review" }));
function fixture(options: { fail?: string; dependencies?: string; changed?: string } = {}) {
  let version = 1;
  const saved = new Set<string>();
  const preparations: Record<string, number> = {};
  const confirms: Array<{actionId:string;expectedUpdatedAt:string}> = [];
  const fetcher = vi.fn(async (_url, init) => {
    const body = JSON.parse(init.body);
    const action = actions.find(a => a.id === body.actionId)!;
    if (body.stage === "confirm") {
      confirms.push(body);
      if (body.actionId === options.fail) { options.fail = undefined; return new Response(JSON.stringify({ error: "Save failed" }), { status: 500 }); }
      expect(body.expectedUpdatedAt).toBe(String(version));
      expect(saved.has(action.id)).toBe(false);
      saved.add(action.id); version++;
      return new Response(JSON.stringify({ status: "approved" }));
    }
    preparations[action.id] = (preparations[action.id] ?? 0) + 1;
    return new Response(JSON.stringify({ action, packet: { updatedAt: String(version), mutations: [{id:action.id, kind:"create_task", task:{title: options.changed === action.id && preparations[action.id] > 1 ? "Changed title" : action.title}}], conflicts: [] }, dependencies: options.dependencies === action.id ? [{id:"required"}] : [], internalDependencies: [] }));
  });
  vi.stubGlobal("fetch", fetcher);
  const props = {actions,eventId:"event",onCancel:vi.fn(),onReview:vi.fn(),onChanged:vi.fn(async () => {}),onDone:vi.fn(),onBusyChange:vi.fn()};
  render(<SuggestedTodosReview {...props}/>);
  return {confirms,props};
}
it("only adds selected tasks and obtains the new shared packet revision for each", async () => {
  const {confirms,props} = fixture();
  const first = await screen.findByRole("checkbox", {name:actions[0].title});
  expect(first).not.toBeChecked();
  expect(screen.getByRole("button",{name:"Add selected to-dos (0)"})).toBeDisabled();
  fireEvent.click(first); fireEvent.click(screen.getByRole("checkbox",{name:actions[2].title}));
  fireEvent.click(screen.getByRole("button",{name:"Add selected to-dos (2)"}));
  await waitFor(() => expect(props.onDone).toHaveBeenCalledOnce());
  expect(confirms.map(c => c.actionId)).toEqual(["0","2"]);
  expect(confirms.map(c => c.expectedUpdatedAt)).toEqual(["1","2"]);
});
it("retains failed selections and does not resubmit tasks already added", async () => {
  const {confirms,props} = fixture({fail:"1"});
  fireEvent.click(await screen.findByRole("checkbox",{name:actions[0].title}));
  fireEvent.click(screen.getByRole("checkbox",{name:actions[1].title}));
  fireEvent.click(screen.getByRole("button",{name:"Add selected to-dos (2)"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("Save failed");
  expect(screen.getByRole("checkbox",{name:actions[0].title})).toBeDisabled();
  expect(screen.getByRole("checkbox",{name:actions[1].title})).toBeChecked();
  fireEvent.click(screen.getByRole("button",{name:"Add selected to-dos (1)"}));
  await waitFor(() => expect(props.onDone).toHaveBeenCalledOnce());
  expect(confirms.map(c => c.actionId)).toEqual(["0","1","1"]);
});
it("routes dependent suggestions through the existing detailed approval flow", async () => {
  const {confirms,props} = fixture({dependencies:"1"});
  expect(await screen.findByRole("checkbox",{name:actions[1].title})).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"Review details"}));
  expect(props.onReview).toHaveBeenCalledWith(actions[1]);
  expect(confirms).toHaveLength(0);
});
it("requires another review when task contents change", async () => {
  const {confirms} = fixture({changed:"0"});
  fireEvent.click(await screen.findByRole("checkbox",{name:actions[0].title}));
  fireEvent.click(screen.getByRole("button",{name:"Add selected to-dos (1)"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("A suggestion changed");
  expect(confirms).toHaveLength(0);
});
it("canceling creates no tasks", async () => {
  const {confirms,props} = fixture();
  fireEvent.click(await screen.findByRole("checkbox",{name:actions[0].title}));
  fireEvent.click(screen.getByRole("button",{name:"Cancel"}));
  expect(props.onCancel).toHaveBeenCalledOnce(); expect(confirms).toHaveLength(0);
});
