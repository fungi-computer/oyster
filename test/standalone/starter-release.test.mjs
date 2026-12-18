import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { URL } from "node:url";
import {
  starterRelease,
  starterReleaseDirectory,
} from "./starter-release.fixture.mjs";

/** A checkout whose Tourtois package.json the recipe can read at HEAD. */
async function checkout() {
  const repository = await mkdtemp(join(tmpdir(), "starter-release-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  git("init", "-q");
  const manifest = join(repository, "apps/tourtois/package.json");
  await mkdir(dirname(manifest), { recursive: true });
  await writeFile(
    manifest,
    await readFile(
      new URL("../../../../apps/tourtois/package.json", import.meta.url),
      "utf8",
    ),
  );
  git("add", ".");
  git(
    "-c",
    "user.name=proof",
    "-c",
    "user.email=proof@example.test",
    "commit",
    "-qm",
    "tourtois",
  );
  return { repository, revision: git("rev-parse", "HEAD") };
}

/** A stand-in for packRelease that records each pack it makes. */
function packer() {
  const packed = [];
  const pack = async ({ sourceRevision, outDirectory }) => {
    packed.push(sourceRevision);
    await mkdir(outDirectory, { recursive: true });
    await writeFile(
      join(outDirectory, "release.json"),
      JSON.stringify({ artifact: { provenance: { sourceRevision } } }),
    );
  };
  return { pack, packed };
}

test("packs a starter App once per revision and shares the pack", async () => {
  const { repository, revision } = await checkout();
  try {
    const { pack, packed } = packer();
    const first = await starterRelease({
      repository,
      installationId: "tourtois",
      revision,
      pack,
    });
    const second = await starterRelease({
      repository,
      installationId: "tourtois",
      revision,
      pack,
    });
    assert.equal(first, second);
    assert.equal(
      first,
      starterReleaseDirectory(repository, revision, "tourtois"),
    );
    assert.deepEqual(packed, [`git:${revision}`]);
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
});

test("never reuses a pack built from another revision", async () => {
  const { repository, revision } = await checkout();
  try {
    const directory = starterReleaseDirectory(repository, revision, "tourtois");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "release.json"),
      JSON.stringify({
        artifact: { provenance: { sourceRevision: `git:${"0".repeat(40)}` } },
      }),
    );
    const { pack, packed } = packer();
    const used = await starterRelease({
      repository,
      installationId: "tourtois",
      revision,
      pack,
    });
    assert.deepEqual(packed, [`git:${revision}`]);
    const release = JSON.parse(
      await readFile(join(used, "release.json"), "utf8"),
    );
    assert.equal(release.artifact.provenance.sourceRevision, `git:${revision}`);
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
});

test("two proofs packing the same App at once keep one whole pack", async () => {
  const { repository, revision } = await checkout();
  try {
    const { pack, packed } = packer();
    const [a, b] = await Promise.all(
      [1, 2].map(() =>
        starterRelease({
          repository,
          installationId: "tourtois",
          revision,
          pack,
        }),
      ),
    );
    assert.equal(a, b);
    assert.equal(packed.length, 2);
    const left = execFileSync("ls", [join(a, "..")], { encoding: "utf8" })
      .trim()
      .split("\n");
    assert.deepEqual(left, ["tourtois"], "no half-written pack is left");
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
});
