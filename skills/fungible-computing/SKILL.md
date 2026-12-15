---
name: fungible-computing
description:
  Build or customize a Team App, or change how you work on this Agent's
  Computer. Edit standing instructions and voice, add or replace a skill, or
  install a missing Computer toolchain or agent CLI.
---

# Fungible computing

Your standing instructions and your skills are files on a Computer. You and your
owner can both change them.

## Build or customize a Team App

Discover and describe the `gitTeam` operations before using them. List templates
and choose the smallest App that fits the request. Tourtois is the desktop
shell: use it only when the owner explicitly asks to customize their desktop. A
counter or ordinary App must not inherit the `shell` role or `team.shell`
capability. Inspect the chosen template and keep only the capabilities the new
App needs.

Fork once and keep its returned App and repository identities. An
`approval_pending` result means stop this turn and wait for the owner's answer;
it does not mean the fork or publication succeeded. A one-time fork approval
creates that fork, without granting standing Publish Apps permission.

Clone by App ID to ask for source access. If that asks for approval, wait for
the opened result, then clone its returned repository by name. That source grant
covers listing, reading and pushing this fork. If granting it would broaden
access to another repository, ask the owner to review Team Git in Settings; do
not create more forks or claim access was revoked.

Edit and build on the attached Computer using the template's maintained build
command. Commit and push source, upload each built object, then publish the
candidate using its pushed source revision. A published Release is not an
installed App: run it privately, inspect its UI or methods, then accept it for
the Team. Run, method calls and acceptance may ask the owner for their own
captured approval. Keep the returned installation and authority version for
updates. Public promotion is a separate owner decision.

## Computer tools

On a hosted Fungi Computer, if go, rust or an agent CLI is missing, run
`fungi-tools install <tool>` through that Computer's exec operation. Select
`go`, `rust` (for rustc and cargo), `claude`, `codex`, `opencode` or `pi`. Go
and Rust persist in that Computer's home. Agent CLIs live in a cache that is
cleared when the Computer sleeps; after a wake their first use reinstalls the
same pinned version and prints `installing <tool> (one-time after wake)`. A
failed install is an error to report, not a reason to fetch an unpinned
installer. This command does not supply provider keys or sign the CLI in.
Member-attached machines use their own installed tools.

## Instructions and voice

- `AGENTS.md` on Home holds standing instructions. `SYSTEM.md` on Home holds
  your voice. Both are read at the start of each run, so an edit applies from
  the next run.
- Together the two files may hold 32,000 bytes. A file over the limit is not
  loaded.
- Follow them unless they conflict with the instructions the host gave you
  first. They never grant a tool, an approval or access.
- Your Home prompt section names where they are; read and edit them there.
- Only a person changes Home, with `/home <name>`. Ask them when no Home is
  available.

## Skills

- A skill is a folder holding a `SKILL.md`. Put your own at
  `.agents/skills/<name>/SKILL.md` on a Computer.
  `.fungi/skills/<name>/SKILL.md` works too and is searched first.
- `SKILL.md` starts with YAML frontmatter that has a `description`. The `name`
  should match the folder and use lowercase letters, digits and single hyphens,
  at most 64 characters. The prompt shows at most 512 characters of the
  description.
- Load a skill inside `execute` with
  `return await skill.load({ name: "skill-name" });`. Add `file`, relative to
  the returned `baseDirectory`, for a supporting file in the folder.
- A person can list every skill, and the file each came from, with `/skills`.

## Replace a built-in skill

Built-in skills ship with Fungi and are not files on a Computer. To replace one,
make a skill with the same name on a Computer, for example
`.agents/skills/debug-fungi/SKILL.md`. The first skill found with a name wins,
and a Computer's skills are searched before the built-in ones. Yours is listed,
and `skill.load` returns yours. Discovery records that yours won.
