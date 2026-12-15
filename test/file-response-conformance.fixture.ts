import assert from "node:assert/strict";

/** The original-byte policy both hosts promise, through their actual routes. */
export async function expectOriginalFileConformance(
  host: Readonly<{
    write(path: string, bytes: Uint8Array): Promise<void>;
    read(
      path: string,
      window?: Readonly<{ offset: number; length: number }>,
    ): Promise<Pick<Response, "status" | "headers" | "arrayBuffer">>;
  }>,
): Promise<void> {
  for (const [path, text] of [
    ["/page.html", "<script>alert(document.cookie)</script>"],
    [
      "/drawing.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
    ],
  ] as const) {
    const bytes = new TextEncoder().encode(text);
    await host.write(path, bytes);
    for (const window of [undefined, { offset: 1, length: 5 }]) {
      const response = await host.read(path, window);
      assert.equal(response.status, window === undefined ? 200 : 206);
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      const expected =
        window === undefined
          ? bytes
          : bytes.subarray(window.offset, window.offset + window.length);
      assert.equal(
        response.headers.get("Content-Length"),
        String(expected.length),
      );
      assert.equal(
        response.headers.get("Content-Range"),
        window === undefined
          ? null
          : `bytes ${String(window.offset)}-${String(window.offset + window.length - 1)}/${String(bytes.length)}`,
      );
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), expected);
    }
  }
}
