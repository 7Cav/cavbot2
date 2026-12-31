import {
	Button,
	Checkbox,
	Modal,
	NumberInput,
	Select,
	TextInput,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { type HubsPage, refreshHubs, removeHub, updateHub } from "./api.ts";
import { Block, Note, zulu } from "./console.tsx";
import { HubLog } from "./hubLog.tsx";
import { fieldClasses, fitted, refusalText } from "./hubWords.ts";
import { RolePicker, roleNamer } from "./roleSet.tsx";

type Hub = HubsPage["hubs"][number];

// One hub: its settings, or why it is broken, and its change log.
export function HubPane({ hub, page }: { hub: Hub; page: HubsPage }) {
	const [removing, setRemoving] = useState(false);
	// The preview counts the channels open now, so it opens on a fresh page.
	const preview = useMutation({
		mutationFn: refreshHubs,
		onSuccess: () => setRemoving(true),
	});
	const remove = (
		<Button
			className="dl"
			disabled={preview.isPending}
			onClick={() => preview.mutate()}
		>
			Remove hub
		</Button>
	);
	return (
		<>
			{hub.broken ? (
				<Block title={hub.baseString} footer={remove}>
					<div className="block-row ln">
						<span className="fl">Broken.</span> Its voice channel is gone from
						Discord or has no category, so nothing spawns. If the channel still
						exists, move it into a category and the hub works again. If not,
						remove the hub.
					</div>
				</Block>
			) : (
				<HubForm hub={hub} page={page} remove={remove} />
			)}
			<HubLog changes={hub.changes} />
			{removing && (
				<RemoveHub hub={hub} page={page} onClose={() => setRemoving(false)} />
			)}
		</>
	);
}

// The form's fields. A number field holds text while it is empty. The bitrate
// is in kbps, as Discord's own settings show it.
type Values = {
	channelName: string;
	baseString: string;
	permissionSource: Hub["permissionSource"];
	userLimit: number | string;
	bitrate: number | string;
	deleteDelayMinutes: number | string;
	moderatorRoleIds: string[];
	enabled: boolean;
	renamingAllowed: boolean;
	lockingAllowed: boolean;
};

const storedOf = (hub: Hub): Values => ({
	channelName: hub.channelName ?? "",
	baseString: hub.baseString,
	permissionSource: hub.permissionSource,
	userLimit: hub.userLimit,
	bitrate: hub.bitrate / 1000,
	deleteDelayMinutes: hub.deleteDelayMinutes,
	moderatorRoleIds: hub.moderatorRoleIds,
	enabled: hub.enabled,
	renamingAllowed: hub.renamingAllowed,
	lockingAllowed: hub.lockingAllowed,
});

// Roles in any order are the same roles.
const same = (a: unknown, b: unknown) =>
	Array.isArray(a) && Array.isArray(b)
		? String(a.toSorted()) === String(b.toSorted())
		: a === b;

// The changes that still differ from what is stored. A change back to the
// stored value is no change, so a newer save of that field shows through.
const unsaved = (changes: Partial<Values>, stored: Values): Partial<Values> =>
	Object.fromEntries(
		Object.entries(changes).filter(
			([field, value]) => !same(value, stored[field as keyof Values]),
		),
	);

const within = (value: number | string, min: number, max: number) =>
	typeof value === "number" && value >= min && value <= max ? value : undefined;

function HubForm({
	hub,
	page,
	remove,
}: {
	hub: Hub;
	page: HubsPage;
	remove: React.ReactNode;
}) {
	// The fields the admin changed, with the version they started from, so a
	// save over someone else's answers stale. A saved draft holds the fields
	// until the page has its version.
	const [edit, setEdit] = useState<{
		version: number;
		changes: Partial<Values>;
		saved?: true;
	}>();
	const draft = edit?.saved && hub.version >= edit.version ? undefined : edit;
	const [refusal, setRefusal] = useState<string>();
	const stored = storedOf(hub);
	const changes = draft?.changes ?? {};
	const values = { ...stored, ...changes };
	const version = draft?.version ?? hub.version;
	const set = (change: Partial<Values>) =>
		setEdit({ version, changes: unsaved({ ...changes, ...change }, stored) });

	const { limits } = page;
	const maxKbps = limits.bitrateMax / 1000;
	const minKbps = limits.bitrateMin / 1000;
	const channelName = fitted(values.channelName, limits.channelName);
	const baseString = fitted(values.baseString, limits.baseString);
	const userLimit = within(values.userLimit, 0, limits.userLimit);
	const kbps = within(values.bitrate, minKbps, maxKbps);
	const delay = within(values.deleteDelayMinutes, 0, limits.deleteDelayMinutes);

	const save = useMutation({
		mutationFn: updateHub,
		onSuccess: async (result) => {
			if ("refused" in result) {
				// Nothing was saved, so a failed refresh shows as a failure.
				const fresh = (await refreshHubs()).hubs.find((h) => h.id === hub.id);
				if (!fresh)
					return notifications.show({
						color: "red",
						title: "Not saved.",
						message: refusalText(result),
					});
				if (result.refused !== "stale") return setRefusal(refusalText(result));
				// Only the fields this admin changed go over the newer save.
				const left = unsaved(changes, storedOf(fresh));
				setEdit({ version: fresh.version, changes: left });
				setRefusal(
					Object.keys(left).length
						? refusalText(result)
						: "Someone saved this hub after you opened this form, so nothing was saved. The form shows their settings now.",
				);
				return;
			}
			setRefusal(undefined);
			notifications.show({
				color: "green",
				title: "Saved.",
				message: `Saved hub ${baseString}.`,
			});
			setEdit({ version: result.saved, changes, saved: true });
			// A refresh that fails leaves only the list and the change log behind.
			await refreshHubs().catch(() => {});
		},
	});

	const submit = () => {
		if (
			!channelName ||
			!baseString ||
			userLimit === undefined ||
			kbps === undefined ||
			delay === undefined
		)
			return;
		save.mutate({
			id: hub.id,
			version,
			// Left out unless changed, so a rename made in Discord stands.
			rename: changes.channelName === undefined ? undefined : channelName,
			settings: {
				baseString,
				permissionSource: values.permissionSource,
				moderatorRoleIds: values.moderatorRoleIds,
				userLimit,
				bitrate: Math.round(kbps * 1000),
				deleteDelayMinutes: delay,
				enabled: values.enabled,
				renamingAllowed: values.renamingAllowed,
				lockingAllowed: values.lockingAllowed,
			},
		});
	};

	const nameOf = roleNamer(page);
	const everyHub = page.moderators.roleIds.map(nameOf).join(", ") || "none";
	const field = {
		classNames: fieldClasses,
		inputWrapperOrder: ["label", "input", "error", "description"],
		readOnly: save.isPending,
	} satisfies Partial<React.ComponentProps<typeof TextInput>>;
	const number = { ...field, allowNegative: false, hideControls: true };

	return (
		<form
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				submit();
			}}
		>
			<Block
				title={hub.baseString}
				footer={
					<div className="split">
						<Button type="submit" variant="filled" disabled={save.isPending}>
							Save
						</Button>
						{remove}
					</div>
				}
			>
				{refusal && (
					<div className="block-row">
						<Note tone="red">{refusal}</Note>
					</div>
				)}
				<div className="block-row ln">
					Category {hub.category}. {hub.spawned} spawned{" "}
					{hub.spawned === 1 ? "channel" : "channels"} open.
					{hub.failure && (
						<>
							{" "}
							Last failure: <span className="fl">{hub.failure.cause}</span>,{" "}
							{zulu(new Date(hub.failure.at))}.
						</>
					)}
				</div>
				<div className="block-row hubform">
					<TextInput
						{...field}
						label="Hub channel name"
						value={values.channelName}
						onChange={(e) => set({ channelName: e.currentTarget.value })}
						error={
							!channelName &&
							`Enter a name of 1 to ${limits.channelName} characters.`
						}
					/>
					<TextInput
						{...field}
						label="Base string"
						description={`Names its channels "${baseString ?? ""} - 1".`}
						value={values.baseString}
						onChange={(e) => set({ baseString: e.currentTarget.value })}
						error={
							!baseString &&
							`Enter a base string of 1 to ${limits.baseString} characters.`
						}
					/>
					<Select
						label="Permission source"
						description="Where a spawned channel takes its permissions from."
						inputWrapperOrder={field.inputWrapperOrder}
						readOnly={save.isPending}
						data={[
							{ value: "category", label: "Category" },
							{ value: "hub_channel", label: "Hub channel" },
						]}
						allowDeselect={false}
						value={values.permissionSource}
						onChange={(source) => source && set({ permissionSource: source })}
					/>
					<NumberInput
						{...number}
						label="User limit"
						description={`0 to ${limits.userLimit}. 0 is no limit.`}
						allowDecimal={false}
						value={values.userLimit}
						onChange={(userLimit) => set({ userLimit })}
						error={
							userLimit === undefined &&
							`Enter a user limit of 0 to ${limits.userLimit}.`
						}
					/>
					<NumberInput
						{...number}
						label="Bitrate, kbps"
						description={`${minKbps} to ${maxKbps} at the server's boost tier.`}
						decimalScale={3}
						value={values.bitrate}
						onChange={(bitrate) => set({ bitrate })}
						error={
							kbps === undefined &&
							`Enter a bitrate of ${minKbps} to ${maxKbps} kbps.`
						}
					/>
					<NumberInput
						{...number}
						label="Delete delay, minutes"
						description={`0 to ${limits.deleteDelayMinutes}. 0 deletes a channel once it empties.`}
						allowDecimal={false}
						value={values.deleteDelayMinutes}
						onChange={(deleteDelayMinutes) => set({ deleteDelayMinutes })}
						error={
							delay === undefined &&
							`Enter a delete delay of 0 to ${limits.deleteDelayMinutes} minutes.`
						}
					/>
					<div className="wide">
						<RolePicker
							roles={page}
							set="the moderator roles for this hub"
							label="Moderator roles for this hub"
							description={`And for every hub: ${everyHub}`}
							value={values.moderatorRoleIds}
							onChange={(moderatorRoleIds) => set({ moderatorRoleIds })}
							readOnly={save.isPending}
						/>
					</div>
					<div className="wide checks">
						{(
							[
								["enabled", "Enabled"],
								["renamingAllowed", "Renaming allowed"],
								["lockingAllowed", "Locking allowed"],
							] as const
						).map(([name, label]) => (
							<Checkbox
								key={name}
								label={label}
								checked={values[name]}
								disabled={save.isPending}
								onChange={(e) => set({ [name]: e.currentTarget.checked })}
							/>
						))}
					</div>
				</div>
			</Block>
		</form>
	);
}

// The preview a removal waits on. Its Confirm posts the version it shows.
function RemoveHub({
	hub,
	page,
	onClose,
}: {
	hub: Hub;
	page: HubsPage;
	onClose: () => void;
}) {
	const [refusal, setRefusal] = useState<string>();
	const remove = useMutation({
		mutationFn: removeHub,
		onSuccess: async (result) => {
			if ("refused" in result) {
				await refreshHubs();
				if (result.refused === "stale")
					setRefusal(
						"Someone saved this hub after you opened this, so nothing changed. It shows the hub as it is now.",
					);
				else
					notifications.show({
						color: "red",
						title: "Nothing changed.",
						message: "Someone else had already removed this hub.",
					});
				return;
			}
			notifications.show({
				color: "green",
				title: "Removed.",
				message: `Removed hub ${hub.baseString}.`,
			});
			// The address of a hub that is gone leads to its removal.
			await refreshHubs().catch(onClose);
		},
	});
	const roles = hub.moderatorRoleIds.map(roleNamer(page)).join(", ");
	return (
		<Modal
			opened
			onClose={onClose}
			title={`Remove hub ${hub.baseString}?`}
			classNames={{ header: "block-header confirm", content: "block" }}
			centered
		>
			{refusal && (
				<div className="block-row">
					<Note tone="red">{refusal}</Note>
				</div>
			)}
			<div className="block-row ln">
				{hub.broken
					? "The hub is broken, so it creates nothing now."
					: `Cavbot2 stops creating channels for anyone who joins ${hub.channelName}.`}
			</div>
			<div className="block-row ln">
				<b>Goes:</b> every setting
				{roles && `, and its own moderator roles: ${roles}`}.
			</div>
			<div className="block-row ln">
				<b>Spawned channels open now: {hub.spawned}.</b>{" "}
				{hub.spawned > 0 &&
					"Each stays until it empties, then goes at once, with no delete delay."}
			</div>
			<div className="block-row ln">
				<b>Stays:</b>{" "}
				{hub.channelName && `the voice channel ${hub.channelName}, and `}
				the change log, under Removed until ten more hubs are removed.
			</div>
			<div className="block-row split">
				<Button
					variant="filled"
					className="danger"
					disabled={remove.isPending}
					onClick={() => remove.mutate({ id: hub.id, version: hub.version })}
				>
					{`Remove hub ${hub.baseString}`}
				</Button>
				<Button onClick={onClose}>Back</Button>
			</div>
		</Modal>
	);
}
