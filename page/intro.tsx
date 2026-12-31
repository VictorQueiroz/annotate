// Shows what the page can do, with a recording to try it on, and leads to the person's own jobs that use it.
import { AudioLines, History, Images, ListChecks, ListTree, RotateCcw, ShieldCheck, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { JobInfo } from "../src/api";
import type { Field, Said, Task } from "../src/jobs";
import { useAnnotations } from "./connection";
import { Fields } from "./fields";
import type { Loaded } from "./media";
import { begin, go, goToList, INTRO } from "./route";

/** Goes up when there is something new to show to people who have seen the rest. */
const EDITION = "annotate:introduced";
const NOW = "0.3";
const introduced = () => {
  try {
    return localStorage.getItem(EDITION) === NOW;
  } catch {
    return false;
  }
};
function remember() {
  try {
    localStorage.setItem(EDITION, NOW);
  } catch {
    // Without storage it is offered again, which does no harm.
  }
}

/** Offers the introduction on the first page, until the person has opened or closed it. */
export function Offer() {
  const [seen, setSeen] = useState(introduced);
  if (seen) return null;
  return (
    <section aria-label="What is new" className="flex items-start gap-3 rounded-xl border border-primary p-4">
      <AudioLines className="mt-0.5 size-5 shrink-0 text-primary" />
      <div className="min-w-0 flex-1 space-y-3">
        <div>
          <h2 className="font-semibold">New: mark parts of a recording</h2>
          <p className="text-sm text-muted-foreground">
            You can also add your own files, go step by step, and see everything you said before.
          </p>
        </div>
        <Button variant="outline" className="h-11" onClick={() => go(INTRO)}>
          Try it
        </Button>
      </div>
      <Button
        variant="ghost"
        className="-mt-2 -mr-2 size-11"
        aria-label="Close"
        onClick={() => (remember(), setSeen(true))}
      >
        <X />
      </Button>
    </section>
  );
}

/** Three high tones and two low ones, so there is something to tell apart. */
function tones(): Blob {
  const rate = 8000,
    seconds = 6,
    head = new DataView(new ArrayBuffer(44)),
    sound = new Int16Array(rate * seconds);
  for (const [from, to, pitch] of [
    [0.4, 1, 660],
    [1.8, 2.3, 220],
    [2.7, 3.6, 660],
    [4.2, 4.6, 220],
    [5, 5.4, 660],
  ] as const)
    for (let n = Math.round(from * rate); n < to * rate; n++) {
      const t = n / rate,
        // It fades in and out, because a hard edge clicks.
        loud = Math.max(0, Math.min(1, (t - from) / 0.02, (to - t) / 0.15));
      sound[n] = Math.sin(2 * Math.PI * pitch * (t - from)) * loud * 0.5 * 32767;
    }
  const text = (at: number, s: string) => [...s].forEach((c, n) => head.setUint8(at + n, c.charCodeAt(0)));
  text(0, "RIFF");
  head.setUint32(4, 36 + sound.byteLength, true);
  text(8, "WAVEfmt ");
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, rate, true);
  head.setUint32(28, rate * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  text(36, "data");
  head.setUint32(40, sound.byteLength, true);
  return new Blob([head, sound], { type: "audio/wav" });
}
const QUESTION: Field = {
    key: "tones",
    ask: "Where are the tones?",
    type: "sections",
    fields: [
      {
        key: "pitch",
        ask: "What is it?",
        type: "choice",
        options: [
          { value: "high", label: "A high tone" },
          { value: "low", label: "A low tone" },
        ],
      },
    ],
  },
  TASK: Task = { id: "practice", media: [{ type: "audio", file: "tones.wav" }] };
/** The same question as in a real task. What the person says stays on the screen only. */
function Practice() {
  const [file, setFile] = useState<Loaded>(),
    [said, setSaid] = useState<Said>({ values: {}, written: {} });
  useEffect(() => {
    const blob = tones(),
      url = URL.createObjectURL(blob);
    setFile({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, []);
  if (!file) return null;
  return (
    <div className="space-y-3 rounded-xl border p-4">
      <Fields
        fields={[QUESTION]}
        said={said}
        onChange={(c) => setSaid(c.said)}
        around={{ job: "", task: TASK, sound: () => file }}
      />
      <p className="text-sm text-muted-foreground">This one is only for practice. Nothing is saved.</p>
    </div>
  );
}

function Part(props: { icon: ReactNode; title: string; children: ReactNode; to?: [label: string, go: () => void] }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 shrink-0 text-primary [&_svg]:size-5">{props.icon}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <h2 className="font-semibold">{props.title}</h2>
        <p className="text-muted-foreground">{props.children}</p>
        {props.to && (
          <Button variant="outline" className="h-auto min-h-11 text-left whitespace-normal" onClick={props.to[1]}>
            {props.to[0]}
          </Button>
        )}
      </div>
    </li>
  );
}
/** Every question of a job, also those about a section. */
const asks = (type: Field["type"]) => (j: JobInfo) =>
  j.fields.some((f) => f.type === type || f.fields?.some((g) => g.type === type));

export function Intro() {
  const jobs = useAnnotations().overview?.jobs ?? [];
  useEffect(() => {
    remember();
    scrollTo(0, 0);
  }, []);
  /** Leads to the first of the person's own jobs that has it. */
  const link = (
    has: (j: JobInfo) => boolean,
    label: (j: JobInfo) => string,
    to: (j: JobInfo) => unknown,
  ): [string, () => void] | undefined => {
    const job = jobs.find(has);
    return (
      job && [
        label(job),
        () => {
          to(job);
        },
      ]
    );
  };
  const inJob = (j: JobInfo) => `Open “${j.title}”`;
  return (
    <div className="space-y-6 pt-2">
      <h1 className="text-xl font-semibold">What you can do here</h1>
      <ul className="space-y-6">
        <Part
          icon={<AudioLines />}
          title="Mark parts of a recording or a video"
          to={link(asks("sections"), inJob, (j) => begin(j.id))}
        >
          Draw on the waveform to mark a part. Move its edges, listen to it, and say what it is. Try it below. Videos
          work in the same way, and some tasks also let you select a region of the picture.
        </Part>
      </ul>
      <Practice />
      <ul className="space-y-6">
        <Part icon={<Images />} title="Add your own files" to={link(asks("files"), inJob, (j) => begin(j.id))}>
          Where a task asks for it, you can add images and recordings to what you say.
        </Part>
        <Part
          icon={<ListTree />}
          title="Go step by step"
          to={link(
            (j) => j.categories.length > 0,
            (j) => `See the steps of “${j.title}”`,
            (j) => goToList(j.id, {}),
          )}
        >
          Tasks can be in categories, and one can come after another. A task with a lock opens when the one before it is
          done.
        </Part>
        <Part
          icon={<ListChecks />}
          title="Find any task"
          to={link(
            (j) => j.tasks > 0,
            (j) => `All tasks of “${j.title}”`,
            (j) => goToList(j.id, {}),
          )}
        >
          Every job has a list with a search. A cloud marks tasks whose files are downloaded when you open them.
        </Part>
        <Part
          icon={<History />}
          title="Look back"
          to={link(
            (j) => j.annotated > 0,
            (j) => `What you annotated in “${j.title}”`,
            (j) => goToList(j.id, { show: "annotated" }),
          )}
        >
          Nothing you say is overwritten. The history at the end of a task has all of it, with what you were asked then.
        </Part>
        <Part
          icon={<RotateCcw />}
          title="See what has changed"
          to={link(
            (j) => j.changed > 0,
            (j) => `Changed tasks of “${j.title}”`,
            (j) => goToList(j.id, { show: "changed" }),
          )}
        >
          When a question or a file changes, the task opens again and says what is different. You can start from what
          you said before.
        </Part>
        <Part icon={<ShieldCheck />} title="Judge the right thing">
          Each image and recording in a task is checked before you see it. If somebody replaced it, it is not shown.
        </Part>
      </ul>
      <Button className="h-12 w-full text-base" onClick={() => go()}>
        To the jobs
      </Button>
    </div>
  );
}
