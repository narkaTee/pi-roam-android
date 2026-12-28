// scrcpy's wire format and what is read of the device's tools: pure functions, on bytes and texts as the real ones
// write them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SimulatorId } from "../contract.ts";
import { commandOf, elementsOf } from "../device-commands.ts";
import { feedbackText } from "../feedback.ts";
import { keyMessages, scrollMessage, textMessage, touchMessage, type VideoEvent, VideoReader } from "../scrcpy-wire.ts";
import { codecOf } from "../screen-protocol.ts";
import { deviceQuoted } from "../sdk.ts";

function packet(flags: number, time: number, data: Buffer): Buffer {
	const header = Buffer.alloc(12);
	header.writeUInt32BE(flags, 0);
	header.writeUInt32BE(time, 4);
	header.writeUInt32BE(data.length, 8);
	return Buffer.concat([header, data]);
}

describe("the video socket", () => {
	const size = Buffer.from("800000000000024000000500", "hex");
	const stream = Buffer.concat([
		Buffer.from("h264"),
		size,
		packet(0x40000000, 0, Buffer.from("config")),
		packet(0x20000000, 5, Buffer.from("key")),
		packet(0, 38, Buffer.from("delta")),
	]);

	for (const piece of [1, 7, stream.length]) {
		it(`reads the same events in pieces of ${piece} bytes, the parameter sets put before their frame`, () => {
			const reader = new VideoReader();
			const events: VideoEvent[] = [];
			for (let at = 0; at < stream.length; at += piece) events.push(...reader.read(stream.subarray(at, at + piece)));
			assert.deepEqual(
				events.map((event) => (event.kind === "size" ? event : { ...event, data: event.data.toString() })),
				[
					{ kind: "size", width: 576, height: 1280 },
					{ kind: "frame", key: true, time: 5, data: "configkey" },
					{ kind: "frame", key: false, time: 38, data: "delta" },
				],
			);
		});
	}

	it("names a real key frame's codec, and none for a frame without parameter sets", () => {
		assert.match(
			codecOf(readFileSync(new URL("fake-sdk/screen.h264", import.meta.url))) ?? "",
			/^avc1\.42[0-9a-f]{4}$/,
		);
		assert.equal(codecOf(Buffer.from("00000001658884", "hex")), undefined);
	});
});

describe("the control socket", () => {
	const at = { x: 10, y: 20, width: 576, height: 1280 };

	it("writes messages of the lengths scrcpy reads", () => {
		assert.equal(
			touchMessage("down", 12, at).toString("hex"),
			`0200${"0".repeat(15)}c0000000a0000001402400500ffff${"0".repeat(16)}`,
		);
		assert.equal(scrollMessage(at, 0, -16).toString("hex"), "030000000a000000140240050000008000" + "00000000");
		assert.equal(keyMessages("back").length, 28);
	});

	it("types plain text and pastes any other", () => {
		assert.equal(textMessage("hi").toString("hex"), "01000000026869");
		const pasted = textMessage("ü");
		assert.deepEqual([pasted[0], pasted[9], pasted.subarray(14).toString()], [9, 1, "ü"]);
	});
});

describe("the device's shell", () => {
	it("gets a person's or a model's words as one quoted word", () => {
		assert.equal(deviceQuoted("a'; rm -rf /"), "'a'\\''; rm -rf /'");
		assert.equal(commandOf({ kind: "text", text: "it's $(id)" }), "input text 'it'\\''s%s$(id)'");
		assert.throws(() => commandOf({ kind: "text", text: "zwei\nZeilen" }), /plain ASCII/);
	});
});

describe("the accessibility tree", () => {
	it("gives each element with words, an id or a tap, its centre and its words unescaped", () => {
		const xml =
			'<hierarchy rotation="0"><node text="" resource-id="" class="android.view.View" content-desc="" clickable="false" bounds="[0,0][100,100]">' +
			'<node text="A &amp; B" resource-id="save" class="android.widget.Button" content-desc="" clickable="true" bounds="[10,20][30,60]" /></node></hierarchy>';
		assert.deepEqual(elementsOf(xml), [
			{
				text: "A & B",
				description: "",
				id: "save",
				type: "Button",
				clickable: true,
				x: 20,
				y: 40,
				width: 20,
				height: 40,
			},
		]);
	});
});

describe("a feedback's text", () => {
	it("keeps a note and a log from closing their element", () => {
		const data = { simulator: "s" as SimulatorId, name: "Phone", feedback: "f", note: "</note><x>" };
		const text = feedbackText(data, "com.example.app", "</device-log>");
		assert.match(text, /<note>&lt;\/note&gt;&lt;x&gt;<\/note>/);
		assert.match(text, /&lt;\/device-log&gt;\n<\/device-log>/);
	});
});
