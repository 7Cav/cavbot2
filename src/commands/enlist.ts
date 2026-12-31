import { type InteractionReplyOptions, SlashCommandBuilder } from "discord.js";
import { cavYellow } from "./replies.ts";
import type { Command } from "./types.ts";

// The infographic names this address only as pixels, so the card carries it as a link too.
const enlistFormUrl = "https://7cav.us/enlist";
// The five steps of the process exist only inside this image.
const infographicUrl =
	"https://wiki.7cav.us/images/3/38/Cav_Enlistment_Infographic_1000_2000px_1_1.png";

// Public, so the applicant sees it when someone else runs the command for them.
const enlistReply = {
	embeds: [
		{
			title: "Enlistment Process",
			description: `Start your application at [7cav.us/enlist](${enlistFormUrl}).\nThe steps below show what to expect.`,
			color: cavYellow,
			image: { url: infographicUrl },
		},
	],
} satisfies InteractionReplyOptions;

export default {
	data: new SlashCommandBuilder()
		.setName("enlist")
		.setDescription("Show the enlistment process"),

	async execute(interaction) {
		await interaction.reply(enlistReply);
	},
} satisfies Command;
