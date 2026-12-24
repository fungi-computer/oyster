/**
 * The version of the boot check's judgement. A recorded result is reused only
 * for the same version; changing what counts as mounted, or what is
 * recordable as a verdict, bumps it. v2: a host or transport failure (the
 * parent page not loading, a dropped browser) is never a verdict. It has its
 * own module so a host can compare versions without loading the check.
 */
export const BOOT_CHECK_VERSION = "boot-page-v2";
