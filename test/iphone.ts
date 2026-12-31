// Manual integration target, deliberately separate from Playwright. Requires
// an unlocked physical iPhone, local Appium + XCUITest and signed WebDriverAgent.
import { networkInterfaces } from "node:os";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { fixture } from "./rig-fixture.ts";
const udid = process.env.IOS_UDID;
if (!udid) throw Error("Set IOS_UDID to the connected iPhone's identifier");
const host = process.env.IOS_LAN_IP;
if (
  host &&
  !Object.values(networkInterfaces())
    .flat()
    .some((a) => a && !a.internal && a.family === "IPv4" && a.address === host)
)
  throw Error("IOS_LAN_IP must be an IPv4 address on this machine");
const endpoint = "http://127.0.0.1:4723";
const elementKey = "element-6066-11e4-a52e-4f735466cecf";
async function command(path: string, body?: unknown) {
  const response = await fetch(endpoint + path, {
    method: body === undefined ? "DELETE" : "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  const { value } = (await response.json()) as { value: Record<string, string> };
  if (!response.ok) throw Error(`Appium ${path.split("/").at(-1)}: ${value.error}`);
  return value;
}
for (const [name, bundleId] of [
  ["Safari", "com.apple.mobilesafari"],
  ["Chrome", "com.google.chrome.ios"],
]) {
  const f = await fixture(true);
  let session = "";
  try {
    const result = await command("/session", {
      capabilities: {
        alwaysMatch: {
          platformName: "iOS",
          "appium:automationName": "XCUITest",
          "appium:udid": udid,
          "appium:bundleId": bundleId,
          "appium:noReset": true,
          "appium:shouldTerminateApp": false,
          "appium:useNewWDA": false,
        },
      },
    });
    session = "/session/" + result.sessionId;
    // Native accessibility, not Safari's remote debugger or Chrome desktop emulation.
    const url = new URL(f.link);
    if (host) url.hostname = host;
    await command(session + "/execute/sync", { script: "mobile: deepLink", args: [{ url: url.href, bundleId }] });
    async function tap(label: string) {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const matches = await command(session + "/elements", {
          using: "-ios predicate string",
          value: `type == 'XCUIElementTypeButton' AND (label == '${label}' OR name == '${label}')`,
        });
        if (Array.isArray(matches) && matches.length === 1) {
          await command(session + "/element/" + (matches[0] as Record<string, string>)[elementKey] + "/click", {});
          return;
        }
        await wait(300);
      }
      throw Error(name + ": missing or ambiguous button " + label);
    }
    for (const label of ["Start (0 of 1)", "Rig", "Mark joint", "Save and continue"]) await tap(label);
    let marks: ReturnType<typeof f.marks> | undefined;
    for (let n = 0; n < 50 && !marks; n++) {
      try {
        marks = f.marks();
      } catch {
        await wait(200);
      }
    }
    assert.ok(marks && marks.length === 1);
    assert.equal(marks[0].target?.rig?.name, "Shoulder");
    assert.equal(marks[0].target?.rig?.kind, "joint");
    console.log(name + ": saved a GLB joint on iPhone");
  } finally {
    f.close();
    if (session) await command(session);
  }
}
