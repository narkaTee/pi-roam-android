// scrcpy 5.2's wire format, both ways: the video socket's packets read as they arrive (`VideoReader`), and the control
// socket's messages written. Pure: no socket, no process. All numbers are big-endian.

import type { DeviceKey } from "./contract.ts";

/** What the video socket says: the screen's size (at the start and at every rotation), or one frame. */
export type VideoEvent =
	| { readonly kind: "size"; readonly width: number; readonly height: number }
	| { readonly kind: "frame"; readonly key: boolean; readonly time: number; readonly data: Buffer };

const SESSION = 0x80000000;
const CONFIG = 0x40000000;
const KEY = 0x20000000;

/** A packet's header: 8 bytes of flags and time, 4 of length (a session packet: 4 of flags, its width, its height). */
const HEADER = 12;

/** Reads the video socket's bytes, in pieces of any size. The codec's parameter sets are put before the next frame. */
export class VideoReader {
	#held: Buffer = Buffer.alloc(0);
	#config: Buffer | undefined;
	#started = false;

	/** The events `bytes` complete. */
	read(bytes: Buffer): VideoEvent[] {
		this.#held = this.#held.length === 0 ? bytes : Buffer.concat([this.#held, bytes]);
		const events: VideoEvent[] = [];
		if (!this.#started) {
			// The codec's four letters come once, before any packet.
			if (this.#held.length < 4) return events;
			this.#held = this.#held.subarray(4);
			this.#started = true;
		}
		while (this.#held.length >= HEADER) {
			const flags = this.#held.readUInt32BE(0);
			if (flags >= SESSION) {
				events.push({ kind: "size", width: this.#held.readUInt32BE(4), height: this.#held.readUInt32BE(8) });
				this.#held = this.#held.subarray(HEADER);
				continue;
			}
			const end = HEADER + this.#held.readUInt32BE(8);
			if (this.#held.length < end) break;
			const data = this.#held.subarray(HEADER, end);
			if ((flags & CONFIG) !== 0) this.#config = data;
			else {
				const time = (flags & 0x1fffffff) * 2 ** 32 + this.#held.readUInt32BE(4);
				const config = this.#config;
				this.#config = undefined;
				events.push({
					kind: "frame",
					key: (flags & KEY) !== 0,
					time,
					data: config === undefined ? data : Buffer.concat([config, data]),
				});
			}
			this.#held = this.#held.subarray(end);
		}
		return events;
	}
}

/** Android's key codes for the keys the device takes. */
export const KEY_CODES: Readonly<Record<DeviceKey, number>> = {
	back: 4,
	home: 3,
	recents: 187,
	enter: 66,
	backspace: 67,
	delete: 112,
	tab: 61,
	up: 19,
	down: 20,
	left: 21,
	right: 22,
	lineStart: 122,
	lineEnd: 123,
};

const TOUCH_ACTIONS = { down: 0, up: 1, move: 2 } as const;

/** A position on the video and the video's size, which scrcpy maps to the screen. */
export type VideoPoint = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

function writePoint(message: Buffer, at: number, { x, y, width, height }: VideoPoint): void {
	message.writeInt32BE(x, at);
	message.writeInt32BE(y, at + 4);
	message.writeUInt16BE(width, at + 8);
	message.writeUInt16BE(height, at + 10);
}

/** A finger down, moved or up. */
export function touchMessage(action: keyof typeof TOUCH_ACTIONS, pointer: number, at: VideoPoint): Buffer {
	const message = Buffer.alloc(32);
	message[0] = 2;
	message[1] = TOUCH_ACTIONS[action];
	message.writeBigInt64BE(BigInt(pointer), 2);
	writePoint(message, 10, at);
	message.writeUInt16BE(action === "up" ? 0 : 0xffff, 22);
	return message;
}

/** A scroll at a position, in wheel steps (-16 to 16). */
export function scrollMessage(at: VideoPoint, dx: number, dy: number): Buffer {
	const message = Buffer.alloc(21);
	message[0] = 3;
	writePoint(message, 1, at);
	const fixed = (steps: number) => Math.max(-0x8000, Math.min(0x7fff, Math.round((steps / 16) * 0x8000)));
	message.writeInt16BE(fixed(dx), 13);
	message.writeInt16BE(fixed(dy), 15);
	return message;
}

/** A key pressed and let go. */
export function keyMessages(key: DeviceKey): Buffer {
	return Buffer.concat(
		[0, 1].map((action) => {
			const message = Buffer.alloc(14);
			message[1] = action;
			message.writeInt32BE(KEY_CODES[key], 2);
			return message;
		}),
	);
}

/** The longest text one inject message carries. */
const INJECT_MAX = 300;

/**
 * Text typed into the focused field. Android's virtual keyboard has keys for plain ASCII only: anything else goes
 * through the device's clipboard, pasted at once.
 */
export function textMessage(text: string): Buffer {
	const bytes = Buffer.from(text, "utf8");
	if (bytes.length <= INJECT_MAX && /^[\x20-\x7e]*$/.test(text)) {
		const message = Buffer.alloc(5 + bytes.length);
		message[0] = 1;
		message.writeUInt32BE(bytes.length, 1);
		bytes.copy(message, 5);
		return message;
	}
	const message = Buffer.alloc(14 + bytes.length);
	message[0] = 9;
	message[9] = 1;
	message.writeUInt32BE(bytes.length, 10);
	bytes.copy(message, 14);
	return message;
}

/** Asks for a fresh key frame. */
export const RESET_VIDEO: Buffer = Buffer.from([17]);
