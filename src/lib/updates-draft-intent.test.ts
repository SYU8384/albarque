import { it, expect } from "vitest";
import { isUpdatesDraftRequest } from "./updates-draft-intent";
it.each(["Draft a reply", "Can you draft an email saying I can join?", "Please make a draft", "Draft it", "请起草这封邮件的回复。"])("recognizes explicit request %s", text => expect(isUpdatesDraftRequest(text)).toBe(true));
it.each(["What does this email mean?", "Do not draft a reply", "Explain the draft requirements", "Would a draft help?", "不要写回复"])("does not draft on discussion or negation %s", text => expect(isUpdatesDraftRequest(text)).toBe(false));
