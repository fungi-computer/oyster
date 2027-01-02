---
name: use-execute
description:
  Compose execute calls that find tools, combine them, work with files and
  handle waits and refusals. Use before a task with several steps, or when you
  are not sure which tool does a job.
---

# Use execute

`execute` runs JavaScript in a sandbox. Your tools are inside it, under `env`.

## Find the tool

1. `await forage.search({ query: "file" })` with one short keyword, or
   `forage.list` to page through everything.
2. `await forage.describe({ path })` shows the inputs. Describe an operation
   before its first call.
3. Call it by its exact path: `await env.<path>({ ... })`.

If discovery does not return it, you do not have it. Say so.

## Compose

- Each call is a fresh sandbox. Save what the next call needs to a file.
- Return what you need to see.
- Do related steps in one call, and run independent reads together with
  `Promise.all`.
- Read files inside `execute` through the Computer's `files.list` and
  `files.read`. A Computer name with dashes is spelled with underscores.
- For text you write or edit yourself, use the direct `apply_patch` tool outside
  `execute`.
- Programs you run on a Computer, including git clone, builds, ffmpeg, scripts
  and touch, may create and change files normally under the permissions and
  approvals for those commands.
- Keep large bytes out of your results. Tools that make files take a path on a
  Computer; look at a saved image with `images.view`.

## Waits and refusals

- A result with `refused: true` is a typed refusal. Read its `reason`.
- `approval_pending` means the write has not run. End your turn or do other
  work; do not call it again.
- Check `status`, `exitCode` and `stderr` before you call a command a success.

For time and output limits, load `debug-fungi` and read its `REFERENCE.md`.
