// One device's screen as video, shared by everyone who watches: scrcpy's server started on the device through `adb`, its
// video socket read (`scrcpy-wire.ts`) and its control socket written, both through one forwarded port of loopback.
// scrcpy starts a fresh key frame when asked, so a watcher may join at any time.

import { type ChildProcess, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { connect, type Socket } from "node:net";
import type { Running } from "./device-commands.ts";
import { RESET_VIDEO, type VideoEvent, VideoReader } from "./scrcpy-wire.ts";
import { run } from "./sdk.ts";

const VERSION = "5.2";
const ON_DEVICE = "/data/local/tmp/narkatee-scrcpy-5.2.jar";

/** The video's longest side in pixels, its frames per second and bits per second: sharp in a pane, light on the CPU. */
const OPTIONS = ["max_size=1280", "max_fps=30", "video_bit_rate=4000000"];

// Its own cleanup would delete the file on the device, maybe the one a next stream just put there: off (`cleanup`).

/** How often a connect is tried until scrcpy listens, and how long apart. */
const TRIES = 100;
const TRY_MS = 100;

/** Resets asked within this time are one. */
const RESET_MS = 300;

/** What a stream tells: its video, and its end (once, unless it was closed). */
export type StreamEvents = {
	readonly onVideo: (event: VideoEvent) => void;
	readonly onEnd: () => void;
};

/** A device's screen (see the file's head). */
export class ScreenStream {
	readonly #process: ChildProcess;
	readonly #video: Socket;
	readonly #control: Socket;
	readonly #unforward: () => void;
	#reset: ReturnType<typeof setTimeout> | undefined;
	#closed = false;

	private constructor(process: ChildProcess, video: Socket, control: Socket, unforward: () => void) {
		this.#process = process;
		this.#video = video;
		this.#control = control;
		this.#unforward = unforward;
	}

	/** Starts `device`'s stream with scrcpy's server from `jar`. */
	static async open(device: Running, jar: string, events: StreamEvents): Promise<ScreenStream> {
		const { sdk, serial } = device;
		await run(sdk.adb, ["-s", serial, "push", jar, ON_DEVICE]);
		const id = randomInt(1, 0x7fffffff).toString(16).padStart(8, "0");
		const forwarded = await run(sdk.adb, ["-s", serial, "forward", "tcp:0", `localabstract:scrcpy_${id}`]);
		const port = Number(forwarded.toString("utf8").trim());
		const unforward = () =>
			void run(sdk.adb, ["-s", serial, "forward", "--remove", `tcp:${port}`]).catch(() => undefined);
		const server = spawn(
			sdk.adb,
			[
				"-s",
				serial,
				"shell",
				`CLASSPATH=${ON_DEVICE} app_process / com.genymobile.scrcpy.Server ${VERSION} scid=${id} audio=false ` +
					`tunnel_forward=true send_device_meta=false clipboard_autosync=false cleanup=false log_level=warn ${OPTIONS.join(" ")}`,
			],
			{ stdio: "ignore" },
		);
		// A program that can't start says so here; the connect below then gives up.
		server.on("error", () => undefined);
		try {
			const { socket: video, first } = await firstByte(port, server);
			const control = await connected(port);
			const stream = new ScreenStream(server, video, control, unforward);
			stream.#listen(first, events);
			return stream;
		} catch (error) {
			server.kill();
			unforward();
			throw error;
		}
	}

	#listen(first: Buffer, events: StreamEvents): void {
		const reader = new VideoReader();
		const read = (bytes: Buffer) => {
			if (this.#closed) return;
			for (const event of reader.read(bytes)) events.onVideo(event);
		};
		const end = () => {
			if (this.#closed) return;
			this.close();
			events.onEnd();
		};
		for (const socket of [this.#video, this.#control]) {
			socket.setNoDelay(true);
			socket.on("close", end);
			socket.on("error", end);
		}
		// What the device says back (its clipboard) isn't used.
		this.#control.resume();
		this.#process.on("exit", end);
		read(first);
		this.#video.on("data", read);
		this.#video.resume();
	}

	/** Sends a control message (`scrcpy-wire.ts`). */
	send(message: Buffer): void {
		if (!this.#closed) this.#control.write(message);
	}

	/** Asks for a fresh key frame. */
	refresh(): void {
		this.#reset ??= setTimeout(() => {
			this.#reset = undefined;
			this.send(RESET_VIDEO);
		}, RESET_MS);
	}

	/** Ends the stream; its end isn't told. */
	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		clearTimeout(this.#reset);
		this.#video.destroy();
		this.#control.destroy();
		this.#process.kill();
		this.#unforward();
	}
}

/**
 * The first socket, once scrcpy accepted it: `adb` accepts a connect also while nothing listens on the device and closes
 * it again, so only scrcpy's first byte says it is there. What came after that byte is `first`.
 */
async function firstByte(port: number, server: ChildProcess): Promise<{ socket: Socket; first: Buffer }> {
	for (let attempt = 0; attempt < TRIES && server.exitCode === null; attempt++) {
		const socket = await connected(port).catch(() => undefined);
		const first = await new Promise<Buffer | undefined>((resolve) => {
			if (socket === undefined) return resolve(undefined);
			socket.once("data", (bytes: Buffer) => {
				socket.pause();
				resolve(bytes);
			});
			socket.once("close", () => resolve(undefined));
			socket.once("error", () => resolve(undefined));
		});
		if (socket !== undefined && first !== undefined) return { socket, first: first.subarray(1) };
		await new Promise((resolve) => setTimeout(resolve, TRY_MS));
	}
	throw new Error("android: the device's screen could not be read (scrcpy did not start)");
}

function connected(port: number): Promise<Socket> {
	return new Promise((resolve, reject) => {
		const socket = connect(port, "127.0.0.1");
		socket.once("error", reject);
		socket.once("connect", () => {
			socket.off("error", reject);
			resolve(socket);
		});
	});
}
