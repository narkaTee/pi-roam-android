// The simulator kind on the server, on a fake Android SDK (`fake-sdk/`): who may do what, a device started, used and
// stopped, one that fails, and the screen shared by several watchers.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import {
	builtInPlugin,
	type KindServer,
	kindServer,
	pluginFacet,
	refused,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { SimulatorKind } from "../contract.ts";
import { Devices, type DevicesNow, type ScreenViewer } from "../devices.ts";
import { androidPlugin } from "../plugin.ts";
import type { VideoEvent } from "../scrcpy-wire.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let state: string;
beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), "narkatee-android-"));
	process.env.FAKE_ANDROID = state;
});
afterEach(() => rmSync(state, { recursive: true, force: true }));

const noted = (name: string) => readFileSync(join(state, name), "utf8");

describe("the kind", () => {
	let k: KindServer<typeof SimulatorKind>;
	beforeEach(async () => {
		// Built as a Pi builds it: the facet reads scrcpy's server from its own folder.
		const { facet: server } = await pluginFacet(ROOT, "server", context);
		k = await kindServer({ name: androidPlugin.name, root: ROOT, server }, SimulatorKind, context, [
			await pluginFacet(builtInPlugin("sign-in"), "server", context),
		]);
	});
	afterEach(() => k.close());

	for (const [role, may] of [
		["viewer", ["watch"]],
		["participant", ["watch", "control"]],
		["editor", ["watch", "control", "run"]],
	] as const) {
		it(`gives a person at ${role} ${may.join(", ")}`, async () => {
			const ann = await k.person("Ann");
			const simulator = await k.thingIn(k.pi);
			await k.role(k.pi, simulator, { kind: "person", person: ann.person }, role);
			await k.holding(ann, k.pi, simulator, async (ref) => {
				assert.deepEqual(
					(["watch", "control", "run"] as const).filter((tick) => ref.granted.has(tick)),
					may,
				);
				assert.equal(ref.input === undefined, !(may as readonly string[]).includes("control"));
				assert.equal(ref.install === undefined, !(may as readonly string[]).includes("run"));
			});
		});
	}

	it("lists the machine's devices, and refuses the screen of one that is off", async () => {
		const ann = await k.person("Ann");
		const simulator = await k.thingIn(k.pi);
		await k.role(k.pi, simulator, { kind: "person", person: ann.person }, "viewer");
		await k.holding(ann, k.pi, simulator, async (ref, ctx) => {
			await until(ref.avds!, (avds) => avds.join() === "Broken,Pixel_8", within("the devices", ctx));
			await until(ref.status!, ({ kind }) => kind === "off", within("off", ctx));
			await refused(ref.screenshot!({}, ctx), "invalid", "notOn");
		});
	});
});

describe("the devices", () => {
	let devices: Devices;
	let now: DevicesNow;
	let changed: () => void;
	beforeEach(async () => {
		changed = () => undefined;
		devices = new Devices(
			(next) => {
				now = next;
				changed();
			},
			join(ROOT, "vendor/scrcpy/scrcpy-server-v5.2"),
			() => join(state, "logs"),
		);
		await devices.start();
	});
	afterEach(() => devices.close());

	/** Waits until `done` holds of what the devices publish. */
	const published = (done: () => boolean) =>
		new Promise<void>((resolve) => {
			changed = () => {
				if (done()) resolve();
			};
			changed();
		});
	const kindOf = (avd: string) => now.status[avd]?.kind;
	/** A watcher that keeps what it sees. */
	const watcher = (id: string) => {
		const seen: VideoEvent[] = [];
		let look = () => undefined as undefined;
		const viewer: ScreenViewer = {
			id,
			name: id,
			video: (event) => {
				seen.push(event);
				look();
			},
			ended: () => undefined,
		};
		const frames = (count: number) =>
			new Promise<void>((resolve) => {
				look = () => {
					if (seen.filter(({ kind }) => kind === "frame").length >= count) resolve();
				};
				look();
			});
		return { viewer, seen, frames };
	};

	it("starts one, finds it again after an apply, and stops it", async () => {
		assert.equal((await devices.startDevice("Pixel_8")).kind, "starting");
		await published(() => kindOf("Pixel_8") === "on");
		devices.close();
		let found: DevicesNow | undefined;
		const next = new Devices(
			(value) => {
				found = value;
			},
			"",
			() => state,
		);
		// Asked at once, before its first look: it waits for that rather than say the device is off.
		assert.equal((await next.running("Pixel_8")).serial, "emulator-5554");
		await next.start();
		assert.equal(found?.status.Pixel_8?.serial, "emulator-5554");
		await next.stopDevice("Pixel_8");
		assert.equal(found?.status.Pixel_8?.kind, "off");
		next.close();
	});

	it("says why one didn't start, and refuses one that doesn't exist", async () => {
		await devices.startDevice("Broken");
		await published(() => kindOf("Broken") === "failed");
		assert.match(now.status.Broken!.detail, /no space left/);
		await refused(devices.startDevice("Nope"), "invalid", "noSuchDevice");
	});

	it("shows two people one stream, each from a key frame, and who uses it", async () => {
		await devices.startDevice("Pixel_8");
		await published(() => kindOf("Pixel_8") === "on");
		const ann = watcher("ann");
		const leo = watcher("leo");
		await devices.watch("Pixel_8", ann.viewer);
		await ann.frames(1);
		await devices.watch("Pixel_8", leo.viewer);
		await leo.frames(1);
		assert.deepEqual(
			leo.seen.slice(0, 2).map((event) => (event.kind === "size" ? "size" : event.key)),
			["size", true],
		);
		assert.equal(noted("commands.log").match(/scrcpy\.Server/g)?.length, 1);
		devices.used("Pixel_8", "leo");
		assert.deepEqual(
			now.watchers.Pixel_8?.map(({ id, active }) => [id, active]),
			[
				["ann", false],
				["leo", true],
			],
		);
		devices.unwatch("Pixel_8", ann.viewer);
		devices.unwatch("Pixel_8", leo.viewer);
		assert.deepEqual(now.watchers.Pixel_8, []);
	});
});
