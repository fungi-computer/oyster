import { expect, it, vi } from "vitest";
import {
  createTeamBuildPublisher,
  type TeamBuildJob,
} from "../src/build/build-jobs.js";

const base = {
  jobId: "job-1",
  computerId: "computer-1",
  credentialId: "credential-1",
  repository: "app-one",
  issuedAt: 900,
  expiresAt: 10_000,
  remote: "https://git.team.internal/app-one.git",
  reportUrl: "https://build.team.internal/jobs/job-1",
  status: "running" as const,
  artifact: null,
  detail: null,
};

function fixture() {
  const order: string[] = [];
  let current: TeamBuildJob = base;
  const team = {
    mintTeamBuildCredential: vi.fn(() => Promise.resolve(base)),
    readTeamBuildJob: vi.fn(() => Promise.resolve({ ...base, ...current })),
    revokeTeamBuild: vi.fn(() =>
      Promise.resolve({ ...base, status: "revoked" as const }),
    ),
    prepareTeamBuild: vi.fn(() => {
      order.push("prepare");
      return Promise.resolve({ ...base, ...current });
    }),
    completeTeamBuild: vi.fn(
      (_jobId: string, status: "succeeded" | "failed", detail: string) => {
        order.push("complete");
        current = { ...current, status, detail };
        return Promise.resolve({ ...base, ...current });
      },
    ),
    deliverTeamBuildProjection: vi.fn(() => {
      order.push("deliver");
      return Promise.resolve();
    }),
  };
  const build = {
    prepare: team.prepareTeamBuild,
    read: team.readTeamBuildJob,
    complete: team.completeTeamBuild,
    deliverProjection: team.deliverTeamBuildProjection,
    [Symbol.dispose]: vi.fn(),
  };
  const computer = {
    applyBuildDecision: vi.fn((decision: { status: string }) => {
      order.push(decision.status);
      return Promise.resolve();
    }),
    execute: vi.fn((input: { command: string }) => {
      order.push("execute");
      order.push(input.command);
      return Promise.resolve({ output: { exitCode: 0, stderr: "" } });
    }),
    deliverTeamGitEvents: vi.fn(() => {
      order.push("events");
      return Promise.resolve(1);
    }),
  };
  const publisher = createTeamBuildPublisher({
    team: { ...team, build: () => Promise.resolve(build) },
    teamId: "team-1",
    computer: () => computer,
    now: () => 1_000,
  });
  return {
    build,
    team,
    computer,
    publisher,
    order,
    setCurrent: (
      value: Pick<TeamBuildJob, "status" | "artifact" | "detail">,
    ) => {
      current = { ...current, ...value };
    },
  };
}

it("keeps the Team build door open until an asynchronous read finishes", async () => {
  const f = fixture();
  f.team.readTeamBuildJob.mockImplementation(async () => {
    await Promise.resolve();
    f.order.push("read");
    return base;
  });
  f.build[Symbol.dispose].mockImplementation(() => {
    f.order.push("dispose");
  });
  expect(await f.publisher.read("job-1")).toEqual(base);
  expect(f.order).toEqual(["read", "dispose"]);
});

it("runs only an admitted job, settles after Computer events and revokes execution", async () => {
  const f = fixture();
  f.setCurrent({
    status: "running",
    artifact: { digest: "sha256:x", bytes: 7 },
    detail: null,
  });
  const result = await f.publisher.run({
    jobId: "job-1",
    command: "true",
    timeoutMs: 4_000,
  });
  expect(result.status).toBe("succeeded");
  expect(f.order.slice(0, 3)).toEqual(["prepare", "allowed", "execute"]);
  expect(f.order.slice(4)).toEqual([
    "events",
    "complete",
    "deliver",
    "revoked",
  ]);
  expect(f.order[3]).toBe(
    "export TEAM_BUILD_REMOTE=https://git.team.internal/app-one.git TEAM_BUILD_REPORT=https://build.team.internal/jobs/job-1" +
      String.fromCharCode(10) +
      "true",
  );
  expect(f.computer.applyBuildDecision.mock.calls[0]?.[0]).toMatchObject({
    expiresAt: 10_000,
    operations: ["computer.execute"],
  });
});

it("refuses expired jobs before touching the Computer", async () => {
  const f = fixture();
  f.team.prepareTeamBuild.mockResolvedValue({ ...base, expiresAt: 1_000 });
  await expect(
    f.publisher.run({
      jobId: "job-1",
      command: "true",
      timeoutMs: 4_000,
    }),
  ).rejects.toThrow("expired");
  expect(f.computer.applyBuildDecision).not.toHaveBeenCalled();
});

it("revokes execution even when the Computer command fails", async () => {
  const f = fixture();
  f.computer.execute.mockRejectedValue(new Error("offline"));
  await expect(
    f.publisher.run({
      jobId: "job-1",
      command: "true",
      timeoutMs: 4_000,
    }),
  ).rejects.toThrow("offline");
  expect(f.order).toEqual(["prepare", "allowed", "revoked"]);
});

it("records the builder's bounded failure detail instead of its exit kind alone", async () => {
  const f = fixture();
  f.computer.execute.mockResolvedValue({
    output: {
      exitCode: 1,
      stderr:
        "Team App source/build failed: install failed bearer secret-123456789012345678901234 (compile failed)\n",
    },
  });
  await f.publisher.run({
    jobId: "job-1",
    command: "build",
    timeoutMs: 4_000,
  });
  const stored = await f.publisher.read("job-1");
  expect(stored?.status).toBe("failed");
  expect(stored?.detail).toMatch(/install failed/u);
  expect(stored?.detail).not.toContain("Team App source/build failed");
  expect(stored?.detail).not.toContain("secret-123456789012345678901234");
  expect(stored?.detail?.length).toBeLessThanOrEqual(200);
});

it("stores report_failed with the HTTP status for a bodyless Hub refusal", async () => {
  const f = fixture();
  f.computer.execute.mockResolvedValue({
    output: {
      exitCode: 1,
      stderr:
        "Team App source/build failed: the Hub refused the build report (HTTP 403) (Team candidate report_failed)\n",
    },
  });
  await f.publisher.run({ jobId: "job-1", command: "build", timeoutMs: 4_000 });
  const stored = await f.publisher.read("job-1");
  expect(stored?.status).toBe("failed");
  expect(stored?.detail).toContain("Team candidate report_failed");
  expect(stored?.detail).toContain(
    "the Hub refused the build report (HTTP 403)",
  );
  expect(stored?.detail).not.toContain("SyntaxError");
});

it("stores a failed boot's named cause on the build job", async () => {
  const f = fixture();
  const reason =
    "the App built but didn't start: Candidate backend could not construct on App storage";
  f.computer.execute.mockResolvedValue({
    output: {
      exitCode: 1,
      stderr: `Team App source/build failed: ${reason}\n`,
    },
  });
  const result = await f.publisher.run({
    jobId: "job-1",
    command: "build",
    timeoutMs: 4_000,
  });
  expect(result.status).toBe("failed");
  expect(result.detail).toContain(reason);
  expect((await f.publisher.read("job-1"))?.detail).toBe(result.detail);
});

it("keeps the failure line after a build's long warning output", async () => {
  const f = fixture();
  f.computer.execute.mockResolvedValue({
    output: {
      exitCode: 1,
      stderr: `WARN inlineDynamicImports option is deprecated\n${"noise\n".repeat(100)}Team App source/build failed: vite build exited with 1\n{"source":"oyster-candidate-builder"}\n`,
    },
  });
  const result = await f.publisher.run({
    jobId: "job-1",
    command: "build",
    timeoutMs: 4_000,
  });
  expect(result.detail).toContain("vite build exited with 1");
  expect(result.detail).not.toContain("inlineDynamicImports");
});

it("never gives Fungi's note about unsaved files as a build's reason", async () => {
  const f = fixture();
  f.computer.execute.mockResolvedValue({
    output: {
      exitCode: 137,
      stderr:
        "Note from Fungi, not an error from this command: 1 file can't be saved right now.",
    },
  });
  const result = await f.publisher.run({
    jobId: "job-1",
    command: "build",
    timeoutMs: 4_000,
  });
  expect(result.detail).toBe("Build exited with 137");
});

it("does not overwrite a job already settled by the Computer's own report", async () => {
  const f = fixture();
  f.computer.deliverTeamGitEvents.mockImplementation(() => {
    f.setCurrent({
      status: "succeeded",
      artifact: { digest: "sha256:x", bytes: 7 },
      detail: null,
    });
    return Promise.resolve(1);
  });
  const result = await f.publisher.run({
    jobId: "job-1",
    command: "true",
    timeoutMs: 4_000,
  });
  expect(result.status).toBe("succeeded");
  expect(f.team.completeTeamBuild).not.toHaveBeenCalled();
  expect(f.team.deliverTeamBuildProjection).toHaveBeenCalledWith();
});
