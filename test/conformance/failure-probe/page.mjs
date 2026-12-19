import { connectApp } from "@fungi.computer/agar-browser";
import { appMethods } from "@fungi.computer/agar/backend";
import { describeAppError } from "@fungi.computer/agar/errors";
import { Toaster, showNotice } from "@fungi.computer/caps/components/toaster";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

const output = globalThis.document.querySelector("#failure");
const notices = globalThis.document.querySelector("[data-notices]");
if (output === null || notices === null)
  throw new Error("Probe output missing");
createRoot(notices).render(
  createElement(Toaster, { id: "failure-probe", closeButton: true }),
);

const root = await connectApp({ host: "parent" });
const methods = await root.capabilities.require(appMethods);
// The probe page prints nothing itself: the toast is the only place the
// person reads the failure, so the screenshot shows only real UI.
output.dataset.settled = await methods.call("provoke", "{}").then(
  () => "answered",
  (cause) => {
    // What an App does with a failed method: word it once and toast it.
    const { message } = describeAppError(cause);
    showNotice({ message, tone: "error" }, "failure-probe");
    return "failed";
  },
);
