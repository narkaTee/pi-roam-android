// The plugin's page: the simulator kind with its one view, its mention, a feedback in the transcript, the cards of the
// agents' tools and the texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ComputerIcon, Recommended, thingPage } from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { Feedback, SimulatorKind, SimulatorView } from "./contract.ts";
import { FeedbackMessage } from "./feedback-message.tsx";
import { messages } from "./messages.ts";
import { SIMULATOR_READ, SimulatorScreen } from "./simulator-view.tsx";
import { simulatorToolCards } from "./tool-cards.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, SimulatorKind, {
		title: messages.message("kindTitle"),
		icon: ComputerIcon,
		views: [
			{
				id: SimulatorView,
				title: messages.message("view"),
				area: "main",
				component: SimulatorScreen,
				read: SIMULATOR_READ,
			},
		],
	});
	thingMention(self, SimulatorKind, { title: messages.message("kindTitle"), icon: ComputerIcon });
	entryRenderer(self, Feedback, FeedbackMessage);
	simulatorToolCards(self);
	self.contribute(Recommended, [{ place: SessionWorkspace, kinds: [SimulatorKind] }]);
	self.contribute(Translations, messages.translations);
});
