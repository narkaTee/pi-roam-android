// The fake Android's state, in the test's process: which device runs, and what its screen was sent.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A fake Android of this case's own, with `avd` running when given. */
export async function freshDevice(avd?: string): Promise<void> {
	const state = mkdtempSync(join(tmpdir(), "narkatee-android-"));
	mkdirSync(state, { recursive: true });
	process.env.FAKE_ANDROID = state;
	if (avd !== undefined) writeFileSync(join(state, "running"), avd);
}

/** The control messages the device's screen got, as hex. */
export async function controlled(): Promise<string[]> {
	const path = join(process.env.FAKE_ANDROID!, "control.hex");
	return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
}
