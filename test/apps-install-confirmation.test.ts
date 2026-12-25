import { expect, it } from "vitest";
import { installConfirmation } from "../src/apps/install-confirmation.js";
import { permissionCatalog } from "@fungi.computer/nacre/app-permissions";
import {
  installQuestion,
  type InstallPreview,
} from "../src/install-preview.js";

it("lists every declared permission once across a bulk install and confirms what an owner install grants", () => {
  const confirmation = installConfirmation("owner", [
    { name: "Notes", capabilities: ["app.storage", "agent.list"] },
    { name: "Board", capabilities: ["agent.list", "app.storage"] },
  ]);
  expect(confirmation.granted.map(({ capability }) => capability)).toEqual([
    "app.storage",
    "agent.list",
  ]);
  expect(confirmation.granted[1]?.apps).toEqual(["Notes", "Board"]);
  expect(confirmation.granted[1]?.label).toBe(
    permissionCatalog["agent.list"].label,
  );
  expect(confirmation.needsApproval).toEqual([]);
});

it("keeps an ask-class permission out of an owner's granted list", () => {
  const confirmation = installConfirmation("owner", [
    { name: "Reviewer", capabilities: ["approvals", "app.storage"] },
  ]);
  expect(confirmation.granted.map(({ capability }) => capability)).toEqual([
    "app.storage",
  ]);
  expect(
    confirmation.needsApproval.map(({ capability }) => capability),
  ).toEqual(["approvals"]);
});

it("grants a member only App storage and leaves the rest waiting for an owner", () => {
  const confirmation = installConfirmation("member", [
    { name: "Notes", capabilities: ["app.storage", "agent.list"] },
  ]);
  expect(confirmation.granted.map(({ capability }) => capability)).toEqual([
    "app.storage",
  ]);
  expect(
    confirmation.needsApproval.map(({ capability }) => capability),
  ).toEqual(["agent.list"]);
});

it("asks about permissions only when an App requests some", () => {
  const fresh = (
    name: string,
    capabilities: InstallPreview["capabilities"] = [],
  ): InstallPreview => ({ name, capabilities, update: null });
  expect(installQuestion([fresh("My App")])).toBe(
    "Install My App? It asks for no permissions.",
  );
  expect(installQuestion([fresh("Notes"), fresh("Board")])).toBe(
    "Install 2 Apps? They ask for no permissions.",
  );
  expect(installQuestion([fresh("Notes", ["app.storage"])])).toBe(
    "Install Notes with these permissions?",
  );
  expect(
    installQuestion(
      [fresh("Notes"), fresh("Board", ["agent.list"])],
      " (1 failed)",
    ),
  ).toBe("Install 2 Apps with these permissions (1 failed)?");
  // An update lists the permissions it keeps, so the question refers to them.
  expect(
    installQuestion([
      {
        name: "Notes",
        capabilities: [],
        update: { installationId: "notes", needsApproval: [] },
      },
    ]),
  ).toBe("Install Notes with these permissions?");
});
