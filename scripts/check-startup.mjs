// Report local startup profiles for investigation; do not gate wall-sensitive
// measurements. The startup graph test guards eager imports and code size.
// A local profile does not explain Cloudflare validation error 10021.
import console from "node:console";
import { least, median, profileStartup } from "./startup-profile.mjs";

const samples = await profileStartup();
const active = samples.map((sample) => sample.active);
console.log(
  `startup profile (${String(samples.length)} runs): active CPU least ${least(active).toFixed(1)} ms, median ${median(active).toFixed(1)} ms; window median ${median(samples.map((sample) => sample.window)).toFixed(1)} ms`,
);
