// The simulator's view (`SimulatorView`): a bar (the device's buttons, who watches, feedback, turning it off) over the
// live screen; while the device is off, how it stands and, for someone who may, starting it.

import { Button, EmptyState, IconButton } from "@earendil-works/elanor-react";
import {
	type Access,
	AppsIcon,
	ArrowBackIcon,
	ChatBubbleIcon,
	ConfirmPopover,
	ErrorLine,
	HomeIcon,
	KeyboardIcon,
	StopCircleIcon,
	type ThingViewProps,
	useAction,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, type RefObject, useCallback, useRef, useState } from "react";
import type { DeviceStatus, SimulatorKind, Watcher } from "./contract.ts";
import { FeedbackForm } from "./feedback-form.tsx";
import { LiveScreen, type ScreenHandle } from "./live-screen.tsx";
import { messages } from "./messages.ts";
import styles from "./simulator.module.css";

/** What the view reads. */
export const SIMULATOR_READ = ["avd", "avds", "status", "watchers"] as const;

type Run = Access<typeof SimulatorKind.contract, "run">;

/** The view (see the file's head). */
export function SimulatorScreen({ held }: ThingViewProps<typeof SimulatorKind, typeof SIMULATOR_READ>) {
	const { avd, avds, status, watchers } = held.data;
	const { watch, control, run } = held.can;
	const screen = useRef<ScreenHandle>(null);
	const [picture, setPicture] = useState<HTMLCanvasElement | undefined>(undefined);
	const closeFeedback = useCallback(() => setPicture(undefined), []);
	if (watch === undefined) return null;
	if (status.kind !== "on") {
		return (
			<div className={styles.simulator} data-android={status.kind}>
				<Standing avd={avd} avds={avds} run={run} status={status} />
			</div>
		);
	}
	const giveFeedback = () => {
		const shown = screen.current?.picture();
		if (shown === undefined) return;
		const copy = document.createElement("canvas");
		copy.width = shown.width;
		copy.height = shown.height;
		copy.getContext("2d")?.drawImage(shown, 0, 0);
		setPicture(copy);
	};
	return (
		<div className={styles.simulator} data-android="on">
			<Bar
				controls={control !== undefined && picture === undefined}
				onFeedback={picture === undefined ? giveFeedback : undefined}
				run={run}
				screen={screen}
				watchers={watchers}
			/>
			<div className={styles.body}>
				<LiveScreen controls={control !== undefined && picture === undefined} handle={screen} watch={watch} />
				{picture === undefined ? null : <FeedbackForm onClose={closeFeedback} picture={picture} watch={watch} />}
			</div>
		</div>
	);
}

function Bar({
	screen,
	controls,
	watchers,
	run,
	onFeedback,
}: {
	readonly screen: RefObject<ScreenHandle | null>;
	readonly controls: boolean;
	readonly watchers: readonly Watcher[];
	readonly run: Run | undefined;
	readonly onFeedback: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	return (
		<div className={styles.bar}>
			{controls ? (
				<fieldset aria-label={t("controls")} className={styles.group}>
					<BarButton label={t("back")} onClick={() => screen.current?.send({ type: "key", key: "back" })}>
						<ArrowBackIcon />
					</BarButton>
					<BarButton label={t("home")} onClick={() => screen.current?.send({ type: "key", key: "home" })}>
						<HomeIcon />
					</BarButton>
					<BarButton label={t("recents")} onClick={() => screen.current?.send({ type: "key", key: "recents" })}>
						<AppsIcon />
					</BarButton>
					{narrow ? (
						<BarButton label={t("keyboard")} onClick={() => screen.current?.focusKeyboard()}>
							<KeyboardIcon />
						</BarButton>
					) : null}
				</fieldset>
			) : null}
			<span className={styles.spacer} />
			<Watchers watchers={watchers} />
			<Button
				data-android-give-feedback=""
				density="compact"
				disabled={onFeedback === undefined}
				hierarchy="secondary"
				onClick={onFeedback}
			>
				<ChatBubbleIcon />
				{t("feedback")}
			</Button>
			{run === undefined ? null : (
				<ConfirmPopover
					act={t("stop")}
					onConfirm={async (ctx) => {
						await run.stop({}, ctx);
					}}
					text={t("stopText")}
					title={t("stopTitle")}
					trigger={
						<IconButton aria-label={t("stop")} density="compact" hierarchy="tertiary" title={t("stop")}>
							<StopCircleIcon />
						</IconButton>
					}
				/>
			)}
		</div>
	);
}

function BarButton({
	label,
	onClick,
	children,
}: {
	readonly label: string;
	readonly onClick: () => void;
	readonly children: ReactNode;
}) {
	return (
		<IconButton aria-label={label} density="compact" hierarchy="tertiary" onClick={onClick} title={label}>
			{children}
		</IconButton>
	);
}

/** Who watches; whoever uses the device right now is marked. */
function Watchers({ watchers }: { readonly watchers: readonly Watcher[] }) {
	const { t } = useMessages(messages);
	return (
		<ul aria-label={t("watchers")} className={styles.watchers}>
			{watchers.map(({ id, name, active }) => {
				const shown = name || t("agent");
				return (
					<li
						data-active={active ? "" : undefined}
						data-android-watcher={shown}
						key={id}
						title={active ? t("watcherActive", shown) : shown}
					>
						{shown}
					</li>
				);
			})}
		</ul>
	);
}

/** How a device that isn't on stands, and starting it. */
function Standing({
	avd,
	avds,
	status,
	run,
}: {
	readonly avd: string;
	readonly avds: readonly string[];
	readonly status: DeviceStatus;
	readonly run: Run | undefined;
}) {
	const { t } = useMessages(messages);
	const action = useAction(run);
	const [choosing, setChoosing] = useState(false);
	const start = (name: string) => void action.run((ctx) => run!.start({ avd: name }, ctx));
	if (status.kind === "looking") return <Message title={t("connecting")} />;
	if (status.kind === "missing") return <Message text={t("missingDetail")} title={t("missingTitle")} />;
	if (status.kind === "starting") return <Message text={t("startingDetail")} title={t("starting")} />;
	if (status.kind === "stopping") return <Message title={t("stopping")} />;
	const failed = status.kind === "failed";
	const title = failed ? t("failedTitle") : avd === "" ? t("chooseTitle") : t("offTitle");
	if (run === undefined) return <Message text={t("offWatching")} title={title} />;
	if (avds.length === 0) return <Message text={t("noDevices")} title={title} />;
	const offered = avd === "" || choosing || !avds.includes(avd) ? avds : [avd];
	return (
		<Message title={title}>
			{failed ? <pre className={styles.log}>{status.detail}</pre> : null}
			<EmptyState.Actions>
				{offered.map((name) => (
					<Button
						data-android-start={name}
						hierarchy={offered.length === 1 || name === avd ? "primary" : "secondary"}
						key={name}
						onClick={() => start(name)}
						pending={action.pending}
					>
						{t("startDevice", name.replaceAll("_", " "))}
					</Button>
				))}
				{offered.length < avds.length ? (
					<Button hierarchy="tertiary" onClick={() => setChoosing(true)}>
						{t("otherDevices")}
					</Button>
				) : null}
			</EmptyState.Actions>
			<ErrorLine text={action.error} />
		</Message>
	);
}

function Message({
	title,
	text,
	children,
}: {
	readonly title: string;
	readonly text?: string;
	readonly children?: ReactNode;
}) {
	return (
		<EmptyState.Root>
			<EmptyState.Body>
				<EmptyState.Copy>
					<EmptyState.Title level={2}>{title}</EmptyState.Title>
					{text === undefined ? null : <EmptyState.Description>{text}</EmptyState.Description>}
				</EmptyState.Copy>
				{children}
			</EmptyState.Body>
		</EmptyState.Root>
	);
}
