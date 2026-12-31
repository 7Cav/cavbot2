import {
	ActionRowBuilder,
	ButtonBuilder,
	type ButtonInteraction,
	ButtonStyle,
	type ChatInputCommandInteraction,
	EmbedBuilder,
	type InteractionReplyOptions,
	MessageFlags,
} from "discord.js";
import { and, eq, gte, lt } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import { type Page, pagedLists } from "../db/schema.ts";
import { log } from "../log.ts";
import { cavYellow } from "./replies.ts";

export type { Page };
export type SavedList = typeof pagedLists.$inferSelect;

// How long a run's pages can be turned. A press after that gets the expired note.
const retentionMs = 30 * 86_400_000;

export const unsavedNote =
	"⚠️ The other pages couldn't be kept. Run the command again to see them.";
export const expiredNote =
	"❌ This list has expired. Run the command again to see it.";
export const unreadableNote =
	"❌ This page couldn't be shown. Try again in a moment.";

// Saves a run's pages and returns the key its buttons name. Each save also
// deletes the runs past retention, so the table needs no sweep.
export async function saveList(
	database: Database,
	list: Omit<SavedList, "key">,
) {
	await database
		.delete(pagedLists)
		.where(lt(pagedLists.ranAt, new Date(+list.ranAt - retentionMs)));
	const [saved] = await database
		.insert(pagedLists)
		.values(list)
		.returning({ key: pagedLists.key });
	if (!saved) throw new Error("insert returned no row");
	return saved.key;
}

// The run saved under `key`, or undefined when it is gone or past retention at `now`.
export async function readList(database: Database, key: string, now: Date) {
	const [saved] = await database
		.select()
		.from(pagedLists)
		.where(
			and(
				eq(pagedLists.key, key),
				gte(pagedLists.ranAt, new Date(+now - retentionMs)),
			),
		);
	return saved;
}

// Discord's caps on an embed's description and on all of a message's embed text.
const descriptionLimit = 4096;
const embedTextLimit = 6000;

export type Line = { heading: string; text: string };

// Lays lines out, in order and each whole, as page descriptions. Lines run
// under their heading, and a page that goes on with a heading opens with it
// again, so each page reads on its own. `overhead` is the title and footer
// text, which counts against Discord's cap on all embed text.
export function paginate(lines: readonly Line[], overhead: number) {
	const limit = Math.min(descriptionLimit, embedTextLimit - overhead);
	const pages: string[] = [];
	let page = "";
	let heading: string | undefined;
	const add = (line: Line) => {
		if (line.heading === heading) return `\n${line.text}`;
		const gap = page === "" ? "" : "\n\n";
		return `${gap}${line.heading}\n${line.text}`;
	};
	for (const line of lines) {
		let text = add(line);
		if (page !== "" && page.length + text.length > limit) {
			pages.push(page);
			page = "";
			heading = undefined;
			text = add(line);
		}
		page += text;
		heading = line.heading;
	}
	if (page !== "") pages.push(page);
	return pages;
}

// A list's pages, titled with the page count when there is more than one.
export function listPages(
	title: string,
	lines: readonly Line[],
	footer: string,
): Page[] {
	const titled = (i: number, total: number) =>
		total > 1 ? `${title} (Page ${i + 1}/${total})` : title;
	// No list has more pages than lines, so this title is the longest.
	const overhead =
		titled(lines.length - 1, lines.length).length + footer.length;
	const descriptions = paginate(lines, overhead);
	return descriptions.map((description, i) => ({
		title: titled(i, descriptions.length),
		description,
		footer,
	}));
}

const embedOf = (page: Page, ranAt: Date) =>
	new EmbedBuilder()
		.setColor(cavYellow)
		.setTitle(page.title)
		.setDescription(page.description)
		// Discord refuses an empty footer.
		.setFooter(page.footer ? { text: page.footer } : null)
		.setTimestamp(ranAt);

// A button names the page it shows: page:<key>:<index>.
const pageId = /^page:([0-9a-f-]{36}):(\d+)$/;

// The ◀ ▶ row on page `i`. With no key the pages weren't saved, and both are disabled.
function arrows(key: string | undefined, i: number, total: number) {
	const arrow = (label: string, to: number, disabled: boolean) =>
		new ButtonBuilder()
			.setCustomId(`page:${key ?? "unsaved"}:${to}`)
			.setLabel(label)
			.setStyle(ButtonStyle.Secondary)
			.setDisabled(key === undefined || disabled);
	return new ActionRowBuilder<ButtonBuilder>().addComponents(
		arrow("◀", i - 1, i === 0),
		arrow("▶", i + 1, i === total - 1),
	);
}

// Fills the deferred reply with page 1. A longer list is saved first, so its
// ◀ ▶ can show the rest. When the save fails, page 1 shows alone with the
// unsaved note.
export async function sendPages(
	interaction: ChatInputCommandInteraction,
	database: Database,
	pages: readonly Page[],
	ranAt: Date,
) {
	const [first] = pages;
	if (!first) throw new Error("a list has at least one page");
	if (pages.length === 1)
		return interaction.editReply({ embeds: [embedOf(first, ranAt)] });
	const list = { runnerId: interaction.user.id, ranAt, pages: [...pages] };
	const key = await saveList(database, list).catch((err: unknown) => {
		log.error("paged_list_unsaved", {
			command: interaction.commandName,
			err,
		});
		return undefined;
	});
	return interaction.editReply({
		content: key ? "" : unsavedNote,
		embeds: [embedOf(first, ranAt)],
		components: [arrows(key, 0, pages.length)],
	});
}

// Answers a press on ◀ or ▶ with the page it names. The runner turns the
// message the command posted. Anyone else gets a private copy at that page,
// which they turn in place.
export async function turnPage(
	interaction: ButtonInteraction,
	database: Database,
	now = new Date(),
) {
	// Discord drops a press not answered in 3 seconds, so answer before the read.
	await interaction.deferUpdate();
	const privately = (options: InteractionReplyOptions) =>
		interaction.followUp({ ...options, flags: MessageFlags.Ephemeral });
	const [, key = "", index = ""] = pageId.exec(interaction.customId) ?? [];
	const i = Number(index);
	let list: SavedList | undefined;
	try {
		list = key ? await readList(database, key, now) : undefined;
	} catch (err) {
		log.error("paged_list_unread", { key, err });
		return privately({ content: unreadableNote });
	}
	log.info("page_turned", {
		key,
		page: index,
		discord_id: interaction.user.id,
		found: list !== undefined,
	});
	const page = list?.pages[i];
	if (!list || !page) return privately({ content: expiredNote });
	const message = {
		embeds: [embedOf(page, list.ranAt)],
		components: [arrows(list.key, i, list.pages.length)],
	};
	if (
		interaction.user.id === list.runnerId ||
		interaction.message.flags.has(MessageFlags.Ephemeral)
	)
		return interaction.editReply(message);
	return privately(message);
}
