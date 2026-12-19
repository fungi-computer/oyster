import { describe, expect, it } from "vitest";
import { defersFirstRunUiCheck } from "../../src/boot-gate.js";

const first = {
  firstRun: true,
  isNewInstallation: true,
  installationId: "hello",
  appId: "app_hello",
  trialLaunchId: "launch-1",
};

describe("defersFirstRunUiCheck", () => {
  it("defers explicitly requested first-run installations on a trial host", () => {
    expect(defersFirstRunUiCheck(first)).toBe(true);
    expect(
      defersFirstRunUiCheck({
        ...first,
        installationId: "tourtois",
        appId: "app_tourtois",
      }),
    ).toBe(true);
  });

  it("checks later Releases, ordinary packed Apps, other installations and non-trial hosts", () => {
    for (const change of [
      { firstRun: false },
      { isNewInstallation: false },
      { installationId: "another-hello" },
      { appId: "app_user_pack" },
      { trialLaunchId: undefined },
    ])
      expect(defersFirstRunUiCheck({ ...first, ...change })).toBe(false);
  });
});
