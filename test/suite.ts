import { test as register, type TestFn, type TestOptions } from "node:test";

// Register all cases synchronously. Awaiting the first case before registering
// its siblings lets Node run file-level teardown while fixtures are still needed.
export function suite() {
  const cases: Promise<void>[] = [];
  function test(name: string, ...args: [TestFn] | [TestOptions, TestFn]) {
    cases.push(args.length === 1 ? register(name, args[0]) : register(name, args[0], args[1]));
  }
  return { test, finish: () => Promise.all(cases) };
}
