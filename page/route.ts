// The address says what is on the screen: #/job is a job's list, #/job/task and #/job/task/audit are a task, and #/+new
// is the introduction. No job can have a "+" in its name. A reload and the back button keep the place.
import { useEffect, useState } from "react";
import { ask } from "./connection";

export const INTRO = "+new";
/** What a list of tasks shows. */
export interface Filter {
  show?: "open" | "changed" | "annotated" | "disabled";
  category?: string;
  search?: string;
}
function read(): { parts: string[]; filter: Filter } {
  const [path, query] = location.hash.slice(1).split("?");
  return {
    parts: path.split("/").slice(1).map(decodeURIComponent),
    filter: Object.fromEntries(new URLSearchParams(query)),
  };
}
export function useRoute() {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const change = () => setRoute(read());
    addEventListener("hashchange", change);
    return () => removeEventListener("hashchange", change);
  }, []);
  return route;
}
const hashOf = (...parts: string[]) => "#" + (["", ...parts.map(encodeURIComponent)].join("/") || "/");
export const go = (...parts: string[]) => (location.hash = hashOf(...parts));

const query = (f: object) =>
  new URLSearchParams(Object.entries(f).filter((e): e is [string, string] => !!e[1])).toString();
/** The filter that each job's list had last, so the way back from a task leads to the same list. */
const lists = new Map<string, Filter>();
const listHash = (job: string, f: Filter) => `${hashOf(job)}${query(f) && `?${query(f)}`}`;
export const goToList = (job: string, f: Filter = lists.get(job) ?? {}) => (location.hash = listHash(job, f));
/** Changes the filter without a new step for the back button. */
export function filterList(job: string, f: Filter) {
  history.replaceState(null, "", listHash(job, f));
  dispatchEvent(new HashChangeEvent("hashchange"));
}
export const keepList = (job: string, f: Filter) => {
  lists.set(job, f);
};

/** Opens the first task that has no annotation, or the first of all. */
export async function begin(job: string, o: { audit?: string; category?: string; onlyOpen?: boolean } = {}) {
  const { onlyOpen, ...scope } = o,
    first = await ask<{ id: string | null; open: boolean }>(
      "GET",
      `jobs/${encodeURIComponent(job)}/first?${query(scope)}`,
    );
  if (first.id && (first.open || !onlyOpen)) go(job, first.id, ...(o.audit ? [o.audit] : []));
  else if (onlyOpen) go();
}
