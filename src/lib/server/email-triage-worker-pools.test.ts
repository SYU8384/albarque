import { beforeEach, describe, expect, it, vi } from "vitest";

const getEnabledWorkersMock = vi.hoisted(() => vi.fn());
const processJobsMock = vi.hoisted(() => vi.fn());

vi.mock("./email-triage-runtime-settings", () => ({
  getEnabledEmailTriageWorkerProfiles: getEnabledWorkersMock
}));
vi.mock("./email-triage", () => ({ processEmailTriageJobs: processJobsMock }));

import { processConfiguredEmailTriageWorkers } from "./email-triage-worker-pools";

describe("configured email triage worker pools", () => {
  beforeEach(() => {
    getEnabledWorkersMock.mockReset().mockResolvedValue([
      { id: "minimax-primary", displayName: "MiniMax M3", model: "minimax-portal/MiniMax-M3", batchSize: 20, concurrency: 5 },
      { id: "deepseek-primary", displayName: "DeepSeek V4 Flash", model: "deepseek/deepseek-v4-flash", batchSize: 10, concurrency: 4 }
    ]);
    processJobsMock.mockReset().mockResolvedValue([]);
  });

  it("runs distinct assigned worker pools concurrently with their own batch and concurrency limits", async () => {
    await processConfiguredEmailTriageWorkers({ messageId: "message-1", db: {} as never });

    expect(processJobsMock).toHaveBeenCalledTimes(2);
    expect(processJobsMock).toHaveBeenCalledWith(20, expect.anything(), {
      messageId: "message-1", workerProfileId: "minimax-primary", concurrency: 5, runtimeModel: "minimax-portal/MiniMax-M3", preserveModelAssignment:false
    });
    expect(processJobsMock).toHaveBeenCalledWith(10, expect.anything(), {
      messageId: "message-1", workerProfileId: "deepseek-primary", concurrency: 4, runtimeModel: "deepseek/deepseek-v4-flash", preserveModelAssignment:false
    });
  });
});