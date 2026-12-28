// The simulator kind on the server. A simulator stores which virtual device it shows; everything else is the device's
// as it is now (`devices.ts`), shared by every simulator that shows it. The things layer admits; what touches the
// machine itself asks the machine rule too (`machine.ts`).
// roam-test: keeps state (the machine's virtual devices)

import { isAbsolute } from "node:path";
import { defineFacet, forbidden, invalid, type JsonValue, str } from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SimulatorKind } from "./contract.ts";
import * as device from "./device-commands.ts";
import { type DevicesNow, LOOKING, MISSING, NO_DEVICES, NO_WATCHERS, OFF } from "./devices.ts";
import { sendFeedback } from "./feedback.ts";
import { checkThisDevice } from "./machine.ts";
import { messages } from "./messages.ts";
import { type DevicesLive, DevicesRegistry, Pictures, serveDevices } from "./own.server.ts";
import { servePictures } from "./pictures.ts";
import { androidPlugin } from "./plugin.ts";
import { screenPath, serveScreen } from "./screen-socket.ts";

/** The virtual device a simulator shows; `""` until one is chosen. */
const Avd = androidPlugin.thingValue(SimulatorKind, "avd", { version: 1, schema: str(), empty: "" });

export default defineFacet((host) => {
	serveDevices(host);
	servePictures(host);
	serveScreen(host);
	thingServer(host, SimulatorKind, {
		values: [Avd],
		implement: ({ thing, workspace, caller, self }) => {
			const avd = Avd.at(self, thing);
			const live = self.registry(DevicesRegistry);
			const things = self.get(Things, {});
			const pictures = self.get(Pictures, {});
			const signIns = self.get(SignIns, {});
			const runtime = self.registry(ServerRuntime);
			const now = <T extends JsonValue>(read: (now: DevicesNow, avd: string) => T) =>
				self.derive([live, avd.value], ([devices, name]) => read(devices?.now ?? NO_DEVICES, name));
			const running = () => devicesOf(live.value).running(avd.value.value);
			/** An agent using the screen shows to everyone watching it. */
			const showAgent = () => {
				if (caller.kind === "agent") devicesOf(live.value).used(avd.value.value, "");
			};
			return {
				avd: () => avd.value,
				avds: () => now((devices) => devices.avds),
				status: () =>
					now((devices, name) =>
						devices.looking ? LOOKING : devices.missing ? MISSING : (ownOf(devices.status, name) ?? OFF),
					),
				watchers: () => now((devices, name) => ownOf(devices.watchers, name) ?? NO_WATCHERS),
				attach: async (_args, ctx) => {
					// The calling sign-in: one object serves every sign-in of the person.
					const person = ctx.principal;
					if (person?.kind !== "person" || person.signIn === undefined) {
						throw forbidden("android: watching the screen needs a sign-in");
					}
					return signIns.urlToken({ signIn: person.signIn, path: screenPath(workspace, thing) }, ctx);
				},
				screenshot: async () => device.screenshot(await running()),
				elements: async () => {
					const on = await running();
					return { app: await device.frontApp(on), elements: await device.elements(on) };
				},
				feedback: async ({ picture, note, requestId }, ctx) => {
					const answer = await things.nameOf({ thing }, ctx);
					return sendFeedback(
						{
							host: runtime.value.host,
							pictures,
							workspace,
							simulator: thing,
							name: answer ?? "",
							picture,
							note,
							requestId,
							situation: async () => {
								const on = await running();
								const app = await device.frontApp(on);
								return { app, errors: await device.recentErrors(on, app) };
							},
						},
						ctx,
					);
				},
				feedbackPicture: async ({ feedback }, ctx) => {
					const data = await pictures.read({ simulator: thing, feedback }, ctx);
					if (data === "") throw invalid("args", `android: no feedback ${feedback} on this simulator`);
					return { data, mimeType: "image/jpeg" };
				},
				input: async ({ steps }) => {
					const on = await running();
					showAgent();
					await device.input(on, steps);
					return null;
				},
				start: async ({ avd: chosen }, ctx) => {
					await checkThisDevice(things, workspace, caller, ctx);
					const name = chosen ?? avd.value.value;
					if (name === "") throw notChosen(live.value);
					const status = await devicesOf(live.value).startDevice(name);
					// Kept only once it is known to exist.
					if (name !== avd.value.value) await avd.update(() => name, ctx);
					return status;
				},
				stop: async (_args, ctx) => {
					await checkThisDevice(things, workspace, caller, ctx);
					await devicesOf(live.value).stopDevice(avd.value.value);
					return null;
				},
				install: async ({ apk }, ctx) => {
					await checkThisDevice(things, workspace, caller, ctx);
					if (!isAbsolute(apk) || !apk.endsWith(".apk")) {
						throw invalid("args", "android: `apk` is the full path of an .apk file on the machine Pi runs on");
					}
					await device.install(await running(), apk);
					return null;
				},
				launch: async ({ app, restart }) => {
					const on = await running();
					showAgent();
					await device.launch(on, app, restart === true);
					return null;
				},
				logs: async (query) => ({ text: await device.logs(await running(), query) }),
			};
		},
		making: async ({ thing, input }, ctx) => {
			if (input.avd !== undefined) await Avd.start(thing, input.avd, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(Pictures, {})).drop({ simulator: thing }, ctx);
		},
	});
});

/** `record`'s own value at `name`: a device's name is no key of an object's prototype. */
function ownOf<T>(record: Readonly<Record<string, T>>, name: string): T | undefined {
	return Object.hasOwn(record, name) ? record[name] : undefined;
}

function devicesOf(live: DevicesLive) {
	if (live === undefined) throw invalid("args", "android: the plugin is starting: try again");
	return live.devices;
}

function notChosen(live: DevicesLive) {
	const names = live?.now.avds.join(", ") || "none";
	return invalid("args", `android: no virtual device chosen: give \`avd\`, one of: ${names}`, {
		message: messages.message("chooseDevice"),
	});
}
