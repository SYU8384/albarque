// @vitest-environment node
import { expect, it } from "vitest";
import { parseLearnedFacts } from "./note-memory-learning";

it("accepts only exact, safe Note evidence and literal end dates", () => {
  const quote = "The project office is Room 402 through 2027-01-31.";
  const fact = { quote, title: "Project office", section: "durable_memory", expiresOn: "2027-01-31" };
  expect(parseLearnedFacts(JSON.stringify({ facts: [fact] }), quote)).toEqual([fact]);
  expect(parseLearnedFacts(JSON.stringify({ facts: [{ ...fact, quote: "The project office is Room 403 through 2027-01-31." }] }), quote)).toEqual([]);
  expect(parseLearnedFacts(JSON.stringify({ facts: [{ ...fact, expiresOn: "2027-01-30" }] }), quote)).toEqual([]);
  const secret = "The production password is a test fixture.";
  expect(parseLearnedFacts(JSON.stringify({ facts: [{ ...fact, quote: secret, expiresOn: null }] }), secret)).toEqual([]);
});

it("drains changed notes until none is due, at most the run limit, and stops when asked", async () => {
  const { drainNoteMemoryLearning } = await import("./note-memory-learning");
  let due = 3;
  const learn = async () => due-- > 0 ? [{ ok: true, learned: 2 }] : [];
  expect(await drainNoteMemoryLearning(undefined, { learn })).toEqual({ processed: 3, learned: 6 });
  const always = async () => [{ ok: true, learned: 0 }];
  expect(await drainNoteMemoryLearning(undefined, { learn: always })).toEqual({ processed: 10, learned: 0 });
  expect(await drainNoteMemoryLearning(undefined, { learn: always, maxNotes: 1 })).toEqual({ processed: 1, learned: 0 });
  const stop = new AbortController();
  stop.abort();
  expect(await drainNoteMemoryLearning(stop.signal, { learn: always })).toEqual({ processed: 0, learned: 0 });
});
