import { useSyncExternalStore } from "react";
import { apiWaitText } from "./content/api";
import { api } from "./source";

/** Says so while the API has asked us to slow down and nothing is being sent. */
export function ApiNotice() {
  const wait = useSyncExternalStore(api.subscribe, api.getWait);
  return <div role="status">{wait && <p className="verdict unknown">{apiWaitText(wait.seconds)}</p>}</div>;
}
