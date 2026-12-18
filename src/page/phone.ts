import { useSyncExternalStore } from "react";

const phoneQuery = "(max-width: 640px)";

/** Whether this page is phone-wide, where each host bar keeps one row. */
export function usePhone(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(phoneQuery);
      media.addEventListener("change", changed);
      return () => {
        media.removeEventListener("change", changed);
      };
    },
    () => window.matchMedia(phoneQuery).matches,
  );
}
