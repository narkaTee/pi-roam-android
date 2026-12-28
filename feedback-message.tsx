// A person's feedback in the transcript: the simulator it is about, their note, and the marked picture on asking. The
// picture is the simulator's (`feedbackPicture`): a reader who may not watch it sees the words alone.

import { Button } from "@earendil-works/elanor-react";
import { thingMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { ErrorLine, useAction, useMessages, useThing } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, MessageMention } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useState } from "react";
import { type FeedbackData, SimulatorKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./simulator.module.css";

const MENTION = thingMentionType(SimulatorKind).name;

/** A sent feedback (see the file's head). */
export function FeedbackMessage({ entry, session }: EntryRendererProps<FeedbackData>) {
	const { simulator, name, note, feedback } = entry.data;
	const subject = useMemo(() => ({ workspace: session, thing: simulator }), [session, simulator]);
	return (
		<div className={styles.sent} data-android-sent={feedback}>
			<MessageMention label={name} subject={subject} type={MENTION} />
			{note === null ? null : <span className={styles.said}>{note}</span>}
			<MarkedPicture feedback={feedback} session={session} simulator={simulator} />
		</div>
	);
}

function MarkedPicture({
	session,
	simulator,
	feedback,
}: {
	readonly session: EntryRendererProps<FeedbackData>["session"];
	readonly simulator: FeedbackData["simulator"];
	readonly feedback: string;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(SimulatorKind, session, simulator, []);
	const watch = hold.kind === "ready" ? hold.held.can.watch : undefined;
	const action = useAction(watch);
	const [source, setSource] = useState<string | undefined>(undefined);
	if (source !== undefined) return <img alt={t("feedbackPicture")} className={styles.sentPicture} src={source} />;
	// Read once when asked for: a sent picture never changes.
	const load = () =>
		void action
			.run((ctx) => watch!.feedbackPicture({ feedback }, ctx))
			.then((read) => {
				if (read.kind === "done") setSource(`data:${read.value.mimeType};base64,${read.value.data}`);
			});
	return (
		<>
			<Button
				density="compact"
				disabled={watch === undefined}
				hierarchy="tertiary"
				onClick={load}
				pending={action.pending}
			>
				{t("showPicture")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}
