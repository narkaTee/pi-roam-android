// SDK discovery is exercised against temporary files, including Windows executable names on any host.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { findSdk } from "../sdk.ts";

describe("SDK discovery", () => {
	it("finds the Windows SDK in LOCALAPPDATA, after incomplete environment roots", async () => {
		const home = await mkdtemp(join(tmpdir(), "android-sdk-test-"));
		try {
			const root = join(home, "local data", "Android", "Sdk");
			await mkdir(join(root, "platform-tools"), { recursive: true });
			await mkdir(join(root, "emulator"), { recursive: true });
			await writeFile(join(root, "platform-tools", "adb.exe"), "");
			await writeFile(join(root, "emulator", "emulator.exe"), "");
			assert.deepEqual(
				await findSdk(
					{ ANDROID_HOME: join(home, "missing"), LOCALAPPDATA: join(home, "local data") },
					home,
					"win32",
				),
				{
					root,
					adb: join(root, "platform-tools", "adb.exe"),
					emulator: join(root, "emulator", "emulator.exe"),
				},
			);
			assert.equal(await findSdk({ LOCALAPPDATA: join(home, "local data") }, home, "linux"), undefined);
		} finally {
			await rm(home, { recursive: true, force: true });
		}
	});

	it("prefers ANDROID_HOME and falls back to the Windows home location", async () => {
		const home = await mkdtemp(join(tmpdir(), "android-sdk-test-"));
		try {
			const chosen = join(home, "chosen");
			const fallback = join(home, "AppData", "Local", "Android", "Sdk");
			for (const root of [chosen, fallback]) {
				await mkdir(join(root, "platform-tools"), { recursive: true });
				await mkdir(join(root, "emulator"), { recursive: true });
				await writeFile(join(root, "platform-tools", "adb.exe"), "");
				await writeFile(join(root, "emulator", "emulator.exe"), "");
			}
			assert.equal((await findSdk({ ANDROID_HOME: chosen }, home, "win32"))?.root, chosen);
			assert.equal((await findSdk({}, home, "win32"))?.root, fallback);
			await rm(join(chosen, "emulator", "emulator.exe"));
			assert.equal((await findSdk({ ANDROID_HOME: chosen }, home, "win32"))?.root, fallback);
		} finally {
			await rm(home, { recursive: true, force: true });
		}
	});
});
