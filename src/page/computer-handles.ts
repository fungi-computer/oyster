import { RpcTarget } from "@fungi.computer/capnweb";
import * as Schema from "effect/Schema";
import type { CapabilityContract } from "@fungi.computer/agar";
import {
  computerPortExposureSchema,
  computerPortRemovalSchema,
  computerPortsResultSchema,
  computerProcessKillSchema,
  computerProcessLogsSchema,
  computerProcessSchema,
  computerProcessesSchema,
  type ComputerProcessStart,
  type computerPorts,
  type computerProcesses,
  type computerInstrumentRead,
  type computerInstrumentControl,
  type computerFleetCreate,
} from "@fungi.computer/agar/computer";
import {
  computerInstrumentSnapshotSchema,
  computerRuntimeStateSchema,
  computerUsageSchema,
  computerInternetAccessSchema,
} from "@fungi.computer/agar/computer";
import {
  computerCreateOutcomeSchema,
  computerSizeOfferSchema,
  type ComputerCreateInput,
} from "@fungi.computer/agar/computer-contracts";
import type { CapabilityJsonCaller } from "./capabilities.js";

/** The App-facing handle a capability contract describes. */
export type HandleOf<Contract> =
  Contract extends CapabilityContract<infer Handle> ? Handle : never;

/**
 * Agar's `computer.ports` handle over the host's wire. The App passes a bare
 * port; Hub's routes and the Computer owner take `{ port }` as the body, so
 * this handle is the one place that maps between the two.
 */
export class ComputerPortsHandle
  extends RpcTarget
  implements HandleOf<typeof computerPorts>
{
  readonly #call: CapabilityJsonCaller;

  constructor(call: CapabilityJsonCaller) {
    super();
    this.#call = call;
  }

  async list() {
    return Schema.decodeUnknownSync(computerPortsResultSchema)(
      await this.#call("list"),
    );
  }

  async expose(port: number) {
    return Schema.decodeUnknownSync(computerPortExposureSchema)(
      await this.#call("expose", { port }),
    );
  }

  async unexpose(port: number) {
    return Schema.decodeUnknownSync(computerPortRemovalSchema)(
      await this.#call("unexpose", { port }),
    );
  }
}

/**
 * Agar's `computer.processes` handle over the host's wire. The App passes a
 * bare process ID to `kill`; the host route takes `{ id }` as the body.
 */
export class ComputerProcessesHandle
  extends RpcTarget
  implements HandleOf<typeof computerProcesses>
{
  readonly #call: CapabilityJsonCaller;

  constructor(call: CapabilityJsonCaller) {
    super();
    this.#call = call;
  }

  async start(input: ComputerProcessStart) {
    return Schema.decodeUnknownSync(computerProcessSchema)(
      await this.#call("start", input),
    );
  }

  async list() {
    return Schema.decodeUnknownSync(computerProcessesSchema)(
      await this.#call("list"),
    );
  }

  async kill(id: string) {
    return Schema.decodeUnknownSync(computerProcessKillSchema)(
      await this.#call("kill", { id }),
    );
  }

  async logs(id: string, lines?: number) {
    return Schema.decodeUnknownSync(computerProcessLogsSchema)(
      await this.#call("logs", lines === undefined ? { id } : { id, lines }),
    );
  }
}

/** The selected Computer's real fleet read and controls over Oyster's admitted routes. */
export class ComputerInstrumentHandle
  extends RpcTarget
  implements
    HandleOf<typeof computerInstrumentRead>,
    HandleOf<typeof computerInstrumentControl>
{
  readonly #call: CapabilityJsonCaller;
  constructor(call: CapabilityJsonCaller) {
    super();
    this.#call = call;
  }
  async read() {
    return Schema.decodeUnknownSync(computerInstrumentSnapshotSchema)(
      await this.#call("read"),
    );
  }
  async usage() {
    return Schema.decodeUnknownSync(computerUsageSchema)(
      await this.#call("usage"),
    );
  }
  async start() {
    return Schema.decodeUnknownSync(computerRuntimeStateSchema)(
      await this.#call("start"),
    );
  }
  async stop() {
    return Schema.decodeUnknownSync(computerRuntimeStateSchema)(
      await this.#call("stop"),
    );
  }
  async setInternetAccess(enabled: boolean) {
    return Schema.decodeUnknownSync(computerInternetAccessSchema)(
      await this.#call("setInternetAccess", { enabled }),
    );
  }
  async detachLocal(backendId: string) {
    return Schema.decodeUnknownSync(
      Schema.Struct({ detached: Schema.Boolean }),
    )(await this.#call("detachLocal", { backendId }));
  }
}

/**
 * Agar's `computer.fleet.create` handle over the host's wire. The owner's own
 * host admits and creates; once a Computer exists the shell is told, so it
 * opens in this window.
 */
export class ComputerFleetHandle
  extends RpcTarget
  implements HandleOf<typeof computerFleetCreate>
{
  readonly #call: CapabilityJsonCaller;
  readonly #created: ((computerId: string) => Promise<void>) | undefined;

  constructor(
    call: CapabilityJsonCaller,
    created: ((computerId: string) => Promise<void>) | undefined,
  ) {
    super();
    this.#call = call;
    this.#created = created;
  }

  async offers() {
    return computerSizeOfferSchema.array().parse(await this.#call("offers"));
  }

  async create(input: ComputerCreateInput) {
    const outcome = computerCreateOutcomeSchema.parse(
      await this.#call("create", input),
    );
    if (outcome.kind === "created")
      await this.#created?.(outcome.computer.computerId);
    return outcome;
  }
}
