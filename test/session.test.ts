// The whole way: a project's simulator opened in one of its sessions, in a real browser on a real Pi, and a person's
// marked feedback reaching the session's agent and showing in the transcript.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	targetPath,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { SimulatorKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let page: OpenedPage | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

/** A picture of the page, for whoever changes its look: kept only when `NARKATEE_SHOTS` names a folder. */
async function shot(name: string): Promise<void> {
	const folder = process.env.NARKATEE_SHOTS;
	if (folder !== undefined) await page!.browser.screenshot(join(folder, `${name}.png`));
}

it(
	"shows the project's simulator in a session, and brings marked feedback to its agent",
	{
		skip: BROWSER_SKIP,
	},
	async () => {
		const state = mkdtempSync(join(tmpdir(), "narkatee-android-"));
		process.env.FAKE_ANDROID = state;
		writeFileSync(join(state, "running"), "Pixel_8");
		page = await openPage({ plugins: [ROOT, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, context);
		const { server, browser, as } = page;
		const by = { kind: "person", person: as.person } as const;
		const { pi, project } = await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const root = await things.pi({}, ctx);
			const input = { folder: ids.folder(mkdtempSync(join(tmpdir(), "narkatee-project-"))) };
			const made = await makeWorkspace(things, Project, { workspace: root, name: "Shop", input, by }, ctx);
			return { pi: root, project: made.workspace };
		}, context);
		const provider = await testModelProvider(server, { workspace: project, by: as, script: ["I see it."] }, context);
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const { session, simulator } = await server.host.root(
			async (ctx): Promise<{ session: SessionId; simulator: string }> => {
				const things = await ctx.get(Things, {});
				const made = await makeWorkspace(
					things,
					SessionWorkspace,
					{ workspace: project, name: "Cart", input: { model }, by },
					ctx,
				);
				const { thing } = await makeThing(
					things,
					SimulatorKind,
					{ workspace: project, name: "Phone", input: { avd: "Pixel_8" }, by },
					ctx,
				);
				await page!.open(
					targetPath([pi, project, made.workspace], { kind: "thing", workspace: made.workspace, thing }),
				);
				return { session: sessionOf(made.workspace), simulator: thing };
			},
			context,
		);
		await browser.wait(`document.querySelector('[data-android-screen="live"]') !== null`);
		await shot("live");
		await browser.click("[data-android-give-feedback]");
		const box = await browser.box("[data-android-marks]");
		await browser.drag("[data-android-marks]", box.x + box.width * 0.8, box.y + box.height * 0.3);
		await browser.type("[data-android-note]", "Make this title bigger");
		await shot("feedback");
		await browser.click("[data-android-send]");
		await browser.wait(`document.querySelector('[data-android-feedback]') === null`);
		await page.open(
			targetPath([pi, project, ids.workspace(session)], { kind: "workspace", workspace: ids.workspace(session) }),
		);
		await browser.wait(
			`document.querySelector('[data-android-sent]')?.textContent.includes("Make this title bigger")`,
		);
		await browser.wait(`document.body.textContent.includes("I see it.")`);
		await browser.click("[data-android-sent] button:last-of-type");
		await browser.wait(`document.querySelector('[data-android-sent] img')?.naturalWidth === 144`);
		await shot("sent");
		assert.ok(simulator);
	},
);
