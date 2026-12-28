// The screen socket's messages, between a page and the server. Binary frames are video, to the page only: one byte
// (`KEY_FRAME` or `DELTA_FRAME`), the frame's time in microseconds as a float64, then H.264 in Annex B; a key frame
// carries its parameter sets, so a page can start at any of them. Text frames are the JSON messages below.
//
// The page acknowledges the video bytes it got. A page more than `VIDEO_WINDOW` behind gets no frames until it caught
// up, then starts again at a fresh key frame: a slow connection sees fewer frames, never old ones.

import { int, lit, num, obj, oneOf, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { DeviceKey } from "./contract.ts";

export const KEY_FRAME = 1;
export const DELTA_FRAME = 0;

/** The bytes before a video frame's H.264. */
export const FRAME_HEADER = 9;

/** Video a page may have unacknowledged. */
export const VIDEO_WINDOW = 512 * 1024;

/** How often the server pings, so a page notices a dead connection. */
export const PING_MS = 10_000;

/** The close codes after which a page stops: its access is gone, the simulator is gone. */
export const CLOSE_FORBIDDEN = 4403;
export const CLOSE_GONE = 4404;

/** The device isn't on (any more): the page attaches again once its status says `on`. */
export const CLOSE_OFF = 4410;

/** What the server sends as text. */
export type ScreenMessage =
	| { readonly type: "size"; readonly width: number; readonly height: number }
	| { readonly type: "ping" };

/** A position on the screen: 0 at its left or top, 1 at its right or bottom. */
const Unit = num({ min: 0, max: 1 });

/** What a page sends, checked by the server (its trust boundary). All but `ack` need Control. */
export const PageMessage = union([
	obj({ type: lit("ack"), bytes: int({ min: 0 }) }),
	obj({
		type: lit("touch"),
		action: oneOf("down", "move", "up"),
		pointer: int({ min: 0, max: 9 }),
		x: Unit,
		y: Unit,
	}),
	obj({ type: lit("scroll"), x: Unit, y: Unit, dx: num({ min: -16, max: 16 }), dy: num({ min: -16, max: 16 }) }),
	obj({ type: lit("text"), text: str({ min: 1, max: 5_000 }) }),
	obj({ type: lit("key"), key: DeviceKey }),
]);

/** What a page sends (see `PageMessage`). */
export type PageMessage = Static<typeof PageMessage>;

/**
 * The codec string of an H.264 key frame (`avc1.42c029`), read from its sequence parameter set; `undefined` when it
 * holds none.
 */
export function codecOf(frame: Uint8Array): string | undefined {
	for (let at = 0; at + 6 < frame.length; at++) {
		if (frame[at] !== 0 || frame[at + 1] !== 0 || frame[at + 2] !== 1) continue;
		if ((frame[at + 3]! & 0x1f) !== 7) continue;
		const profile = [frame[at + 4]!, frame[at + 5]!, frame[at + 6]!];
		return `avc1.${profile.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
	}
	return undefined;
}
