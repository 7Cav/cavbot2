import type { Field } from "../../src/panel/hubs.ts";
import type { HubsPage } from "./api.ts";
import { Block, zulu } from "./console.tsx";

// In the words of the form's labels.
const labels: Record<Field, string> = {
	channel_name: "hub channel name",
	hub_channel: "hub channel",
	base_string: "base string",
	permission_source: "permission source",
	moderator_roles: "moderator roles",
	user_limit: "user limit",
	bitrate: "bitrate",
	delete_delay_minutes: "delete delay",
	enabled: "enabled",
	renaming_allowed: "renaming allowed",
	locking_allowed: "locking allowed",
};

type Change = HubsPage["hubs"][number]["changes"][number];

// What the save did to the whole hub. An update shows its fields alone.
const actions: Partial<Record<Change["action"], string>> = {
	create_hub: "created the hub",
	register_hub: "registered the hub",
	remove_hub: "removed the hub",
};

// A hub's change log, newest first.
export function HubLog({ changes }: { changes: Change[] }) {
	return (
		<Block title="Change log">
			{changes.map((c) => (
				<div key={c.id} className="block-row hublog">
					<div>
						<span className="who">{c.by}</span> {actions[c.action]}
						<time dateTime={c.at}>{zulu(new Date(c.at))}</time>
					</div>
					<dl>
						{c.fields.map((f) => (
							<div key={f.field}>
								<dt>{labels[f.field]}</dt>
								<dd>
									{c.action !== "create_hub" && c.action !== "register_hub" && (
										<del>{f.before ?? "none"}</del>
									)}{" "}
									{c.action !== "remove_hub" && <ins>{f.after ?? "none"}</ins>}
								</dd>
							</div>
						))}
					</dl>
				</div>
			))}
			{changes.length === 0 && (
				<div className="block-row">No changes made through the panel yet.</div>
			)}
		</Block>
	);
}
