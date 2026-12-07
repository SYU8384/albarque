import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { UpdateMessageCard } from "./UpdateMessageCard";
import type { ChatMessage } from "@/lib/types";

it("shows one compact sentence summary in Today with clickable chevron and leaves detail in the opened conversation", () => {
  const message = {id:"u",role:"assistant",body:"",updateFinding:{summary:"Your collaborator replied",significance:"Private detail only in the window.",nextStep:"Review the response.",sources:[]}} as unknown as ChatMessage;
  renderWithIntl(<UpdateMessageCard message={message} compact unread onOpen={vi.fn()} />);
  expect(screen.getByRole("button")).toHaveTextContent("Your collaborator replied");
  expect(screen.getByText("New")).toBeInTheDocument();
  expect(screen.getByRole("button")).not.toHaveTextContent("•");
  expect(screen.queryByText(/Private detail/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Review the response/)).not.toBeInTheDocument();
  expect(screen.getByRole("button")).toHaveClass("om-update-message-card-compact");
});

it("uses the approved natural-language summary without adding a second consequence line", () => {
  const message = { id: "important", role: "assistant", body: "", updateFinding: {
    id: "f", summary: "Your flight was cancelled.", significance: "Details", nextStep: "Choose a replacement.",
    urgent: false, sources: [], importance: { category: "commitment", consequence: "Your planned journey needs a new flight.", evidence: "Your flight was cancelled." },
  } } as ChatMessage;
  renderWithIntl(<UpdateMessageCard message={message} compact onOpen={vi.fn()} />);
  expect(screen.getByRole("button")).toHaveTextContent("Your flight was cancelled.");
  expect(screen.queryByText("Your planned journey needs a new flight.")).not.toBeInTheDocument();
  expect(screen.queryByText("Choose a replacement.")).not.toBeInTheDocument();
});

it("shows complete natural-language prose and an Updated badge for unread event developments", () => {
 const summary="The ICC session has moved to Room 302. Arrive at 3:10 p.m.";
 const message={id:"latest",role:"assistant",body:summary,updateFinding:{summary,sources:[]},updateThread:{rootId:"first",messageIds:["first","latest"],updateCount:1,unreadCount:1,read:false}} as unknown as ChatMessage;
 const view=renderWithIntl(<UpdateMessageCard message={message} compact onOpen={vi.fn()} />);
 expect(screen.getByRole("button")).toHaveTextContent(summary);
 expect(screen.getByText("Updated · 1")).toBeInTheDocument();
 view.rerender(<></>);
 renderWithIntl(<UpdateMessageCard message={{...message,updateThread:{...message.updateThread!,read:true,unreadCount:0}}} compact unread onOpen={vi.fn()} />);
 expect(screen.queryByText(/Updated/)).not.toBeInTheDocument();
 expect(screen.queryByText("New")).not.toBeInTheDocument();
});

it("acknowledges a locally opened update before its unread receipt arrives",()=>{
 const message={id:"opened",role:"assistant",body:"The clinic replied.",updateThread:{rootId:"root",read:false,unreadCount:1,updateCount:0}} as ChatMessage;
 renderWithIntl(<UpdateMessageCard message={message} unread={false} compact onOpen={vi.fn()}/>);
 expect(screen.queryByText("New")).not.toBeInTheDocument();
 expect(screen.getByRole("button")).toHaveTextContent("The clinic replied.");
});
