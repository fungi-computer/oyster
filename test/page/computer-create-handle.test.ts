import { expect, it } from "vitest";
import {
  ComputerWriteFileHandle,
  type ComputerRequest,
} from "../../src/computer-handles.js";

const stream = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("text"));
      controller.close();
    },
  });

it("create asks the host for a create-only write and keeps its refusal typed", async () => {
  const sent: unknown[] = [];
  let reply = new Response(null, { status: 204 });
  const request: ComputerRequest = (method, input) => {
    sent.push([method, input]);
    return Promise.resolve(reply);
  };
  const handle = new ComputerWriteFileHandle(request);

  const created = await handle.create({ path: "/new.txt" });
  await created.write(stream());
  const opened = await handle.open({ path: "/new.txt" });
  await opened.write(stream());
  expect(sent).toEqual([
    ["open", { path: "/new.txt", exclusive: true }],
    ["open", { path: "/new.txt" }],
  ]);

  reply = Response.json({ error: "exists" }, { status: 409 });
  const taken = await handle.create({ path: "/new.txt" });
  await expect(taken.write(stream())).rejects.toMatchObject({
    code: "FILE_EXISTS",
    retryable: false,
  });
  // Any other 409 is not a taken name.
  reply = Response.json({ error: "conflict" }, { status: 409 });
  const refused = await handle.create({ path: "/new.txt" });
  await expect(refused.write(stream())).rejects.toMatchObject({
    code: "COMPUTER_REFUSED",
  });
});

it.each([
  ["read_only", 400, "FILE_READ_ONLY"],
  ["storage_full", 400, "COMPUTER_STORAGE_FULL"],
  ["not_found", 404, "FILE_NOT_FOUND"],
  ["exists", 409, "FILE_EXISTS"],
  ["selection_changed", 409, "SELECTION_CHANGED"],
])("names a refused save: %s", async (error, status, code) => {
  const handle = new ComputerWriteFileHandle(() =>
    Promise.resolve(Response.json({ error }, { status })),
  );
  const saves = [
    handle.replace({ path: "/a.txt", expectedContent: "a", content: "b" }),
    handle.mkdir({ path: "/a" }),
    handle.open({ path: "/a.txt" }).then((write) => write.write(stream())),
  ];
  for (const save of saves) await expect(save).rejects.toMatchObject({ code });
});

it("reads a file someone else changed as a conflict, not a failure", async () => {
  const handle = new ComputerWriteFileHandle(() =>
    Promise.resolve(Response.json({ error: "conflict" }, { status: 409 })),
  );
  await expect(
    handle.replace({ path: "/a.txt", expectedContent: "a", content: "b" }),
  ).resolves.toEqual({ kind: "conflict" });
});
