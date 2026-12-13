import { createMempoolSpaceSource } from "@playground/data";

/** The one shared connection to the public chain API. */
export const source = createMempoolSpaceSource();
