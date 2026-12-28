// The simulator's view in a page of a real browser on a real Pi with a fake Android SDK (`fake-sdk/`): starting the
// device, its live picture (a real H.264 frame decoded), touches and typing reaching it, and what a Viewer sees.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { SimulatorKind, SimulatorView } from "../contract.ts";
import { controlled, freshDevice } from "./fake-device.node.ts";

const screenState = () => document.querySelector("[data-android-screen]")?.getAttribute("data-android-screen");

it("starts a device and shows its screen live, touched and typed on", async () => {
	await freshDevice();
	const page = await componentPage({ as: "editor" });
	page.show(await page.make(SimulatorKind, { name: "Phone" }), SimulatorView);
	await page.user.click(await page.screen.findByRole("button", { name: "Start Pixel 8" }));
	await waitFor(() => assert.equal(screenState(), "live"));
	const canvas = document.querySelector<HTMLCanvasElement>("[data-android-screen] canvas")!;
	assert.deepEqual([canvas.width, canvas.height], [144, 320], "the device's own shape");
	await page.user.click(canvas);
	await page.user.keyboard("a{Enter}");
	await waitFor(async () => {
		const sent = await controlled();
		// A finger down and up, the letter, Enter down and up.
		for (const start of ["0200", "0201", "010000000161", "000000000042", "000100000042"]) {
			assert.ok(
				sent.some((message) => message.includes(start)),
				`${start} in ${sent.join(" ")}`,
			);
		}
	});
	await page.screen.findByRole("list", { name: "Watching now" });
});

it("lets a Viewer watch, without buttons or touch, and follows a role given meanwhile", async () => {
	await freshDevice("Pixel_8");
	const page = await componentPage({ as: "viewer" });
	page.show(await page.make(SimulatorKind, { name: "Phone", input: { avd: "Pixel_8" } }), SimulatorView);
	await waitFor(() => assert.equal(screenState(), "live"));
	assert.equal(page.screen.queryByRole("button", { name: "Back" }), null);
	assert.equal(page.screen.queryByRole("button", { name: "Turn off" }), null);
	await page.setRole("participant");
	await page.screen.findByRole("button", { name: "Back" });
	assert.equal(page.screen.queryByRole("button", { name: "Turn off" }), null);
});

it("marks a picture for a feedback, and says where feedback can't go", async () => {
	await freshDevice("Pixel_8");
	const page = await componentPage({ as: "participant" });
	page.show(await page.make(SimulatorKind, { name: "Phone", input: { avd: "Pixel_8" } }), SimulatorView);
	await waitFor(() => assert.equal(screenState(), "live"));
	await page.user.click(await page.screen.findByRole("button", { name: "Send feedback" }));
	await page.user.type(await page.screen.findByRole("textbox", { name: "Your feedback" }), "Bigger, please");
	await page.user.click(document.querySelector("[data-android-marks]")!);
	await waitFor(() =>
		assert.equal(document.querySelector("[data-android-marks]")?.getAttribute("data-android-marks"), "1"),
	);
	await page.user.click(page.screen.getByRole("button", { name: "Send" }));
	// The test's place is a workspace, no session: the words stay to be sent elsewhere.
	await page.screen.findByText(/Feedback goes to a session's agent/);
	await page.screen.findByDisplayValue("Bigger, please");
});
