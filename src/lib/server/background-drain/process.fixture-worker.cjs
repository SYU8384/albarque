// Test fixture for process.test.ts: speaks the drain worker protocol without any real queue.
// Behaviour is chosen by environment-free workerData so one file covers every case:
//   "spin"  starts a run and then blocks its event loop forever (a CPU-bound hang);
//   "stall" starts a run that never settles while the loop keeps ticking;
//   "good"  completes a run every 20 ms.
// A queue held back by startDelays does not start until the delay passes.
const { parentPort, workerData } = require("node:worker_threads");
const post = (message) => parentPort.postMessage(message);
setInterval(() => post({ type: "tick" }), 10);
let stopped = false;
parentPort.on("message", (message) => { if (message === "stop") { stopped = true; post({ type: "done", outcomes: {} }); setTimeout(() => process.exit(0), 5); } });
for (const queue of workerData.queues) {
  const delay = workerData.startDelays[queue] ?? 0;
  setTimeout(() => {
    if (stopped) return;
    post({ type: "start", queue });
    if (queue === "spin") setTimeout(() => { for (;;) { /* blocks this thread only */ } }, 15);
    else if (queue === "good") {
      const loop = () => { if (stopped) return; post({ type: "end", queue, outcome: "ok" }); setTimeout(() => { post({ type: "start", queue }); setTimeout(loop, 10); }, 10); };
      setTimeout(loop, 10);
    }
  }, delay);
}
