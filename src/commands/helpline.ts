import {
	type APIEmbed,
	type InteractionReplyOptions,
	SlashCommandBuilder,
} from "discord.js";
import { log } from "../log.ts";
import { cavYellow } from "./replies.ts";
import type { Command } from "./types.ts";

// Wording approved by GenStaff, reproduced verbatim.
const helplineIntro =
	"This is a list of helpline links that may be useful to you. These are professionals who will be best able to assist you.";

type Resource = {
	name: string;
	url: string;
	blurb: string;
	// Dial and text routes, so a member in crisis need not open a browser first.
	contact?: string;
	// Language and accessibility alternatives.
	accessRoutes?: string;
};

// Crisis lines come first so nobody scans past them. The numbers are an outside
// contract that no test can check: a change to one is a correctness change.
export const helplineSections: readonly {
	header: string;
	resources: readonly Resource[];
}[] = [
	{
		header: "Immediate help",
		resources: [
			{
				name: "988 Suicide & Crisis Lifeline",
				url: "https://www.988lifeline.org/",
				blurb: "Available for everyone, free, and confidential.",
				contact:
					"Call or text **988** · [Chat online](https://chat.988lifeline.org/)",
				accessRoutes:
					"Español: press 2 or text AYUDA · Deaf/HoH: dial 711 then 988",
			},
			{
				name: "Veterans Crisis Line",
				url: "https://www.veteranscrisisline.net/",
				blurb:
					"For Veterans and their loved ones. You don't have to be enrolled in VA benefits or health care to connect.",
				contact: "Dial **988 then press 1** · Text **838255**",
			},
		],
	},
	{
		header: "Ongoing support",
		resources: [
			{
				name: "Stack Up",
				url: "https://www.stackup.org/",
				blurb:
					"Mental health support and suicide prevention for US and Allied veterans, through gaming and geek culture.",
			},
			{
				name: "Wounded Warrior Project",
				url: "https://www.woundedwarriorproject.org/",
				blurb: "Mental health services for veterans and their families.",
			},
		],
	},
	{
		header: "Outside the US",
		resources: [
			{
				name: "International hotlines",
				url: "https://blog.opencounseling.com/suicide-hotlines/",
				blurb: "Crisis lines by country.",
			},
		],
	},
];

function entry({ name, url, blurb, contact, accessRoutes }: Resource) {
	return [
		`**[${name}](${url})**`,
		blurb,
		contact,
		accessRoutes && `*${accessRoutes}*`,
	]
		.filter(Boolean)
		.join("\n");
}

// One description, since embed fields can't hold section headers.
const card: APIEmbed = {
	title: "Helplines & Support",
	description: helplineSections
		.map(
			({ header, resources }) =>
				`## ${header}\n${resources.map(entry).join("\n\n")}`,
		)
		.join("\n\n"),
	color: cavYellow,
	footer: { text: "These organizations are independent of 7Cav." },
};

export function helplineReply(targetId: string | null) {
	return {
		content: targetId ? `<@${targetId}> ${helplineIntro}` : helplineIntro,
		embeds: [card],
		// The client blocks mentions by default, so the addressed member is let through.
		allowedMentions: { users: targetId ? [targetId] : [] },
	} satisfies InteractionReplyOptions;
}

// No default member permissions: a server setting restricts it, with no deploy.
export default {
	data: new SlashCommandBuilder()
		.setName("helpline")
		// Plain and searchable, since it sits in every member's command picker.
		.setDescription("Share mental health and crisis support resources")
		.addUserOption((option) =>
			option.setName("user").setDescription("Who to address this to"),
		),

	async execute(interaction) {
		const target = interaction.options.getUser("user");
		// Lets a jab made with the addressed form be found later. Loki only, never a metric label.
		if (target) {
			log.info("helpline_addressed", {
				discord_id: interaction.user.id,
				target_id: target.id,
			});
		}
		await interaction.reply(helplineReply(target?.id ?? null));
	},
} satisfies Command;
