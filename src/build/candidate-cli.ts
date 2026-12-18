import { z } from "zod";
import { uploadCandidateObject } from "./candidate-upload.js";
import { BootGateError, bootFailureSchema } from "../boot-gate.js";
import * as Schema from "effect/Schema";
import { releaseSchema } from "@fungi.computer/puffball/effect";
import { readFile } from "node:fs/promises";
import { candidateFailureDiagnostic } from "./candidate-diagnostic.js";
import {
  candidateManifestObjects,
  teamAppCandidateManifestSchema,
} from "../build-contract.js";
import {
  buildTeamCandidate,
  candidateBuildLog,
  teamCandidateConfigurationSchema,
  teamCandidateLayout,
  TeamCandidateBuildError,
} from "./candidate-builder.js";

/** Objects in flight at once; each is read from disk only while it uploads. */
const uploadConcurrency = 4;

/** Report bounded diagnostics to the host's build output. */
function reportFailure(cause: unknown) {
  const diagnostic = candidateFailureDiagnostic(cause);
  process.stderr.write(`Team App source/build failed: ${diagnostic}\n`);
  process.stderr.write(
    `${JSON.stringify({
      source: "oyster-candidate-builder",
      failureKind: cause instanceof Error ? "Error" : "NonErrorThrown",
      diagnostic,
    })}\n`,
  );
}

const [configuration, repositoryPath, outputPath] = process.argv.slice(2);
if (!configuration || !repositoryPath || !outputPath)
  throw new Error(
    "Usage: team-candidate-builder CONFIG_BASE64 REPOSITORY OUTPUT_DIRECTORY",
  );
try {
  const { uploadGrant, ...config } = Schema.decodeUnknownSync(
    Schema.Struct({
      ...teamCandidateConfigurationSchema.fields,
      uploadGrant: Schema.String,
    }),
    { onExcessProperty: "error" },
  )(JSON.parse(Buffer.from(configuration, "base64url").toString("utf8")));
  const { phases, ...artifact } = await buildTeamCandidate({
    configuration: config,
    repositoryPath,
    outputPath,
    // Computer scratch survives captured snapshot cleanup, without a global or durable Workspace store.
    packageStoreDirectory: "/var/tmp/fungi-app-package-store",
    onOutput: candidateBuildLog((bytes) => {
      process.stderr.write(bytes);
    }),
  });
  const reportUrl = process.env.TEAM_BUILD_REPORT;
  if (!reportUrl) throw new TeamCandidateBuildError("report_failed");
  const layout = teamCandidateLayout(outputPath);
  const manifestBytes = await readFile(layout.manifest);
  const manifest = Schema.decodeUnknownSync(
    Schema.fromJsonString(teamAppCandidateManifestSchema),
  )(new TextDecoder().decode(manifestBytes));
  // Every object first, each streamed alone; the manifest only names them.
  const uploadStarted = performance.now();
  const pending = [...candidateManifestObjects(manifest.output)];
  const put = async (object: (typeof pending)[number]) => {
    const body = await readFile(layout.object(object.digest));
    try {
      await uploadCandidateObject(() =>
        fetch(`${reportUrl}/objects/${object.digest.replace(":", "-")}`, {
          method: "PUT",
          headers: {
            "Content-Type": object.mediaType,
            "X-Team-App-Build": uploadGrant,
          },
          body,
        }),
      );
    } catch (cause) {
      throw new TeamCandidateBuildError("report_failed", { cause });
    }
  };
  const upload = async () => {
    for (let object = pending.shift(); object; object = pending.shift())
      await put(object);
  };
  await Promise.all(Array.from({ length: uploadConcurrency }, upload));
  const candidate = await fetch(`${reportUrl}/candidate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Team-App-Build": uploadGrant,
    },
    body: manifestBytes,
  });
  if (!candidate.ok) {
    const body = await candidate.text();
    const reportFailed = new TeamCandidateBuildError("report_failed", {
      cause: new Error(
        `the Hub refused the build report (HTTP ${candidate.status.toString()})`,
      ),
    });
    if (body === "") throw reportFailed;
    const refusal = z
      .object({
        kind: z.literal("unavailable"),
        bootFailure: bootFailureSchema,
      })
      .safeParse(
        Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(body),
      );
    if (refusal.success)
      throw new Error(
        `the App built but didn't start: ${new BootGateError(refusal.data.bootFailure).message}`,
      );
    throw reportFailed;
  }
  const receipt = Schema.decodeUnknownSync(
    Schema.Struct({
      kind: Schema.Literal("submitted"),
      release: releaseSchema,
    }),
  )(await candidate.json());
  const recorded = await fetch(`${reportUrl}/artifact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(artifact),
  });
  if (!recorded.ok) throw new TeamCandidateBuildError("report_failed");
  await recorded.body?.cancel();
  const uploaded = performance.now() - uploadStarted;
  // The success detail reports where the build's time went; the owner reads
  // it with the build. The clone ran before this program (TEAM_BUILD_CLONE_MS).
  const cloned = Number(process.env.TEAM_BUILD_CLONE_MS ?? "0");
  const status = await fetch(`${reportUrl}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      status: "succeeded",
      detail: JSON.stringify({
        phasesMs: {
          clone: Math.round(
            (Number.isFinite(cloned) ? cloned : 0) + phases.capture,
          ),
          install: Math.round(phases.install),
          build: Math.round(phases.build),
          upload: Math.round(uploaded),
        },
      }),
    }),
  });
  if (!status.ok) throw new TeamCandidateBuildError("report_failed");
  await status.body?.cancel();
  process.stdout.write(
    JSON.stringify({ ...artifact, release: receipt.release }),
  );
} catch (cause) {
  reportFailure(cause);
  process.exitCode = 1;
}
