import { apiGet } from "./client";
import { handoffFromNetlist, type SpiceHandoff } from "../state/spiceHandoff";

/** The last SPICE run published by an external agent, if any. */
export async function fetchLatestSpiceHandoff(dieId: string): Promise<SpiceHandoff> {
  const record = await apiGet<Parameters<typeof handoffFromNetlist>[0]>(
    `/api/dies/${encodeURIComponent(dieId)}/spice-handoff/latest`
  );
  // The mailbox accepts a raw netlist. Rebuild the editor fields just like
  // the interactive assistant handoff, including dut:null for an unsplit deck.
  return handoffFromNetlist({ ...record, dieId });
}
