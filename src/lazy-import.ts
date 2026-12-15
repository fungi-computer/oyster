/** A host-owned feature could not load its module. */
export class LazyImportError extends Error {
  override readonly name = "LazyImportError";
  readonly code = "module_load_failed";

  constructor(feature: string, options?: ErrorOptions) {
    super(`${feature} failed to load`, options);
  }
}

/**
 * Load a module on first use. A failed load (a missing chunk, a corrupt
 * bundle) is reported as the feature that could not start, with the loader's
 * own error as the cause, instead of a bare module-resolution message.
 * Leave logging to the calling boundary so one failure is not logged twice.
 */
export async function loadLazily<Loaded>(
  load: () => Promise<Loaded>,
  what: string,
): Promise<Loaded> {
  try {
    return await load();
  } catch (cause) {
    throw new LazyImportError(what, { cause });
  }
}
