// What the plugin's server files share: the devices, reached through a registry so that an apply replaces them for every
// object at once, and the store of feedbacks' pictures.

import { join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { contribute, type FacetHost, method, obj, type PiRoamPrincipal, str } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SimulatorId } from "./contract.ts";
import { Devices, type DevicesNow, NO_DEVICES } from "./devices.ts";
import { androidPlugin } from "./plugin.ts";

/** The devices and how they stand; `undefined` while the plugin (re)starts. */
export type DevicesLive = { readonly devices: Devices; readonly now: DevicesNow } | undefined;

/** The devices' one contribution, a new value at every change. */
export const DevicesRegistry = androidPlugin.registry<DevicesLive, DevicesLive>("devices", { version: 1 });

/** Serves the devices for the plugin's life. */
export function serveDevices(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(DevicesRegistry, { compose: (table) => [...table][0]?.value });
	contribute(host, androidPlugin.id("devices-held"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const live = self.writable<DevicesLive>(undefined);
		self.contribute(DevicesRegistry, live);
		self.open(
			async () => {
				const devices: Devices = new Devices(
					(now) => live.set({ devices, now }),
					pluginFile("vendor/scrcpy/scrcpy-server-v5.2"),
					() => join(runtime.value.stateDir, androidPlugin.name),
				);
				live.set({ devices, now: NO_DEVICES });
				// Looking takes a moment (the emulator's list): nothing waits for it.
				void devices.start();
				return devices;
			},
			(devices) => devices.close(),
		);
	});
}

/** The pictures of the feedbacks people sent, by simulator and feedback. */
export const Pictures = androidPlugin.local("pictures", {
	version: 1,
	params: {},
	members: {
		put: method(obj({ simulator: SimulatorId, feedback: str(), data: str() })),
		/** A feedback's picture, `""` when there is none. */
		read: method(obj({ simulator: SimulatorId, feedback: str() }), str()),
		/** Removes every picture of a simulator. */
		drop: method(obj({ simulator: SimulatorId })),
	},
});
