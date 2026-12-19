import { DurableObject } from "cloudflare:workers";
import { appBackend } from "./methods.mjs";

export const FailureProbe = appBackend.implement(
  class extends DurableObject {},
);
