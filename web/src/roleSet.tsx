import {
	Accordion,
	Button,
	CheckIcon,
	Group,
	MultiSelect,
	Pill,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { Refusal } from "../../src/roleSet.ts";
import { Block, Dot, Note, reasons, zulu } from "./console.tsx";

type Choice = { id: string; name: string; colour: string | null };
// The roles a page's pickers offer, and the stored ones that can't be chosen
// again.
export type PickerRoles = {
	choices: Choice[];
	unavailable: (Choice & { reason: keyof typeof reasons })[];
};

export const roleNamer = ({ choices, unavailable }: PickerRoles) => {
	const names = new Map(
		[...choices, ...unavailable].map((r) => [r.id, r.name]),
	);
	return (id: string) => names.get(id) ?? id;
};

// set names the set the picker edits, for a screen reader.
export function RolePicker({
	roles,
	set,
	...props
}: {
	roles: PickerRoles;
	set: string;
	label: string;
	description: string;
	value: string[];
	onChange: (roleIds: string[]) => void;
	readOnly: boolean;
}) {
	const colours = new Map(
		[...roles.choices, ...roles.unavailable].map((r) => [r.id, r.colour]),
	);
	const notes = new Map(
		roles.unavailable.map((r) => [r.id, reasons[r.reason]]),
	);
	const nameOf = roleNamer(roles);
	return (
		<MultiSelect
			{...props}
			inputWrapperOrder={["label", "input", "description"]}
			data={roles.choices.map((r) => ({ value: r.id, label: r.name }))}
			searchable
			selectFirstOptionOnChange
			nothingFoundMessage="No match."
			maxDropdownHeight={330}
			renderOption={({ option, checked }) => (
				<Group gap={8} wrap="nowrap" w="100%">
					<Dot colour={colours.get(option.value)} />
					{option.label}
					{checked && <CheckIcon size={12} className="check" />}
				</Group>
			)}
			renderPill={({ value: id = "", onRemove }) => {
				const note = notes.get(id);
				return (
					<Pill
						withRemoveButton={!props.readOnly}
						onRemove={onRemove}
						removeButtonProps={{
							"aria-label": `Remove ${nameOf(id)} from ${set}`,
						}}
					>
						<Group gap={6} wrap="nowrap">
							<Dot colour={colours.get(id)} />
							{nameOf(id)}
							{note && <span className="off">{note}</span>}
						</Group>
					</Pill>
				);
			}}
		/>
	);
}

const refusalText = (
	refusal: Refusal | "overtaken",
	set: string,
	one: string,
) =>
	({
		stale: `Someone saved ${set} after you opened this page, so your changes were not saved. Their save is at the top of the change log. Your roles are still in the picker. Save again to keep them.`,
		overtaken: `Someone saved ${set} after you opened this page, so nothing was saved. The picker shows their roles now.`,
		ineligible: `One of those roles cannot be ${one}. Choose again.`,
		unchanged: `Those are already ${set}, so nothing was saved.`,
	})[refusal];

type Stored = {
	version: number;
	roleIds: string[];
	changes: {
		id: number;
		by: string;
		at: string;
		added: string[];
		removed: string[];
	}[];
};

// A form's change to a stored set of IDs, saved over the version it started
// from, so a save over someone else's answers stale. refresh loads the page
// again and returns the set's version. "overtaken" is a stale save from a page
// with no change of its own.
export function useSetForm<R extends string>({
	stored,
	save: saveIds,
	refresh,
	savedText,
}: {
	stored: { version: number; ids: string[] };
	save: (
		version: number,
		ids: string[],
	) => Promise<{ saved: number } | { refused: R | "stale" }>;
	refresh: () => Promise<number>;
	savedText: (ids: string[]) => string;
}) {
	const [draft, setDraft] = useState<{ version: number; ids: string[] }>();
	const [refusal, setRefusal] = useState<R | "stale" | "overtaken">();
	const value = draft?.ids ?? stored.ids;
	const version = draft?.version ?? stored.version;

	const save = useMutation({
		mutationFn: () => saveIds(version, value),
		onSuccess: async (result) => {
			if ("refused" in result) {
				// Nothing was saved, so a failed refresh shows as a failure.
				const fresh = await refresh();
				if (result.refused !== "stale") return setRefusal(result.refused);
				// A stale draft takes the version now stored, so saving it again
				// goes through. With no draft the form shows the new set.
				if (!draft) return setRefusal("overtaken");
				setRefusal("stale");
				setDraft({ version: fresh, ids: value });
				return;
			}
			setRefusal(undefined);
			notifications.show({
				color: "green",
				title: "Saved.",
				message: savedText(value),
			});
			// The form holds the saved set at the saved version until the page
			// has them. A refresh that fails leaves only the change log behind.
			setDraft({ version: result.saved, ids: value });
			await refresh().then(
				() => setDraft(undefined),
				() => {},
			);
		},
	});
	return {
		value,
		edit: (ids: string[]) => setDraft({ version, ids }),
		refusal,
		save: () => save.mutate(),
		saving: save.isPending,
	};
}

// A form for one set of roles, with its change log beside it.
export function RoleSetForm({
	title,
	label,
	description,
	set,
	one,
	stored,
	roles,
	save,
	refresh,
}: {
	title: string;
	label: string;
	description: string;
	// "the immune roles", and "an immune role" for one of them.
	set: string;
	one: string;
	stored: Stored;
	roles: PickerRoles;
	save: (json: {
		version: number;
		roleIds: string[];
	}) => Promise<{ saved: number } | { refused: Refusal }>;
	refresh: () => Promise<number>;
}) {
	const nameOf = roleNamer(roles);
	const form = useSetForm({
		stored: { version: stored.version, ids: stored.roleIds },
		save: (version, roleIds) => save({ version, roleIds }),
		refresh,
		savedText: (ids) =>
			`${label} now: ${ids.length ? ids.map(nameOf).join(", ") : "none"}`,
	});

	return (
		<div className="two">
			<form
				onSubmit={(e) => {
					e.preventDefault();
					form.save();
				}}
			>
				<Block
					title={title}
					footer={
						<Button type="submit" variant="filled" disabled={form.saving}>
							Save
						</Button>
					}
				>
					{form.refusal && (
						<div className="block-row">
							<Note tone="red">{refusalText(form.refusal, set, one)}</Note>
						</div>
					)}
					<div className="block-row">
						<RolePicker
							roles={roles}
							set={set}
							label={label}
							description={description}
							value={form.value}
							onChange={form.edit}
							readOnly={form.saving}
						/>
					</div>
				</Block>
			</form>
			<Block title="Change log">
				{stored.changes.length ? (
					<Accordion
						// A new save remounts it, so the newest entry opens.
						key={stored.changes[0]?.id}
						multiple
						chevronPosition="left"
						className="changes"
						defaultValue={stored.changes.slice(0, 1).map((c) => String(c.id))}
					>
						{stored.changes.map(({ added, removed, ...c }) => (
							<Accordion.Item key={c.id} value={String(c.id)}>
								<Accordion.Control>
									<span className="who">{c.by}</span>
									<time dateTime={c.at}>{zulu(new Date(c.at))}</time>
								</Accordion.Control>
								<Accordion.Panel>
									{added.length || removed.length ? (
										<dl className="diff">
											<dt>{label.toLowerCase()}</dt>
											<dd>
												{added.map((n, i) => (
													// biome-ignore lint/suspicious/noArrayIndexKey: two roles can share a name
													<ins key={i}>+ {n}</ins>
												))}
												{removed.map((n, i) => (
													// biome-ignore lint/suspicious/noArrayIndexKey: two roles can share a name
													<del key={i}>{n}</del>
												))}
											</dd>
										</dl>
									) : (
										<span className="off">No field changed.</span>
									)}
								</Accordion.Panel>
							</Accordion.Item>
						))}
					</Accordion>
				) : (
					<div className="block-row">
						No changes made through the panel yet.
					</div>
				)}
			</Block>
		</div>
	);
}
