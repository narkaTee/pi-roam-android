// The transcript's cards of the agents' simulator tools: what each call did in words. A make is a row of its own, with
// the simulator it made to open.

import { agentTool, checkValue, type FacetSelf } from "@earendil-works/pi-roam/v1";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ItemCall, ThingItem, type ToolCard, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { SimulatorId, SimulatorKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** Each tool's words once done and while it runs. */
const WORDS = {
	make: ["cardMade", "cardMaking"],
	start: ["cardStarted", "cardStarting"],
	stop: ["cardStopped", "cardStopping"],
	install: ["cardInstalled", "cardInstalling"],
	launch: ["cardLaunched", "cardLaunching"],
	screenshot: ["cardLooked", "cardLooking"],
	elements: ["cardLooked", "cardLooking"],
	input: ["cardUsed", "cardUsing"],
	logs: ["cardLogs", "cardReadingLogs"],
	feedback: ["cardFeedback", "cardReadingFeedback"],
} as const;

/** Gives the simulator tools their cards in every transcript. */
export function simulatorToolCards(self: FacetSelf): void {
	for (const [tool, [done, running]] of Object.entries(WORDS)) {
		const card: ToolCard = {
			describe: () => ({ kind: "tool", verb: messages.message(done) }),
			running: () => ({ kind: "tool", verb: messages.message(running) }),
			summary: (count, place) => ({ message: messages.message("cardSteps", count, place), count }),
		};
		toolCard(
			self,
			agentTool(SimulatorKind.name, tool),
			tool === "make" ? { ...card, standalone: true, item: Made } : card,
		);
	}
}

/** The simulator a make made; nothing while it isn't known. */
function Made({ call }: { readonly call: ItemCall }) {
	const { t } = useMessages(messages);
	const made = call.subject?.simulator;
	if (checkValue(SimulatorId, made) !== undefined) return null;
	return (
		<ThingItem said={t("itemMade")} session={call.session} thing={made as SimulatorId} unseen={t("itemUnseen")} />
	);
}
