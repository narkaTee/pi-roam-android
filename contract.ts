// The simulator kind (`narkatee.android.simulator`): one Android virtual device of the machine Pi runs on, shown live
// to everyone who may watch it. Watch sees the screen and sends feedback to the session's agent; Control touches and
// types; Run starts and stops the emulator, installs and launches apps. Data only: every facet imports it.

import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	participant,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { androidPlugin } from "./plugin.ts";

/** The longest note a feedback carries, in characters. */
export const NOTE_MAX = 4_000;

/** The largest picture a feedback carries, in base64 characters (about 1.1 MB of JPEG). */
export const PICTURE_MAX = 1_500_000;

/** A virtual device's name, as the emulator lists it (`Pixel_8`). */
export const AvdName = str({ min: 1, max: 200, pattern: "^[A-Za-z0-9._-]+$" });

/** An app's package name (`com.example.app`). */
export const PackageName = str({ min: 1, max: 255, pattern: "^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$" });

/**
 * How the virtual device stands: `looking` (not known yet: the plugin just started), `off`, `starting` (until Android has booted), `on` (`serial` names it to `adb`),
 * `stopping`, `failed` (`detail`: the end of the emulator's log) or `missing` (no Android SDK on this machine).
 */
export const DeviceStatus = obj({
	kind: oneOf("looking", "off", "starting", "on", "stopping", "failed", "missing"),
	serial: str(),
	detail: str(),
});

/** How the virtual device stands (see `DeviceStatus`). */
export type DeviceStatus = Static<typeof DeviceStatus>;

/** Someone with the screen open, or an agent using it: `name` is `""` for an agent; `active` while they touch or type. */
export const Watcher = obj({ id: str(), name: str(), active: bool() });

/** Someone with the screen open (see `Watcher`). */
export type Watcher = Static<typeof Watcher>;

/** The keys the device takes by name. */
export const DeviceKey = oneOf(
	"back",
	"home",
	"recents",
	"enter",
	"backspace",
	"delete",
	"tab",
	"up",
	"down",
	"left",
	"right",
	"lineStart",
	"lineEnd",
);

/** A key the device takes (see `DeviceKey`). */
export type DeviceKey = Static<typeof DeviceKey>;

/** A distance on the device's screen, in its pixels. */
const Pixel = int({ min: 0, max: 20_000 });

/** One step of an agent's use of the screen, in the device's pixels as `screenshot` shows them. */
export const InputStep = union([
	obj({ kind: lit("tap"), x: Pixel, y: Pixel }),
	obj({ kind: lit("swipe"), x: Pixel, y: Pixel, toX: Pixel, toY: Pixel, ms: opt(int({ min: 50, max: 5_000 })) }),
	obj({ kind: lit("text"), text: str({ min: 1, max: 1_000 }) }),
	obj({ kind: lit("key"), key: DeviceKey }),
	obj({ kind: lit("wait"), ms: int({ min: 50, max: 5_000 }) }),
]);

/** One step of an agent's use of the screen (see `InputStep`). */
export type InputStep = Static<typeof InputStep>;

/** Something on the screen: its words, id and class, whether it takes taps, and its centre and size in pixels. */
export const ScreenElement = obj({
	text: str(),
	description: str(),
	id: str(),
	type: str(),
	clickable: bool(),
	x: num(),
	y: num(),
	width: num(),
	height: num(),
});

/** Something on the screen (see `ScreenElement`). */
export type ScreenElement = Static<typeof ScreenElement>;

/** Which of the device's log lines to read. */
export const LogQuery = obj({
	app: opt(PackageName),
	level: opt(oneOf("verbose", "debug", "info", "warning", "error")),
	lines: opt(int({ min: 1, max: 2_000 })),
	seconds: opt(int({ min: 1, max: 3_600 })),
});

/** Which of the device's log lines to read (see `LogQuery`). */
export type LogQuery = Static<typeof LogQuery>;

/** A picture's bytes, base64, with its type. */
export const Picture = obj({ data: str(), mimeType: str() });

/** A person's feedback as the transcript draws it; its picture stays with the simulator (`feedbackPicture`). */
export type FeedbackData = {
	readonly simulator: SimulatorId;
	readonly name: string;
	readonly feedback: string;
	readonly note: string | null;
};

/** A person's feedback in a session's transcript (see `FeedbackData`). */
export const Feedback = androidPlugin.entry<FeedbackData>("feedback");

/** A simulator's one view. */
export const SimulatorView = androidPlugin.view("simulator");

/** A simulator (see the file's head). */
export const SimulatorKind = androidPlugin.thing("simulator", {
	version: 1,
	make: { atLeast: editor },
	state: {
		/** The virtual device chosen; `""` until one is. */
		avd: str(),
		/** The machine's virtual devices, by name. */
		avds: arr(str()),
		status: DeviceStatus,
		watchers: arr(Watcher),
	},
	methods: {
		/** The address of the screen's socket (`screen-protocol.ts`), signed in once for the calling person. */
		attach: method(obj({}), obj({ url: str() })),
		/** The screen now, as a PNG in the device's pixels. */
		screenshot: method(obj({}), obj({ picture: Picture, width: int(), height: int() })),
		/** What is on the screen, from Android's accessibility tree. */
		elements: method(obj({}), obj({ app: str(), elements: arr(ScreenElement) })),
		/** Delivers a marked picture of the screen and a note to the agent of the session the caller sees this in. */
		feedback: method(
			obj({
				picture: str({ min: 1, max: PICTURE_MAX }),
				note: opt(str({ min: 1, max: NOTE_MAX })),
				requestId: str({ min: 1, max: 100, pattern: "^[A-Za-z0-9-]+$" }),
			}),
			nul(),
		),
		/** The picture of a feedback sent before. */
		feedbackPicture: method(obj({ feedback: str({ min: 1, max: 100 }) }), Picture),
		/** Does steps on the screen, in order. */
		input: method(obj({ steps: arr(InputStep, { min: 1, max: 50 }) }), nul()),
		/** Starts the virtual device, choosing `avd` when given; answers at once, `status` follows. */
		start: method(obj({ avd: opt(AvdName) }), DeviceStatus),
		stop: method(obj({}), nul()),
		/** Installs an APK file of the machine Pi runs on, over an installed one. */
		install: method(obj({ apk: str({ min: 1, max: 4_096 }) }), nul()),
		launch: method(obj({ app: PackageName, restart: opt(bool()) }), nul()),
		/** The device's log lines, the newest last. */
		logs: method(LogQuery, obj({ text: str() })),
	},
	ticks: {
		// Feedback comes with watching: whether a person may prompt the session's agent is that agent's to say.
		watch: {
			label: messages.message("tickWatch"),
			gives: [
				"avd",
				"avds",
				"status",
				"watchers",
				"attach",
				"screenshot",
				"elements",
				"feedback",
				"feedbackPicture",
			],
			atLeast: viewer,
		},
		control: { label: messages.message("tickControl"), gives: ["watch", "input"], atLeast: participant },
		// A session's agents hold at most Participant on what comes from the project above, and running it is their
		// work. What it does to the machine is checked against the machine's own access as well (`machine.ts`).
		run: {
			label: messages.message("tickRun"),
			gives: ["control", "start", "stop", "install", "launch", "logs"],
			atLeast: { people: editor, agents: participant },
		},
	},
	input: obj({ avd: opt(AvdName) }),
});

/** A simulator's id. */
export type SimulatorId = IdOf<typeof SimulatorKind>;

/** A simulator's id's schema (see `SimulatorId`). */
export const SimulatorId = str<SimulatorId>();
