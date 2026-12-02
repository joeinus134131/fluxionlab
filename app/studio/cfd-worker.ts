// Web Worker: menjalankan solver CFD di luar thread UI dan mengirim cuplikan medan secara berkala.
import { CfdSolver, type CfdFields, type SolverConfig } from "@/lib/cfd/solver";

export type WorkerInput = { type: "start"; config: SolverConfig; maxSteps: number } | { type: "stop" };

export type StopReason = "converged" | "max" | "stopped" | "diverged";

export type WorkerOutput =
  | {
      type: "frame";
      iteration: number;
      maxSteps: number;
      residual: number;
      stepsPerSecond: number;
      fields: CfdFields;
      done: StopReason | null;
    }
  | { type: "error"; message: string };

const scope = self as unknown as {
  postMessage(message: WorkerOutput, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WorkerInput>) => void) | null;
};

const CHUNK = 20;
const FRAME_MS = 400;
const MIN_STEPS = 1500;
const CHECK_EVERY = 250;

let stopRequested = false;

function summarize(fields: CfdFields) {
  let speed = 0;
  let temp = 0;
  for (let i = 0; i < fields.speed.length; i++) {
    speed += fields.speed[i];
    if (fields.temp[i] > temp) temp = fields.temp[i];
  }
  return { meanSpeed: speed / fields.speed.length, maxTemp: temp };
}

async function run(config: SolverConfig, maxSteps: number) {
  stopRequested = false;
  let solver: CfdSolver;
  try {
    solver = new CfdSolver(config);
  } catch (caught) {
    scope.postMessage({ type: "error", message: (caught as Error).message });
    return;
  }

  let lastFrame = performance.now();
  let lastFrameStep = 0;
  let last: { meanSpeed: number; maxTemp: number } | null = null;
  let reason: StopReason | null = null;

  const post = (done: StopReason | null) => {
    const now = performance.now();
    const fields = solver.fields();
    const stepsPerSecond = ((solver.iteration - lastFrameStep) / Math.max(1, now - lastFrame)) * 1000;
    lastFrame = now;
    lastFrameStep = solver.iteration;
    scope.postMessage(
      { type: "frame", iteration: solver.iteration, maxSteps, residual: solver.residual, stepsPerSecond, fields, done },
      [fields.ux.buffer, fields.uy.buffer, fields.uz.buffer, fields.speed.buffer, fields.temp.buffer],
    );
    return fields;
  };

  while (reason === null) {
    solver.step(CHUNK);
    if (solver.diverged) reason = "diverged";
    else if (stopRequested) reason = "stopped";
    else if (solver.iteration >= maxSteps) reason = "max";
    else if (solver.iteration >= MIN_STEPS && solver.iteration % CHECK_EVERY < CHUNK) {
      // Konvergen bila kecepatan rata-rata dan suhu tertinggi nyaris tidak berubah antar pemeriksaan.
      const current = summarize(solver.fields());
      const settled =
        last !== null &&
        Math.abs(current.meanSpeed - last.meanSpeed) <= 0.002 * Math.max(last.meanSpeed, 1e-6) &&
        Math.abs(current.maxTemp - last.maxTemp) <= 0.004 * Math.max(current.maxTemp, 1);
      last = current;
      if (settled) reason = "converged";
    }
    if (reason || performance.now() - lastFrame > FRAME_MS) post(reason);
    // Beri kesempatan pesan "stop" diproses.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "stop") stopRequested = true;
  else void run(message.config, message.maxSteps);
};
