import {it,expect} from "vitest";
import {isCanonicalLlm,isRoutableLlm} from "./llm-canonical";
it("allows only OpenAI Luna including when another provider uses the same model name",()=>{expect(isCanonicalLlm("openai","gpt-6-luna")).toBe(true);for(const pair of [["deepseek","deepseek-flash"],["openai","gpt-6.1-sol"],["custom","gpt-6-luna"]])expect(isCanonicalLlm(...pair as [string,string])).toBe(false);});
it("routes any model in the desktop app, where the user brings their own provider",()=>{
  expect(isRoutableLlm("anthropic","claude-example",{ALBARQUE_DESKTOP:"1"})).toBe(true);
  expect(isRoutableLlm("anthropic","claude-example",{})).toBe(false);
  expect(isRoutableLlm("openai","gpt-6-luna",{})).toBe(true);
});
