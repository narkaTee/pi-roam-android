// The machine's virtual devices, for the plugin's life: which exist, how each stands, who watches it and its one screen
// stream. The emulator is a program of its own that outlives Pi's plugins: a device already running (started before an
// apply, or by Android Studio) is found through `adb` and used as it is. Everything here is memory; what changes is
// published as a new `DevicesNow`.

import { spawn } from "node:child_process";
import { mkdir, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { invalid } from "@earendil-works/pi-roam/v1";
import type { DeviceStatus, Watcher } from "./contract.ts";
import { booted, type Running } from "./device-commands.ts";
import { messages } from "./messages.ts";
import type { VideoEvent } from "./scrcpy-wire.ts";
import { ScreenStream } from "./screen-stream.ts";
import { findSdk, listAvds, run, runningAvds, type Sdk } from "./sdk.ts";

/** What the plugin's objects read of the devices: replaced, never changed. */
export type DevicesNow = {
	readonly avds: string[];
	readonly status: Readonly<Record<string, DeviceStatus>>;
	readonly watchers: Readonly<Record<string, Watcher[]>>;
	/** No Android SDK on this machine. */
	readonly missing: boolean;
	/** The first look isn't done: nothing is known yet. */
	readonly looking: boolean;
};

export const NO_DEVICES: DevicesNow = { avds: [], status: {}, watchers: {}, missing: false, looking: true };
export const LOOKING: DeviceStatus = { kind: "looking", serial: "", detail: "" };
export const OFF: DeviceStatus = { kind: "off", serial: "", detail: "" };
export const MISSING: DeviceStatus = { kind: "missing", serial: "", detail: "" };
export const NO_WATCHERS: Watcher[] = [];

/** One watcher of a device's screen: a page's socket (`screen-socket.ts`). */
export type ScreenViewer = {
	readonly id: string;
	readonly name: string;
	video(event: VideoEvent): void;
	/** The stream ended: the device went off, or the stream broke. */
	ended(): void;
};

/** How often running devices are looked at: one closed from outside is noticed within this time. */
const LOOK_MS = 10_000;

/** How long someone counts as active after a touch or a key. */
const ACTIVE_MS = 2_500;

/** How long a stream without watchers is kept: a page reloading finds it running. */
const IDLE_MS = 5_000;

/** How long a device may take to boot; a first cold boot is slow. */
const BOOT_MS = 300_000;
const BOOT_LOOK_MS = 1_000;

type Device = {
	status: DeviceStatus;
	/** A start or stop under way: it alone sets the status. */
	busy: boolean;
	stream: Promise<ScreenStream> | undefined;
	size: Extract<VideoEvent, { kind: "size" }> | undefined;
	idle: ReturnType<typeof setTimeout> | undefined;
	readonly viewers: Set<ScreenViewer>;
	/** Until when each watcher is active, by id; an agent's is `""`. */
	readonly active: Map<string, number>;
};

/** The machine's virtual devices (see the file's head). */
export class Devices {
	readonly #publish: (now: DevicesNow) => void;
	readonly #jar: string;
	readonly #logs: () => string;
	readonly #devices = new Map<string, Device>();
	readonly #timers = new Set<ReturnType<typeof setTimeout>>();
	#sdk: Sdk | undefined;
	#avds: string[] = [];
	/** Why the last look failed: said to who starts a device while none is known. */
	#trouble: unknown;
	#looking: Promise<void> | undefined;
	#interval: ReturnType<typeof setInterval> | undefined;
	#looked = false;
	#closed = false;

	/** `jar`: scrcpy's server; `logs`: the folder of the emulators' logs. */
	constructor(publish: (now: DevicesNow) => void, jar: string, logs: () => string) {
		this.#publish = publish;
		this.#jar = jar;
		this.#logs = logs;
	}

	/** Finds the SDK and what runs, and keeps looking while something does. */
	async start(): Promise<void> {
		await this.look();
		this.#interval = setInterval(() => {
			if ([...this.#devices.values()].some(({ status }) => status.kind === "on")) void this.look();
		}, LOOK_MS);
		if (this.#closed) clearInterval(this.#interval);
	}

	/** Lets go of everything but the emulators, which run on. */
	close(): void {
		this.#closed = true;
		clearInterval(this.#interval);
		for (const timer of this.#timers) clearTimeout(timer);
		for (const device of this.#devices.values()) {
			clearTimeout(device.idle);
			for (const viewer of [...device.viewers]) viewer.ended();
			void device.stream?.then((stream) => stream.close()).catch(() => undefined);
		}
	}

	/** Reads anew which devices exist and run. Looks asked meanwhile share one. */
	look(): Promise<void> {
		this.#looking ??= this.#look().finally(() => {
			this.#looking = undefined;
		});
		return this.#looking;
	}

	async #look(): Promise<void> {
		this.#sdk = await findSdk();
		this.#looked ||= this.#sdk === undefined;
		if (this.#sdk === undefined) return this.#tell();
		try {
			const [avds, running] = await Promise.all([listAvds(this.#sdk), runningAvds(this.#sdk)]);
			this.#avds = avds;
			this.#trouble = undefined;
			for (const avd of new Set([...avds, ...running.keys(), ...this.#devices.keys()])) {
				const device = this.#device(avd);
				if (device.busy) continue;
				const serial = running.get(avd);
				if (serial !== undefined) {
					if (device.status.serial !== serial) device.status = { kind: "on", serial, detail: "" };
				} else if (device.status.kind === "on") {
					device.status = OFF;
				}
			}
		} catch (error) {
			this.#trouble = error;
			// `adb` restarting, or a tool failing once: what was known stays until the next look.
		}
		this.#looked = true;
		this.#tell();
	}

	/** Starts `avd` unless it runs or is starting; its status follows. */
	async startDevice(avd: string): Promise<DeviceStatus> {
		await this.look();
		const sdk = this.#sdk;
		if (sdk === undefined) throw noSdk();
		if (this.#avds.length === 0 && this.#trouble !== undefined) throw this.#trouble;
		if (!this.#avds.includes(avd)) {
			throw invalid("args", `android: no virtual device ${avd}; there are: ${this.#avds.join(", ") || "none"}`, {
				message: messages.message("noSuchDevice", avd),
			});
		}
		const device = this.#device(avd);
		if (device.busy || device.status.kind === "on") return device.status;
		device.busy = true;
		this.#set(device, { kind: "starting", serial: "", detail: "" });
		void this.#boot(sdk, avd)
			.then(
				(serial): DeviceStatus => ({ kind: "on", serial, detail: "" }),
				(error: unknown): DeviceStatus => ({
					kind: "failed",
					serial: "",
					detail: error instanceof Error ? error.message : String(error),
				}),
			)
			.then((status) => {
				device.busy = false;
				this.#set(device, status);
			});
		return device.status;
	}

	/** Runs the emulator on the machine's graphics, or in software where that fails, until Android has booted. */
	async #boot(sdk: Sdk, avd: string): Promise<string> {
		const first = await this.#emulator(sdk, avd, "host");
		if (first.kind === "on") return first.serial;
		const second = await this.#emulator(sdk, avd, "swiftshader");
		if (second.kind === "on") return second.serial;
		throw new Error(second.log);
	}

	async #emulator(
		sdk: Sdk,
		avd: string,
		gpu: string,
	): Promise<{ readonly kind: "on"; readonly serial: string } | { readonly kind: "ended"; readonly log: string }> {
		await mkdir(this.#logs(), { recursive: true });
		const path = join(this.#logs(), `${avd}.log`);
		const log = await open(path, "w");
		let ended = false;
		try {
			const emulator = spawn(sdk.emulator, ["-avd", avd, "-no-window", "-no-audio", "-no-boot-anim", "-gpu", gpu], {
				detached: true,
				stdio: ["ignore", log.fd, log.fd],
				env: { ...process.env, ANDROID_HOME: sdk.root },
			});
			emulator.once("exit", () => {
				ended = true;
			});
			emulator.once("error", () => {
				ended = true;
			});
			emulator.unref();
		} finally {
			await log.close();
		}
		const until = Date.now() + BOOT_MS;
		while (!ended && Date.now() < until && !this.#closed) {
			await new Promise((resolve) => setTimeout(resolve, BOOT_LOOK_MS));
			const serial = (await runningAvds(sdk).catch(() => new Map<string, string>())).get(avd);
			if (serial !== undefined && (await booted({ sdk, serial }))) return { kind: "on", serial };
		}
		const said = await readFile(path, "utf8").catch(() => "");
		return { kind: "ended", log: said.trim().slice(-1_500) || "The emulator did not start." };
	}

	/** Shuts `avd` down; it keeps its data. */
	async stopDevice(avd: string): Promise<void> {
		await this.look();
		const device = this.#device(avd);
		if (device.busy || device.status.kind !== "on" || this.#sdk === undefined) return;
		const { serial } = device.status;
		const sdk = this.#sdk;
		device.busy = true;
		this.#set(device, { kind: "stopping", serial, detail: "" });
		try {
			await run(sdk.adb, ["-s", serial, "emu", "kill"]);
			// It saves its state first: off once `adb` no longer lists it.
			for (let looks = 0; looks < 60 && !this.#closed; looks++) {
				if (!(await runningAvds(sdk)).has(avd)) break;
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
		} finally {
			device.busy = false;
			this.#set(device, OFF);
		}
	}

	/** `avd` as commands reach it; refused while it isn't on. */
	async running(avd: string): Promise<Running> {
		// Just started (an apply): what runs is known after the first look.
		if (!this.#looked) await this.look();
		const status = this.#devices.get(avd)?.status;
		if (this.#sdk === undefined) throw noSdk();
		if (status?.kind !== "on") {
			throw invalid("args", "android: the virtual device isn't on: start it, then wait until its status is `on`", {
				message: messages.message("notOn"),
			});
		}
		return { sdk: this.#sdk, serial: status.serial };
	}

	/** Shows `viewer` `avd`'s screen from a fresh key frame on, until it leaves (`unwatch`). */
	async watch(avd: string, viewer: ScreenViewer): Promise<void> {
		const running = await this.running(avd);
		const device = this.#device(avd);
		clearTimeout(device.idle);
		device.viewers.add(viewer);
		this.#tell();
		device.stream ??= this.#stream(device, running);
		const joined = device.size;
		const stream = await device.stream;
		// The first watcher sees the stream from its start; a later one is told its size and gets a new key frame.
		if (joined === undefined || !device.viewers.has(viewer)) return;
		viewer.video(joined);
		stream.refresh();
	}

	#stream(device: Device, running: Running): Promise<ScreenStream> {
		const ended = () => {
			device.stream = undefined;
			device.size = undefined;
			for (const viewer of [...device.viewers]) viewer.ended();
			// Broken, or the device closed: which one it is, a look says.
			if (!this.#closed) void this.look();
		};
		const stream = ScreenStream.open(running, this.#jar, {
			onVideo: (event) => {
				if (event.kind === "size") device.size = event;
				for (const viewer of device.viewers) viewer.video(event);
			},
			onEnd: ended,
		});
		stream.then((opened) => {
			if (this.#closed) opened.close();
		}, ended);
		return stream;
	}

	/** `viewer` left; the last one's leaving ends the stream a little later. */
	unwatch(avd: string, viewer: ScreenViewer): void {
		const device = this.#device(avd);
		if (!device.viewers.delete(viewer)) return;
		device.active.delete(viewer.id);
		this.#tell();
		if (device.viewers.size > 0 || this.#closed) return;
		device.idle = setTimeout(() => {
			const stream = device.stream;
			device.stream = undefined;
			device.size = undefined;
			void stream?.then((opened) => opened.close()).catch(() => undefined);
		}, IDLE_MS);
	}

	/** Sends a control message to `avd`'s screen (`scrcpy-wire.ts`). */
	send(avd: string, message: Buffer): void {
		void this.#devices
			.get(avd)
			?.stream?.then((stream) => stream.send(message))
			.catch(() => undefined);
	}

	/** Asks for a fresh key frame of `avd`'s screen. */
	refresh(avd: string): void {
		void this.#devices
			.get(avd)
			?.stream?.then((stream) => stream.refresh())
			.catch(() => undefined);
	}

	/** `avd`'s video size now. */
	sizeOf(avd: string): { readonly width: number; readonly height: number } | undefined {
		return this.#devices.get(avd)?.size;
	}

	/** Watcher `id` (`""`: an agent) uses `avd` now: shown as active for a moment. */
	used(avd: string, id: string): void {
		const { active } = this.#device(avd);
		const known = active.has(id);
		active.set(id, Date.now() + ACTIVE_MS);
		if (known) return;
		this.#tell();
		const settle = () => {
			const left = (active.get(id) ?? 0) - Date.now();
			if (left > 0) return this.#after(left, settle);
			active.delete(id);
			this.#tell();
		};
		this.#after(ACTIVE_MS, settle);
	}

	#after(ms: number, then: () => void): void {
		const timer = setTimeout(() => {
			this.#timers.delete(timer);
			then();
		}, ms);
		this.#timers.add(timer);
	}

	#device(avd: string): Device {
		const known = this.#devices.get(avd);
		if (known !== undefined) return known;
		const device: Device = {
			status: OFF,
			busy: false,
			stream: undefined,
			size: undefined,
			idle: undefined,
			viewers: new Set(),
			active: new Map(),
		};
		this.#devices.set(avd, device);
		return device;
	}

	#set(device: Device, status: DeviceStatus): void {
		device.status = status;
		this.#tell();
	}

	#tell(): void {
		if (this.#closed) return;
		const status: Record<string, DeviceStatus> = {};
		const watchers: Record<string, Watcher[]> = {};
		for (const [avd, device] of this.#devices) {
			status[avd] = device.status;
			watchers[avd] = watchersOf(device);
		}
		this.#publish({ avds: this.#avds, status, watchers, missing: this.#sdk === undefined, looking: !this.#looked });
	}
}

/** Who watches `device`: each person once however many pages they have, and an agent while it uses the screen. */
function watchersOf({ viewers, active }: Device): Watcher[] {
	const people = new Map<string, Watcher>();
	for (const { id, name } of viewers) people.set(id, { id, name, active: active.has(id) });
	const agent = active.has("") ? [{ id: "", name: "", active: true }] : [];
	return [...people.values(), ...agent];
}

function noSdk() {
	return invalid("args", "android: no Android SDK on this machine (set ANDROID_HOME, or install Android Studio)", {
		message: messages.message("missingDetail"),
	});
}
