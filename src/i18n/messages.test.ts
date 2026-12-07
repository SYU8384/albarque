import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import { expect, it } from "vitest";
import en from "../../messages/en.json";
import ja from "../../messages/ja.json";
import zh from "../../messages/zh-CN.json";

function flatten(messages: Record<string, unknown>, namespace = ""): Map<string, string> {
  return new Map(Object.entries(messages).flatMap(([key, value]) => {
    const path = namespace ? namespace + "." + key : key;
    return typeof value === "string" ? [[path, value] as const] : [...flatten(value as Record<string, unknown>, path)];
  }));
}

function argumentsOf(nodes: MessageFormatElement[]): string[] {
  return nodes.flatMap(node => {
    if (node.type === TYPE.literal || node.type === TYPE.pound) return [];
    if (node.type === TYPE.tag) return ["tag:" + node.value, ...argumentsOf(node.children)];
    if (node.type === TYPE.select || node.type === TYPE.plural) {
      return [node.value, ...Object.values(node.options).flatMap(option => argumentsOf(option.value))];
    }
    return [node.value];
  });
}

it.each([["Japanese", ja], ["Simplified Chinese", zh]] as const)("%s covers the UI catalog with valid ICU arguments", (_, messages) => {
  const source = flatten(en);
  const target = flatten(messages);
  expect([...target.keys()].sort()).toEqual([...source.keys()].sort());
  for (const [key, value] of source) {
    const args = (text: string) => [...new Set(argumentsOf(parse(text)))].sort();
    expect(args(target.get(key)!), key).toEqual(args(value));
  }
});
