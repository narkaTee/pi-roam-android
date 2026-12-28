// The pictures of the feedbacks people sent (`Pictures`): kept with their simulator, so an agent and the transcript read
// them later, and gone with it. It checks no caller: the simulator's kind does.

import { eq, type FacetHost, type PiRoamPrincipal, str } from "@earendil-works/pi-roam/v1";
import { SimulatorId } from "./contract.ts";
import { Pictures } from "./own.server.ts";
import { androidPlugin } from "./plugin.ts";

/** One row per feedback: its picture, base64 JPEG. */
const Rows = androidPlugin.table("pictures", {
	version: 1,
	columns: { simulator: SimulatorId, feedback: str(), data: str() },
	key: ["simulator", "feedback"],
});

/** Serves `Pictures` on `host`. */
export function servePictures(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Pictures, (_params, self) => {
		const rows = self.table(Rows);
		return {
			put: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(rows, row);
					return null;
				}, ctx),
			read: (key, ctx) => self.tx(async (tx) => (await tx.get(rows, key))?.data ?? "", ctx),
			drop: ({ simulator }, ctx) =>
				self.tx(async (tx) => {
					await tx.deleteWhere(rows, (row) => eq(row.simulator, simulator));
					return null;
				}, ctx),
		};
	});
}
