import { useApp, useStdout } from "ink";

/** Height available to an interactive Ink frame, including its header and footer. */
export function useViewportHeight(rows: number): number | undefined {
  const { options } = useApp();
  const { stdout } = useStdout();
  if (process.env.VELLUM_STATIC_OUTPUT === "1") return undefined;
  if (options.isAlternateBufferEnabled) return rows;
  if (!(stdout.isTTY ?? process.stdout.isTTY)) return undefined;

  // The main-buffer renderer needs a row for its trailing newline. Reaching
  // stdout.rows makes Ink clear the screen and scrollback on subsequent frames.
  return Math.max(1, rows - 1);
}
