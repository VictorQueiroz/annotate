import { required } from "../src/required.ts";
// Where a person was in a recording is kept, and nothing that a browser holds can break the page.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { keepPlace, keepTaste, placeOf, taste } from "../page/places.ts";

let kept: Map<string, string>, full: boolean;
beforeEach(() => {
  kept = new Map();
  full = false;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (full) throw new Error("QuotaExceededError");
        kept.set(k, v);
      },
    },
  });
});
const at = { from: 1.2345678901234567, to: 2.3456789012345678, at: 7.000000000000001 };

await test("a place comes back exactly, for its recording only", () => {
  keepPlace("a", at);
  assert.deepEqual(placeOf("a", 10), at);
  assert.equal(placeOf("b", 10), undefined);
  assert.equal(placeOf("constructor", 10), undefined);
  keepPlace("a", { ...at, at: 3 });
  assert.equal(required(placeOf("a", 10)).at, 3);
});
await test("another browser can find the recording a little shorter", () => {
  keepPlace("a", { from: 5, to: 10, at: 10 });
  assert.deepEqual(placeOf("a", 9.98), { from: 5, to: 9.98, at: 9.98 });
  assert.equal(placeOf("a", 4), undefined);
});
await test("what makes no sense is left out, and written over", () => {
  for (const text of ["", "{", "null", "[]", "7", '"a"', '{"a":null}', '{"a":7}', '{"a":{"from":1}}'])
    (kept.set("places", text), assert.equal(placeOf("a", 10), undefined, text));
  for (const wrong of [{ from: -1 }, { from: 3, to: 3 }, { from: "1" }, { at: null }, { to: 1e999 }]) {
    kept.set("places", JSON.stringify({ a: { ...at, ...wrong } }));
    assert.equal(placeOf("a", 10), undefined, JSON.stringify(wrong));
  }
  kept.set("places", '{"b":null,"c":4}');
  keepPlace("a", at);
  assert.deepEqual(placeOf("a", 10), at);
});
await test("only the last ones are kept", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  for (let i = 0; i < 230; i++) (t.mock.timers.tick(1), keepPlace(`r${i}`, at));
  assert.equal(Object.keys(JSON.parse(required(kept.get("places"))) as object).length, 200);
  assert.equal(placeOf("r29", 10), undefined);
  assert.ok(placeOf("r30", 10) && placeOf("r229", 10));
});
await test("without storage the page goes on", () => {
  full = true;
  keepPlace("a", at);
  keepTaste({ look: "bars", notes: false });
  Reflect.deleteProperty(globalThis, "localStorage");
  assert.equal(placeOf("a", 10), undefined);
  assert.deepEqual(taste(), { look: "exact", notes: true });
});
await test("how a person likes it", () => {
  assert.deepEqual(taste(), { look: "exact", notes: true });
  keepTaste({ look: "bars", notes: false });
  assert.deepEqual(taste(), { look: "bars", notes: false });
  kept.set("waveform", '{"look":"cubist"}');
  assert.deepEqual(taste(), { look: "exact", notes: true });
});
