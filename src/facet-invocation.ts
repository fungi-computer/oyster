const backendMethodResolver = `// A Git handler the App never wrote refuses; it is not a fault.
const unwritten = {
  authorizeGitRepository: () => false,
  authorizeGitPush: (question) => ({
    allowed: false,
    refused: question.updates.map(({ref}) => ({ref, message: "this App does not accept pushes"})),
  }),
};
// Only the App's own class chain is callable; platform and Object members never are.
function methodOf(method) {
  for (
    let prototype = Backend.prototype;
    prototype !== null &&
    prototype !== DurableObject.prototype &&
    prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, method);
    if (descriptor === undefined) continue;
    if (method === "constructor" || typeof descriptor.value !== "function")
      break;
    return descriptor.value;
  }
  if (Object.hasOwn(unwritten, method)) return unwritten[method];
  throw new Error("App method unavailable");
}
`;

import { frameBindingWireScript } from "#frame-binding-wire-script";
import { appInstanceErrorCodeSchema } from "./index.js";

/** Trusted Loader facade: code is cached, while each invocation receives its own bindings. */
export function facetInvocationModule(exportName: string): string {
  return `import { DurableObject } from "cloudflare:workers";
import * as backend from "./backend.js";
import { createFrameBindingWire } from "./frame-binding-wire.js";
const Backend = backend[${JSON.stringify(exportName)}];
const wire = createFrameBindingWire(${JSON.stringify(appInstanceErrorCodeSchema.literals)});
${backendMethodResolver}
async function invoke(ctx, method, args, bindings) {
  try {
    return await methodOf(method).apply(new Backend(ctx, wire.wrap(bindings)), args);
  } catch (cause) {
    wire.rethrow(cause);
  }
}
export class AppInvocation extends DurableObject {
  async invoke(method, args, bindings) {
    if (method === "fetch") throw new Error("App method unavailable");
    return invoke(this.ctx, method, args, bindings);
  }
  async http(input, bindings) {
    const request = new Request(input.url, {
      method: input.method, headers: input.headers,
      ...(input.body === null ? {} : {body: input.body}),
    });
    const response = await invoke(this.ctx, "fetch", [request], bindings);
    return {status: response.status, statusText: response.statusText,
      headers: [...response.headers], body: response.body};
  }
}
`;
}

/** The facade's private maintained decoder module, bundled at package build time. */
export const facetFrameBindingModule = frameBindingWireScript;

/** Stateless HTTP uses the same backend method boundary without a persistent facet. */
export function siteInvocationModule(exportName: string): string {
  return `import {DurableObject, WorkerEntrypoint} from "cloudflare:workers";
import * as backend from "./backend.js";
const Backend = backend[${JSON.stringify(exportName)}];
${backendMethodResolver}
export default class extends WorkerEntrypoint {
  async fetch(request) {
    return await methodOf("fetch").call(new Backend(undefined, Object.freeze({})), request);
  }
}`;
}
