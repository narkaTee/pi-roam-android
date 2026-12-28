// The screen's socket on the server (`/x/narkatee.android/screen/<workspace>/<simulator>`): video to one page, and that
// person's touches and keys to the device. Signed in by the single-use address `attach` answered, it holds the simulator
// as the person for its whole life: losing Watch closes it, and each touch asks Control as it is at that moment.

import {
	type Ctx,
	checkValue,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { abortWhenLost, Http, type HttpRequest, type WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { SimulatorId, SimulatorKind } from "./contract.ts";
import type { Devices, ScreenViewer } from "./devices.ts";
import { DevicesRegistry } from "./own.server.ts";
import { androidPlugin } from "./plugin.ts";
import { keyMessages, scrollMessage, textMessage, touchMessage, type VideoEvent } from "./scrcpy-wire.ts";
import {
	CLOSE_FORBIDDEN,
	CLOSE_GONE,
	CLOSE_OFF,
	DELTA_FRAME,
	FRAME_HEADER,
	KEY_FRAME,
	PageMessage,
	PING_MS,
	type ScreenMessage,
	VIDEO_WINDOW,
} from "./screen-protocol.ts";

const PATH = androidPlugin.route("screen");

/** The socket's address of `simulator` as seen from `workspace`. */
export function screenPath(workspace: WorkspaceId, simulator: SimulatorId): string {
	return `${PATH}/${encodeURIComponent(workspace)}/${encodeURIComponent(simulator)}`;
}

/** Serves the socket on `host`. */
export function serveScreen(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, androidPlugin.id("screen"), (self) => {
		const live = self.registry(DevicesRegistry);
		self.contribute(Http, {
			sockets: {
				[`${PATH}/:workspace/:simulator`]: (socket, request, ctx) =>
					attach(socket, request, live.value?.devices, ctx),
			},
		});
	});
}

async function attach(
	socket: WebSocketHandle,
	request: HttpRequest,
	devices: Devices | undefined,
	ctx: Ctx,
): Promise<void> {
	const { workspace, simulator } = request.params;
	// Chord types a socket's principal openly; Pi Roam's sign-ins only ever make its own.
	const person = ctx.principal as PiRoamPrincipal | undefined;
	if (
		checkValue(WorkspaceId, workspace) !== undefined ||
		checkValue(SimulatorId, simulator) !== undefined ||
		person?.kind !== "person"
	) {
		return socket.close(CLOSE_GONE, "gone");
	}
	if (devices === undefined) return socket.close(CLOSE_OFF, "restarting");
	// The address is the page's: both ids checked just above.
	const at = { workspace: workspace as WorkspaceId, thing: simulator as SimulatorId };
	const held = await ctx.get(SimulatorKind.contract, at).catch(() => undefined);
	if (held === undefined) return socket.close(CLOSE_FORBIDDEN, "forbidden");
	const avd = withTicks(held, "watch")?.avd.value;
	if (avd === undefined || socket.readyState !== socket.OPEN) {
		held.release();
		return socket.close(CLOSE_FORBIDDEN, "forbidden");
	}
	const lost = new AbortController();
	abortWhenLost(held, "status", lost, ctx);
	lost.signal.addEventListener("abort", () => socket.close(CLOSE_FORBIDDEN, "forbidden"), { once: true });
	const viewer = new PageViewer(socket, devices, avd, person.person, person.name, () => held.granted.has("control"));
	socket.once("close", () => {
		viewer.left();
		held.release();
	});
	try {
		await devices.watch(avd, viewer);
	} catch {
		socket.close(CLOSE_OFF, "off");
	}
}

/** Numbers the pages' fingers apart: two people touching at once are two fingers to Android. */
let pages = 0;

/** One page watching a screen. */
export class PageViewer implements ScreenViewer {
	readonly id: string;
	readonly name: string;
	readonly #socket: WebSocketHandle;
	readonly #devices: Devices;
	readonly #avd: string;
	readonly #mayControl: () => boolean;
	readonly #page = ++pages;
	readonly #ping: ReturnType<typeof setInterval>;
	/** The fingers down, by number, where they were last: lifted when the page goes or loses Control. */
	readonly #down = new Map<number, { readonly x: number; readonly y: number }>();
	#sent = 0;
	#acked = 0;
	/** No frame goes until the next key frame: at the start, and after falling behind. */
	#waiting = true;
	#behind = false;

	constructor(
		socket: WebSocketHandle,
		devices: Devices,
		avd: string,
		id: string,
		name: string,
		mayControl: () => boolean,
	) {
		this.#socket = socket;
		this.#devices = devices;
		this.#avd = avd;
		this.id = id;
		this.name = name;
		this.#mayControl = mayControl;
		this.#ping = setInterval(() => this.#say({ type: "ping" }), PING_MS);
		socket.on("message", (data: unknown, binary: boolean) => {
			if (!binary) this.#receive(String(data));
		});
	}

	video(event: VideoEvent): void {
		if (this.#socket.readyState !== this.#socket.OPEN) return;
		if (event.kind === "size") {
			this.#say({ type: "size", width: event.width, height: event.height });
			this.#waiting = true;
			return;
		}
		if (this.#behind || (this.#waiting && !event.key)) return;
		this.#waiting = false;
		const frame = Buffer.allocUnsafe(FRAME_HEADER + event.data.length);
		frame[0] = event.key ? KEY_FRAME : DELTA_FRAME;
		frame.writeDoubleBE(event.time, 1);
		event.data.copy(frame, FRAME_HEADER);
		this.#socket.send(frame, { binary: true });
		this.#sent += frame.length;
		if (this.#sent - this.#acked > VIDEO_WINDOW) {
			this.#behind = true;
			this.#waiting = true;
		}
	}

	ended(): void {
		this.#socket.close(CLOSE_OFF, "off");
	}

	/** The page's socket closed. */
	left(): void {
		clearInterval(this.#ping);
		this.#lift();
		this.#devices.unwatch(this.#avd, this);
	}

	#receive(text: string): void {
		if (this.#socket.readyState !== this.#socket.OPEN) return;
		let message: unknown;
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		if (checkValue(PageMessage, message) !== undefined) return;
		this.#act(message as PageMessage);
	}

	#act(message: PageMessage): void {
		if (message.type === "ack") {
			this.#acked = Math.min(this.#sent, this.#acked + message.bytes);
			if (this.#behind && this.#sent - this.#acked <= VIDEO_WINDOW / 4) {
				this.#behind = false;
				this.#devices.refresh(this.#avd);
			}
			return;
		}
		if (!this.#mayControl()) {
			this.#lift();
			return;
		}
		this.#devices.used(this.#avd, this.id);
		switch (message.type) {
			case "touch": {
				// A move or an up without its down (Control given mid-touch) is no touch.
				if (message.action !== "down" && !this.#down.has(message.pointer)) return;
				if (message.action === "up") this.#down.delete(message.pointer);
				else this.#down.set(message.pointer, message);
				this.#touch(message.action, message.pointer, message);
				return;
			}
			case "scroll": {
				const at = this.#at(message);
				if (at !== undefined) this.#devices.send(this.#avd, scrollMessage(at, message.dx, message.dy));
				return;
			}
			case "text":
				this.#devices.send(this.#avd, textMessage(message.text));
				return;
			case "key":
				this.#devices.send(this.#avd, keyMessages(message.key));
				return;
		}
	}

	#touch(action: "down" | "move" | "up", pointer: number, position: { readonly x: number; readonly y: number }): void {
		const at = this.#at(position);
		if (at !== undefined) this.#devices.send(this.#avd, touchMessage(action, this.#page * 10 + pointer, at));
	}

	#at({ x, y }: { readonly x: number; readonly y: number }) {
		const size = this.#devices.sizeOf(this.#avd);
		if (size === undefined) return undefined;
		const { width, height } = size;
		return {
			x: Math.min(width - 1, Math.round(x * width)),
			y: Math.min(height - 1, Math.round(y * height)),
			width,
			height,
		};
	}

	#lift(): void {
		for (const [pointer, position] of this.#down) this.#touch("up", pointer, position);
		this.#down.clear();
	}

	#say(message: ScreenMessage): void {
		if (this.#socket.readyState === this.#socket.OPEN) this.#socket.send(JSON.stringify(message));
	}
}
