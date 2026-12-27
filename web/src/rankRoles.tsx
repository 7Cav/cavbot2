import { Button, Group, Modal, Select } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Fragment, useState } from "react";
import type { Rank, RankRolesRefusal } from "../../src/rankLadder.ts";
import { saveRankRoles, settingsQuery } from "./api.ts";
import { Block, Dot, Note, reasons, zulu } from "./console.tsx";

// "overtaken" is a stale save from a page with no change of its own.
const refusals: Record<RankRolesRefusal | "overtaken", string> = {
	stale:
		"Someone saved the rank roles after you opened this page, so your changes were not saved. Their save is at the top of the change log. Your changes are still in the pickers, over their roles. Save again to keep them.",
	overtaken:
		"Someone saved the rank roles after you opened this page, so nothing was saved. The pickers show their roles now.",
	ineligible: "One of those roles cannot be a rank role. Choose again.",
	duplicate:
		"A role counts for one rank only, and the Discharged role for none. Choose again.",
	unchanged: "Those are already the rank roles, so nothing was saved.",
};

// Each field's role: a rank's, or "discharged" for the Discharged role.
type Values = Record<string, string | null>;

// The changes that still differ from what is stored. A change back to the
// stored role is no change, so a newer save of that field shows through.
const unsaved = (changes: Values, stored: Values) =>
	Object.fromEntries(
		Object.entries(changes).filter(([f, id]) => id !== stored[f]),
	);

const storedOf = (r: {
	ranks: { rank: Rank; roleId: string | null }[];
	discharged: string | null;
}): Values =>
	Object.fromEntries([
		...r.ranks.map((x) => [x.rank, x.roleId]),
		["discharged", r.discharged],
	]);

const labelOf = (field: string) =>
	field === "discharged" ? "Discharged" : field;

const membersText = (n: number | null) =>
	n === null
		? "The member list is still loading, so the panel cannot count who stops counting as a Cav member."
		: `${n} ${n === 1 ? "member stops" : "members stop"} counting as Cav members.`;

// The Rank roles section (GLOSSARY.md, Rank ladder): a picker for each
// rank in three tiers, and one for the Discharged role. A save that may stop
// members counting as Cav members asks first.
export function RankRoles() {
	const { data } = useSuspenseQuery(settingsQuery);
	const { rankRoles } = data;
	const queryClient = useQueryClient();
	const stored = storedOf(rankRoles);
	// The fields the admin changed, with the version they started from, so a
	// save over someone else's answers stale. A saved draft holds the pickers
	// until the page has its version.
	const [edit, setDraft] = useState<{
		version: number;
		changes: Values;
		saved?: true;
	}>();
	const draft =
		edit?.saved && rankRoles.version >= edit.version ? undefined : edit;
	const [refusal, setRefusal] = useState<keyof typeof refusals>();
	const [dropped, setDropped] = useState<{ n: number | null }>();
	const values = { ...stored, ...draft?.changes };
	const changed = Object.keys(values).filter((f) => values[f] !== stored[f]);

	const roles = new Map(
		[...data.choices, ...data.unavailable].map((r) => [r.id, r]),
	);
	const nameOf = (id: string | null) =>
		id ? (roles.get(id)?.name ?? id) : "none";
	const notes = new Map(data.unavailable.map((r) => [r.id, reasons[r.reason]]));
	// Which field each chosen role is on, so another field can't take it.
	const fieldOf = new Map(
		Object.entries(values).flatMap(([f, id]) => (id ? [[id, f]] : [])),
	);

	const save = useMutation({
		mutationFn: saveRankRoles,
		onSuccess: async (result) => {
			if ("dropped" in result) {
				setRefusal(undefined);
				return setDropped({ n: result.dropped });
			}
			setDropped(undefined);
			if ("refused" in result) {
				// Nothing was saved, so a failed refresh shows as a failure. A
				// fetch begun before the refusal could hold the older roles.
				await queryClient.cancelQueries({ queryKey: settingsQuery.queryKey });
				const fresh = await queryClient.fetchQuery(settingsQuery);
				if (result.refused !== "stale") return setRefusal(result.refused);
				// Only the fields this admin changed go over the newer save.
				const changes = unsaved(
					draft?.changes ?? {},
					storedOf(fresh.rankRoles),
				);
				if (Object.keys(changes).length === 0) {
					setDraft(undefined);
					return setRefusal("overtaken");
				}
				setRefusal("stale");
				setDraft({ version: fresh.rankRoles.version, changes });
				return;
			}
			setRefusal(undefined);
			notifications.show({
				color: "green",
				title: "Saved.",
				message: "Rank roles saved.",
			});
			setDraft({
				version: result.saved,
				changes: draft?.changes ?? {},
				saved: true,
			});
			// A refresh begun after the save, not one already in flight.
			await queryClient.invalidateQueries({
				queryKey: settingsQuery.queryKey,
			});
		},
	});

	// confirmed is the drop count the admin accepted in the dialog.
	const submit = (confirmed?: number | null) =>
		save.mutate({
			version: draft?.version ?? rankRoles.version,
			ranks: Object.fromEntries(
				rankRoles.ranks.flatMap(({ rank }) => {
					const id = values[rank];
					return id ? [[rank, id]] : [];
				}),
			),
			discharged: values.discharged ?? null,
			confirmed,
		});

	const set = (field: string, id: string | null) => {
		const changes = unsaved({ ...draft?.changes, [field]: id }, stored);
		setDraft(
			Object.keys(changes).length
				? { version: draft?.version ?? rankRoles.version, changes }
				: undefined,
		);
	};

	function picker(field: string) {
		const id = values[field] ?? null;
		const was = stored[field];
		// A stored role that is gone stays on its field until someone changes it.
		const kept =
			was && notes.has(was) ? [{ value: was, label: nameOf(was) }] : [];
		return (
			<Select
				aria-label={`${labelOf(field)} role`}
				size="xs"
				data={[
					...data.choices.map((r) => ({
						value: r.id,
						label: r.name,
						disabled: (fieldOf.get(r.id) ?? field) !== field,
					})),
					...kept,
				]}
				value={id}
				onChange={(next) => set(field, next)}
				placeholder="No role"
				clearable
				searchable
				selectFirstOptionOnChange
				readOnly={save.isPending}
				nothingFoundMessage="No match."
				maxDropdownHeight={330}
				leftSection={id ? <Dot colour={roles.get(id)?.colour} /> : undefined}
				renderOption={({ option }) => {
					const other = fieldOf.get(option.value);
					const tag =
						notes.get(option.value) ??
						(other && other !== field ? labelOf(other) : undefined);
					return (
						<Group gap={8} wrap="nowrap" w="100%">
							<Dot colour={roles.get(option.value)?.colour} />
							{option.label}
							{tag && <span className="off tag">{tag}</span>}
						</Group>
					);
				}}
			/>
		);
	}

	// How many members hold the field's role, blank until the list loads, or
	// why a stored role can't be chosen again.
	const holders = (field: string) => {
		const id = values[field];
		if (!id) return "";
		const note = notes.get(id);
		if (note) return <span className="off">{note}</span>;
		return data.holders ? (data.holders[id] ?? 0) : "";
	};

	const ranks = rankRoles.ranks.map((r) => r.rank);
	const at = (rank: Rank) => ranks.indexOf(rank);
	const tiers = [
		["Officers", ranks.slice(0, at("CW5"))],
		["Warrant officers", ranks.slice(at("CW5"), at("CSM"))],
		["Enlisted", ranks.slice(at("CSM"))],
	] as const;

	return (
		<>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				<Block
					title="Rank roles"
					footer={
						<div className="split">
							<span className="dis-inline">
								<span className="field-label">Discharged role</span>
								{picker("discharged")}
								<span className="num">{holders("discharged")}</span>
								<span className="field-hint">
									Not a Cav member, whatever rank role they hold.
								</span>
							</span>
							<span>
								{changed.length > 0 && (
									<span className="off">
										{changed.length}{" "}
										{changed.length === 1 ? "change" : "changes"}{" "}
									</span>
								)}
								<Button
									type="submit"
									variant="filled"
									disabled={save.isPending}
								>
									Save
								</Button>
							</span>
						</div>
					}
				>
					{refusal && (
						<div className="block-row">
							<Note tone="red">{refusals[refusal]}</Note>
						</div>
					)}
					<div className="tiers">
						{tiers.map(([title, rows]) => (
							<table key={title} className="ladder">
								<thead>
									<tr>
										<th colSpan={2}>{title}</th>
										<th className="num">Members</th>
									</tr>
								</thead>
								<tbody>
									{rows.map((rank) => (
										<tr
											key={rank}
											className={
												values[rank] !== stored[rank] ? "edited" : undefined
											}
										>
											<th scope="row">{rank}</th>
											<td>{picker(rank)}</td>
											<td className="num">{holders(rank)}</td>
										</tr>
									))}
								</tbody>
							</table>
						))}
					</div>
				</Block>
			</form>

			<Modal
				opened={dropped !== undefined}
				onClose={() => setDropped(undefined)}
				title="Save the rank roles?"
				classNames={{ header: "block-header confirm", content: "block" }}
				centered
			>
				<table className="flatlog">
					<tbody>
						{changed.map((f) => (
							<tr key={f}>
								<th scope="row">{labelOf(f)}</th>
								<td>
									<del>{nameOf(stored[f] ?? null)}</del>
								</td>
								<td>
									<ins>{nameOf(values[f] ?? null)}</ins>
								</td>
							</tr>
						))}
					</tbody>
				</table>
				<div className="block-row">{membersText(dropped?.n ?? null)}</div>
				<Group gap={8}>
					<Button
						variant="filled"
						className="danger"
						disabled={save.isPending}
						onClick={() => submit(dropped?.n)}
					>
						Save
					</Button>
					<Button onClick={() => setDropped(undefined)}>Back</Button>
				</Group>
			</Modal>

			<Block title="Rank roles change log">
				{rankRoles.changes.length ? (
					<table className="flatlog rank-log">
						<thead>
							<tr>
								<th>When</th>
								<th>Who</th>
								<th>Rank</th>
								<th>From</th>
								<th>To</th>
							</tr>
						</thead>
						<tbody>
							{rankRoles.changes.map((c) => (
								<Fragment key={c.id}>
									{c.fields.map((f, i) => (
										<tr key={f.field} className={i ? "cont" : undefined}>
											<td>
												{i ? null : (
													<time dateTime={c.at}>{zulu(new Date(c.at))}</time>
												)}
											</td>
											<td className="who">{i ? null : c.by}</td>
											<td>{labelOf(f.field)}</td>
											<td>
												<del>{f.before ?? "none"}</del>
											</td>
											<td>
												<ins>{f.after ?? "none"}</ins>
											</td>
										</tr>
									))}
								</Fragment>
							))}
						</tbody>
					</table>
				) : (
					<div className="block-row">
						No changes made through the panel yet.
					</div>
				)}
			</Block>
		</>
	);
}
