import {
	OverwriteType,
	PermissionFlagsBits,
	type VoiceBasedChannel,
} from "discord.js";

const { Administrator, Connect, ViewChannel } = PermissionFlagsBits;

// Lets a recorder into a channel with a member overwrite, since Discord ignores
// a join to a channel the recorder can't see. Returns what puts the overwrite
// back as it was. A recorder whose roles reach the channel gets one too, so it
// can still rejoin if the channel is locked while it records.
export async function letIn(channel: VoiceBasedChannel, recorderId: string) {
	// The cache can still hold what the last recording here has just put back.
	await channel.fetch();
	const overwrites = channel.permissionOverwrites;
	const before = overwrites.cache.get(recorderId);
	if (
		channel.permissionsFor(recorderId)?.has(Administrator) ||
		before?.allow.has([ViewChannel, Connect])
	)
		return async () => {};

	const was = (permission: bigint) =>
		before?.allow.has(permission)
			? true
			: before?.deny.has(permission)
				? false
				: null;
	const prior = { ViewChannel: was(ViewChannel), Connect: was(Connect) };
	const type = OverwriteType.Member;
	await overwrites.edit(
		recorderId,
		{ ViewChannel: true, Connect: true },
		{ type, reason: "Recording started" },
	);
	return async () => {
		// A spawned channel can be deleted while it is recorded.
		if (!channel.guild.channels.cache.has(channel.id)) return;
		const reason = "Recording ended";
		if (before) await overwrites.edit(recorderId, prior, { type, reason });
		else await overwrites.delete(recorderId, reason);
	};
}
