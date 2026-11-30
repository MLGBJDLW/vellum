import { Box } from "ink";
import type { ReactNode } from "react";

/** Give the panel body only the space left after navigation and status. */
export function SidebarFrame({
  header,
  status,
  children,
}: {
  header: ReactNode;
  status: ReactNode;
  children: ReactNode;
}) {
  return (
    <Box flexDirection="column" flexGrow={1} minHeight={0} height="100%">
      <Box flexDirection="column" flexShrink={0}>
        {header}
      </Box>
      <Box flexDirection="column" flexGrow={1} flexBasis={0} minHeight={0} overflow="hidden">
        {children}
      </Box>
      <Box flexDirection="column" flexShrink={0}>
        {status}
      </Box>
    </Box>
  );
}
