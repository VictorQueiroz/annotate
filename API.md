# The interface

`annotate serve` offers this over HTTP. The web page and the Mac app use nothing else, so anything they do, a script can
do too. The types are in [src/api.ts](src/api.ts).

`annotate serve --local --port 0 --json` prints one line with the `url`, `port` and `key`. Send the key with every
request:

```bash
curl -H "Authorization: Bearer $KEY" http://localhost:5180/api/v2/overview
```

All addresses start with `/api/v2`. Bodies and replies are JSON.

| Request                                    | What it does                                                                                                                                                      |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET overview`                             | All jobs with their questions, categories and progress, audits, label runs and mistakes in files                                                                  |
| `GET jobs/:job/tasks`                      | One part of the list: `offset`, `limit` (up to 1000), `show=open`, `annotated`, `changed` or `disabled`, `search`, `category`, `audit`                            |
| `GET jobs/:job/first`                      | Where to begin: `{ id, open }`, the first task that can be annotated now. When `open` is false, all are done or wait for another one. Takes `category` or `audit` |
| `GET jobs/:job/tasks/:task`                | Everything needed to annotate a task. `download` gets its files first, `ahead=10` adds the next open ones                                                         |
| `GET jobs/:job/tasks/:task/media/:n`       | A file of the task, counted from 0. Ranges work. With `material=…`, `409` when the task has changed                                                               |
| `GET jobs/:job/tasks/:task/media/:n/sound` | Only the sound of an MP4 or MOV video, as `audio/mp4` and not converted. `204` when it has none, `415` when it cannot be taken out                                |
| `GET jobs/:job/tasks/:task/history`        | Every annotation this annotator gave to it, newest first, with what they saw and what has changed since                                                           |
| `POST jobs/:job/files?name=…`              | Takes an image or a recording as the body, up to 200 MB. Returns what goes into the value of a `files` question                                                   |
| `GET jobs/:job/files/:name`                | A file that a person added                                                                                                                                        |
| `GET jobs/:job/prints/:save`               | `{ parts }`: how each part looked and sounded that an annotation is about, or `null`                                                                              |
| `POST jobs/:job/prints/:save`              | Keeps `{ parts }` for an annotation. The first ones stay. The page makes them, see `src/prints.ts`                                                                |
| `POST annotations`                         | Saves an annotation: `{ save, job, task, material, annotation }`                                                                                                  |
| `POST jobs/:job/download`                  | Downloads `{ tasks: [ids] }` from the remote or Git LFS                                                                                                           |
| `POST jobs/:job/label`                     | Starts a model: `{ model, name, limit, download }`. `DELETE` stops it                                                                                             |
| `POST jobs/:job/audits`                    | Picks tasks to check: `{ budget, question, run }`                                                                                                                 |
| `GET jobs/:job/audits/:audit`              | The report. `complete` is false and there are no numbers until every task is annotated                                                                            |
| `POST refresh`                             | Syncs and looks for new files now                                                                                                                                 |
| `GET events`                               | Server-sent events: `changed`, `saved`, `labelling`, and `alive` every 5 seconds                                                                                  |

## Rules for clients

- **Task ids can hold slashes and spaces.** Encode each one as a single part of the address.
- **Make up `save` once per annotation,** 16 hex digits, and keep the annotation until the reply comes. Sending it again is
  safe: it is stored once.
- **Send back the `material`** that came with the task. It proves which version the person saw.
- **Check every file before you show it.** `files` in a task has the SHA-256 of each one. Do not let anybody annotate a file
  that does not fit.
- **`409` means the request is wrong and stays wrong,** for example because the task has changed. Load the task again, and
  offer the person what they had. For any other error, keep the annotation and send it again.
- **Do not save while `waiting` names a task.** That one comes first.
- **Do not save while `disabled` has a text.** It says why nobody has to annotate the task. `tasks` in the overview does not
  count these.
- When `changed` comes, load again what is on the screen. The number in it only tells versions apart.
- While `syncing` is true, jobs may still be on their way.
- Never show a person what the model said about a task they are checking.

Version 1 of this interface, with items and answers, ended with annotate 0.3.
