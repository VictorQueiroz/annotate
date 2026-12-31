import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Detail, Past } from "../src/api";
import { attachedIn } from "../src/jobs";
import { ask } from "./connection";
import { Attachments, words } from "./fields";

export const historyOf = (d: Pick<Detail, "job" | "id">) =>
  ask<Past[]>("GET", `jobs/${encodeURIComponent(d.job)}/tasks/${encodeURIComponent(d.id)}/history`);
export const when = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** All that the person has said about a task, with what they were asked at that time. */
export function History({ d }: { d: Detail }) {
  const [on, setOn] = useState(false),
    [all, setAll] = useState<Past[] | string>();
  useEffect(() => {
    if (on) historyOf({ job: d.job, id: d.id }).then(setAll, (e: Error) => setAll(e.message));
  }, [on, d.job, d.id, d.given, d.material]);
  if (!d.given) return null;
  return (
    <div className="space-y-2">
      <Button
        variant="ghost"
        className="h-11 w-full text-muted-foreground"
        aria-expanded={on}
        onClick={() => setOn(!on)}
      >
        History ({d.given})
      </Button>
      {on && typeof all === "string" && <p className="text-center text-sm">{all}.</p>}
      {on && Array.isArray(all) && (
        <ol className="space-y-2">
          {all.map((p, n) => {
            const fields = p.seen?.fields ?? [],
              // Without what the person saw, which old annotations do not have, there are only the bare values.
              said = p.seen ? words(fields, p.seen.task, p) : [JSON.stringify(p.values)];
            return (
              <li key={p.save} className="space-y-1 rounded-lg border px-3 py-2 text-sm">
                <p className="flex items-center justify-between text-muted-foreground">
                  {when(p.at)}
                  {p.current ? (
                    n === all.findIndex((x) => x.current) && <Badge variant="outline">Counts</Badge>
                  ) : (
                    <Badge variant="secondary">For an earlier version</Badge>
                  )}
                </p>
                {said.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
                <Attachments job={d.job} all={attachedIn(fields, p)} />
                {p.changes.map((c) => (
                  <p key={c} className="text-muted-foreground">
                    {c}
                  </p>
                ))}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
