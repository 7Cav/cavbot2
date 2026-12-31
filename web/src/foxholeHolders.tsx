import {
	Anchor,
	Button,
	Checkbox,
	TextInput,
	VisuallyHidden,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FoxholeRole } from "../../src/foxhole/core.ts";
import {
	type FoxholePage,
	foxholeQuery,
	saveApprovals,
	saveFoxholeNote,
} from "./api.ts";
import { Block, Note } from "./console.tsx";
import {
	type Filter,
	filters,
	type Holder,
	matches,
	members,
	plural,
	roleLabel,
} from "./foxholeModel.ts";

export type Names = { id: string; displayName: string; username: string };

export const Who = ({ m }: { m: Names }) => (
	<>
		<span className="nm">{m.displayName}</span>{" "}
		<span className="un">{m.username ? `@${m.username}` : m.id}</span>
	</>
);

export const nameList = (ms: readonly { displayName: string }[]) =>
	ms.map((m) => m.displayName).join(", ");

const memberListRefusal =
	"Cavbot2 doesn't have the whole member list from Discord yet, so nothing was saved. Try again in a minute.";

// What a save did that the list alone doesn't show.
type Result =
	| { skipped: Holder[] }
	| { cleared: Names }
	| { refused: string }
	| undefined;

function ResultLine({ result }: { result: Result }) {
	if (!result) return null;
	if ("refused" in result)
		return (
			<div className="block-row">
				<Note tone="red">{result.refused}</Note>
			</div>
		);
	const text =
		"cleared" in result ? (
			<>
				Cleared the note on <Who m={result.cleared} />. They hold no Foxhole
				role, so they're no longer listed.
			</>
		) : (
			<>
				Approve skipped{" "}
				{result.skipped.map((m, i) => (
					<span key={m.id}>
						{i ? ", " : ""}
						<Who m={m} />
					</span>
				))}
				, who {plural(result.skipped.length, "holds", "hold")} no Foxhole role.
			</>
		);
	return (
		<div className="block-row" role="status">
			<Note tone="gray">{text}</Note>
		</div>
	);
}

const noteRefusals = {
	stale:
		"Someone changed this note after you opened it, so yours wasn't saved. The box still holds yours. Save again to replace theirs.",
	unchanged: "That's already this member's note, so nothing was saved.",
	"not-holder":
		"This member holds no Foxhole role, so a note can't start on them. Nothing was saved.",
	"member-list": memberListRefusal,
};

// A row's note, edited in place. The save goes over the note the edit
// opened on, so a newer save from someone else answers stale.
function NoteCell({
	row,
	onCleared,
}: {
	row: Holder;
	onCleared: (row: Holder) => void;
}) {
	const queryClient = useQueryClient();
	const [edit, setEdit] = useState<{ before: string; text: string }>();
	const [refusal, setRefusal] = useState<keyof typeof noteRefusals>();
	const close = () => {
		setEdit(undefined);
		setRefusal(undefined);
	};
	const save = useMutation({
		mutationFn: (e: { before: string; text: string }) =>
			saveFoxholeNote(row.id, { before: e.before, note: e.text }),
		onSuccess: async (result, e) => {
			if ("refused" in result) {
				const fresh = await queryClient.fetchQuery(foxholeQuery);
				setRefusal(result.refused);
				if (result.refused === "stale" && "holders" in fresh) {
					const now = [...fresh.holders, ...fresh.noRole].find(
						(h) => h.id === row.id,
					);
					setEdit({ before: now?.note ?? "", text: e.text });
				}
				return;
			}
			// The row holds the older note when the refresh fails.
			await queryClient.fetchQuery(foxholeQuery).catch(() =>
				notifications.show({
					color: "green",
					title: "Saved.",
					message: `Saved the note on ${row.displayName}. Reload the page to see it.`,
				}),
			);
			close();
			if (result.offPage) onCleared(row);
		},
	});

	if (!edit)
		return (
			<td className="note-c">
				{row.note && <span className="nt">{row.note}</span>}{" "}
				<Anchor
					component="button"
					type="button"
					className={row.note ? "ed" : "ed add"}
					aria-label={`${row.note ? "Edit the note on" : "Add a note on"} ${row.displayName}`}
					onClick={() => setEdit({ before: row.note, text: row.note })}
				>
					{row.note ? "Edit" : "Add a note"}
				</Anchor>
			</td>
		);
	return (
		<td className="note-c">
			<form
				className="noteedit"
				onSubmit={(e) => {
					e.preventDefault();
					save.mutate(edit);
				}}
				onKeyDown={(e) => {
					if (e.key === "Escape") close();
				}}
			>
				<TextInput
					aria-label={`Note on ${row.displayName}`}
					size="xs"
					classNames={{ input: "field", root: "noteinput" }}
					autoComplete="off"
					autoFocus
					value={edit.text}
					readOnly={save.isPending}
					onChange={(e) => setEdit({ ...edit, text: e.currentTarget.value })}
				/>
				<Button
					type="submit"
					variant="filled"
					className="sm"
					disabled={save.isPending}
				>
					Save
				</Button>
				<Anchor component="button" type="button" onClick={close}>
					Cancel
				</Anchor>
			</form>
			{refusal && <div className="noterefusal">{noteRefusals[refusal]}</div>}
		</td>
	);
}

function RoleCell({ h, of: role }: { h: Holder; of: FoxholeRole }) {
	const holds = h.holds.includes(role);
	const approved = h.approved.includes(role);
	const gone = h.flags.includes("not-in-server");
	if (holds && approved)
		return (
			<>
				Holds, <span className="ap">approved</span>
			</>
		);
	if (holds) return "Holds";
	if (approved && !gone)
		return <span className="fl">approved, doesn't hold</span>;
	if (approved) return <span className="ap">approved</span>;
	return null;
}

export function RankCell({ h }: { h: Holder }) {
	const discharged = h.flags.includes("discharged");
	return (
		<>
			{h.rank && <span className="rk">{h.rank}</span>}
			{h.flags.includes("no-rank-role") && (
				<span className="fl">no rank role</span>
			)}
			{discharged && <span className="fl"> discharged</span>}
			{!h.rank && !discharged && !h.flags.includes("no-rank-role") && (
				<span className="off">none</span>
			)}
		</>
	);
}

function HolderRow({
	h,
	selected,
	toggle,
	onCleared,
}: {
	h: Holder;
	selected: boolean;
	toggle: (id: string) => void;
	onCleared: (row: Holder) => void;
}) {
	return (
		<tr data-selected={selected || undefined}>
			<td className="ck">
				<Checkbox
					size="xs"
					checked={selected}
					onChange={() => toggle(h.id)}
					aria-label={`Select ${h.displayName}`}
				/>
			</td>
			<td>
				<Who m={h} />
				{h.flags.includes("not-in-server") && (
					<span className="fl"> not in the server</span>
				)}
			</td>
			<td className="nw">
				<RoleCell h={h} of="internal" />
			</td>
			<td className="nw">
				<RoleCell h={h} of="external" />
			</td>
			<td className="nw">
				<RankCell h={h} />
			</td>
			<NoteCell row={h} onCleared={onCleared} />
		</tr>
	);
}

const approvalRefusals = {
	approve:
		"Everyone selected already has an approval for each Foxhole role they hold, so nobody was approved.",
	clear: "Nobody selected has an approval, so nothing was cleared.",
};

type Search = { search: string; setSearch: (search: string) => void };

const SearchBox = ({ search, setSearch }: Search) => (
	<TextInput
		aria-label="Search name, username, ID or note"
		placeholder="Name, username, ID or note"
		classNames={{ input: "field", root: "search" }}
		value={search}
		onChange={(e) => setSearch(e.currentTarget.value)}
	/>
);

// Under a search's results, a link to the other list when it matches too.
function AlsoMatches({
	search,
	others,
	where,
	open,
}: {
	search: string;
	others: readonly Holder[];
	where: string;
	open: () => void;
}) {
	const count = others.filter((h) => matches(h, search)).length;
	if (!search.trim() || !count) return null;
	return (
		<div className="block-row">
			<Anchor component="button" type="button" onClick={open}>
				{`${members(count)} ${where} also ${plural(count, "matches", "match")}`}
			</Anchor>
		</div>
	);
}

// The holder list (GLOSSARY.md): search, filters, flags, notes in place,
// and the selection bar under the list. Selected members the search or
// the filter hides head the list, so the bar acts on nobody out of sight.
export function Holders({
	page,
	search,
	setSearch,
	filter,
	setFilter,
	toNoRole,
	selection,
	setSelection,
	onRemove,
}: Search & {
	page: FoxholePage;
	filter: Filter;
	setFilter: (filter: Filter) => void;
	toNoRole: () => void;
	selection: ReadonlySet<string>;
	setSelection: (ids: Set<string>) => void;
	onRemove: (role: FoxholeRole, memberIds: string[]) => void;
}) {
	const queryClient = useQueryClient();
	const [result, setResult] = useState<Result>();

	const found = page.holders.filter((h) => matches(h, search));
	const shown = found.filter(filter.keep);
	const selected = page.holders.filter((h) => selection.has(h.id));
	const hidden = selected.filter((h) => !shown.includes(h));
	const ids = selected.map((h) => h.id);
	const toggle = (id: string) => {
		const next = new Set(selection);
		if (!next.delete(id)) next.add(id);
		setSelection(next);
	};

	const approvals = useMutation({
		mutationFn: saveApprovals,
		onSuccess: async (answer, { op }) => {
			if ("refused" in answer) {
				setResult({
					refused:
						answer.refused === "member-list"
							? memberListRefusal
							: approvalRefusals[op],
				});
				// The rows show the approvals that made the refusal.
				return queryClient.refetchQueries({ queryKey: foxholeQuery.queryKey });
			}
			setSelection(new Set());
			const skipped = new Set("skipped" in answer ? answer.skipped : []);
			setResult(
				skipped.size
					? { skipped: page.holders.filter((h) => skipped.has(h.id)) }
					: undefined,
			);
			await queryClient.refetchQueries({ queryKey: foxholeQuery.queryKey });
		},
	});

	const row = (h: Holder) => (
		<HolderRow
			key={h.id}
			h={h}
			selected={selection.has(h.id)}
			toggle={toggle}
			onCleared={(cleared) => setResult({ cleared })}
		/>
	);

	return (
		<Block title="Foxhole role holders">
			<ResultLine result={result} />
			<div className="block-row tools">
				<SearchBox search={search} setSearch={setSearch} />
				<nav className="filters" aria-label="Filter the list">
					{filters.map((f) => (
						<button
							type="button"
							key={f.name}
							aria-pressed={f === filter}
							onClick={() => setFilter(f)}
						>
							{f.label}{" "}
							<span className="ct">{found.filter(f.keep).length}</span>
						</button>
					))}
				</nav>
			</div>
			{(shown.length > 0 || hidden.length > 0) && (
				<div className="scroll">
					<table className="fx-list">
						<thead>
							<tr>
								<th className="ck">
									<VisuallyHidden>Select</VisuallyHidden>
								</th>
								<th>Member</th>
								<th>Internal</th>
								<th>External</th>
								<th>Rank role</th>
								<th>Note</th>
							</tr>
						</thead>
						{hidden.length > 0 && (
							<tbody className="selhidden">
								<tr>
									<th colSpan={6} scope="rowgroup">
										Selected, not in this search or filter
									</th>
								</tr>
								{hidden.map(row)}
							</tbody>
						)}
						<tbody>{shown.map(row)}</tbody>
					</table>
				</div>
			)}
			{!shown.length && (
				<div className="block-row off">
					{page.holders.length
						? "No member matches."
						: "Nobody holds a Foxhole role or has an approval."}
				</div>
			)}
			<AlsoMatches
				search={search}
				others={page.noRole}
				where="with no role"
				open={toNoRole}
			/>
			{ids.length > 0 && (
				<div className="selbar">
					<span className="selct">
						<b>{ids.length}</b> selected
					</span>
					<Button
						className="sm"
						disabled={approvals.isPending}
						onClick={() => approvals.mutate({ op: "approve", memberIds: ids })}
					>
						Approve
					</Button>
					<Button
						className="sm"
						disabled={approvals.isPending}
						onClick={() => approvals.mutate({ op: "clear", memberIds: ids })}
					>
						Clear approval
					</Button>
					{(["internal", "external"] as const).map((role) => (
						<Button
							key={role}
							className="sm dl"
							onClick={() => onRemove(role, ids)}
						>
							{`Remove ${roleLabel[role]}`}
						</Button>
					))}
					<Anchor
						component="button"
						type="button"
						className="clr"
						onClick={() => setSelection(new Set())}
					>
						Clear selection
					</Anchor>
				</div>
			)}
		</Block>
	);
}

// The no-role view (GLOSSARY.md): members with a note and no Foxhole role
// or approval. Clearing a note here takes its member off the page.
export function NoRole({
	page,
	search,
	setSearch,
	toHolders,
}: Search & { page: FoxholePage; toHolders: () => void }) {
	const [result, setResult] = useState<Result>();
	const shown = page.noRole.filter((h) => matches(h, search));
	return (
		<Block title="Members with a note and no Foxhole role">
			<ResultLine result={result} />
			<div className="block-row tools">
				<SearchBox search={search} setSearch={setSearch} />
			</div>
			{shown.length ? (
				<div className="scroll">
					<table className="fx-list">
						<thead>
							<tr>
								<th>Member</th>
								<th>Note</th>
							</tr>
						</thead>
						<tbody>
							{shown.map((h) => (
								<tr key={h.id}>
									<td className="nw">
										<Who m={h} />
										{h.flags.includes("not-in-server") && (
											<span className="fl"> not in the server</span>
										)}
									</td>
									<NoteCell
										row={h}
										onCleared={(cleared) => setResult({ cleared })}
									/>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<div className="block-row off">
					{page.noRole.length
						? "No member without a Foxhole role matches."
						: "Nobody without a Foxhole role has a note."}
				</div>
			)}
			<AlsoMatches
				search={search}
				others={page.holders}
				where="in the holder list"
				open={toHolders}
			/>
		</Block>
	);
}
