import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
	type APIActionRowComponent,
	type APIButtonComponent,
	type ApplicationCommandPermissions,
	ApplicationCommandPermissionType,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	Collection,
	DiscordAPIError,
	type EmbedBuilder,
	type MessageCreateOptions,
	type MessageEditOptions,
	PermissionFlagsBits,
	RESTJSONErrorCodes,
	userMention,
} from "discord.js";
import { sql } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import { immuneRoles, warnings } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import {
	adminRefused,
	alreadyRemoved,
	botRefused,
	cantPost,
	immuneRefused,
	noticeStale,
	notPermitted,
	notPosted,
	notRemoved,
	orphaned,
	permissionsUnread,
	removed,
	removedFooter,
	removeId,
	removeWarning,
	runWarn,
	warned,
} from "./warn.ts";

const guild = "100";
const app = "200";
const warnCommandId = "300";
const channel = "400";
const thread = "410";
const moderator = "999";
const target = "500";
const modRole = "600";
const use = PermissionFlagsBits.UseApplicationCommands;

const role = (id: string, permission: boolean) => ({
	id,
	type: ApplicationCommandPermissionType.Role,
	permission,
});

// Discord as /warn and its button see it: the notices posted and edited,
// and /warn's overrides, which let the mod role use it and nobody else.
async function scene(t: TestContext) {
	t.mock.method(log, "info", () => {});
	t.mock.method(log, "warn", () => {});
	t.mock.method(log, "error", () => {});
	const s = {
		db: await testDatabase(),
		sent: [] as MessageCreateOptions[],
		edits: [] as MessageEditOptions[],
		sendError: undefined as unknown,
		editError: undefined as unknown,
		permissionsError: undefined as unknown,
		// Runs as the notice is sent, before any send error.
		onSend: async () => {},
		overrides: new Map<string, ApplicationCommandPermissions[]>([
			[warnCommandId, [role(modRole, true), role(guild, false)]],
		]),
	};
	const client = {
		channels: {
			fetch: async (id: string) => ({
				isSendable: () => true,
				isThread: () => id === thread,
				parentId: id === thread ? channel : null,
				send: async (options: MessageCreateOptions) => {
					await s.onSend();
					if (s.sendError) throw s.sendError;
					s.sent.push(options);
					return { id: `msg-${s.sent.length}` };
				},
			}),
		},
		application: {
			commands: {
				fetch: async () =>
					new Collection([
						[warnCommandId, { id: warnCommandId, name: "warn" }],
					]),
				permissions: {
					fetch: async () => {
						if (s.permissionsError) throw s.permissionsError;
						return new Collection(s.overrides);
					},
				},
			},
		},
	};
	return Object.assign(s, { client });
}
type Scene = Awaited<ReturnType<typeof scene>>;

const rows = (db: Database) => db.select().from(warnings);

// A member as the interaction sends it raw, or as discord.js caches it,
// where the roles include @everyone.
const memberOf = (
	roles: readonly string[],
	permissions: bigint,
	cached = false,
) =>
	cached
		? {
				roles: {
					cache: new Collection([guild, ...roles].map((id) => [id, {}])),
				},
				permissions: { bitfield: permissions },
			}
		: { roles, permissions: String(permissions) };

type Target = {
	bot?: boolean;
	roles?: readonly string[];
	permissions?: bigint;
	inServer?: boolean;
	cached?: boolean;
};

// Runs /warn on `target` and returns its reply.
async function warn(sc: Scene, reason: string, who: Target = {}) {
	let reply = "";
	const interaction = {
		client: sc.client,
		channelId: channel,
		guildId: guild,
		user: { id: moderator, username: "sergeant" },
		options: {
			getUser: () => ({
				id: target,
				username: "rookie",
				bot: who.bot ?? false,
				displayAvatarURL: () => "https://cdn.example/rookie.png",
			}),
			getMember: () =>
				who.inServer === false
					? null
					: memberOf(who.roles ?? [], who.permissions ?? 0n, who.cached),
			getString: () => reason,
		},
		deferReply: async () => {},
		editReply: async (content: string) => {
			reply = content;
		},
	};
	await runWarn(interaction as unknown as ChatInputCommandInteraction, sc.db);
	return reply;
}

const buttonOf = (notice: MessageCreateOptions) => {
	const [row] = notice.components ?? [];
	assert.ok(row && "toJSON" in row);
	const [button] = (row.toJSON() as APIActionRowComponent<APIButtonComponent>)
		.components;
	assert.ok(button && "custom_id" in button);
	return button.custom_id;
};
const embedsOf = (options: MessageCreateOptions | MessageEditOptions) =>
	(options.embeds ?? []).map((embed) => (embed as EmbedBuilder).toJSON());

// Presses the first notice's Remove button and returns the reply.
async function press(
	sc: Scene,
	roles: string[],
	channelId = channel,
	cached = false,
): Promise<string> {
	const [notice] = sc.sent;
	assert.ok(notice);
	let reply = "";
	const interaction = {
		client: sc.client,
		applicationId: app,
		guildId: guild,
		channelId,
		customId: buttonOf(notice),
		user: { id: "777" },
		member: memberOf(roles, use, cached),
		memberPermissions: { bitfield: use },
		message: {
			id: "msg-1",
			embeds: embedsOf(notice),
			edit: async (options: MessageEditOptions) => {
				if (sc.editError) throw sc.editError;
				sc.edits.push(options);
			},
		},
		deferReply: async () => {},
		editReply: async (content: string) => {
			reply = content;
		},
	};
	await removeWarning(interaction as unknown as ButtonInteraction, sc.db);
	return reply;
}

function assertReply(reply: string, marker: string, phrase: string) {
	assert.ok(reply.startsWith(marker), reply);
	assert.ok(reply.includes(phrase), reply);
}

const discordError = (status: number, code: number) =>
	new DiscordAPIError(
		{ code, message: "refused" },
		code,
		status,
		"POST",
		"/channels/400/messages",
		{},
	);

describe("/warn", () => {
	it("saves the warning and posts a notice that names no moderator", async (t) => {
		for (const inServer of [true, false]) {
			const sc = await scene(t);
			const reply = await warn(sc, "Spamming comms", { inServer });

			assertReply(reply, "✅", warned);
			assert.ok(reply.includes(userMention(target)));
			const [row, ...others] = await rows(sc.db);
			assert.deepEqual(others, []);
			assert.equal(row?.moderatorId, moderator);
			assert.equal(row?.channelId, channel);
			assert.equal(row?.messageId, "msg-1");
			const [notice] = sc.sent;
			assert.ok(notice);
			const shown = JSON.stringify(embedsOf(notice));
			assert.ok(shown.includes("rookie") && shown.includes("Spamming comms"));
			assert.ok(!shown.includes(moderator) && !shown.includes("sergeant"));
			assert.equal(removeId.exec(buttonOf(notice))?.[1], String(row?.id));
		}
	});

	it("reads the Remove button of a notice the Go bot posted", () => {
		assert.equal(removeId.exec("warn::remove::7")?.[1], "7");
	});

	it("refuses a bot, an admin and an immune role's holder, and saves nothing", async (t) => {
		const immuneRole = "650";
		for (const [who, phrase] of [
			[{ bot: true }, botRefused],
			[{ permissions: PermissionFlagsBits.Administrator }, adminRefused],
			[
				{ permissions: PermissionFlagsBits.Administrator, cached: true },
				adminRefused,
			],
			[{ roles: [modRole, immuneRole] }, immuneRefused],
			[{ roles: [immuneRole], cached: true }, immuneRefused],
		] as const) {
			const sc = await scene(t);
			await sc.db
				.insert(immuneRoles)
				.values({ roleIds: [immuneRole], version: 1 });
			assertReply(await warn(sc, "Reason", who), "❌", phrase);
			assert.deepEqual(await rows(sc.db), []);
			assert.deepEqual(sc.sent, []);
		}
	});

	it("saves nothing when the notice fails to post", async (t) => {
		const cases = [
			{
				error: discordError(403, RESTJSONErrorCodes.MissingAccess),
				phrase: cantPost,
			},
			{ error: discordError(500, 0), phrase: notPosted },
		];
		for (const { error, phrase } of cases) {
			const sc = await scene(t);
			sc.sendError = error;
			assertReply(await warn(sc, "Reason"), "❌", phrase);
			assert.deepEqual(await rows(sc.db), []);
		}
	});

	it("says the warning may stand when it can't be taken back", async (t) => {
		const sc = await scene(t);
		sc.sendError = discordError(500, 0);
		sc.onSend = async () => {
			await sc.db.execute(sql`drop table bot.warnings`);
		};
		assertReply(await warn(sc, "Reason"), "❌", orphaned);
	});
});

describe("the Remove button", () => {
	it("removes the warning for a member who may warn, and marks the notice", async (t) => {
		for (const cached of [false, true]) {
			const sc = await scene(t);
			await warn(sc, "Spamming comms");

			const reply = await press(sc, [modRole], channel, cached);

			assertReply(reply, "✅", removed);
			assert.ok(reply.includes(userMention(target)));
			assert.deepEqual(await rows(sc.db), []);
			const [edit, ...others] = sc.edits;
			assert.deepEqual(others, []);
			assert.ok(edit);
			assert.deepEqual(edit.components, []);
			const [embed] = embedsOf(edit);
			assert.equal(embed?.footer?.text, removedFooter);
			assert.ok(embed?.author?.name.includes("rookie"));
			assert.match(embed?.description ?? "", /^~~.*Spamming comms~~$/);
		}
	});

	it("changes nothing when it refuses", async (t) => {
		const cases: {
			name: string;
			setup?: (sc: Scene) => void;
			roles?: string[];
			channelId?: string;
			phrase: string;
			marked?: boolean;
		}[] = [
			{
				name: "a member who may not warn",
				roles: ["other"],
				phrase: notPermitted,
			},
			{
				name: "a thread of a channel /warn is denied in",
				setup: (sc) =>
					sc.overrides.get(warnCommandId)?.push({
						id: channel,
						type: ApplicationCommandPermissionType.Channel,
						permission: false,
					}),
				channelId: thread,
				phrase: notPermitted,
			},
			{
				name: "permissions unreadable",
				setup: (sc) => {
					sc.permissionsError = new Error("down");
				},
				phrase: permissionsUnread,
			},
		];
		for (const c of cases) {
			const sc = await scene(t);
			await warn(sc, "Reason");
			c.setup?.(sc);
			const reply = await press(sc, c.roles ?? [modRole], c.channelId);
			assertReply(reply, "❌", c.phrase);
			assert.equal((await rows(sc.db)).length, 1, c.name);
			assert.deepEqual(sc.edits, [], c.name);
		}
	});

	it("says so when the store can't remove the warning", async (t) => {
		const sc = await scene(t);
		await warn(sc, "Reason");
		await sc.db.execute(sql`alter table bot.warnings rename to kept`);
		assertReply(await press(sc, [modRole]), "❌", notRemoved);
		assert.deepEqual(sc.edits, []);
	});

	it("says a warning was already removed, and marks its notice", async (t) => {
		const sc = await scene(t);
		await warn(sc, "Reason");
		await sc.db.delete(warnings);

		assertReply(await press(sc, [modRole]), "❌", alreadyRemoved);
		const [edit] = sc.edits;
		assert.deepEqual(edit?.components, []);
		assert.equal(embedsOf(edit ?? {})[0]?.footer?.text, removedFooter);
	});

	it("says so when the notice won't update", async (t) => {
		for (const [alreadyGone, marker] of [
			[false, "✅"],
			[true, "❌"],
		] as const) {
			const sc = await scene(t);
			await warn(sc, "Reason");
			if (alreadyGone) await sc.db.delete(warnings);
			sc.editError = new Error("down");
			assertReply(await press(sc, [modRole]), marker, noticeStale);
			assert.deepEqual(await rows(sc.db), []);
		}
	});
});
