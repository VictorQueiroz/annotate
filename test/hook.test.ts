import { required } from "../src/required.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { suite } from "./suite.ts";
import { setTimeout as pause } from "node:timers/promises";

const root = realpathSync(mkdtempSync(join(tmpdir(), "annotate-hook-"))),
  home = join(root, "home"),
  cli = join(import.meta.dirname, "../dist/cli.js");
const { test, finish } = suite();
after(() => rmSync(root, { recursive: true }));
/** A project whose name a shell would trip over. */
function project(name: string) {
  const cwd = join(root, `it's ${name} $HOME`),
    file = join(cwd, ".claude/settings.local.json"),
    git = (...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });
  mkdirSync(join(cwd, ".claude"), { recursive: true });
  git("init", "-q");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "hook", ...args], {
      cwd,
      env: { ...process.env, ANNOTATE_HOME: home },
      encoding: "utf8",
    });
  const settings = () =>
    JSON.parse(readFileSync(file, "utf8")) as {
      hooks: { SessionEnd: { hooks: { command: string; args: string[] }[] }[] };
    };
  /** Does what Claude Code does when a session ends. */
  const end = (id: string, steps: number) => {
    const { command, args } = required(settings().hooks.SessionEnd.at(-1)).hooks[0],
      transcript = join(root, `${id}.jsonl`),
      line = (type: string, n: number, content: string) =>
        JSON.stringify({ type, uuid: `${id}-${n}`, sessionId: id, message: { role: type, content } });
    const lines = [line("user", 0, `Question of ${id}`)];
    for (let n = 1; n <= steps; n++) lines.push(line("assistant", n, `Reply ${n}`));
    writeFileSync(transcript, lines.join("\n"));
    const input = JSON.stringify({ transcript_path: transcript, hook_event_name: "SessionEnd", reason: "other" });
    // From another folder, because a session can move.
    return spawnSync(command, args, {
      cwd: root,
      env: { ...process.env, ANNOTATE_HOME: home },
      input,
      encoding: "utf8",
    });
  };
  const status = () => JSON.parse(run("--json").stdout) as import("../src/hook.ts").HookStatus;
  const imports = async (count: number) => {
    for (let n = 0; n < 100; n++) {
      const { latest } = status();
      if (latest.length >= count) return latest;
      await pause(200);
    }
    throw new Error("nothing was imported");
  };
  return { cwd, file, git, run, settings, end, status, imports };
}

test("sessions are imported when they end, also two at once, and stay out of Git", async () => {
  const p = project("a");
  assert.equal(p.status().on, false);
  const on = p.run("on", "--limit", "3");
  assert.equal(on.status, 0, on.stderr);
  assert.deepEqual([p.status().on, p.status().job, p.status().gone], [true, "sessions", undefined]);
  for (const id of ["one", "two"]) {
    const done = p.end(id, 5);
    assert.equal(done.status, 0, done.stderr);
  }
  const latest = await p.imports(2);
  assert.deepEqual(
    latest.map((t: { ok: boolean; result: string }) => [t.ok, t.result]),
    [
      [true, "3 of 5 steps"],
      [true, "3 of 5 steps"],
    ],
  );
  const job = JSON.parse(readFileSync(join(p.cwd, "annotations/sessions/job.json"), "utf8")) as {
    categories: { id: string }[];
  };
  assert.deepEqual(job.categories.map((c: { id: string }) => c.id).sort(), ["one", "two"]);
  p.git("add", "-A");
  assert.equal(p.git("diff", "--cached", "--name-only").stdout, "");
});

test("other settings stay, and turning it on again does not add it twice", () => {
  const p = project("b"),
    own = { type: "command", command: "echo bye" },
    before = { model: "opus", hooks: { Stop: [{ hooks: [own] }], SessionEnd: [{ matcher: "clear", hooks: [own] }] } };
  writeFileSync(p.file, JSON.stringify(before));
  p.run("on");
  p.run("on", "other", "--steps", "tool");
  const now = p.settings();
  assert.equal(now.hooks.SessionEnd.length, 2);
  assert.deepEqual(now.hooks.SessionEnd[0], before.hooks.SessionEnd[0]);
  assert.equal(p.status().job, "other");
  assert.equal(p.run("off").status, 0);
  assert.deepEqual(p.settings(), before);
  assert.equal(p.status().on, false);
  assert.match(p.run("off").stdout, /was off/);
});

test("settings that cannot be read, or that others share, are left alone", () => {
  const p = project("c");
  for (const text of ["{ // mine", `{"hooks":[]}`]) {
    writeFileSync(p.file, text);
    assert.equal(p.run("on").status, 1);
    assert.equal(readFileSync(p.file, "utf8"), text);
  }
  writeFileSync(p.file, "{}");
  p.git("add", "-f", p.file);
  assert.match(p.run("on").stderr, /is in Git/);
  assert.equal(readFileSync(p.file, "utf8"), "{}");
  assert.equal(p.run("maybe").status, 2);
  assert.equal(p.run("on", "Bad Name").status, 2);
  assert.equal(p.run("on", "--limit", "0").status, 2);
});

test("nothing gets into a remote unless somebody says so", async () => {
  const p = project("d"),
    remote = () => writeFileSync(join(p.cwd, "annotate.json"), JSON.stringify({ remote: "folder:../far" }));
  p.run("on");
  // The remote came later.
  remote();
  assert.equal(p.end("late", 2).status, 0);
  const [first] = await p.imports(1);
  assert.equal(first.ok, false);
  assert.match(first.result, /--share/);
  assert.equal(existsSync(join(p.cwd, "annotations/sessions/job.json")), false);
  assert.match(p.run("on").stderr, /--share/);
  assert.equal(p.run("on", "--share").status, 0);
  p.end("late", 2);
  assert.equal((await p.imports(2))[0].ok, true);
});

await finish();
