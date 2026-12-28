// Feedback on what the screen shows: the picture as it was when the person pressed the button, drawn on in red, with a
// note, sent to the session's agent (`feedback`). The picture stands still while the device goes on below it.

import { Button, IconButton, TextArea } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { type Access, ErrorLine, UndoIcon, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { NOTE_MAX, type SimulatorKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./simulator.module.css";

type Watch = Access<typeof SimulatorKind.contract, "watch">;
type Stroke = readonly { readonly x: number; readonly y: number }[];

/** The marks' colour and width in the picture sent: drawn into it, so the same in every theme. */
const INK = "#ff2d55";
const INK_SHARE = 0.009;

/** The form (see the file's head). `picture` is a copy of the screen, this form's own. */
export function FeedbackForm({
	watch,
	picture,
	onClose,
}: {
	readonly watch: Watch;
	readonly picture: HTMLCanvasElement;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const canvas = useRef<HTMLCanvasElement>(null);
	const drawing = useRef<number | undefined>(undefined);
	const [strokes, setStrokes] = useState<readonly Stroke[]>([]);
	const [note, setNote] = useState("");
	// One id per form: sending again after a lost answer is the same feedback.
	const [requestId] = useState(() => uuidv7());
	const action = useAction(watch);
	useEffect(() => {
		if (canvas.current !== null) draw(canvas.current, picture, strokes);
	}, [picture, strokes]);
	const pointOf = (event: PointerEvent<HTMLCanvasElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		return {
			x: ((event.clientX - box.left) / box.width) * picture.width,
			y: ((event.clientY - box.top) / box.height) * picture.height,
		};
	};
	const send = () => {
		const text = note.trim();
		const jpeg = canvas.current!.toDataURL("image/jpeg", 0.85).split(",")[1]!;
		void action
			.run((ctx) => watch.feedback({ picture: jpeg, requestId, ...(text === "" ? {} : { note: text }) }, ctx))
			.then((result) => {
				if (result.kind === "done") onClose();
			});
	};
	return (
		<div className={styles.feedback} data-android-feedback="">
			<div className={styles.stage}>
				<canvas
					aria-label={t("feedbackPicture")}
					className={styles.screen}
					data-controls=""
					data-android-marks={strokes.length}
					height={picture.height}
					onPointerCancel={() => {
						drawing.current = undefined;
					}}
					onPointerDown={(event) => {
						if (event.button !== 0 || drawing.current !== undefined) return;
						drawing.current = event.pointerId;
						event.currentTarget.setPointerCapture(event.pointerId);
						const point = pointOf(event);
						setStrokes((now) => [...now, [point]]);
					}}
					onPointerMove={(event) => {
						if (drawing.current !== event.pointerId) return;
						const point = pointOf(event);
						setStrokes((now) => [...now.slice(0, -1), [...now.at(-1)!, point]]);
					}}
					onPointerUp={() => {
						drawing.current = undefined;
					}}
					ref={canvas}
					width={picture.width}
				/>
			</div>
			<div className={styles.form}>
				<p className={styles.hint}>{t("feedbackHint")}</p>
				<TextArea
					aria-label={t("note")}
					autoFocus
					data-android-note=""
					maxLength={NOTE_MAX}
					onValueChange={(value: string) => setNote(value)}
					placeholder={t("notePlaceholder")}
					value={note}
				/>
				<ErrorLine text={action.error} />
				<div className={styles.actions}>
					<IconButton
						aria-label={t("undo")}
						disabled={strokes.length === 0}
						hierarchy="tertiary"
						onClick={() => setStrokes((now) => now.slice(0, -1))}
						title={t("undo")}
					>
						<UndoIcon />
					</IconButton>
					<span className={styles.spacer} />
					<Button hierarchy="tertiary" onClick={onClose}>
						{t("cancel")}
					</Button>
					<Button data-android-send="" onClick={send} pending={action.pending}>
						{t("send")}
					</Button>
				</div>
			</div>
		</div>
	);
}

function draw(canvas: HTMLCanvasElement, picture: HTMLCanvasElement, strokes: readonly Stroke[]): void {
	const context = canvas.getContext("2d");
	if (context === null) return;
	context.drawImage(picture, 0, 0);
	context.strokeStyle = INK;
	context.lineWidth = Math.max(picture.width, picture.height) * INK_SHARE;
	context.lineCap = "round";
	context.lineJoin = "round";
	for (const stroke of strokes) {
		context.beginPath();
		context.moveTo(stroke[0]!.x, stroke[0]!.y);
		// A press without a move is a dot.
		for (const { x, y } of stroke.length === 1 ? stroke : stroke.slice(1)) context.lineTo(x, y);
		context.stroke();
	}
}
