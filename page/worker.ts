// Runs beside the page. The page sends the engine first, compiled, so nothing has to be fetched here.
import { worker, type Job } from "./jobs";

const post = (message: unknown, give: Transferable[] = []) =>
  (self as typeof self & { postMessage(m: unknown, give: Transferable[]): void }).postMessage(message, give);
let does: ReturnType<typeof worker>;
self.onmessage = async ({ data }: MessageEvent) => {
  if (data instanceof WebAssembly.Module) {
    does = worker(data);
    return post("ready");
  }
  const { id, job, what } = data as { id: number; job: Job; what: never };
  try {
    const got: unknown = await does[job](what);
    post({ id, got }, job === "peaks" ? (got as ArrayBuffer[]) : []);
  } catch (e) {
    post({ id, error: String(e) });
  }
};
