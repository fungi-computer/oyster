import { fitAgentImageForView } from "../../src/standalone/agent-image-fit.js";
import { Effect, Stream } from "effect";
import type { MediaImagePort } from "@fungi.computer/darkroom/cloudflare";
import { standaloneAgentImageSource } from "../../src/standalone/agent-images.js";
import { describe, expect, it, vi } from "vitest";
import { Mycelium, type CollectedImage } from "@fungi.computer/mycelium";
import { describeModule } from "@fungi.computer/mycelium/remote";
import { directSandbox } from "@fungi.computer/mycelium/testing";
import {
  MediaSettingsError,
  type ImageViewFitter,
} from "@fungi.computer/darkroom";
import {
  AGENT_IMAGE_DESCRIPTIONS,
  createAgentImageTools,
  createAgentImageSource,
  createAgentImageSurface,
  type AgentImageViewResult,
} from "../../src/agent-image-source.js";
import type { AgentComputerProjection } from "../../src/agent-computers.js";
type Attachment = AgentComputerProjection["attachments"][number];

function attachment(computerId: string): Attachment {
  return {
    attachmentId: `attach_${computerId}`,
    agentId: "agent_a",
    computerId,
    version: 1,
    name: computerId,
    admission: {
      grantId: "grant_1",
      agentId: "agent_a",
      attachmentId: `attach_${computerId}`,
      operations: ["computer.list", "computer.readFile", "computer.writeFile"],
      attachmentVersion: 1,
      revision: 1,
      expiresAt: Date.now() + 60_000,
    },
  };
}

describe("image fitting and discovery", () => {
  it("keeps every description under 1000 characters without model IDs or prices", () => {
    for (const description of Object.values(AGENT_IMAGE_DESCRIPTIONS)) {
      expect(description.length).toBeLessThan(1000);
      expect(description).not.toMatch(/\$\d/u);
      expect(description).not.toMatch(/@cf\//u);
    }
  });

  it("steps down from 1024 px, stops when the budget is met and names the original size", async () => {
    const seen: number[] = [];
    const fit: ImageViewFitter = (_bytes, maxDimension) => {
      seen.push(maxDimension);
      return Promise.resolve({
        bytes: new Uint8Array(maxDimension === 1024 ? 300_000 : 200_000),
        format: "jpeg",
        width: maxDimension,
        height: maxDimension,
      });
    };
    // Only the header of this 2000 x 1000 PNG is read here.
    const header = Uint8Array.from(png);
    new DataView(header.buffer).setUint32(16, 2_000);
    new DataView(header.buffer).setUint32(20, 1_000);
    const result = await fitAgentImageForView(fit, header);
    expect(seen).toEqual([1024, 768]);
    expect(result.width).toBe(768);
    expect(result.shrunk).toContain("the original is 2000 x 1000");
  });

  it("refuses an image still over budget at the 256 px floor", async () => {
    const seen: number[] = [];
    const fit: ImageViewFitter = (_bytes, maxDimension) => {
      seen.push(maxDimension);
      return Promise.resolve({
        bytes: new Uint8Array(500_000),
        format: "jpeg",
        width: maxDimension,
        height: maxDimension,
      });
    };
    await expect(
      fitAgentImageForView(fit, new Uint8Array([1])),
    ).rejects.toBeInstanceOf(MediaSettingsError);
    expect(seen).toEqual([1024, 768, 512, 384, 256]);
  });
});
describe("the Mycelium-facing view adapter", () => {
  const workbench = { ...attachment("computer_1"), name: "workbench" };
  function tools(
    view: (
      input: Readonly<{ computerId: string; path: string }>,
    ) => Promise<AgentImageViewResult> = () =>
      Promise.resolve({ kind: "rejected", code: "unavailable" }),
  ) {
    return createAgentImageTools({
      attachments: [workbench],
      view,
    });
  }

  function collector() {
    const pushed: CollectedImage[] = [];
    return {
      pushed,
      images: {
        push: (image: CollectedImage) => {
          pushed.push(image);
          return `img_${String(pushed.length - 1)}`;
        },
      },
    };
  }

  it("offers viewing only; generation and its catalog belong to installed App tools", () => {
    expect(Object.keys(tools())).toEqual(["view"]);
  });

  it("pushes the fitted image into this execution and returns only its reference", async () => {
    const { pushed, images } = collector();
    const view = vi.fn(
      (input: Readonly<{ computerId: string; path: string }>) =>
        Promise.resolve({
          kind: "viewed" as const,
          path: input.path,
          bytes: 3,
          data: "AQID",
          mimeType: "image/jpeg" as const,
        }),
    );
    await expect(
      tools(view).view(
        { computer: "workbench", path: "/generated/a.png" },
        images,
      ),
    ).resolves.toEqual({
      kind: "viewed",
      imageRef: "img_0",
      path: "/generated/a.png",
      bytes: 3,
    });
    expect(view).toHaveBeenCalledWith({
      computerId: "computer_1",
      path: "/generated/a.png",
    });
    expect(pushed).toEqual([
      {
        data: "AQID",
        mimeType: "image/jpeg",
        path: "/generated/a.png",
        bytes: 3,
      },
    ]);
  });

  it.each(["tidal-web", "tidal_web"])(
    "finds a Computer by its name or its execute spelling: %s",
    async (computer) => {
      const view = vi.fn(() =>
        Promise.resolve({
          kind: "rejected" as const,
          code: "invalid" as const,
        }),
      );
      await createAgentImageTools({
        attachments: [{ ...workbench, name: "tidal-web" }],
        view,
      }).view({ computer, path: "/a.png" }, collector().images);
      expect(view).toHaveBeenCalledWith({
        computerId: "computer_1",
        path: "/a.png",
      });
    },
  );

  it("pushes nothing on refusal, an unattached name or outside execute", async () => {
    const { pushed, images } = collector();
    const tool = tools();
    await expect(
      tool.view({ computer: "workbench", path: "/a.png" }, images),
    ).resolves.toEqual({ kind: "rejected", code: "unavailable" });
    await expect(
      tool.view({ computer: "elsewhere", path: "/a.png" }, images),
    ).resolves.toEqual({
      kind: "rejected",
      code: "unknown_computer",
      reason:
        'No attached Computer is named "elsewhere". Attached Computers: "workbench".',
    });
    await expect(
      tool.view({ computer: "workbench", path: "/a.png" }, undefined),
    ).resolves.toEqual({ kind: "rejected", code: "unavailable" });
    expect(pushed).toEqual([]);
  });

  it.each(["attached", "no-team", "surface"] as const)(
    "discovery has only view (%s)",
    async (mode) => {
      const source =
        mode === "surface"
          ? createAgentImageSurface()
          : createAgentImageSource({
              read: () =>
                mode === "attached"
                  ? {
                      scopeId: "team_a",
                      agentId: "agent_a",
                      projection: { revision: 1, attachments: [workbench] },
                    }
                  : null,
              subscribe: () => () => undefined,
              view: () => Promise.resolve({ kind: "rejected", code: "denied" }),
            });
      const runtime = await Mycelium.make({
        sources: [
          {
            ...source,
            acquire: async (context) => {
              const acquired = await source.acquire(context);
              const module = acquired.snapshot.modules[0];
              if (module === undefined)
                throw new Error("Images module missing");
              expect(Object.keys(describeModule(module).operations)).toEqual([
                "view",
              ]);
              return acquired;
            },
          },
        ],
        sandbox: directSandbox(() => {
          throw new Error("Discovery must not execute");
        }),
      });
      try {
        const lease = await runtime.acquire();
        try {
          expect(lease.catalog.describe({ path: "images.view" })).toMatchObject(
            { kind: "operation" },
          );
          expect(() =>
            lease.catalog.describe({ path: "images.generate" }),
          ).toThrow("Unknown target");
          expect(() =>
            lease.catalog.describe({ path: "images.models" }),
          ).toThrow("Unknown target");
        } finally {
          await lease.release();
        }
      } finally {
        await runtime.close();
      }
    },
  );
});

const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0u8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

it.each([true, false])(
  "standalone images.view carries a PNG through execute (IMAGES: %s)",
  async (available) => {
    const readFile = vi.fn(() =>
      Promise.resolve({
        path: "/pixel.png",
        byteOffset: 0,
        content: btoa(String.fromCharCode(...png)),
        encoding: "base64" as const,
        truncated: false,
      }),
    );
    const admit = vi.fn(() =>
      Promise.resolve({
        computerId: "home",
        actions: new Set(["files.readBytes"] as const),
        expiresAt: Date.now() + 60_000,
        provenance: { actor: "agent_a" },
      }),
    );
    // Faithful Images binding boundary: metadata and encoding are the binding's job.
    const fitted = new Uint8Array([255, 216, 255, 217]);
    const images: MediaImagePort = {
      info: vi
        .fn()
        .mockResolvedValueOnce({
          format: "image/png",
          width: 1,
          height: 1,
          fileSize: png.length,
        })
        .mockResolvedValueOnce({
          format: "image/jpeg",
          width: 1,
          height: 1,
          fileSize: fitted.length,
        }),
      input: (input) => ({
        transform: (options) => ({
          output: async (encoding) => {
            expect(
              new Uint8Array(await new Response(input).arrayBuffer()),
            ).toEqual(png);
            expect(options).toEqual({
              width: 1024,
              height: 1024,
              fit: "scale-down",
            });
            expect(encoding).toEqual({ format: "image/jpeg", quality: 80 });
            return { response: () => new Response(fitted) };
          },
        }),
      }),
    };
    const source = standaloneAgentImageSource({
      images: available ? images : undefined,
      read: () =>
        Promise.resolve({
          scopeId: "oyster",
          agentId: "agent_a",
          projection: { revision: 1, attachments: [attachment("home")] },
        }),
      subscribe: () => () => undefined,
      access: { admit, computer: () => ({ tool: readFile }) },
    });
    const runtime = await Mycelium.make({
      sources: [source],
      sandbox: directSandbox(async (bindings) => {
        const view = bindings.images?.view;
        if (view === undefined) throw new Error("images.view missing");
        return await view({ computer: "home", path: "/pixel.png" });
      }),
    });
    const lease = await runtime.acquire();
    try {
      const prepared = await Effect.runPromise(
        lease.executeTool.prepare({
          type: "toolCall",
          id: "view",
          name: "execute",
          arguments: {
            code: "return await images.view({computer: 'home', path: '/pixel.png'})",
          },
        }),
      );
      const parts = await Effect.runPromise(
        Stream.runCollect(prepared.execute()),
      );
      expect(parts).toMatchObject([
        {
          type: "result",
          result: {
            isError: false,
            content: available
              ? [
                  {
                    type: "text",
                    text: JSON.stringify({
                      kind: "viewed",
                      imageRef: "img_0",
                      path: "/pixel.png",
                      bytes: fitted.length,
                    }),
                  },
                  {
                    type: "image",
                    mimeType: "image/jpeg",
                    data: btoa(String.fromCharCode(...fitted)),
                  },
                ]
              : [
                  {
                    type: "text",
                    text: JSON.stringify({ kind: "rejected", code: "denied" }),
                  },
                ],
          },
        },
      ]);
      expect(readFile).toHaveBeenCalledTimes(available ? 1 : 0);
      expect(admit).toHaveBeenCalledTimes(available ? 1 : 0);
    } finally {
      await lease.release();
      await runtime.close();
    }
  },
);
