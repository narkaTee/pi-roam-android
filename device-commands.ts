// What is asked of a running device through `adb`: its picture, what is on its screen, steps on it, apps and logs.

import { invalid } from "@earendil-works/pi-roam/v1";
import type { InputStep, LogQuery, ScreenElement } from "./contract.ts";
import { messages } from "./messages.ts";
import { KEY_CODES } from "./scrcpy-wire.ts";
import { deviceQuoted, run, type Sdk } from "./sdk.ts";

/** A running device: the SDK it is reached with, and its serial. */
export type Running = { readonly sdk: Sdk; readonly serial: string };

function adb({ sdk, serial }: Running, args: readonly string[], timeout?: number): Promise<Buffer> {
	return run(sdk.adb, ["-s", serial, ...args], timeout);
}

async function shell(device: Running, command: string, timeout?: number): Promise<string> {
	return (await adb(device, ["shell", command], timeout)).toString("utf8");
}

/** Whether Android has booted. */
export async function booted(device: Running): Promise<boolean> {
	try {
		return (await shell(device, "getprop sys.boot_completed", 5_000)).trim() === "1";
	} catch {
		return false;
	}
}

/** The screen as a PNG, with its size in pixels. */
export async function screenshot(device: Running) {
	const png = await adb(device, ["exec-out", "screencap", "-p"]);
	// A PNG's header holds its width and height at bytes 16 and 20.
	if (png.length < 24 || png.toString("latin1", 1, 4) !== "PNG") {
		throw invalid("args", "android: the device gave no picture");
	}
	return {
		picture: { data: png.toString("base64"), mimeType: "image/png" },
		width: png.readUInt32BE(16),
		height: png.readUInt32BE(20),
	};
}

/** The package of the app in front, `""` when none is. */
export async function frontApp(device: Running): Promise<string> {
	const out = await shell(
		device,
		"dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity'",
	).catch(() => "");
	return / ([A-Za-z][\w.]*)\/\S+/.exec(out)?.[1] ?? "";
}

/** Where the accessibility tree is written on the device, for one read. */
const TREE = "/data/local/tmp/narkatee-window.xml";

/** What is on the screen: everything with words, an id or a tap. */
export async function elements(device: Running): Promise<ScreenElement[]> {
	const xml = await shell(device, `uiautomator dump ${TREE} >/dev/null && cat ${TREE}; rm -f ${TREE}`);
	if (!xml.includes("<hierarchy")) {
		throw invalid("args", "android: the screen can't be read now (it may be animating): take a screenshot instead");
	}
	return elementsOf(xml);
}

/** The elements of an accessibility tree as `uiautomator` writes it. */
export function elementsOf(xml: string): ScreenElement[] {
	const found: ScreenElement[] = [];
	for (const [, attributes] of xml.matchAll(/<node ([^>]*?)\/?>/g)) {
		const read = (name: string) => unescaped(new RegExp(`(?:^| )${name}="([^"]*)"`).exec(attributes!)?.[1] ?? "");
		const bounds = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(read("bounds"));
		if (bounds === null) continue;
		const [left, top, right, bottom] = bounds.slice(1).map(Number) as [number, number, number, number];
		const element: ScreenElement = {
			text: read("text"),
			description: read("content-desc"),
			id: read("resource-id"),
			type: read("class").split(".").at(-1)!,
			clickable: read("clickable") === "true",
			x: Math.round((left + right) / 2),
			y: Math.round((top + bottom) / 2),
			width: right - left,
			height: bottom - top,
		};
		if (element.width <= 0 || element.height <= 0) continue;
		if (element.text || element.description || element.id || element.clickable) found.push(element);
	}
	return found;
}

function unescaped(text: string): string {
	return text
		.replaceAll(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&apos;", "'")
		.replaceAll("&amp;", "&");
}

/** Does `steps` on the screen, in order. */
export async function input(device: Running, steps: readonly InputStep[]): Promise<void> {
	for (const step of steps) {
		if (step.kind === "wait") await new Promise((resolve) => setTimeout(resolve, step.ms));
		else await shell(device, commandOf(step));
	}
}

/** The device's command for one step. */
export function commandOf(step: Exclude<InputStep, { kind: "wait" }>): string {
	switch (step.kind) {
		case "tap":
			return `input tap ${step.x} ${step.y}`;
		case "swipe":
			return `input swipe ${step.x} ${step.y} ${step.toX} ${step.toY} ${step.ms ?? 300}`;
		case "key":
			return `input keyevent ${KEY_CODES[step.key]}`;
		case "text":
			if (!/^[\x20-\x7e]+$/.test(step.text)) {
				throw invalid(
					"args",
					"android: a text step takes plain ASCII on one line (use an enter key step between lines)",
					{
						message: messages.message("plainText"),
					},
				);
			}
			// `input text` reads `%s` as a space.
			return `input text ${deviceQuoted(step.text.replaceAll(" ", "%s"))}`;
	}
}

/** Installs `apk` over an installed one, test builds too. */
export async function install(device: Running, apk: string): Promise<void> {
	await adb(device, ["install", "-r", "-t", apk], 300_000);
}

/** Brings `app` to the front, stopped first when `restart`. */
export async function launch(device: Running, app: string, restart: boolean): Promise<void> {
	if (restart) await shell(device, `am force-stop ${deviceQuoted(app)}`);
	const out = await shell(device, `monkey -p ${deviceQuoted(app)} -c android.intent.category.LAUNCHER 1 2>&1; true`);
	if (!out.includes("Events injected: 1")) {
		throw invalid("args", `android: ${app} isn't installed or has nothing to launch`);
	}
}

const LEVELS = { verbose: "V", debug: "D", info: "I", warning: "W", error: "E" } as const;

/** The most log text one read answers. */
const LOG_MAX = 40_000;

/** The device's log lines `query` asks for, the newest last. */
export async function logs(device: Running, query: LogQuery): Promise<string> {
	const lines = query.lines ?? 200;
	const filter = `'*:${LEVELS[query.level ?? "info"]}'`;
	const since = query.seconds === undefined ? "" : `-T "$(( $(date +%s) - ${query.seconds} )).000"`;
	// An app's own lines are those of its processes now: none runs, none are read.
	const command =
		query.app === undefined
			? `logcat -d ${since} ${filter} | tail -n ${lines}`
			: `for p in $(pidof ${deviceQuoted(query.app)}); do logcat -d --pid=$p ${since} ${filter}; done | tail -n ${lines}`;
	return (await shell(device, command)).slice(-LOG_MAX);
}

/** What went wrong lately, for a feedback: the app's error lines and any crash of the last five minutes. */
export async function recentErrors(device: Running, app: string): Promise<string> {
	const crash = await shell(device, `logcat -b crash -d -T "$(( $(date +%s) - 300 )).000" | tail -n 40`).catch(
		() => "",
	);
	const own = app === "" ? "" : await logs(device, { app, level: "error", lines: 30, seconds: 300 }).catch(() => "");
	return `${crash}\n${own}`
		.split(/\r?\n/)
		.filter((line) => line.trim() !== "" && !line.startsWith("--------- "))
		.join("\n")
		.slice(-6_000);
}
