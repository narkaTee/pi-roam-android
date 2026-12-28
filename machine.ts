// The machine rule for what a simulator does to the machine Pi runs on (starting a program, reading an APK): beside the
// simulator's own Run, a person needs Use on This device where they see the simulator, a session's agents Work.

import type { Caller, Ctx, PiRoamPrincipal, Reference, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type ThingId, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { Things } from "@earendil-works/pi-roam/v1/server";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { checkMachine, machineAnswer } from "@earendil-works/pi-roam/v1/server/environments";

/** Refuses `caller` unless they may use This device at `workspace`. */
export async function checkThisDevice(
	things: Reference<typeof Things>,
	workspace: WorkspaceId,
	caller: Caller,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const one = await ctx.get(OneThing, { kind: ThisDevice.name });
	// `""` until the machine's plugin made it, at a Pi's first start.
	const device = (await until(one.thing, (thing) => thing !== "", ctx)) as ThingId;
	checkMachine(device, caller, await machineAnswer(things, workspace, device, caller, ctx));
}
