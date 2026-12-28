// A person's feedback, delivered to the main agent of the session they see the simulator in, as their message: their
// note, the app in front and what went wrong lately, and the id its marked picture is read by. The session is where they
// look from, so a project's one simulator serves each of its sessions. Who sent it is the call's principal, never
// anything the request says; whether they may prompt that agent is the agent's Send, held until the message is placed.

import {
	type Ctx,
	forbidden,
	type Host,
	invalid,
	type PiRoamPrincipal,
	type Reference,
	sessionOf,
	until,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Feedback, type FeedbackData, type SimulatorId } from "./contract.ts";
import { messages } from "./messages.ts";
import type { Pictures } from "./own.server.ts";

/** A feedback to deliver, and what it goes through. */
export type FeedbackSend = {
	readonly host: Pick<Host<PiRoamPrincipal>, "root">;
	readonly pictures: Reference<typeof Pictures>;
	readonly workspace: WorkspaceId;
	readonly simulator: SimulatorId;
	readonly name: string;
	readonly picture: string;
	readonly note: string | undefined;
	readonly requestId: string;
	/** The app in front (`""`: none) and its recent errors, read only once the person may send. */
	readonly situation: () => Promise<{ readonly app: string; readonly errors: string }>;
};

/** Delivers `send` (see the file's head). */
export async function sendFeedback(send: FeedbackSend, ctx: Ctx<PiRoamPrincipal>): Promise<null> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") throw forbidden("android: only a person sends feedback");
	if (!isJpeg(send.picture)) throw invalid("args", "android: a feedback's picture is a JPEG");
	const place = await ctx.get(WorkspaceKindOf, { workspace: send.workspace });
	if ((await until(place.kind, () => true, ctx)) !== SessionWorkspace.name) {
		throw invalid("args", "android: feedback goes to a session's agent: open the simulator in a session", {
			message: messages.message("noSession"),
		});
	}
	const session = sessionOf(send.workspace);
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	const sends = (now: { readonly ticks: readonly string[] } | null) => now?.ticks.includes("send") === true;
	const lost = new AbortController();
	const watching = new AbortController();
	const stop = () => {
		if (!watching.signal.aborted) lost.abort();
	};
	try {
		if (!sends(await until(access.answer, (now) => now !== undefined, ctx))) throw mayNotSend();
		void until(access.answer, (now) => !sends(now), withAbortSignal(watching.signal, ctx)).then(stop, stop);
		const { app, errors } = await send.situation();
		const { simulator, name, requestId: feedback } = send;
		await send.pictures.put({ simulator, feedback, data: send.picture }, ctx);
		const data: FeedbackData = { simulator, name, feedback, note: send.note ?? null };
		await send.host.root(
			async (root) =>
				(await root.get(SessionControl, { session })).send(
					{
						text: feedbackText(data, app, errors),
						author: { kind: "person", person: principal.person, name: principal.name },
						entry: { kind: Feedback.kind, data },
						requestId: `${simulator}:${feedback}`,
						whenBusy: "followUp",
					},
					root,
				),
			withAbortSignal(lost.signal, ctx),
		);
	} catch (error) {
		if (lost.signal.aborted) throw mayNotSend();
		throw error;
	} finally {
		watching.abort();
		access.release();
	}
	return null;
}

function mayNotSend() {
	return forbidden("android: you may not send to this session's agent", { message: messages.message("mayNotSend") });
}

/** Whether base64 `data` starts as a JPEG does. */
function isJpeg(data: string): boolean {
	return /^[A-Za-z0-9+/]+={0,2}$/.test(data) && data.startsWith("/9j/");
}

/** What the model reads of a feedback; everything a person or an app wrote is escaped. */
export function feedbackText(data: FeedbackData, app: string, errors: string): string {
	const lines = [
		...(data.note === null ? [] : [`<note>${escaped(data.note)}</note>`]),
		...(errors === "" ? [] : [`<device-log>\n${escaped(errors)}\n</device-log>`]),
		"The person marked a picture of the screen: look at it with the simulator's `feedback` tool before you answer.",
	];
	const front = app === "" ? "" : ` app="${escaped(app)}"`;
	return (
		`<simulator-feedback simulator="${escaped(data.simulator)}" feedback="${escaped(data.feedback)}"${front}>\n` +
		`${lines.join("\n")}\n</simulator-feedback>`
	);
}

function escaped(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
