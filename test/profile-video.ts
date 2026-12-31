type MeterWindow = typeof window & {
  measured: { cpu: number[]; stall: number[]; asked: number; seen: number[]; first: number; drawn: number };
};
import { required } from "../src/required.ts";
// `npm run profile:video`: what a video costs the page. As in profile.ts, it looks from outside, so --dist <folder> can
// take another build. It needs ffmpeg and Google Chrome, because Chromium cannot play what cameras and phones record.
// --mbit slows the network down to that of a phone, and --impatient plays before everything is there. Numbers are milliseconds.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: a } = parseArgs({
  options: {
    dist: { type: "string", default: "dist" },
    minutes: { type: "string", default: "3" },
    mbit: { type: "string", default: "0" },
    sections: { type: "string", default: "60" },
    phone: { type: "boolean", default: false },
    impatient: { type: "boolean", default: false },
  },
});
const folder = mkdtempSync(join(tmpdir(), "annotate-profile-")),
  at = join(folder, "film"),
  seconds = +a.minutes * 60,
  many = +a.sections;
mkdirSync(at);
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" });
// As a phone records it: 1080p, 8 Mbit/s, sound, and a whole picture only every few seconds.
ffmpeg(
  ...["-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30:d=30,noise=alls=12:allf=t"],
  ...["-f", "lavfi", "-i", "aevalsrc='0.3*sin(2*PI*220*t)*exp(-4*mod(t,0.5))':s=48000:c=stereo:d=30"],
  ...["-c:v", "libx264", "-preset", "ultrafast", "-b:v", "8M", "-maxrate", "8M", "-bufsize", "8M", "-g", "250"],
  ...["-pix_fmt", "yuv420p", "-c:a", "aac", join(folder, "part.mp4")],
);
ffmpeg(
  ...["-stream_loop", String(Math.ceil(seconds / 30) - 1), "-i", join(folder, "part.mp4"), "-c", "copy"],
  ...["-t", String(seconds), "-movflags", "+faststart", join(at, "a.mp4")],
);
const size = statSync(join(at, "a.mp4")).size;
writeFileSync(
  join(at, "job.json"),
  JSON.stringify({
    id: "film",
    title: "Film",
    fields: [{ key: "s", ask: "Mark", type: "sections", regions: true }],
    tasks: [{ id: "a", media: [{ type: "video", file: "a.mp4" }] }],
  }),
);
const server = spawn(
  process.execPath,
  [join(resolve(a.dist), "cli.js"), "serve", "--local", "--folder", folder, "--port", "5186"],
  { env: { ...process.env, ANNOTATE_HOME: join(folder, ".home") }, stdio: ["ignore", "pipe", "inherit"] },
);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const link = await new Promise<string>((done) =>
    server.stdout.on("data", (text) => {
      const found = String(text).match(/http:\S+/)?.[0];
      if (found) done(found.replace(/\/\/[^:/]+/, "//localhost"));
    }),
  );
  const context = await browser.newContext(
      a.phone
        ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 }
        : { viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 },
    ),
    page = await context.newPage(),
    cdp = await context.newCDPSession(page);
  page.on("pageerror", (e) => console.error(e));
  await page.addInitScript(() => {
    const m = ((window as MeterWindow).measured = {
      cpu: [] as number[],
      stall: [] as number[],
      drawn: 0,
      asked: 0,
      seen: [] as number[],
      first: 0,
    });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => m.stall.push(e.duration))).observe({
      type: "longtask",
      buffered: true,
    });
    const ask = window.requestAnimationFrame.bind(window);
    let now = 0;
    window.requestAnimationFrame = (work) =>
      ask((t) => {
        const begun = performance.now();
        work(t);
        const took = performance.now() - begun;
        if (t === now) m.cpu[m.cpu.length - 1] += took;
        else m.cpu.push(took);
        now = t;
      });
    // From the moment a place is asked for until the picture of it is there.
    let since = 0;
    addEventListener("seeking", () => (m.asked++, (since ||= performance.now())), true);
    addEventListener("seeked", () => (m.seen.push(performance.now() - since), (since = 0)), true);
    addEventListener("loadeddata", () => (m.first ||= performance.timeOrigin + performance.now()), true);
  });
  const told: Record<string, Record<string, string | number>> = {};
  const spent = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  };
  await cdp.send("Performance.enable");
  let before = await spent();
  const frames = () =>
    page.evaluate(() => {
      const q = document.querySelector("video")?.getVideoPlaybackQuality();
      return [q?.totalVideoFrames ?? 0, q?.droppedVideoFrames ?? 0] as const;
    });
  let shown: readonly [number, number] = [0, 0];
  const take = async (name: string) => {
    const m = await page.evaluate(() => {
        const m = (window as MeterWindow).measured,
          copy = { ...m };
        Object.assign(m, { cpu: [], stall: [], seen: [], asked: 0 });
        return copy as { cpu: number[]; stall: number[]; seen: number[]; asked: number };
      }),
      now = await spent(),
      had = await frames();
    const of = (all: number[], part: number) =>
      all.length ? +all.toSorted((x, y) => x - y)[Math.floor((all.length - 1) * part)].toFixed(1) : "-";
    told[name] = {
      "script+layout": Math.round(
        (["ScriptDuration", "LayoutDuration", "RecalcStyleDuration"] as const).reduce(
          (n, k) => n + now[k] - before[k],
          0,
        ) * 1000,
      ),
      "cpu half": of(m.cpu, 0.5),
      "cpu 95%": of(m.cpu, 0.95),
      stalls: m.stall.length,
      "longest stall": of(m.stall, 1),
      jumps: m.asked,
      shown: m.seen.length,
      "wait half": of(m.seen, 0.5),
      "wait longest": of(m.seen, 1),
      pictures: had[0] - shown[0],
      dropped: had[1] - shown[1],
    };
    before = await spent();
    shown = had;
  };
  await page.goto(link);
  if (+a.mbit)
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 10,
      downloadThroughput: (+a.mbit * 1e6) / 8,
      uploadThroughput: (+a.mbit * 1e6) / 8,
    });
  // Many parts, each with a region. A tenth of them is there at any time.
  await page.evaluate(
    async ([many, all]) => {
      const { material } = (await (await fetch("/api/v2/jobs/film/tasks/a")).json()) as { material: string },
        s = Array.from({ length: many }, (_, n) => {
          const from = (n * all) / (many + 6),
            region = { x: (n % 8) / 10, y: (n % 7) / 10, width: 0.2, height: 0.2 };
          return { from, to: from + (6 * all) / (many + 6), region, values: {}, written: {} };
        }),
        annotation = { values: { s }, written: {}, plays: 0, seconds: 1 },
        r = await fetch("/api/v2/annotations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ save: "0123456789abcdef", job: "film", task: "a", material, annotation }),
        });
      if (!r.ok) throw new Error(await r.text());
    },
    [many, seconds] as const,
  );
  await take("-");
  delete told["-"];
  const begun = Date.now();
  await page.goto(`${new URL("/", link)}?app#/film/a`);
  const play = page.getByRole("button", { name: "Play", exact: true, disabled: false });
  const times: Record<string, number> = {};
  await Promise.all([
    page
      .waitForFunction(() => (window as MeterWindow).measured.first, undefined, { timeout: 300_000, polling: 20 })
      .then(async (h) => (times.picture = Math.round((await h.jsonValue()) - begun))),
    play.waitFor({ timeout: 300_000 }).then(async () => {
      times.play = Date.now() - begun;
      if (!a.impatient) return;
      // Plays while the rest is still on its way. Whatever is missing after 10 seconds, the person has waited for.
      await play.click();
      await page.waitForTimeout(10_000);
      const at = await page.evaluate(
        () =>
          (
            document.querySelector("video") ??
            (() => {
              throw Error("Missing browser fixture");
            })()
          ).currentTime,
      );
      times.waited = Math.round(10_000 - at * 1000);
      await page.getByRole("button", { name: "Pause", exact: true }).click();
    }),
    // The text of a version that waits for the whole file, or that of one that does not.
    page
      .waitForFunction(
        () =>
          document.querySelector("canvas")?.dataset.view &&
          !/(Reading the video|Getting the waveform)/.test(document.body.innerText),
        undefined,
        { timeout: 300_000, polling: 20 },
      )
      .then(() => (times.waveform = Date.now() - begun)),
  ]);
  await page.waitForTimeout(300);
  await take("open it");
  const canvas = page.locator("canvas[role]");
  const memory = () => {
    const all = execFileSync("ps", ["-axo", "rss=,command="], { encoding: "utf8", maxBuffer: 1 << 26 })
      .split("\n")
      .filter((l) => l.includes("playwright_chromiumdev_profile") || l.includes("--type=renderer"))
      .filter((l) => l.includes("Google Chrome") && l.includes("--headless"));
    return Math.round(all.reduce((n, l) => n + parseInt(l), 0) / 1024);
  };
  const held = memory();
  const settled = () =>
    page.waitForFunction(
      () =>
        !(
          document.querySelector("video") ??
          (() => {
            throw Error("Missing browser fixture");
          })()
        ).seeking,
    );
  for (let i = 0; i < 20; i++) {
    await canvas.press(i % 2 ? "ArrowRight" : "Shift+ArrowRight");
    await settled();
  }
  await take("20 jumps with keys");
  // A key that is held down asks for the next place before the picture of the last one is there.
  await page.evaluate(() => {
    const m = (window as MeterWindow).measured,
      v =
        document.querySelector("video") ??
        (() => {
          throw Error("Missing browser fixture");
        })();
    m.drawn = 0;
    const next = () => v.requestVideoFrameCallback(() => (m.drawn++, next()));
    next();
  });
  for (let i = 0; i < 60; i++) {
    await canvas.press("ArrowLeft");
    await page.waitForTimeout(33);
  }
  const let_go = Date.now();
  await settled();
  const last = Date.now() - let_go,
    drawn = await page.evaluate(() => (window as MeterWindow).measured.drawn as number);
  await take("60 jumps, key held");
  await canvas.press("Home");
  await settled();
  await take("-");
  await play.click();
  await page.waitForTimeout(4000);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await take("play 4 s");
  const picture = page.locator("div:has(> video)");
  await picture.scrollIntoViewIfNeeded();
  const p = required(await picture.boundingBox());
  const draw = async (name: string) => {
    await take("-");
    await page.mouse.move(p.x + p.width * 0.2, p.y + p.height * 0.2);
    await page.mouse.down();
    for (let i = 0; i <= 120; i++) {
      await page.mouse.move(p.x + p.width * (0.2 + 0.004 * i), p.y + p.height * (0.2 + 0.004 * i));
      await page.waitForTimeout(8);
    }
    await page.mouse.up();
    await take(name);
  };
  await draw("draw a region");
  delete told["-"];
  console.log(
    `${a.minutes} minutes, ${Math.round(size / 1e6)} MB${+a.mbit ? `, over ${a.mbit} Mbit/s` : ""}${a.phone ? ", as a phone" : ""}.`,
    `After opening: picture ${times.picture} ms, play ${times.play} ms, waveform ${times.waveform} ms.`,
    a.impatient ? `Played at once, it stood still for ${times.waited} of 10000 ms.` : "",
    `Browser memory ${held} MB. With the key held, ${drawn} pictures were seen, the last one ${last} ms after it was let go.`,
    `Server memory ${Math.round(parseInt(execFileSync("ps", ["-o", "rss=", "-p", String(server.pid)], { encoding: "utf8" })) / 1024)} MB.`,
  );
  console.table(told);
} finally {
  await browser.close();
  server.kill();
  rmSync(folder, { recursive: true });
}
