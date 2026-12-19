import { buildAppDeclaration } from "@fungi.computer/agar/backend-declaration";
import { appBackend } from "./methods.mjs";

export const appDeclaration = buildAppDeclaration(appBackend, {
  displayName: "Failure probe",
  capabilities: [],
  roles: [],
  handlers: [],
  commands: [],
});
