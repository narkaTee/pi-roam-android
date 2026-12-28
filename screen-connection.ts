// The page's end of the screen's socket (`screen-protocol.ts`), kept connected with a fresh address per attempt, and the
// H.264 decoder behind it, drawing each frame to a canvas as it comes. A decoder that fails is made anew once at the
// next key frame of a new connection; failing again, the screen says it can't be shown.

import {
	type ConnectionState,
	type Context,
	isChordError,
	keepConnected,
	type LoopEnvironment,
	type LoopLink,
	type SocketEvents,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { Action } from "@earendil-works/pi-roam/v1/web";
import {
	CLOSE_FORBIDDEN,
	CLOSE_GONE,
	codecOf,
	FRAME_HEADER,
	KEY_FRAME,
	type PageMessage,
	PING_MS,
	type ScreenMessage,
} from "./screen-protocol.ts";

/** How the screen stands: `live` once a frame of this connection was drawn, `broken` when its video can't be decoded. */
export type ScreenState = "connecting" | "live" | "broken";

/** What a connection works with. */
export type ScreenOptions = {
	readonly canvas: HTMLCanvasElement;
	readonly attach: (context: Context) => Promise<{ readonly url: string }>;
	/** The view's `useAction`'s `overlap` now: calls go through it. */
	readonly runOf: () => Action["overlap"];
	readonly onState: (state: ScreenState) => void;
};

/** A socket silent this long missed three pings: it is replaced. */
const SILENCE_MS = 3 * PING_MS;

/** Frames the decoder may hold: more, and it starts again at a key frame. */
const QUEUE_MAX = 30;

/** Whether this page can decode video: only a secure one (https, localhost) has the decoder. */
export function canShowVideo(): boolean {
	return typeof VideoDecoder !== "undefined";
}

/** A device's screen on a canvas (see the file's head). */
export class ScreenConnection {
	readonly #options: ScreenOptions;
	#loop: { stop(): void } | undefined;
	#socket: WebSocket | undefined;
	#decoder: VideoDecoder | undefined;
	#codec: string | undefined;
	#failures = 0;
	#final = false;

	constructor(options: ScreenOptions) {
		this.#options = options;
	}

	start(): void {
		this.#loop = keepConnected({
			open: (events) => this.#open(events),
			onState: (state: ConnectionState) => {
				if (state !== "connected" && !this.#final) this.#options.onState("connecting");
			},
			canRetry: async () => !this.#final,
			environment: pageEnvironment(),
		});
	}

	stop(): void {
		this.#final = true;
		this.#loop?.stop();
		this.#loop = undefined;
		this.#dropDecoder();
	}

	/** Sends the person's touch or key; while nothing is connected it goes nowhere. */
	send(message: PageMessage): void {
		if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
	}

	#open(events: SocketEvents): LoopLink {
		const listeners: (() => void)[] = [];
		const abort = new AbortController();
		let socket: WebSocket | undefined;
		let silence: ReturnType<typeof setTimeout> | undefined;
		const end = () => {
			if (abort.signal.aborted) return;
			abort.abort();
			clearTimeout(silence);
			if (socket !== undefined && socket.readyState <= WebSocket.OPEN) socket.close();
			if (this.#socket === socket) this.#socket = undefined;
			for (const listener of listeners) listener();
		};
		const heard = () => {
			events.received();
			clearTimeout(silence);
			silence = setTimeout(end, SILENCE_MS);
		};
		void this.#options
			.runOf()(async (ctx) => {
				try {
					return (await this.#options.attach(withAbortSignal(abort.signal, ctx))).url;
				} catch (error) {
					// Watch is gone: no new address will come.
					if (isChordError(error) && (error.code === "forbidden" || error.code === "gone")) this.#final = true;
					throw error;
				}
			})
			.then((attached) => {
				if (abort.signal.aborted) return;
				if (attached.kind !== "done") return end();
				socket = new WebSocket(new URL(attached.value, location.href.replace(/^http/, "ws")));
				socket.binaryType = "arraybuffer";
				socket.onopen = () => {
					if (abort.signal.aborted) return;
					this.#socket = socket;
					this.#dropDecoder();
					events.opened();
					heard();
				};
				socket.onmessage = ({ data }) => {
					if (abort.signal.aborted) return;
					heard();
					if (data instanceof ArrayBuffer) {
						this.#frame(new Uint8Array(data));
						this.send({ type: "ack", bytes: data.byteLength });
						return;
					}
					// The server's text frames are its JSON messages (`screen-protocol.ts`).
					const message = JSON.parse(String(data)) as ScreenMessage;
					// The canvas takes each frame's own size; a new size only means the decoder starts again.
					if (message.type === "size") this.#dropDecoder();
				};
				socket.onclose = ({ code }) => {
					if (abort.signal.aborted) return;
					if (code === CLOSE_FORBIDDEN || code === CLOSE_GONE) this.#final = true;
					end();
				};
			});
		return {
			onClose: (listener) => {
				if (abort.signal.aborted) listener();
				else listeners.push(listener);
			},
			close: end,
		};
	}

	#frame(bytes: Uint8Array): void {
		const key = bytes[0] === KEY_FRAME;
		const time = new DataView(bytes.buffer, bytes.byteOffset).getFloat64(1);
		const data = bytes.subarray(FRAME_HEADER);
		if (key) {
			const codec = codecOf(data);
			if (codec !== undefined && (this.#decoder === undefined || codec !== this.#codec)) this.#makeDecoder(codec);
		}
		const decoder = this.#decoder;
		if (decoder === undefined) return;
		// A page in the background decodes slowly: it starts again rather than show what is long past.
		if (!key && decoder.decodeQueueSize > QUEUE_MAX) {
			this.#dropDecoder();
			this.#socket?.close();
			return;
		}
		decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: time, data }));
	}

	#makeDecoder(codec: string): void {
		this.#dropDecoder();
		const { canvas, onState } = this.#options;
		const drawing = canvas.getContext("2d");
		const decoder: VideoDecoder = new VideoDecoder({
			output: (frame) => {
				if (this.#decoder === decoder && drawing !== null) {
					if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth;
					if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight;
					drawing.drawImage(frame, 0, 0);
					this.#failures = 0;
					onState("live");
				}
				frame.close();
			},
			error: () => {
				if (this.#decoder !== decoder) return;
				this.#decoder = undefined;
				this.#failures++;
				if (this.#failures > 1) {
					this.#final = true;
					onState("broken");
				}
				this.#socket?.close();
			},
		});
		decoder.configure({ codec, optimizeForLatency: true });
		this.#decoder = decoder;
		this.#codec = codec;
	}

	#dropDecoder(): void {
		const decoder = this.#decoder;
		this.#decoder = undefined;
		if (decoder !== undefined && decoder.state !== "closed") decoder.close();
	}
}

/** The clock, and the moments a page may have been away: visible again, online again, back from the browser's cache. */
function pageEnvironment(): LoopEnvironment {
	return {
		now: () => Date.now(),
		after: (ms, callback) => {
			const timer = setTimeout(callback, ms);
			return () => clearTimeout(timer);
		},
		online: () => navigator.onLine,
		onWake: (listener) => {
			const visible = () => {
				if (document.visibilityState === "visible") listener();
			};
			window.addEventListener("online", listener);
			window.addEventListener("pageshow", listener);
			document.addEventListener("visibilitychange", visible);
			return () => {
				window.removeEventListener("online", listener);
				window.removeEventListener("pageshow", listener);
				document.removeEventListener("visibilitychange", visible);
			};
		},
	};
}
