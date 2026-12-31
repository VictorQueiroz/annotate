import { required } from "../src/required.ts";
// Asks worker.ts for heavy work. Where a browser allows no workers, the page does it itself.
import address from "./engine.wasm?url";
import { worker as local, type Job, type Jobs } from "./jobs";

let compiled: Promise<WebAssembly.Module> | undefined;
/** Compiled once. The page asks for it when it starts, so it is there when the server is away. */
export const prepare = () =>
  (compiled ??= fetch(address)
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error("the engine did not arrive"))))
    .then((data) => WebAssembly.compile(data))
    .catch((e) => {
      compiled = undefined;
      throw e;
    }));

type Ask = <J extends Job>(job: J, what: Jobs[J][0], give?: Transferable[]) => Promise<Jobs[J][1]>;
let asked: Promise<Ask> | undefined;
async function open(): Promise<Ask> {
  const module = await prepare(),
    waiting = new Map<number, { done(got: never): void; fail(e: Error): void }>();
  const w = await new Promise<Worker | null>((done) => {
    try {
      const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      w.onerror = () => done(null);
      w.onmessage = () => done(w);
      w.postMessage(module);
    } catch {
      done(null);
    }
  });
  if (!w) {
    const does = local(module);
    return (job, what) => new Promise((next) => setTimeout(next)).then(() => does[job](what as never) as never);
  }
  w.onmessage = ({ data }: MessageEvent<{ id: number; got: never; error?: string }>) => {
    const { done, fail } = required(waiting.get(data.id));
    waiting.delete(data.id);
    if (data.error === undefined) done(data.got);
    else fail(new Error(data.error));
  };
  let last = 0;
  return (job, what, give = []) =>
    new Promise((done, fail) => {
      waiting.set(++last, { done, fail });
      w.postMessage({ id: last, job, what }, give);
    });
}
/** `give` is handed over instead of copied, and is empty here afterwards. */
export const ask: Ask = async (job, what, give) => {
  asked ??= open().catch((e) => {
    asked = undefined;
    throw e;
  });
  return (await asked)(job, what, give);
};
/** Begins early, so that all of it is there when the server is away. */
export const begin = () => {
  ask("forget", { id: 0 }).catch(() => {});
};
