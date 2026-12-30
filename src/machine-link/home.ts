import * as Schema from "effect/Schema";
import {
  machineAgentModes,
  machineWorkFromSchema,
} from "@fungi.computer/seam/machine-link-protocol";

// The directory's opaque identities use the same bound as Agent mail addresses.
const identifier = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);

/**
 * A Team Agent's delivery home, not a second Agent or relationship identity.
 * Routing needs only the device. `workFrom` is whose work the device takes, for
 * its link to admit mail by; a home without it takes none. `approvedMode` is
 * the widest permission mode a person approved for the Agent's work.
 */
const machineAgentHomeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("hosted") }),
  Schema.Struct({
    kind: Schema.Literal("machine"),
    deviceId: identifier,
    workFrom: Schema.optionalKey(machineWorkFromSchema),
    approvedMode: Schema.optionalKey(Schema.Literals(machineAgentModes)),
  }),
]);

/** The home published by a trusted Team directory projection. */
export type MachineAgentHome = typeof machineAgentHomeSchema.Type;

/**
 * Decode one home without silently accepting another routing representation.
 * This validates shape only; the host must attest the device.
 */
export function decodeMachineAgentHome(input: unknown): MachineAgentHome {
  return Schema.decodeUnknownSync(machineAgentHomeSchema, {
    onExcessProperty: "error",
  })(input);
}
