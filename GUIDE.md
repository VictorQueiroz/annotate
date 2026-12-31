# How to ask a person something

You write a job as a JSON file. It holds tasks: the things that need a person's judgment. The person annotates them on
their phone. You read the annotations as JSON. This guide is for
people and for AI agents. `annotate guide` prints it.

1. Write `annotations/<job id>/job.json`.
2. Run `annotate check`. It lists every mistake at once and ends with exit code 1 if there is one.
3. Make sure `annotate serve` is running, and give the person the private link it prints. It keeps running, so start it
   in the background. An open page shows a new job within seconds.
4. Run `annotate wait <job id>`. It returns when every task has an annotation or is [disabled](#turn-a-task-off). With `--timeout 300` it gives up after five
   minutes with exit code 3, and you can call it again.
5. Run `annotate annotations <job id>`.

With the MCP server (`annotate mcp`), the tools `read`, `page` and `wait` do steps 2 to 5.

**Never write an annotation yourself.** Its file says that a person gave it.

## A job

```json
{
  "id": "photos",
  "title": "Check the captions",
  "intro": "Tap the caption that fits. The tap saves it and opens the next one.",
  "source": "observer",
  "fields": [
    {
      "key": "problems",
      "ask": "Is something wrong with the photo?",
      "type": "flags",
      "options": [{ "value": "blurred", "label": "Blurred" }]
    },
    {
      "key": "caption",
      "ask": "Which caption fits?",
      "type": "choice",
      "options": [
        { "value": "own", "label": "Write another one", "write": true },
        { "value": "cant_tell", "label": "I can't tell" }
      ]
    }
  ],
  "tasks": [
    {
      "id": "p041",
      "media": [{ "type": "image", "file": "media/041.jpg", "alt": "The photo to describe" }],
      "options": { "caption": [{ "value": "draft", "label": "A heron at a pond", "badge": "Draft" }] }
    }
  ]
}
```

| Part         | Meaning                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| `id`         | The name of the folder: small letters, digits and dashes                                                   |
| `intro`      | Optional. What the person has to know before the first task                                                |
| `source`     | Optional. What kind of data the annotations are, such as `observer` or `self-report`. Every one repeats it |
| `fields`     | The questions, the same for all tasks                                                                      |
| `categories` | Optional. Groups of tasks, in the order of the work                                                        |
| `tasks`      | The things to judge. Each needs an `id` that you can match to your own data                                |

**Questions** have a `key`, a text in `ask`, and a `type`:

- `choice` takes one option. An option with `"write": true` asks the person for their own text.
- `flags` takes any number of options, also none.
- `text` is written by the person.
- `files` takes images and recordings that the person adds, up to 200 MB each.
- `sections` takes parts of [a recording](#parts-of-a-recording), video, [patch](#patch-review) or [3D scene](#3d-objects-scenes-and-motion).

`"optional": true` allows an empty `text`, and no `files` or `sections`.

If a job has only `choice` and `flags`, one tap annotates a task. That is much faster for the person.

**Very large jobs** leave `tasks` out of `job.json`. Each task is then a file of its own, `tasks/<task id>.json`, without
an `id` in it. Folders inside `tasks` are allowed and belong to the id, as in `tasks/2026/07/p041.json`. A million tasks
work. The rest is the same.

**Tasks** can show:

- `title` and `note`: short texts.
- `text`: a list of `{ "words", "marked", "who" }`. Marked words stand out. `who` names the speaker.
- `media`: a list of `{ "type": "image" | "audio" | "video" | "scene" | "patch" | "resource", "file", "alt" }`. The file is in the job's folder.
  With `"sha256"`, the hash of the file you mean, nobody can annotate the task while another file is in its place.
- `video`: `{ "youtube": "<video id>", "clip": [start, end] }` in seconds. The clip has to be played before an annotation
  counts, unless the person picks an option with `"noClip": true`.
- `options`: options of this task only, by question. They come before the question's own options.

Offer "I can't tell" wherever a person judges something. An unknown key is a mistake, so a typing error never goes
unnoticed.

## Patch review

Save a unified diff as `review.patch` next to this `job.json`:

```json
{
  "id": "review",
  "title": "Patch review",
  "fields": [
    {
      "key": "notes",
      "type": "sections",
      "ask": "Which lines need attention?",
      "fields": [{ "key": "why", "type": "text", "ask": "Comment" }]
    }
  ],
  "tasks": [{ "id": "one", "media": [{ "type": "patch", "file": "review.patch" }] }]
}
```

Tap the first and last lines in either order, or use the number box and **Start range** / **End range**.
Tap the same line twice for a single-line note. Select a saved range to return to it.
Numbers are physical lines of the UTF-8 patch, including file and hunk headers, not source-file coordinates.
Lines 4–6 are saved as `{"from":3,"to":6}` (zero-based, end exclusive). Use the media SHA-256 to
pin a particular revision. Review ranges again after replacing the patch: they are not automatically rebased.

## 3D objects, scenes and motion

Use a `scene` to show a model alongside ordinary questions. For marks on the model, point a `sections`
question at its zero-based media index. For example, put this in `parts/job.json` and a model in `parts/hinge.glb`:

```json
{
  "id": "parts",
  "title": "Check the hinge",
  "fields": [
    {
      "key": "contacts",
      "ask": "Where do the parts touch?",
      "type": "sections",
      "media": 0,
      "fields": [{ "key": "note", "type": "text", "ask": "What needs to change?" }]
    }
  ],
  "tasks": [{ "id": "left", "media": [{ "type": "scene", "file": "hinge.glb" }] }]
}
```

Drag to orbit and use the slider to zoom. Tap a mesh or choose it by name. Tap the background for the
whole scene. Mark the static pose, or choose an animation and scrub or play it. **Mark pose** saves an
instant. **Start motion** and **End motion** save a span. Choose a saved mark to return to its view and
replay its span. Each mark takes its own answers. Without an explicit index, sections prefer audio,
then video, a scene or a patch. Use `regions` only for video.

- Use GLB, glTF 2.0, or FBX. For a glTF file that refers to `mesh.bin`, add
  `{"type":"resource","file":"mesh.bin"}` to the same media list. Keep relative paths under the model's
  folder. Only declared task resources and embedded data are used, not external servers.
- For Ludic Assembly, use an `asset-assembly` JSON file. For motion, add its sibling
  `<name>.motion.json` as a resource alongside `<name>.json`.
- For a **trusted** Blender project, run `annotate blend hinge.blend` locally with Blender installed
  (set `BLENDER` to its executable if needed). This runs Blender with automatic scripts disabled and
  writes a GLB beside the source. Use the printed media list, including both files. Prefix both names
  if they are in a subfolder. The preview name includes the source SHA-256; after editing, prepare it
  again and update the resource. The server never runs Blender on a task. Both files go to reviewers;
  to share only the exported geometry, use the GLB alone.
- glTF and GLB support sparse accessors, indexed Draco triangle meshes (`KHR_draco_mesh_compression`)
  and Meshopt buffers (`EXT_meshopt_compression` and `KHR_meshopt_compression`). Instances are individually
  selectable. This is support for compression inside glTF, not standalone `.drc` files.

**Materials and textures.** Use embedded images or list each external image just like a buffer:
`{"type":"resource","file":"textures/enamel.png"}`. For a model in `models/` referencing `textures/enamel.png`,
the resource file is `models/textures/enamel.png`. Use PNG for cutouts and opacity. A missing resource blocks
review rather than silently removing the texture. Blender previews use the materials that Blender exports to GLB.

The glTF view supports metallic-roughness PBR, base color, normal, occlusion and emissive maps, two UV sets,
texture transforms, nearest or bilinear sampling, and unlit materials. Studio lighting stays fixed while you orbit.
FBX uses the corresponding available material maps, not custom shader networks. The GPU uses **depth peeling** for
order-independent transparency. Where surfaces cross, the nearer one changes at the intersection, even
within a single triangle. The renderer composites the nearest eight distinct transparent depth layers
per pixel in front of opaque geometry. Deeper translucent layers are omitted. Coincident surfaces and
depths too close for the device to distinguish may still tie. `OPAQUE` ignores alpha, `MASK` cuts holes at the material threshold, and `BLEND`
keeps partial coverage. A tap through a hole selects what is behind it. For overlapping translucent parts,
tap the front visible surface or choose a deeper object from the list.

**Limits.** This is a review view, not a simulation or final Blender render. Use up to one million triangles,
384 MiB of expanded accessor and compression data, images up to 8192 pixels per side and 64 megapixels
(64 × 1024²) in total. Use browser-decodable images, not GPU-compressed KTX2-only textures.
The offscreen GPU view follows the displayed canvas size and device pixel ratio, up to 4096 pixels per side.
Device memory and texture limits may further restrict large scenes. File changes reopen tasks by hash;
there is no visual diff of a 3D pose.

A saved section has `from` and `to` in seconds (equal for a pose), plus a `target`:
`{"object":"1: hinge","clip":0,"yaw":0.45,"pitch":0.24,"zoom":1}`. The object is the one-based mesh
ordinal and display name, or an empty string for the whole scene. Clip indices start at zero; -1 is
the static pose at time zero. Angles are radians. Targets are relative to that version of the material.

### Reviewing a GLB rig

Open a skinned GLB in a scene task with a sections field. Tap **Rig**, then tap a joint in the overlay or use **Previous**, **Next** or the node list. Select a joint, its incoming bone, a contact, a limit or skin weights. The weight view shows the selected joint’s influence from `JOINTS_0` and `WEIGHTS_0`. Use **Mesh** to return to object selection.

Mark a pose directly, or choose a motion clip, tap **Trace**, and use **Start motion** and **End motion** to capture a trajectory. Select a saved mark to restore its view. Contacts and limits are observations, not automatic collision detection or edits to the rig.

Each section’s `target.rig` records the glTF node, parent (-1 for a root), name, kind and samples. A pose contains one world transform; an interval contains 17 equally spaced transforms including both ends. Each row stores the three XYZ basis columns followed by XYZ translation. Distance and average speed are estimates from the sampled translations, assuming glTF metres; short or curved movements between samples can be missed.

## Parts of a recording

A question of the type `sections` shows the waveform of the task's recording. The person draws sections on it, moves
their edges, listens to each one, and answers the questions in `fields` about it:

```json
{
  "key": "turns",
  "ask": "Who speaks when?",
  "type": "sections",
  "fields": [
    { "key": "who", "ask": "Who speaks?", "type": "choice", "options": [{ "value": "a", "label": "The first voice" }] }
  ]
}
```

- `fields` takes every type but `sections`. Without `fields`, the person only marks.
- Sections are in the first recording of the task. `"media": 2` names another one, counted from 0.
- Sections may overlap. In the annotation they are in the order of their start:
  `"turns": [{ "from": 1.25, "to": 3.9, "values": { "who": "a" }, "written": {} }]`, in seconds.
- The view, the zoom and the marker are kept for each recording, on the person's device only, for the last 200 recordings.
  They come back exactly, also in a window of another size and when another task has the same recording.
- Notes are found in the part on the screen, up to two minutes of it, and nowhere else. Each one is a coloured section
  behind the waveform. They are a help for the eye, not an answer: they are not saved, and low bass, choirs and organs
  are often missed or an octave off. `n` hides them, and `w` changes the look of the waveform.
- Any format that the person's browser can play works. WAV, FLAC and MP3 play everywhere. A recording that is too long for
  the memory of a phone plays without its waveform, and sections can still be marked.

Who moves the view of the waveform:

- **The person**, whenever they scroll, zoom or draw and the marker is not on the screen as they let go. From then on the
  view stays where it is, also while the recording plays. "Marker" at the side brings it back.
- **The recording**, after Play, after a tap that places the marker, and when the marker is on the screen again. While it
  plays, the view glides on before the marker leaves. Paused, it never moves by itself.

On a touch screen, a finger that starts up or down scrolls the page. The waveform has it when it starts sideways, rests for
a moment, holds the edge of a section, is on the overview below or comes with a second finger. Then the page stays still.

## Parts of a video

The same question works for a video, and its annotations have the same form. The person sees the picture, with the waveform
of its sound below it. With `"regions": true`, they can also select a region of the picture for each part:

```json
{
  "key": "faces",
  "ask": "Who can be seen, and when?",
  "type": "sections",
  "regions": true,
  "fields": [{ "key": "who", "ask": "Who is it?", "type": "text" }]
}
```

- A region is a rectangle, in parts of the width and the height of the picture from its top left corner:
  `{ "from": 1.2, "to": 3, "region": { "x": 0.3, "y": 0.4, "width": 0.4, "height": 0.5 }, "values": { "who": "Anna" }, "written": {} }`.
  Multiply by the size of the video to get pixels.
- A region is always optional. A part without `region` is about the whole picture.
- A region stands still for the whole part. For something that moves, mark several short parts. For two things at the same
  time, mark two parts.
- Sections are in the first recording of the task, or in its first video when it has no recording. With `regions`, it is
  always the first video. `"media": 2` names another one.
- The person draws on the picture. If the chosen part is on the screen and has no region yet, it gets this one. Otherwise a new
  part begins there, and needs its end. A region is moved by its middle and its corners, or with the arrow keys, and with
  Shift they change its size. A tap beside it plays and stops.
- The file is played as it is and never converted. MP4 with H.264 plays nearly everywhere.
- Every video plays at once. For an MP4 or MOV file, the server sends the sound alone first, which is a small part of
  the file, so the waveform appears soon, however large the file is. More than about an hour of sound (17 minutes on a
  phone) does not fit into the memory and has no waveform. A WebM file has to be downloaded as a whole for it, so one of
  more than 200 MB (60 MB on a phone) has a timeline without a waveform. A video without sound has none either.

`"media"` of the type `video` in a job without such a question is only shown.

## Step by step

Categories put tasks into groups, and groups into groups. The page shows them as steps, with the progress of each:

```json
{
  "categories": [
    {
      "id": "speech",
      "title": "Speech",
      "intro": "Listen to the whole recording first.",
      "categories": [
        { "id": "turns", "title": "Who speaks" },
        { "id": "words", "title": "What they say" }
      ]
    }
  ]
}
```

A task names its category by the path, as in `"category": "speech/turns"`. The order of the categories is the order of the
work. A job that has categories may also have tasks without one, and those come first.

Tasks of one job can also have `relations`, a list of `{ "kind", "task", "as" }`:

- `after`: the other task has to be annotated first. Until then this one can be seen, and not annotated.
- `part`: this task is a part of the other one.
- `related`: anything else. Say what in `as`, such as `"as": "the same speaker"`.

Write a relation in one of the two tasks. Both show it. A circle of `after`, or of `part`, is a mistake. You can move tasks to
other categories and change relations at any time: that opens no task again.

`annotate tasks <job id>` prints the tasks with their categories, relations and progress. `--category speech` shows one
category, and `--open` only what is left.

## Turn a task off

Give a task `"disabled"` with the reason, and nobody has to annotate it any more:

```json
{ "id": "p042", "disabled": "The photo is too dark", "media": [{ "type": "image", "file": "media/042.jpg" }] }
```

- The page and the app show it with its reason, and refuse an annotation to it.
- It does not count in the progress. `wait`, `annotations`, `label` and new audits leave it out.
- Tasks that come `after` it do not wait for it any more.
- What people said about it stays in the history. Take `disabled` away, and it counts again.
- An audit that picked it keeps an annotation it already has. Without one, that audit cannot be finished: enable the task, or
  make a new audit.
- `annotate check` still reports mistakes in it.

This needs annotate 0.5 wherever the job is used. An older version calls `disabled` a mistake.

## Annotations

`annotate annotations photos` prints a list in the order of the tasks:

```json
[
  {
    "save": "8c1f0e5b7a2d4c36",
    "job": "photos",
    "task": "p041",
    "material": "f2b9c0d4e1a87653",
    "source": "observer",
    "annotator": "a1",
    "at": "2026-12-23T16:20:11.031Z",
    "values": { "problems": [], "caption": "own" },
    "written": { "caption": "A grey heron" },
    "plays": 0,
    "seconds": 6.2,
    "seal": "5b0e7c19a2d84f6630c1e9ab47f2d85e"
  }
]
```

- A `write` option's text is in `written`. What the person says to a `text` question is in `values`.
- An added file is `{ "file": "files/<sha256>.png", "type": "image", "name": "the name it had" }`, a path in the job's
  folder.
- `material` identifies what the person saw.
- `seal` proves that nobody changed the file later. One that does not fit is listed as a mistake and does not count.
- Several people can annotate the same job. Each runs `annotate serve --annotator <name>`, and their annotations stay
  apart and are not shown to each other. `annotate agreement <job>` compares them. `wait` and `status` count a task when anyone has annotated it. Add
  `--annotator <name>` to ask about one person.

## When something changes

- **A person changes their mind.** The new annotation is added beside the old one, and the latest counts.
- **You change a task, a question, the intro, the source or a file.** What people said no longer fits, so the task is open
  again. The person sees what has changed and can start from what they said before. Changing one task leaves the others
  alone. Changing a question opens all of them.
- **You change it back.** The earlier annotation counts again.
- **Something changes while a person is at work.** An annotation for the old version is refused, and the page keeps it as a
  draft for the new one.
- **A file is not the right one.** The page compares every file with its hash before it shows it, and shows nothing if it
  does not fit.

Nothing is ever removed from the history. `annotate history photos p041` prints every annotation to a task, with what the
person saw and what has changed since. `annotate annotations photos --all` prints them for the whole job.

### Which part has changed

When a file has other content, the page compares every part that the person marked, and says what it found, such as "Section
2 (0:01 to 0:03): its region looks different at the top left at 0:01.5" or "the sound is different from 0:04 to 0:04.5".
After "Start from what you had", the comment is beside its section. Parts without a difference are named as well, so the
person can go over those quickly. They always confirm it themselves: nothing is kept for them.

- It works the same for images, recordings and videos. A task without sections is compared as a whole. For a text or an
  option, the page says what it was before.
- It is about what a person sees and hears. A file that was only saved again, smaller or in another format, shows no difference.
- For this, the page keeps small prints of what was annotated in `<job>/prints/`, a few kilobytes each. They are made after
  saving, or when an annotated task is opened that has none.
- It can miss a change that is very small, or that lies between two of the pictures it looks at: 3 to 10 for each part of a
  video, spread evenly. The task is open again all the same, because the file's hash has changed.
- YouTube clips cannot be compared. `annotate history` names only the file, because it takes a browser to look inside.

## Judge what an agent did

```bash
annotate import runs traces/      # every step in these files and folders becomes a task
annotate serve --annotator a1     # people say which steps were right
annotate agreement runs           # how far they agree
```

- **A step** is a tool call with its result, a reply of the model, or a message between agents. With it, the person sees the
  question, the step before and the model's thought, if the trace has one. Each run is a category.
- **The format is seen from the content:** OpenTelemetry (GenAI, as OTLP JSON), LangSmith, Langfuse, chat messages of OpenAI
  and Anthropic, Who&When, and the sessions of Claude Code and Codex.
- **A span with steps inside is no step itself,** so nothing is judged twice. Spans without a model's words or a tool are counted
  and left out.
- **Import again at any time.** Unchanged steps keep their annotations, new steps and runs are added, and whatever you
  changed in `job.json` stays. Nothing is removed.
- **Your own questions:** `--questions questions.json`, with a list like `fields`, or an object with `title`, `intro` and
  `fields`. Without it, the question is "Was this step right?".
- **Fewer steps:** `--steps tool` takes only some kinds (`reply`, `tool`, `message`), and `--limit 100` takes that many by
  chance, the same ones each time.
- **Long texts are cut in the middle,** where the task says how much is missing. Pictures are left out.
- **Traces often hold passwords and private data.** Importing sends nothing anywhere, but `sync` and Git do. Look first, or
  add the folder to `.gitignore`.

### Import Claude Code sessions by themselves

```bash
annotate hook on     # in the project: every session started here is imported when it ends
annotate hook        # is it on, and what came of the latest imports
annotate hook off    # stop. What was imported stays
```

This is off until a person turns it on, for one project at a time. Agents: do not turn it on unless you were asked to.

- **Sessions go to the job `sessions`,** or to another one with `annotate hook on <job>`. Of each session, 20 steps are taken by
  chance. `--limit` and `--steps` change that. A resumed session is imported again when it ends, which can add a few more.
- **Git ignores what is imported,** and so also what people say about it, because of a `.gitignore` in the job's folder.
- **With a remote, it refuses,** because the sessions would go there too. `--share` allows that, and leaves out the
  `.gitignore`. A remote that is only given as `annotate serve --remote` is not seen, and one that you add later gets the
  sessions that are already there.
- **It waits for nothing.** Claude Code closes at once, and the import goes on in the background. A session that was
  killed is not imported. Use `annotate import` for it.
- **It is a `SessionEnd` hook** in `.claude/settings.local.json`, which is only yours. It holds the paths to Node, annotate and
  the project. If one of them moves, run `annotate hook on` again.

## See how far people agree

`annotate agreement <job>` compares every two people on the tasks that both annotated, as the tasks are now:

- **The share** of equal answers, with a 95% margin.
- **Cohen's κ,** which takes out what guessing would give. 0 is no better than guessing, 1 is always the same. When nearly
  every step is right, two people agree 95% of the time without looking, and only κ shows it. If both gave the same answer
  to every task, there is no κ.
- **The tasks they disagree on.** Read those first. Often the question is unclear, and not the people wrong.

With few tasks the margins are wide. Every option of a `flags` question is compared by itself. Texts, files and sections are
not compared. It ends with exit code 3 when no two people annotated the same task. Do not show the result to people who are
still annotating.

## Let a model label, and measure how wrong it is

```bash
annotate label photos    # a model on this computer labels every task
annotate audit photos    # picks about 100 tasks for a person
annotate report photos   # the share of each option, corrected and with a 95% margin
```

- **Nothing leaves the computer.** The model is Apple's own (macOS 27 with Apple Intelligence), or a server on this
  computer such as llama-server, Ollama or LM Studio: `--model http://127.0.0.1:8080`. Other addresses are refused.
- **Labels are not annotations.** They are in `<job>/labels/`, and `annotate annotations` never shows them. Do not use them
  without an audit. In one large study, conclusions drawn from the best models' labels alone were wrong about 31% of the
  time. [PAPERS.md](PAPERS.md) has the source.
- **The person does not see the model's label,** because people tend to agree with it when they do. Do not tell them.
- **The numbers come at the end.** Until then `report` ends with exit code 3. Looking earlier and stopping when they please would make the margins wrong.
- `label` goes on where it stopped. A changed question, intro or model starts a new run, and runs never mix. A task the
  model cannot take in, such as a clip or a recording, is marked as such and never guessed.
- `audit` needs a `choice` question of the whole task. Start with the usual budget of 100. A larger one gives narrower margins.
- The result follows this person's judgment. It is not the truth itself.

## Tasks that are not on this computer

With `--on-demand`, `annotate serve` and `annotate sync` fetch only the jobs and the annotations from the remote. A task is
downloaded when somebody opens it. `annotate download photos p041` gets one, and `annotate download photos` gets all.

The same commands fetch files that are still Git LFS pointers. Only the files asked for are downloaded, `git-lfs` is not
needed, and the sign-in is the one Git already has, or a token in `ANNOTATE_LFS_TOKEN`.

## For scripts

`--json` works with every command except `tasks`, `annotations` and `history`, which always print JSON, and `guide`. Errors go to stderr.

| Exit code | Meaning                                                                                |
| --------- | -------------------------------------------------------------------------------------- |
| 0         | Done                                                                                   |
| 1         | It failed, or `check` found mistakes                                                   |
| 2         | Wrong usage                                                                            |
| 3         | `wait` ran out of time, `report` is not complete, or `agreement` has nobody to compare |
| 4         | A file changed here and in the remote                                                  |

A program can also use the HTTP interface that the page and the Mac app use. [API.md](API.md) describes it.

`serve`, `wait`, `sync` and `download` talk to the remote. `status` and `annotations` read the folder only, unless you add `--sync`.

## Jobs from before version 0.3

They keep working as they are, and their annotations still count. Tasks were called `items` then, and annotations
`answers`: the job key `items`, the folders `items/` and `answers/`, and the command `annotate answers`, which still prints
the old form. New annotations go to `annotations/`, where an older version of annotate does not look for them.
