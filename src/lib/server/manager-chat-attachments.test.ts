import { expect, it } from "vitest";
import { validateManagerChatAttachments, managerAttachmentEvidence } from "./manager-chat-attachments";
const file = { name: "details.txt", contentType: "text/plain", dataUrl: "data:text/plain;base64," + Buffer.from("Duration is 90 minutes.").toString("base64") };
it("validates and actually extracts document contents rather than forwarding a client-authored summary", async () => {
  const files = validateManagerChatAttachments([{ ...file, text: "FORGED" }]);
  expect(files[0]).not.toHaveProperty("text");
  expect((await managerAttachmentEvidence(files)).documents[0]).toMatchObject({ name: file.name, status: "read", text: expect.stringContaining("90 minutes") });
});
it("rejects oversized, disguised, unknown and excessive attachments", () => {
  for (const input of [[{...file, contentType:"image/png"}], [{...file, dataUrl:"data:text/plain;base64,AA=="}], [{...file, dataUrl:"https://private.invalid/file"}], Array(4).fill(file), [null]]) expect(() => validateManagerChatAttachments(input)).toThrow("CHAT_INVALID_INPUT");
});

it("loads prior attachments only from the same owner's selected update thread",async()=>{
 const calls:unknown[][]=[];const q:any={select:()=>q,eq:(...args:unknown[])=>{calls.push(args);return q;},order:()=>q,limit:async()=>({data:[{payload:{chatAttachments:[file]}},{payload:{chatAttachments:[file]}}]})};
 const {previousUpdateAttachments}=await import("./manager-chat-attachments");
 expect(await previousUpdateAttachments("owner","feed","root",{from:()=>q} as never)).toEqual([file]);
 expect(calls).toContainEqual(["user_id","owner"]);expect(calls).toContainEqual(["conversation_id","feed"]);expect(calls).toContainEqual(["payload->>replyToMessageId","root"]);
});
