// The simulator's tools as an agent's script calls them, in a real session's worker, on a fake Android SDK.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let state: string;
let t: TestServer | undefined;
let h: TestHarness | undefined;
beforeEach(async () => {
	state = mkdtempSync(join(tmpdir(), "narkatee-android-"));
	process.env.FAKE_ANDROID = state;
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [ROOT] }, context);
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
		rmSync(state, { recursive: true, force: true });
	}
});

/** Runs `code` as the agent's script and answers what it returned. */
async function script(code: string): Promise<string> {
	h!.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h!.ask("Go.", context)).status, "done");
	return h!.results()[0]!.text;
}

it("makes, starts, installs, launches, looks and taps from one script", async () => {
	const said = await script(`
		const S = "narkatee__android__simulator__";
		const { simulator } = await tools[S + "make"]({ name: "Phone", avd: "Pixel_8" });
		const { status } = await tools[S + "start"]({ simulator });
		await tools[S + "install"]({ simulator, apk: "/work/app.apk" });
		await tools[S + "launch"]({ simulator, app: "com.example.app", restart: true });
		const { width, height } = await tools[S + "screenshot"]({ simulator });
		await tools[S + "input"]({ simulator, steps: [{ kind: "tap", x: 5, y: 6 }, { kind: "text", text: "a b" }] });
		const { text } = await tools[S + "logs"]({ simulator });
		return { kind: status.kind, serial: status.serial, width, height, text };
	`);
	const answer = JSON.parse(said.slice(said.indexOf("{")));
	assert.deepEqual(answer, { kind: "on", serial: "emulator-5554", width: 1080, height: 2400, text: "I hello\n" });
	const commands = readFileSync(join(state, "commands.log"), "utf8");
	assert.match(commands, /install -r -t \/work\/app\.apk\n/);
	assert.match(commands, /am force-stop 'com\.example\.app'\n/);
	assert.match(commands, /input tap 5 6\n(.*\n)*.*input text 'a%sb'\n/);
});

it("tells the agent which devices there are, and what is wrong with a path", async () => {
	const said = await script(`
		const S = "narkatee__android__simulator__";
		const { simulator } = await tools[S + "make"]({ name: "Phone" });
		const wrong = [];
		try { await tools[S + "start"]({ simulator }); } catch (error) { wrong.push(String(error)); }
		await tools[S + "start"]({ simulator, avd: "Pixel_8" });
		try { await tools[S + "install"]({ simulator, apk: "app.apk" }); } catch (error) { wrong.push(String(error)); }
		return wrong.join(" | ");
	`);
	assert.match(said, /one of: Broken, Pixel_8/);
	assert.match(said, /full path/);
});
