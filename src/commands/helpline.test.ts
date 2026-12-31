import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InteractionReplyOptions } from "discord.js";
import { helplineReply, helplineSections } from "./helpline.ts";

// The card as a member reads it, however it is split across embeds.
const card = helplineReply(null)
	.embeds.map((embed) => embed.description)
	.join("\n");
const resources = helplineSections.flatMap((section) => section.resources);

describe("helpline", () => {
	// A mention notifies only from the content, never from inside an embed.
	it("mentions the member it addresses in the content", () => {
		const reply: InteractionReplyOptions = helplineReply("111");

		assert.match(reply.content ?? "", /<@111>/);
		// The client blocks mentions by default, so the reply must let this one through.
		assert.deepEqual(reply.allowedMentions?.users, ["111"]);
	});

	// Building the mention unconditionally would post a broken "<@>".
	it("mentions nobody when it addresses nobody", () => {
		assert.doesNotMatch(helplineReply(null).content, /<@/);
	});

	// An ephemeral card would hide it from the member it addresses.
	it("posts publicly", () => {
		const reply: InteractionReplyOptions = helplineReply("111");

		assert.equal(reply.flags, undefined);
	});

	for (const { name, url, contact, accessRoutes } of resources) {
		it(`puts ${name}'s link and routes on the card`, () => {
			assert.ok(card.includes(url), url);
			if (contact) assert.ok(card.includes(contact), contact);
			if (accessRoutes) assert.ok(card.includes(accessRoutes), accessRoutes);
		});
	}

	// Guards the loop above: with every contact gone it would pass by checking nothing.
	it("carries at least one dial or text route", () => {
		assert.ok(resources.some((resource) => resource.contact));
	});
});
