// The live screen: the device's video on a canvas, and for someone with Control their fingers, wheel and keyboard on it.
// Typing goes through a text field nobody sees, which has the focus while the screen is used: it takes what a phone's
// keyboard, an input method or a paste enters, as any field does.

import { Button, EmptyState } from "@earendil-works/elanor-react";
import { type Access, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	type KeyboardEvent,
	type PointerEvent,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { DeviceKey, SimulatorKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { canShowVideo, ScreenConnection, type ScreenState } from "./screen-connection.ts";
import type { PageMessage } from "./screen-protocol.ts";
import styles from "./simulator.module.css";

type Watch = Access<typeof SimulatorKind.contract, "watch">;

/** What the view around the screen does with it. */
export type ScreenHandle = {
	readonly send: (message: PageMessage) => void;
	/** The screen as shown now; `undefined` before its first frame. */
	readonly picture: () => HTMLCanvasElement | undefined;
	readonly focusKeyboard: () => void;
};

/** The keys sent by name; every other one types through the field. */
const KEYS: Readonly<Record<string, DeviceKey>> = {
	Escape: "back",
	Enter: "enter",
	Backspace: "backspace",
	Delete: "delete",
	Tab: "tab",
	ArrowUp: "up",
	ArrowDown: "down",
	ArrowLeft: "left",
	ArrowRight: "right",
	Home: "lineStart",
	End: "lineEnd",
};

/** Wheel pixels of one of Android's scroll steps. */
const WHEEL_STEP = 100;

/** The live screen (see the file's head). */
export function LiveScreen(props: {
	readonly watch: Watch;
	readonly controls: boolean;
	readonly handle: RefObject<ScreenHandle | null>;
}) {
	const { t } = useMessages(messages);
	const [attempt, setAttempt] = useState(0);
	if (!canShowVideo()) return <Notice text={t("noVideo")} />;
	return <Screen key={attempt} {...props} retry={() => setAttempt((now) => now + 1)} />;
}

function Notice({ text }: { readonly text: string }) {
	return (
		<EmptyState.Root>
			<EmptyState.Body>
				<EmptyState.Copy>
					<EmptyState.Description>{text}</EmptyState.Description>
				</EmptyState.Copy>
			</EmptyState.Body>
		</EmptyState.Root>
	);
}

function Screen({
	watch,
	controls,
	handle,
	retry,
}: {
	readonly watch: Watch;
	readonly controls: boolean;
	readonly handle: RefObject<ScreenHandle | null>;
	readonly retry: () => void;
}) {
	const { t } = useMessages(messages);
	const canvas = useRef<HTMLCanvasElement>(null);
	const field = useRef<HTMLTextAreaElement>(null);
	const connection = useRef<ScreenConnection | undefined>(undefined);
	const [state, setState] = useState<ScreenState>("connecting");
	const { overlap } = useAction(watch);
	const latest = useRef({ overlap, attach: watch.attach });
	useLayoutEffect(() => {
		latest.current = { overlap, attach: watch.attach };
	}, [overlap, watch.attach]);
	useEffect(() => {
		const opened = new ScreenConnection({
			canvas: canvas.current!,
			attach: (ctx) => latest.current.attach({}, ctx),
			runOf: () => latest.current.overlap,
			onState: setState,
		});
		connection.current = opened;
		opened.start();
		return () => {
			connection.current = undefined;
			opened.stop();
		};
	}, []);
	useLayoutEffect(() => {
		handle.current = {
			send: (message) => connection.current?.send(message),
			picture: () => (state === "live" ? (canvas.current ?? undefined) : undefined),
			focusKeyboard: () => field.current?.focus(),
		};
		return () => {
			handle.current = null;
		};
	}, [handle, state]);
	const fingers = useFingers((message) => connection.current?.send(message), field);
	useWheel(canvas, controls, (message) => connection.current?.send(message));
	return (
		<div className={styles.stage} data-android-screen={state}>
			<canvas
				aria-label={t("screen")}
				className={styles.screen}
				data-controls={controls ? "" : undefined}
				ref={canvas}
				{...(controls ? fingers : {})}
			/>
			{controls ? <TypingField field={field} send={(message) => connection.current?.send(message)} /> : null}
			{state === "connecting" ? <output className={styles.over}>{t("connecting")}</output> : null}
			{state === "broken" ? (
				<p className={styles.over} role="alert">
					{t("brokenVideo")}{" "}
					<Button density="compact" hierarchy="tertiary" onClick={retry}>
						{t("retry")}
					</Button>
				</p>
			) : null}
		</div>
	);
}

/** The pointer handlers of the canvas: each pointer on it is a finger on the device, up to ten. */
function useFingers(send: (message: PageMessage) => void, field: RefObject<HTMLTextAreaElement | null>) {
	const down = useRef(new Map<number, number>());
	const tell = (action: "down" | "move" | "up", pointer: number, event: PointerEvent<HTMLCanvasElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		const within = (value: number) => Math.min(1, Math.max(0, value));
		send({
			type: "touch",
			action,
			pointer,
			x: within((event.clientX - box.left) / box.width),
			y: within((event.clientY - box.top) / box.height),
		});
	};
	const lift = (event: PointerEvent<HTMLCanvasElement>) => {
		const pointer = down.current.get(event.pointerId);
		if (pointer === undefined) return;
		down.current.delete(event.pointerId);
		tell("up", pointer, event);
	};
	return {
		onPointerDown: (event: PointerEvent<HTMLCanvasElement>) => {
			if (event.button !== 0) return;
			event.preventDefault();
			// A phone's keyboard would cover the screen at every tap: there it opens from its button.
			if (event.pointerType === "mouse") field.current?.focus({ preventScroll: true });
			const used = new Set(down.current.values());
			const pointer = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].find((number) => !used.has(number));
			if (pointer === undefined) return;
			event.currentTarget.setPointerCapture(event.pointerId);
			down.current.set(event.pointerId, pointer);
			tell("down", pointer, event);
		},
		onPointerMove: (event: PointerEvent<HTMLCanvasElement>) => {
			const pointer = down.current.get(event.pointerId);
			if (pointer !== undefined) tell("move", pointer, event);
		},
		onPointerUp: lift,
		onPointerCancel: lift,
	};
}

/** The wheel over the canvas scrolls the device, not the page. React's own wheel listener can't prevent the page's. */
function useWheel(
	canvas: RefObject<HTMLCanvasElement | null>,
	controls: boolean,
	send: (message: PageMessage) => void,
): void {
	const latest = useRef(send);
	useLayoutEffect(() => {
		latest.current = send;
	}, [send]);
	useEffect(() => {
		const element = canvas.current;
		if (element === null || !controls) return;
		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			const box = element.getBoundingClientRect();
			const unit = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? WHEEL_STEP : 3;
			const steps = (delta: number) => Math.min(16, Math.max(-16, -delta / unit));
			latest.current({
				type: "scroll",
				x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
				y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
				dx: steps(event.deltaX),
				dy: steps(event.deltaY),
			});
		};
		element.addEventListener("wheel", onWheel, { passive: false });
		return () => element.removeEventListener("wheel", onWheel);
	}, [canvas, controls]);
}

/** The field that takes the person's typing for the device (see the file's head). */
function TypingField({
	field,
	send,
}: {
	readonly field: RefObject<HTMLTextAreaElement | null>;
	readonly send: (message: PageMessage) => void;
}) {
	const { t } = useMessages(messages);
	/** Sends what the field holds and empties it; a phone's keyboard needs something there to delete. */
	const flush = (element: HTMLTextAreaElement) => {
		const text = element.value;
		element.value = "";
		text.split("\n").forEach((line, index) => {
			if (index > 0) send({ type: "key", key: "enter" });
			for (let at = 0; at < line.length; at += 5_000) send({ type: "text", text: line.slice(at, at + 5_000) });
		});
	};
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		// Shortcuts stay the page's, Shift+Tab leaves the screen, and an input method's keys are its own.
		if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
		if (event.key === "Tab" && event.shiftKey) return;
		const key = Object.hasOwn(KEYS, event.key) ? KEYS[event.key] : undefined;
		if (key === undefined) return;
		event.preventDefault();
		event.stopPropagation();
		send({ type: "key", key });
	};
	return (
		<textarea
			aria-label={t("screenHint")}
			autoCapitalize="off"
			autoComplete="off"
			autoCorrect="off"
			className={styles.typing}
			data-android-typing=""
			onCompositionEnd={(event) => flush(event.currentTarget)}
			onInput={(event) => {
				// React types the event as an InputEvent's base: composing text isn't final yet.
				if (!(event.nativeEvent as InputEvent).isComposing) flush(event.currentTarget);
			}}
			onKeyDown={onKeyDown}
			ref={field}
			rows={1}
			spellCheck={false}
		/>
	);
}
