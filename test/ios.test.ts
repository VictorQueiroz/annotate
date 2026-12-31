import { required } from "../src/required.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, webkit, devices } from "playwright";
import { fixture } from "./rig-fixture.ts";
import { accept, refit, type Job } from "../src/jobs.ts";

// WebKit with the iPhone profile is a simulator of browser behavior, not
// iOS. Exercise both user agent surfaces and a separate Chromium regression.
for (const browser of ["Safari", "Chrome iOS", "Chromium"] as const)
  await test(`iPhone profile: ${browser} annotates a GLB joint and motion`, { timeout: 90000 }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const engine = browser === "Chromium" ? await chromium.launch({ channel: "chromium" }) : await webkit.launch();
    t.after(() => engine.close());
    const profile = devices["iPhone 14"];
    const page = await engine.newPage({
      ...profile,
      ...(browser === "Chrome iOS"
        ? { userAgent: profile.userAgent.replace(/Version\/[^ ]+/, "CriOS/143.0.0.0") }
        : {}),
    });
    page.setDefaultTimeout(12000);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.link);
    await page.getByRole("button", { name: /Start/ }).first().tap();
    const hud = page.locator('canvas[data-ludic="ready"]');
    await hud.waitFor();
    await hud.scrollIntoViewIfNeeded();
    const box = required(await hud.boundingBox());
    await hud.tap({ position: { x: box.width * 0.875, y: box.height * 0.5 } });
    const node = page.getByLabel("Rig node", { exact: true });
    await node.selectOption("2");
    await page.getByLabel("Rig annotation").selectOption("bone");
    await button("Mark bone").tap();
    await page.getByLabel("Motion", { exact: true }).selectOption("0");
    await hud.tap({ position: { x: box.width * 0.625, y: box.height * 0.5 } });
    await page.locator('svg polyline[stroke-dasharray="4 4"]').waitFor();
    assert.equal(await page.getByLabel("Rig annotation").inputValue(), "trajectory");
    await button("Start motion").tap();
    await page.getByLabel("Position", { exact: true }).press("End");
    await page.getByRole("button", { name: /End motion/ }).tap();
    await page.getByRole("button", { name: /Elbow.*trajectory.*0.500 m/ }).waitFor();
    const path = page.locator('svg polyline[stroke-dasharray="4 4"]');
    const full = required(await path.getAttribute("points")).split(" ");
    const position = page.getByLabel("Position", { exact: true });
    const scrub = (value: string) =>
      position.evaluate((el, value) => {
        (
          (
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") ??
            (() => {
              throw Error("Missing browser fixture");
            })()
          ).set ??
          (() => {
            throw Error("Missing browser fixture");
          })()
        ).call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
    await scrub("0.7500004");
    await button("Start motion").tap();
    await scrub("0.2500004");
    await page.getByRole("button", { name: /End motion/ }).tap();
    // Pause as soon as replay starts, even on slow mobile engines.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const pause = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Pause");
        if (pause) {
          observer.disconnect();
          pause.click();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await page.getByRole("button", { name: /Elbow.*trajectory.*0.250 m/ }).tap();
    await button("Play").waitFor();
    await page.waitForFunction(
      (first) =>
        document.querySelector('svg polyline[stroke-dasharray="4 4"]')?.getAttribute("points")?.split(" ")[0] === first,
      full[4],
    );
    await button("Play").tap();
    await button("Play").waitFor();
    assert.equal(Number(await position.inputValue()), 0.75);
    assert.equal(required(await path.getAttribute("points")).split(" ")[0], full[4]);
    await page.getByRole("button", { name: /Elbow.*bone/ }).tap();
    assert.equal(await node.inputValue(), "2");
    assert.equal(await page.getByLabel("Rig annotation").inputValue(), "bone");
    await page.getByRole("button", { name: "Save and continue" }).tap();
    await page.getByText("Saved", { exact: true }).first().waitFor();
    const [bone, motion, partial] = f.marks();
    assert.equal(partial.from, 0.25);
    assert.equal(partial.target?.rig?.samples[0][9], 0.125);
    assert.equal(bone.target?.rig?.samples.length, 1);
    assert.equal(bone.target?.rig?.parent, 1);
    const rig = required(required(motion.target).rig);
    assert.deepEqual(
      [rig.name, rig.node, rig.kind, motion.from, motion.to, rig.samples.length],
      ["Elbow", 2, "trajectory", 0, 1, 17],
    );
    assert.deepEqual(rig.samples[0].slice(9), [0, 0.5, 0]);
    assert.deepEqual(rig.samples[16].slice(9), [0.5, 0.5, 0]);
  });
await test("rig annotations survive refitting; malformed matrices and identity are rejected", () => {
  const task = { id: "arm", media: [{ type: "scene" as const, file: "arm.glb" }] };
  const job: Job = {
    id: "test",
    title: "Test",
    tasks: [task],
    fields: [{ key: "marks", type: "sections", ask: "Joint" }],
  };
  const rig = { node: 2, parent: 1, name: "Elbow", kind: "joint", samples: [Array(12).fill(0)] };
  const parse = (input: unknown) =>
    accept(job, task, {
      values: { marks: [{ from: 0, to: 0, target: { object: "", clip: -1, yaw: 0, pitch: 0, zoom: 1, rig: input } }] },
    });
  const valid = parse(rig);
  assert.deepEqual(refit(job.fields, task, valid).values, valid.values);
  for (const bad of [
    { node: -1 },
    { parent: 2 },
    { kind: "bone", parent: -1 },
    { samples: [] },
    { samples: [[NaN]] },
    { kind: "unknown" },
  ])
    assert.throws(() => parse({ ...rig, ...bad }));
});
