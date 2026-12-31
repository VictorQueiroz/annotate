# annotate

Ask a person about your project's material: texts, patches, images, video and recordings, on their phone. The tasks are JSON files
in a folder, and so are the annotations. A model on your own computer can label everything first, and a person's checks then tell how far to
trust it. A new kind of annotation is a new file, not a new page. The folder can stay in step with S3, Google
Drive or any other storage.

It works for scripts and AI agents as well as for people: `annotate guide` explains everything an agent needs.

## Install

The source is MIT licensed. See the third-party notices below.

```bash
npm install --save-dev github:VictorQueiroz/annotate
```

npm builds it during the install. Add `#v0.17.0` to stay on a version. Then tell your agents about it in `AGENTS.md`:

```md
When you need a person's judgment on data, run `npx annotate guide`.
```

### As an MCP server

`annotate mcp` offers the same commands to an agent as four tools: `read`, `wait`, `page` and `run`. For every project of
yours, install it once and add it for your user:

```bash
npm install --prefix ~/.local/share/annotate github:VictorQueiroz/annotate
claude mcp add --scope user annotate -- "$(which node)" ~/.local/share/annotate/node_modules/@victorqueiroz/annotate/dist/cli.js mcp
```

`npm install --global` does not work here: from Git, npm then leaves out the tools that build the package.

It works in the folder that the agent works in, or in one inside it. There is no tool that writes an annotation. A
storage that is a module of your own is only opened from the command line, because reading a folder must not run its code.
An agent with a shell does not need it: `annotate guide` tells it everything, and costs nothing until it is read.

## Use

```bash
npx annotate serve
```

It prints a private link. Open it once on a phone in the same network. The phone then stays signed in. The computer has
to be awake. Jobs are in `annotations/<id>/job.json`, described in [GUIDE.md](GUIDE.md), and what the
person says goes to `annotations/<id>/annotations/`, one file each. If the folder holds private material, add it to
`.gitignore`.

- **A task** is something to annotate. **An annotation** is what a person said about it.
- **One tap** saves an annotation and opens the next task.
- **Recordings have a timeline.** The person draws sections on the waveform and answers questions about each one. Near a side of
  the waveform, the view moves along. After a reload, the view, the zoom and the marker are where they were.
- **Videos too.** They have the same timeline below the picture. If the job allows it, the person can also select a region of the
  picture for each part.
- **Notes are found in music** and shown as coloured sections behind the waveform. Speech and noise show nothing.
- **People can add images and recordings** to what they say.
- **Tasks can go step by step,** with categories, sub-categories and relations.
- **A task can be turned off** with a reason. What people said about it is kept.
- **Every job has a list** with a search, categories, and what is open, annotated or has changed.
- **The page explains itself.** The "?" at the top shows what a person can do, with a recording to practise on.
- **Nothing is lost when the connection drops.** The phone keeps an annotation until it is on the computer's disk.
- **Nothing is overwritten.** A changed annotation is added beside the old one, and the latest counts.
- **Annotations belong to exact material.** If a question, a task or its files change, that task is open again. The
  earlier annotation stays in its history, together with what it was given for.
- **It names the part that changed.** For an image, a recording or a video, the page says which section or region looks or
  sounds different now, and when. A file that was only saved again shows no difference.
- **Files are checked before anybody sees them.** A replaced recording cannot be annotated by mistake.
- **What agents did can be judged step by step.** `annotate import` reads their traces, see
  [GUIDE.md](GUIDE.md#judge-what-an-agent-did). `annotate hook on` does it for every Claude Code session of a project.
- **People are measured too.** `annotate agreement` shows how far they agree, beyond chance.
- **Models are measured, not trusted.** `annotate label`, `annotate audit` and `annotate report` are explained in
  [GUIDE.md](GUIDE.md#let-a-model-label-and-measure-how-wrong-it-is), and the research behind them in
  [PAPERS.md](PAPERS.md).
- **Millions of tasks** are fine. They can stay in the remote or in Git LFS until somebody opens them.

## The Mac app

A native app for the same folders, for macOS 27 on Apple silicon: long lists, keys 1 to 9, reports, and downloads from S3
or Git LFS when you open a task. It is not in the Mac App Store yet ([what is left to do](app/STORE.md)). To build it
you need Xcode, `brew install xcodegen`, and Node from nodejs.org or nvm:

```bash
app/archive.sh
```

The app is then in `app/build/Annotate.xcarchive/Products/Applications`. Its look is described in
[BRAND.md](BRAND.md), and where its ideas come from in [UX.md](app/UX.md).

## How it is built

One backend does everything, and every client uses the same [HTTP interface](API.md).

| Part                          | What it does                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/storage.ts`              | What a place with files can do. A folder on this computer, S3, Google Drive and Git LFS all implement it   |
| `src/store.ts`                | An index of the folder in SQLite. The files are the truth                                                  |
| `src/backend.ts`              | Everything annotate can do, without any way of talking to it                                               |
| `src/server.ts`, `src/cli.ts` | HTTP and the command line, both thin                                                                       |
| `src/hook.ts`                 | Imports Claude Code sessions when they end, if somebody turned that on                                     |
| `src/mcp.ts`                  | Four MCP tools, each of which starts the command line                                                      |
| `page/`                       | The web page for phones                                                                                    |
| `native/`                     | The page's engine for recordings, in C++23: it computes waveform strokes, prepares scenes and hashes files |
| `app/`                        | The Mac app. It starts the same backend, which comes inside it                                             |

## Settings

Settings can be in `annotate.json`. Options on the command line win.

```json
{
  "folder": "annotations",
  "remote": "s3://my-bucket/annotations?region=eu-central-1",
  "annotator": "a1",
  "title": "My project",
  "port": 5180
}
```

`annotate --help` lists all commands and options.

## Keep it in step with a storage

`annotate serve` syncs at the start, when a page connects, after each annotation and every minute. `annotate sync` does it
once.

The same addresses work for `folder`, so the jobs can also be used right where they are, without a copy on this computer.

| Storage                                   | `remote`                                         | Credentials                                                                                 |
| ----------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| AWS S3                                    | `s3://bucket/prefix?region=…`                    | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN` and `AWS_REGION` |
| R2, MinIO, Mega S4, other S3 services     | `s3://bucket/prefix?region=…&endpoint=https://…` | The same                                                                                    |
| Google Drive                              | `drive://<folder id>`                            | A file named by `GOOGLE_APPLICATION_CREDENTIALS`                                            |
| Google Drive or Dropbox app, network disk | `folder:/path/to/folder`                         | None                                                                                        |
| Anything else                             | `./my-storage.js`                                | Up to you                                                                                   |

`--env .env` reads the variables from a file. Never put credentials in `annotate.json`.

- Everything in a job's folder is copied, except hidden files.
- Annotations, their history and the files that people add are only ever added. Any other file follows the side that changed.
- If a file changed on both sides, neither is touched. `annotate sync --prefer local` or `--prefer remote` settles it.
- **Nothing is deleted.** A file that you delete on one side comes back from the other, so delete it on both.
- The S3 bucket must be reachable by path, as in `https://endpoint/bucket/key`.

**For a personal Google account, the easy way is Google's Drive app** and `folder:`. The direct way needs a Google Cloud
project with the Drive API and a desktop OAuth client, and then a sign-in with
`gcloud auth application-default login --client-id-file=client.json --scopes=https://www.googleapis.com/auth/drive,https://www.googleapis.com/auth/cloud-platform`.
A service account works only with a folder in a shared drive, because Google gives it no space of its own.

Your own storage is a module with three functions:

```js
/** @type {import("@victorqueiroz/annotate").Remote} */
export default {
  // Every file, with any text that changes when its content changes.
  list: async () => [{ name: "photos/job.json", version: "etag-1" }],
  read: async (name) => new Uint8Array(),
  // Returns the new version.
  write: async (name, data) => "etag-2",
};
```

## Safety

- Every request needs the key, including files. Other host names and other pages are refused. Only files
  that a job names can be read. The key is in `~/.config/annotate/key`. Delete it and restart to lock everyone out.
- The connection is plain `http`. Someone who can record this network's traffic could read the material and the key, so
  use it only at home, or with `--local` on the computer itself.
- The index is in `~/.config/annotate/index`. It can be deleted at any time and is built again.
- YouTube sees the address of a page that shows one of its clips.

## Work on it

```bash
npm run check
```

It checks types and format, builds, and runs the tests. Install the browser engines once with `npx playwright install chromium webkit`. Run just the mobile rig tests with `npm run test:ios`. These use iPhone touch profiles in WebKit (Safari and Chrome iOS user agents) and Chromium, not actual iOS apps.

For a physical iPhone, install Safari and Chrome, complete browser setup, unlock the paired device and connect it to the same trusted LAN. Start Appium at `http://127.0.0.1:4723` with the XCUITest driver and a signed WebDriverAgent configured for the phone. Run `IOS_UDID=<device-id> npm run test:iphone` (replace the placeholder). If the phone cannot resolve the Mac’s .local hostname, set `IOS_LAN_IP` to the Mac’s Wi-Fi IPv4 address. The runner opens each browser, taps through a synthetic GLB job and checks the saved joint. It serves a temporary writable fixture on the LAN during each run and removes it afterwards.
The S3 and Drive tests use small local servers. `private` in `package.json` stays `true`, so `npm publish` is
refused.

The audio visualizer and 3D viewer share the device lifecycle in `page/device.ts`: native Vulkan/MoltenVK
when available, otherwise WebGPU, WebGL 2 or WebGL 1. Waveforms use the same C++ 24-byte stroke stream on
every device. WebGL 1 uses ANGLE instancing when available, otherwise individual strips. The browser prefers
offscreen surfaces and retries with ordinary canvases. The native bridge accepts rectangular waveform targets
and square scene targets. GPU profiling of the waveform explicitly selects WebGL 2 for its timer extension.

For [3D annotation](GUIDE.md#3d-objects-scenes-and-motion), the C++23 engine imports and projects triangles, prepares material
blocks, a texture atlas and a shared GPU pass schedule, and tests taps against geometry and alpha maps.
Opaque-only views use one pass. With transparency, an opaque depth prepass clips the subsequent composites.
Two alternating RGBA8 textures track the last selected depth per pixel without requiring WebGL extensions.
Up to eight transparent layers are peeled and blended front to back, then the opaque surfaces and background
are drawn underneath. No triangle sorting or depth readback is needed.
The GPU performs texture filtering, per-fragment PBR lighting, alpha testing and linear-light blending. The
browser tries WebGPU, WebGL 2 and WebGL 1, preferring offscreen canvases. The Mac app uses a Vulkan 1.3
helper linked with MoltenVK, with WebKit GPU fallback. The native bridge caches textures and material blocks
between frames; packets above 128 MB use the browser GPU path. WebGL and Vulkan share GLSL sources;
WebGPU uses the corresponding WGSL shader in `native/vulkan`.

To rebuild the engine or the Mac app, install the native
graphics dependencies below. For engine-only development without a GPU, configure the test preset with
`-DANNOTATE_VULKAN=OFF`.

LLVM's Clang and CMake build the engines without Emscripten. `page/engine.wasm`, `page/diff.wasm` and `page/model.wasm`
are in the repository. Only rebuilding them requires the compiler. The first build downloads cgltf, ufbx,
FreeType, Draco and meshoptimizer sources and checks their pinned SHA-256 digests.

```bash
brew install llvm lld cmake ninja wasi-libc wasi-runtimes vulkan-headers vulkan-loader molten-vk shaderc
```

```bash
npm run native
```

It tests the C++, builds it and puts it into the page. `npm run check` fails when the two do not match.

What hands do on a recording is tested in one list, `test/recording/scenarios.json`. `npm run check` does it in a browser
with a mouse and with a finger. The Mac app's tests do the same in its own web view with the events of macOS, so add a
new gesture there and in `page/gestures.ts`, and both are covered.

The Mac app has its own tests: `cd app && xcodegen && xcodebuild test -scheme Annotate CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual`.

## Patch rendering

See [Patch review](GUIDE.md#patch-review) for a complete job. The reusable `DiffViewer` in
`page/diff.tsx` takes a Blob, optional ranges and selection callbacks; it has no dependency on jobs or storage.
The C++23 reactor indexes UTF-8 into fixed-width cells at load time, including four-column tab stops.
It rasterizes only requested rows and columns with FreeType. One sticky canvas follows native scroll offsets;
the row cache retains the visible interval and at most four extra rows on each side. The glyph cache has 2,048 slots.
Initial indexing and storage scale with input size. Scroll rendering does not traverse offscreen lines or long
line prefixes. Text is unwrapped, with one cell per Unicode scalar, not complex-script shaping.
Run `npm run build && node --test test/diff.test.ts` for the 20 MiB browser regression.

## License and third-party notices

Annotate is [MIT licensed](LICENSE). Third-party components retain their own licenses.
Portions of this software are copyright © 2025 The FreeType Project (https://freetype.org). All rights reserved.
See the [FreeType license](page/public/FREETYPE_LICENSE.txt) and
[JetBrains Mono OFL](page/public/Mono-LICENSE.txt). The bundled model importers' notices are in
[page/public](page/public); the build also emits `LUDIC_LICENSE.txt`.
