# Oyster by Fungi

**A desktop of AI Apps you run yourself.** Oyster gives you and your AI agents a
git platform, a terminal, an editor, workflows and image generation, on your own
computer or your own Cloudflare account.

![The Oyster desktop for a Team called Fernwood Garden Co.: Grove with a planting-plan conversation, a Prints wall of photographs, Inkcap editing garden.ts and Shed's terminal, tiled together](docs/media/readme-desktop-1280.png)

## Why you'd want it

- **One command to try it.** `npx @fungi.computer/oyster try` starts a desktop
  on your laptop, no Cloudflare account needed.
- **Your agents use your Apps.** Every installed App becomes something a coding
  agent can call over MCP, and people open the same Apps in the browser.
- **Safe by construction.** Every App is built from an exact git commit and runs
  in its own sandbox with its own database; you choose which version is live.
- **A starter set that works together.** Bonsai for git, Grove for agent
  conversations, Shed for a terminal, Inkcap for editing, Trellis for workflows
  and Prints for images.
- **Yours to change.** Every App is a template you can fork and install beside
  the original.

## Quick start

With Node 24.2 or newer and Git installed, run:

```sh
npx @fungi.computer/oyster try
```

Open the sign-in link it gives you. The desktop starts at
`http://127.0.0.1:8787` with a Hello App, then builds the other starter Apps in
the background. Press Ctrl-C to stop. Run the same command inside `my-oyster` to
restart.

The `my-oyster` directory it creates holds `worker.ts`, which is the whole
Oyster. A TypeScript host of it uses `lib: ["ES2024", "ESNext.Disposable"]`,
`types: ["@cloudflare/workers-types/experimental"]` and `skipLibCheck: true`:

```ts title="worker.ts"
export * from "@fungi.computer/oyster/standalone";
export { default } from "@fungi.computer/oyster/standalone";
```

## Common tasks

### Run a trial on another port

Use `npx @fungi.computer/oyster try <new folder> --port 8788`. An Oyster keeps
the port it was made on. Add `--no-open` if you want to open the browser
yourself. [Local trial details](#local-trial-details) explain where your files
and logs live.

### Put it on your Cloudflare account

Follow [Deploy to Cloudflare](#deploy-to-cloudflare). The trial already contains
the Worker and its binding configuration.

### Connect a coding agent

[Create a named key and add the MCP endpoint](#connect-your-agents). Each
installed App becomes something the agent can call.

### Recover a broken App

Open `/recovery` and sign in as the owner. [Recovery](#recover-an-app) works
without loading the App or desktop, and explains when rollback is available.

### Build a smaller host

Start with [`createOysterWorker`](#build-your-own-host) if you want the App host
without the full desktop, Computer and git setup.

<details>
<summary>See the desktop at phone width</summary>

![The Oyster desktop on a phone in the light theme: Grove open as a full-screen sheet with a planting-plan conversation](docs/media/readme-desktop-390.png)

</details>

## Reference

### Overview

Fungi is an open-source workspace for AI agents: Apps that people and agents
both use, Computers that keep their files, and permissions the system checks.

Oyster is the open-source part of Fungi that you run yourself. Hosted Fungi, at
[fungi.computer](https://fungi.computer/), adds Teams and billing; it is
invite-only for now.

Oyster by Fungi is a desktop of Apps you run yourself: a git platform, agents, a
terminal, an editor, workflows and image generation. People open the Apps in a
browser, and agents call the same Apps over MCP. Every App is built from an
exact git commit and runs in its own sandbox with its own database, and you
choose which version is live.

![The Oyster desktop in the light theme with Grove, Prints, Inkcap and Shed tiled](https://raw.githubusercontent.com/fungi-computer/oyster/main/docs/media/desktop-light.png)

There are three ways in, from least to most code:

1. **Try it** on your computer with one command.
2. **Deploy it** to your Cloudflare account. The whole Oyster is a two-line
   Worker.
3. **Build your own host** with `createOysterWorker` when you want only part of
   it.

## Local trial details

No Cloudflare account, Docker or payment. You need Node 24.2 or newer and Git.

```sh
npx @fungi.computer/oyster try
```

Update it later with `npx @fungi.computer/oyster@latest try my-oyster`. `try`
writes the project's own files once, when it makes the folder, and never changes
them again; what it runs with lives in `.oyster/runtime`. If you clear the
package cache, run `npm install` in the project before you deploy from it.

That creates `./my-oyster`, starts Oyster at `http://127.0.0.1:8787`, builds the
Tourtois desktop from its public source, installs a one-page Hello App and opens
your browser through a one-time sign-in link. You land on the desktop with Hello
in the launcher; the page it opens reads **Hello from my first Oyster App**.
Hello and Tourtois prepare while Oyster starts. Progress shows each App
separately and reports how long startup took. If you sign in while the desktop
is still being installed, the page shows its progress and opens the desktop when
it is ready.

Once the desktop is up, `try` keeps building the other starter Apps from their
public sources in the background, two at a time, and prints a line for each:
Settings, Grove, Prints, Inkcap, Trellis and Bonsai run their App interfaces and
Workers on your computer. Agents need a configured model provider; image
generation in Prints needs a deployed Oyster with Workers AI. Oyster also starts
a local Computer on the trial’s `computer/` folder, so Shed can run commands. If
the local Computer cannot start, Shed cannot run them. Running `try` again
leaves installed Apps untouched. When an installed desktop update is ready, the
running desktop offers **New version available · Reload**. It switches to that
Release when you choose Reload.

The owner key is readable through `my-oyster/.oyster-owner` and never printed.
Private trial files live under `~/.config/fungi/oyster-trials/`; the project
keeps links to them so every trial’s Computer stays outside that storage. Press
Ctrl-C to stop, and run the same command again in `my-oyster` to restart.
`--port <number>` picks the port for a new Oyster; one with saved data stays on
its own. No option of `try` deletes data:
`npx @fungi.computer/oyster reset my-oyster` does, after it lists what goes and
you confirm. `npx @fungi.computer/oyster backup my-oyster` saves a stopped trial
in one file, and `npx @fungi.computer/oyster restore <file> <new folder>` makes
an Oyster from it; the
[backup guide](https://docs.fungi.computer/guides/back-up-and-restore/) says
what the file holds. Whoever has that file has your Oyster. `--no-open` keeps
the browser closed, and `--verbose` streams the server logs that otherwise go to
`my-oyster/.oyster/`.

`try` makes a project with `package.json`, the package's example `worker.ts` and
`wrangler.jsonc`. It reuses Oyster, Wrangler and the build tool already fetched
with the CLI. The local trial runs Oyster’s shipped Worker with the project’s
bindings and storage, with its debugger disabled. The trial’s credentials and
local stores are hidden from its Computer. It then builds Tourtois, packs the
Hello App with `packRelease` and installs it with `installRelease`. The Hello
source stays in `my-oyster/hello-app` as a git repository you can edit.

Local trials build starter Apps on your machine instead of on an Oyster
Computer. The
[short quick start](https://docs.fungi.computer/oyster-quickstart/) walks the
same path; the
[agent quick start](https://docs.fungi.computer/oyster/agent-quickstart/) adds
MCP and deployment.

## What you get

Deploying Oyster and running `npx @fungi.computer/oyster install-apps` installs
eight Apps. Each lives in its own repository under
[github.com/fungi-computer](https://github.com/fungi-computer), and each
installed App is also a template your agents can fork and rebuild.

- [Tourtois](https://github.com/fungi-computer/tourtois) is the desktop: a
  launcher, tiled or floating windows, menus and settings.
- [Bonsai](https://github.com/fungi-computer/bonsai) hosts git repositories.
  Each agent pushes to its own fork with ordinary `git`, and the network graph
  shows the forks folding back into main.
- [Grove](https://github.com/fungi-computer/grove) holds conversations with
  agents that call every installed App as code.
- [Shed](https://github.com/fungi-computer/shed) opens a terminal on the
  Computer, with its ports and processes.
- [Inkcap](https://github.com/fungi-computer/inkcap) edits the Computer's files.
- [Trellis](https://github.com/fungi-computer/trellis) runs typed graphs of App
  methods on Cloudflare Workflows, started by a push, a webhook or a schedule.
- [Prints](https://github.com/fungi-computer/prints) generates images and video
  with Workers AI.
- [Settings](https://github.com/fungi-computer/terrarium) shows and changes what
  your Apps may do, and holds your model keys, connections and Computers. Its
  repository is called Terrarium.

<table>
  <tr>
    <td width="50%"><img alt="Bonsai: the koi-pond network graph with one lane per agent fork, who is working now and the recent activity feed" src="https://raw.githubusercontent.com/fungi-computer/oyster/main/docs/media/bonsai-koi-pond.png"><br><b>Bonsai</b>: a repository three agents build together</td>
    <td width="50%"><img alt="Grove with the Gardener agent: a finished planting-plan conversation beside its conversation list" src="https://raw.githubusercontent.com/fungi-computer/oyster/main/docs/media/grove-conversation.png"><br><b>Grove</b>: talk to your agents</td>
  </tr>
  <tr>
    <td width="50%"><img alt="Trellis: a Check each change workflow read left to right, from Workflow input through Bonsai and Shed steps back to a Bonsai report" src="https://raw.githubusercontent.com/fungi-computer/oyster/main/docs/media/workflows-editor.png"><br><b>Trellis</b>: a graph of App methods</td>
    <td width="50%"><img alt="Prints: a wall of photographs with a folder tree and the prompt bar" src="https://raw.githubusercontent.com/fungi-computer/oyster/main/docs/media/prints-gallery.png"><br><b>Prints</b>: images and video from Workers AI</td>
  </tr>
</table>

## Deploy to Cloudflare

You need a Cloudflare account on Workers Paid with Containers, Artifacts,
Workers AI, Workflows and Browser Rendering enabled; Docker, which Wrangler uses
to build the Computer's image; and Node 24.2 or newer and Git. Not sure it fits?
[Is Oyster for you?](https://docs.fungi.computer/is-oyster-for-you/) compares it
with Cloudflare Workers Builds.

The project `try` made is ready to deploy. Its `worker.ts` is the whole Oyster:

```ts title="worker.ts"
export * from "@fungi.computer/oyster/standalone";
export { default } from "@fungi.computer/oyster/standalone";
```

Its `wrangler.jsonc` declares every binding: the `oyster-releases` R2 bucket,
the `oyster` Artifacts namespace, the Computer's container from
`@fungi.computer/computer`, and Browser Rendering for UI boot checks and the
Agents' browser. From `my-oyster`:

```sh
npx wrangler login
npx wrangler r2 bucket create oyster-releases
export OYSTER_URL=https://oyster.<your-subdomain>.workers.dev
npx wrangler deploy --var OYSTER_ORIGIN:$OYSTER_URL
printf '%s' "$(cat .oyster-owner)" | npx wrangler secret put OYSTER_OWNER_KEY
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' |
  npx wrangler secret put OYSTER_CREDENTIAL_KEY
export OYSTER_OWNER_KEY=$(cat .oyster-owner)
npx @fungi.computer/oyster install-apps
```

Your workers.dev subdomain is on the Workers & Pages overview in the Cloudflare
dashboard. `OYSTER_CREDENTIAL_KEY` seals the model API keys you add in Settings
and the webhook, subscription and Discord reply secrets Oyster stores; without
it those features refuse as unavailable. Keep a copy, because losing it makes
those secrets unreadable. Set `OYSTER_ORIGIN` in `wrangler.jsonc` before you
deploy again, since every deploy replaces the Worker's variables. Choose the
address you want to keep: an Oyster cannot move to another one yet. Before you
deploy a new version, run `npx @fungi.computer/oyster stop-computers`; a deploy
ends running Computers and loses what they have not saved.

The first `install-apps` takes about 15 to 20 minutes, mostly building the eight
Apps on your Computer, up to two at a time (`--concurrency 1-3` changes that).
It prints a line per step and a timing table, and ends with
`Installed 8 Apps; failed 0`. When the builds finish it shows what built, what
failed and why, and the permissions the Apps ask for, then asks you to confirm
once; nothing installs before you answer, and `--yes` confirms without asking
(required without a terminal). That gives the starter Apps their permissions;
Apps you add yourself still ask. Open `$OYSTER_URL/login`, sign in with the
owner key, and your Oyster opens on the Tourtois desktop. Run `install-apps`
again to update the Apps; a replaced Release keeps each App's data.

Starting without `try`, deploying with an API token, upgrading, tearing down and
the celld trial are in the [API reference](docs/api/README.md) under "Deploy and
operate", and in the
[guide to running your own Oyster](https://docs.fungi.computer/guides/run-your-own-oyster/).

## Connect your agents

People and agents `clone`, `fetch` and `push` App repositories with ordinary
`git` at `/git/<installation>/<repo>.git`, and call every installed App through
one MCP endpoint at `/mcp`. Give each agent its own key; Oyster shows it once:

```sh
curl -s -X POST -H "Authorization: Bearer $OYSTER_OWNER_KEY" \
  -H 'content-type: application/json' \
  -d '{"name":"morel","grants":[{"capability":"apps.use","targets":{"kind":"all"}}]}' \
  $OYSTER_URL/api/keys
claude mcp add --transport http oyster "$OYSTER_URL/mcp" \
  --header "Authorization: Bearer <the oyk_ key from the answer>"
```

Each App's methods appear as `env.<APP>` in one `execute` tool, for example
`env.BONSAI.repos.list({})`. This key can read and write every App, including
Apps installed later, without asking each time. Anyone holding it can act as the
owner in those Apps, and revoking it stops it at once.

To have a coding agent set up Oyster for you, paste this prompt:

```text
Set up Oyster for me. Install it from npm as @fungi.computer/oyster and follow
https://github.com/fungi-computer/oyster/blob/main/docs/site/agent-quickstart.mdx
step by step. Run each command exactly as written, compare its output with the
expected output, and use the "If it fails" notes before improvising. Stop
after step 3. Ask me before you connect MCP or deploy anything.
```

## Build your own host

`@fungi.computer/oyster/workers` is the layer under the whole Oyster: one owner,
Apps installed from Releases, each App's backend in its own Durable Object with
SQLite, and the MCP endpoint. It has no git, Computer, Agents or Workflows.

```ts title="worker.ts"
import { createOysterWorker } from "@fungi.computer/oyster/workers";

export {
  OysterBinding,
  OysterInstallationExecutor,
  OysterInstance,
  OysterMcp,
  OysterRegistry,
} from "@fungi.computer/oyster/workers";

export default createOysterWorker({
  guestLimits: { cpuMs: 250, subRequests: 10 },
});
```

Its Wrangler config needs a `LOADER` Worker Loader, a `RELEASES` R2 bucket, the
`REGISTRY`, `INSTANCES` and `MCP` Durable Objects (SQLite classes
`OysterRegistry`, `OysterInstance` and `OysterMcp`), and the `OYSTER_OWNER_KEY`
and `OYSTER_ORIGIN` variables. `guestLimits` is optional; without it each App
call gets 1,000 ms of CPU and 50 subrequests.

Install an App Release that `packRelease` produced with the `oyster` command:

```sh
npx @fungi.computer/oyster install ./notes-release --installation-id notes
```

It lists what the App asks for and asks you to confirm once. Several Releases
may be given, and then one list covers them all. Add `--yes` to confirm without
asking; a run with no terminal and no `--yes` installs nothing. Successful
installs print a short `Installed <id>.` summary. Add `--json` for the complete
installation record on stdout (one JSON object per Release); progress stays on
stderr.

When you need more, add one layer at a time:

- `@fungi.computer/oyster/workers-git`: `oysterGitRoot` adds the git door, keys,
  webhooks and Agents.
- `@fungi.computer/oyster/pack`: `packRelease` and `installRelease` build an App
  from an exact commit and install it over HTTP.
- `@fungi.computer/oyster/host`: `createOyster(host)` is the same server over
  your own adapters, for a host that is not a Worker. Behind a proxy, set the
  host's `publicOrigin` to your public address, or the proxy's own address will
  be the only origin it accepts changes from.

The [API reference](docs/api/README.md) explains each layer and the parts they
are made of.

## How it works

| Piece             | Owns                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------- |
| Router            | One declared route table: sign-in, App pages and methods, owner routes, `/mcp`.           |
| `OysterRegistry`  | The installation list: which Release each installation runs.                              |
| R2                | Release artifacts, stored by their SHA-256 digest and verified before install.            |
| App Instance      | One Durable Object per installation: lifecycle, owner state and the backend facet.        |
| Backend facet     | The App's own code and SQLite database, loaded through the Worker Loader.                 |
| git door          | Smart-HTTP `clone`, `fetch` and `push`, admitted per key and forwarded to Artifacts.      |
| Tourtois          | The trusted shell: launcher, windows, menus and settings, rendered as the top-level page. |
| Platform bindings | Workflows, Computers, Agents and Workers AI, offered only to Apps that declare them.      |

![Oyster architecture: one Worker routes browsers, git clients and MCP agents to a registry, per-App Durable Objects, the git door and the Tourtois home, over R2, Artifacts and platform bindings](https://raw.githubusercontent.com/fungi-computer/oyster/main/docs/media/architecture.png)

An App's UI runs in a sandboxed frame under a deny-by-default Content Security
Policy. Its backend has no ambient network access and receives only the bindings
its Release declares, checked again on every request. Agent writes need
approval, and each agent's own key attributes every push and call. Oyster is
owner-only: a browser signs in only with the owner key, and named keys sign in
only by header, for MCP, git and the API. The same Worker runs on Cloudflare
Workers and on celld, a Workers-compatible runtime you can host yourself.

App permissions are decided by the same code on Oyster and on hosted Fungi. On
Oyster the owner approves them. On hosted Fungi a Team owner or admin approves;
a member can install an App but not approve it, and gets `not_approver`.

## Install

```sh
npm install @fungi.computer/oyster react react-dom
```

Oyster is ESM only and runs on Node 24.2 or newer, Cloudflare Workers and celld.
React and React DOM 18.3 or 19.2 are peer dependencies; the host renders its
pages with them. Add Wrangler as a dev dependency to run or deploy a Worker.

Apps created with `create-fungi-app` and published App repositories receive
Oyster's library peer declarations during release preparation.

`npx @fungi.computer/oyster try` and its standalone Worker compile in the
optional SDK peers. A project that imports Oyster as a library installs the
packages Oyster's entries import, because they are optional peers
(`peerDependenciesMeta` marks each one optional, so npm, pnpm and Bun leave them
out of a plain install):

<!-- oyster-library-peers:start -->

The README published to npm lists the full install command here. The optional
peers in the published `package.json` are the same packages.

<!-- oyster-library-peers:end -->

When one is missing, Node stops with
`Cannot find package '<name>' imported from .../@fungi.computer/oyster/...`
(Wrangler says `Could not resolve "<name>"`); install that package at the
version Oyster lists. Oyster includes the standalone host's Computer image
context.

## Examples

- `examples/standalone` ships in the package: the whole Oyster that `try` and
  the deploy steps use, with `wrangler.jsonc` for Cloudflare and
  `wrangler.celld.jsonc` for celld.
- [`examples/notes-app`](https://github.com/fungi-computer/oyster/tree/main/examples/notes-app)
  is a full App: UI, backend methods and SQLite. Copy it to start an App with a
  backend.
- The [API reference](docs/api/README.md) shows how to pack the Notes App and
  how to drive one App Instance in memory.

## API reference

Start with the highest layer that fits: `standalone`, then `workers` or
`workers-git`, then `host`. The [API reference](docs/api/README.md) covers those
hosts, the building blocks they are made of, operating a deployed Oyster, and
the low-level Instance, invocation and git ports. Most of the package's other
entry points are parts that the standalone host and the Fungi Hub assemble; you
do not need them to run Oyster.

The [Git host API](docs/api/workers-git.md) carries an optional
`canonicalWrite: true` on push questions. This is trusted host-only authority,
not an Agent request option. Fungi's Hub supplies it only after checking current
owner consent for the exact selected repository. Never copy it from a caller's
question; omitting it preserves the App's ordinary push policy.

## Recover an App

Open `/recovery` on your Oyster and sign in as its owner. This host-owned page
and its forms load no App, Shell or page assets, so they remain usable when the
selected App or home Shell cannot load. The page shows the current Release and
the prior confirmed activation, including its recorded UI-check outcome.
`not_checked` is not a passing UI check.

Rollback becomes available once an App has had a new version confirmed after an
Oyster upgrade: the first such version records the starting point, and the next
one gives you a version to return to. Until then the page says there is no
earlier version.

The installation owner retains its latest two distinct confirmed activations,
independently of expiring request receipts. Rollback chooses the prior
activation; if a newer selection never completed, it chooses the latest
confirmed one. The target must still belong to this App, Instance, host scope
and store incarnation. The owner selects the Release, not the browser.

**Roll back** submits a fresh, idempotent installation command fenced by the
displayed authority version and store generation. Admission is not completion:
the redirected observation reports the retained request state; refresh it to see
settlement. Normal artifact verification, permissions and Instance schema checks
still apply. Nothing rolls back automatically.

Rollback preserves the Instance and uses **current App data**. It does not
restore old data, undo completed external effects or provide a state-schema
migration. The owner API is `GET /api/installations/:installationId/recovery`
and `POST /api/installations/:installationId/rollback`; the POST takes only
`authorityVersion` and `storeGeneration`, with an `Idempotency-Key` header.
These routes reject App-mediated and cross-origin browser requests.

### Try disposable App data

On a native host with App-facet cloning, **Open test copy** snapshots the
enabled App's current data into one disposable sibling. It is not another
Installation or product Instance. Its page uses the selected Release's ordinary
sandboxed App UI and backend/method transports, without loading the editable
Shell. Creating and discarding the copy still work when App and Shell assets
cannot load; interacting with its App UI naturally needs that UI's assets.

The copy has no live bindings, Computer, capabilities or outbound network. Its
SQLite changes never promote into the live App. It expires after five minutes,
without renewal on retry, and **Discard test copy** retires it sooner. Selection
or store changes, installation revocation and deletion also retire it. This is
not a backup, data restoration, schema migration or reversal of external
effects. Hosts without the native copy service report it unavailable; rollback
does not depend on that service.

Owner-direct, same-origin forms use `POST /recovery/:installationId/test-copy`
and `POST /recovery/:installationId/test-copy/:copyId/discard`, fenced by
`authorityVersion` and `storeGeneration`. Creation takes a `requestId`; discard
names the host-minted `copyId`. Those identities are separate: replaying an old
creation request cannot revive a retired resource or let its delayed discard
retire a later copy. The latest request receipt is retained, not an unbounded
request history. The copy page is `GET` at that copy's path; its sibling
`PUT .../backend` and `POST .../methods/:name` doors retain current owner and
selection admission. No Release or lifetime is caller-selectable.

## Limits and errors

An App's backend gets 1,000 ms of CPU and 50 subrequests per call unless the
host sets `guestLimits`. One git request carries at most 64 MiB. Typed
`AppInstanceError` codes distinguish stale authority, mismatched identity,
inactive or deleted state and unsupported schema changes; the host decides their
HTTP presentation. Deleting an App purges its data and leaves a tombstone.

## Part of Fungi

[Fungi](https://fungi.computer/) runs AI Agents on their own Computers, inside
Teams that share Agents, Computers, Apps and a bill. Oyster is its App host,
released on its own. It is built from other Fungi packages, each MIT-licensed,
in its own repository at `github.com/fungi-computer/<name>` and usable without
the rest, among them [Agar](https://github.com/fungi-computer/agar) (the App
contract), [Puffball](https://github.com/fungi-computer/puffball) (Releases),
[Shiitake](https://github.com/fungi-computer/shiitake) (Agent conversations),
[Mycelium](https://github.com/fungi-computer/mycelium) (the MCP `execute` tool),
[Burrow](https://github.com/fungi-computer/burrow) (git on Artifacts),
[Ear Tag](https://github.com/fungi-computer/ear-tag) (keys) and
[Caps](https://github.com/fungi-computer/caps) (the interface). The
[package directory](https://docs.fungi.computer/reference/packages/) lists them
all.

## Package build

The workspace build emits the trial Worker; `pnpm pack` rebuilds it before
staging. Both call the same Wrangler producer. The artifact is
`dist/standalone/prebuilt/worker.js`, with its adjacent `worker.js.map` for
source locations. The map retains names and coordinates, without duplicating
every dependency source file in the download. `try` starts this file with
bundling disabled, using the project's configuration for bindings and local
storage. The `./standalone` library export remains the composable Worker entry;
`examples/standalone/worker.ts` and its Wrangler config remain the source-based
deployment example. No Worker build runs on a trial restart.

## Contribute and license

Oyster is developed inside Fungi's workspace and released to its own repository
with its history. There, `pnpm --filter @fungi.computer/oyster test` runs the
lifecycle checks, and `test:standalone` and `test:standalone:celld` run a real
Oyster under workerd and celld, install the Notes App and drive its UI in a
browser. Oyster is MIT-licensed; see [`LICENSE`](LICENSE).
