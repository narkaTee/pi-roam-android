// The machine's Android SDK: where it is, its virtual devices, and `adb` run to its end. No shell on this machine is
// involved: arguments go to the program as they are. What goes to the device's own shell is quoted (`deviceQuoted`).

import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { invalid } from "@earendil-works/pi-roam/v1";

/** The SDK's two programs. */
export type Sdk = { readonly root: string; readonly adb: string; readonly emulator: string };

/** The SDK named by `ANDROID_HOME` or `ANDROID_SDK_ROOT`, else where Android Studio installs it. */
export async function findSdk(
	env: NodeJS.ProcessEnv = process.env,
	home: string = homedir(),
	platform: NodeJS.Platform = process.platform,
): Promise<Sdk | undefined> {
	const windows = platform === "win32";
	const roots = [
		env.ANDROID_HOME,
		env.ANDROID_SDK_ROOT,
		...(windows
			? [join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Android", "Sdk")]
			: [join(home, "Android", "Sdk"), join(home, "Library", "Android", "sdk")]),
	];
	for (const root of roots) {
		if (root === undefined || root === "") continue;
		const suffix = windows ? ".exe" : "";
		const sdk = {
			root,
			adb: join(root, "platform-tools", `adb${suffix}`),
			emulator: join(root, "emulator", `emulator${suffix}`),
		};
		try {
			await Promise.all([access(sdk.adb), access(sdk.emulator)]);
			return sdk;
		} catch {
			// Not a whole SDK: the next place.
		}
	}
	return undefined;
}

/** The most output a run keeps: a screenshot of a large tablet is under 20 MB. */
const OUTPUT_MAX = 64 * 1024 * 1024;

/** Runs `program` to its end and answers its output; refused with its last words when it fails or takes too long. */
export function run(program: string, args: readonly string[], timeout = 30_000): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		execFile(program, [...args], { encoding: "buffer", maxBuffer: OUTPUT_MAX, timeout }, (error, stdout, stderr) => {
			if (error === null) return resolve(stdout);
			const said = `${stderr.toString("utf8")}\n${stdout.toString("utf8")}`.trim().slice(-1_000);
			reject(invalid("args", `android: ${said || error.message}`));
		});
	});
}

/** `text` as one word of the device's shell. */
export function deviceQuoted(text: string): string {
	return `'${text.replaceAll("'", "'\\''")}'`;
}

/** The machine's virtual devices, by name. The emulator may print notes among them. */
export async function listAvds(sdk: Sdk): Promise<string[]> {
	const out = (await run(sdk.emulator, ["-list-avds"])).toString("utf8");
	return out
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => /^[A-Za-z0-9._-]+$/.test(line))
		.sort();
}

/** The running emulators: each virtual device's name and its serial. */
export async function runningAvds(sdk: Sdk): Promise<Map<string, string>> {
	const out = (await run(sdk.adb, ["devices"])).toString("utf8");
	const serials = [...out.matchAll(/^(emulator-\d+)\s+device\b/gm)].map((match) => match[1]!);
	const named = await Promise.all(
		serials.map(async (serial): Promise<[string, string] | undefined> => {
			try {
				const name = (await run(sdk.adb, ["-s", serial, "emu", "avd", "name"], 5_000)).toString("utf8");
				return [name.split(/\r?\n/)[0]!.trim(), serial];
			} catch {
				// Closing right now: not running.
				return undefined;
			}
		}),
	);
	return new Map(named.filter((one) => one !== undefined));
}
