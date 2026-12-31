import { Button, Radio, Select, Textarea } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import type { FoxholeRole, PurgeScope } from "../../src/foxhole/core.ts";
import {
	type ActionBody,
	type FoxholePage,
	type FoxholeWait,
	foxholeQuery,
	type Preview,
	type PreviewBody,
	previewAction,
	startAction,
} from "./api.ts";
import { Block, Note, zulu } from "./console.tsx";
import { nameList, RankCell, Who } from "./foxholeHolders.tsx";
import {
	addConfirm,
	type Holder,
	isUnit,
	members,
	type PastedLine,
	plural,
	roleLabel,
	rolesLabel,
	units,
} from "./foxholeModel.ts";
import { MemberListWait } from "./status.tsx";

export type Tab = "holders" | "norole" | "actions" | "log";
type Report = NonNullable<FoxholePage["latestReport"]>;

const refusals = {
	"too-many-lines":
		"The paste has too many lines, so nothing was matched. Nothing changed. Split it and add it in parts.",
	"roster-failed":
		"Cavbot2 couldn't fetch the roster from the 7Cav API, so nothing changed. Try again shortly.",
	"member-list":
		"Cavbot2 doesn't have the whole member list from Discord yet, so nothing changed. Try again once it has arrived.",
	running:
		"Another Foxhole action is running, so this one didn't start. Nothing changed. Try again when it ends.",
	"nobody-to-change":
		"Nobody listed would change now, so the action didn't start. Nothing changed.",
};

const refusalOf = (
	answer:
		| { refused: keyof typeof refusals }
		| { refused: "role-missing"; roles: FoxholeRole[] },
) =>
	answer.refused === "role-missing"
		? `The server has no ${rolesLabel(answer.roles)} Foxhole role, so nothing changed.`
		: refusals[answer.refused];

type Request = {
	body: PreviewBody;
	// Set on a Retry: the report it retries, and that report's name.
	retry?: { id: number; name: string };
	// Where Cancel goes. A removal opens from the selection bar.
	back: Tab;
};
type Pending = Request & { preview: Preview; seq: number };

// A preview and its Confirm. A preview takes the War actions tab's place
// until it is confirmed or cancelled.
export function useActions(
	setTab: (tab: Tab) => void,
	endSelection: () => void,
) {
	const queryClient = useQueryClient();
	const [pending, setPending] = useState<Pending>();
	const [note, setNote] = useState<string>();
	const seq = useRef(0);
	// A refusal means the page is out of date, so it loads again: a running
	// action shows its bar and Stop, and the rows show who changed.
	const reload = () =>
		queryClient.refetchQueries({ queryKey: foxholeQuery.queryKey });

	const preview = useMutation({
		mutationFn: (r: Request) => previewAction(r.body),
		onMutate: () => {
			setNote(undefined);
			setTab("actions");
		},
		onSuccess: async (answer, r) => {
			if ("refused" in answer) {
				setNote(refusalOf(answer));
				return reload();
			}
			seq.current += 1;
			setPending({ ...r, preview: answer, seq: seq.current });
		},
	});

	// The preview read afresh under the refusal, as the Go panel did. It runs
	// inside the start, so Confirm stays disabled until it lands.
	const reread = async (p: Pending) => {
		const again = await previewAction(p.body);
		// Cancel or a newer preview made this one stale.
		if ("refused" in again || seq.current !== p.seq) return;
		seq.current += 1;
		setPending({ ...p, preview: again, seq: seq.current });
	};

	const start = useMutation({
		mutationFn: startAction,
		onMutate: () => setNote(undefined),
		onSuccess: async (answer) => {
			if ("refused" in answer) {
				setNote(refusalOf(answer));
				await Promise.all([
					reload(),
					answer.refused === "nobody-to-change" && pending && reread(pending),
				]);
				return;
			}
			if (pending?.back === "holders") endSelection();
			setPending(undefined);
			await reload();
		},
	});

	const cancel = () => {
		seq.current += 1;
		if (pending) setTab(pending.back);
		setPending(undefined);
		setNote(undefined);
	};
	return { pending, note, preview, start, cancel };
}
export type Actions = ReturnType<typeof useActions>;

const outcomeLabel = (r: Pick<Report, "outcome" | "stoppedBy">) =>
	r.outcome === "stopped"
		? `Stopped by ${r.stoppedBy}`
		: { done: "Done", running: "Running", restart: "Cut off before it ended" }[
				r.outcome
			];

// While it runs, the members it hasn't reached yet aren't given up on.
export const notYetLabel = (r: Pick<Report, "outcome">) =>
	r.outcome === "running" ? "Still to do" : "Not attempted";

// A labelled list of a report or a preview: its count, then a line each.
function List({
	title,
	count,
	lines,
}: {
	title: string;
	count?: number;
	lines: ReactNode[];
}) {
	return (
		<div className="block-row rl2">
			<div className="rh">
				{title} {count !== undefined && <span className="ct">{count}</span>}
			</div>
			<div>
				{lines.map((line, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: lines never reorder
					<div key={i}>{line}</div>
				))}
			</div>
		</div>
	);
}

// Items grouped by a key, in their order.
function groupBy<T, K>(items: readonly T[], key: (item: T) => K) {
	const groups = new Map<K, T[]>();
	for (const item of items) {
		const k = key(item);
		groups.set(k, [...(groups.get(k) ?? []), item]);
	}
	return [...groups];
}

const skipWords = {
	report: {
		holding: (n: number, role: string) =>
			`already ${plural(n, "holds", "hold")} ${role}`,
		"not-holding": (n: number, role: string) =>
			`no longer ${plural(n, "holds", "hold")} ${role}`,
		left: () => "left the server",
	},
	preview: {
		holding: (n: number, role: string) =>
			`already ${plural(n, "holds", "hold")} ${role}`,
		"not-holding": (n: number, role: string) =>
			`${plural(n, "doesn't", "don't")} hold ${role}`,
		left: (n: number) => `${plural(n, "isn't", "aren't")} in the server`,
	},
};

type UnmatchedLine = Extract<Report["unmatched"][number], { line: number }>;

const unmatchedWords = (u: UnmatchedLine) => {
	switch (u.reason) {
		case "no-match":
			return "no member matches";
		case "no-such-id":
			return "no member has this ID";
		case "same-member":
			return `same member as line ${u.sameAs}`;
		case "too-many":
			return `matched ${u.matches} members`;
		case "none-picked":
			return `matched ${u.matches} members, none picked`;
	}
};

// The names of members changing a role, by role when there are two.
const byRole = <M extends { role: FoxholeRole; displayName: string }>(
	ms: readonly M[],
	multi: boolean,
) =>
	groupBy(ms, (m) => m.role).map(([role, group]) =>
		multi ? (
			<>
				<span className="off">{roleLabel[role]}</span> {nameList(group)}
			</>
		) : (
			nameList(group)
		),
	);

// A roster add's members, by forum username.
const byTrooper = <M extends { displayName: string; trooper?: string }>(
	ms: readonly M[],
) => ms.map((m) => (m.trooper ? { ...m, displayName: m.trooper } : m));

// The members a report failed on, never attempted, skipped and changed,
// then an add's lines that added nobody.
export function ReportLists({ report }: { report: Report }) {
	const multi = report.roles.length > 1;
	const named = byTrooper(report.members);
	const failed = named.flatMap((m) => (m.result === "failed" ? [m] : []));
	const skipped = named.flatMap((m) => (m.result === "skipped" ? [m] : []));
	const changed = named.flatMap((m) => (m.result === "changed" ? [m] : []));
	const cleared = changed.filter((m) => m.approvalCleared);
	const pending = named.filter((m) => m.result === "pending");
	const noDiscord = report.unmatched.flatMap((u) =>
		"trooper" in u ? [{ displayName: u.trooper }] : [],
	);
	const lines = report.unmatched.flatMap((u) => ("line" in u ? [u] : []));
	// A roster trooper may never have joined.
	const words =
		report.kind === "roster_add"
			? { ...skipWords.report, left: () => "not in the server" }
			: skipWords.report;
	return (
		<>
			{failed.length > 0 && (
				<List
					title="Failed"
					count={failed.length}
					lines={failed.map((m) => (
						<>
							<Who m={m} />
							{multi && <span className="off"> {roleLabel[m.role]}</span>}{" "}
							<span className="fl">{m.failure}</span>
						</>
					))}
				/>
			)}
			{pending.length > 0 && (
				<List
					title={notYetLabel(report)}
					count={pending.length}
					lines={byRole(pending, multi)}
				/>
			)}
			{skipped.length + noDiscord.length > 0 && (
				<List
					title="Skipped"
					count={skipped.length + noDiscord.length}
					lines={[
						...groupBy(skipped, (m) => `${m.role} ${m.skip}`).map(
							([, group]) => {
								const [first] = group;
								return (
									first && (
										<>
											{nameList(group)}{" "}
											<span className="off">
												{words[first.skip](group.length, roleLabel[first.role])}
											</span>
										</>
									)
								);
							},
						),
						...(noDiscord.length
							? [
									<>
										{nameList(noDiscord)}{" "}
										<span className="off">
											no Discord account on their milpac
										</span>
									</>,
								]
							: []),
					]}
				/>
			)}
			{changed.length > 0 && (
				<List
					title="Changed"
					count={changed.length}
					lines={[
						...byRole(changed, multi),
						...(cleared.length
							? [
									<>
										<span className="off">Approval cleared</span>{" "}
										{nameList(cleared)}
									</>,
								]
							: []),
					]}
				/>
			)}
			{lines.length > 0 && (
				<List
					title="Added nobody"
					count={lines.length}
					lines={lines.map((u) => (
						<>
							<code>{u.text}</code>{" "}
							<span className="off">
								line {u.line}, {unmatchedWords(u)}
							</span>
						</>
					))}
				/>
			)}
		</>
	);
}

// Opens the preview of a report's misses. Cancel there goes back to `back`.
export function RetryReport({
	report,
	actions,
	back,
}: {
	report: Report;
	actions: Actions;
	back: Tab;
}) {
	const { retry } = report;
	if (!retry) return null;
	const count =
		retry.kind === "add"
			? retry.text.split("\n").length
			: retry.kind === "purge" || retry.kind === "re_add"
				? new Set(retry.pairs?.map((p) => p.id)).size
				: retry.kind === "roster_add"
					? (retry.troopers?.length ?? 0)
					: retry.memberIds.length;
	return (
		<div className="inline">
			<Button
				disabled={actions.preview.isPending}
				onClick={() =>
					actions.preview.mutate({
						body: retry,
						retry: { id: report.id, name: report.name },
						back,
					})
				}
			>
				{`Retry ${members(count)}`}
			</Button>
			<span className="field-hint inl">
				Opens the preview with only those {count}, checked against Discord now.
			</span>
		</div>
	);
}

function LatestReport({
	report,
	actions,
}: {
	report: Report;
	actions: Actions;
}) {
	const started = new Date(report.startedAt);
	const ended = report.endedAt && new Date(report.endedAt);
	const endText =
		ended &&
		(ended.toDateString() === started.toDateString()
			? zulu(ended).split(" ").pop()
			: zulu(ended));

	return (
		<Block
			title={`${report.name}: ${outcomeLabel(report)}`}
			footer={
				report.retry && (
					<RetryReport report={report} actions={actions} back="actions" />
				)
			}
		>
			<div className="block-row">
				Started by {report.by} at{" "}
				<time dateTime={report.startedAt}>{zulu(started)}</time>
				{endText && (
					<>
						, ended at <time dateTime={report.endedAt ?? ""}>{endText}</time>
					</>
				)}
				.
			</div>
			<div className="block-row tally">
				Changed <b>{report.counts.changed}</b>, skipped{" "}
				<b>{report.counts.skipped}</b>, failed <b>{report.counts.failed}</b>,{" "}
				{notYetLabel(report).toLowerCase()} <b>{report.counts.notAttempted}</b>.
			</div>
			<ReportLists report={report} />
		</Block>
	);
}

function reAddLine(
	role: FoxholeRole,
	line: FoxholePage["reAdd"]["internal"],
): ReactNode {
	const approved = line.holding + line.notHolding + line.left;
	if (!approved) return `Nobody approved for ${roleLabel[role]}.`;
	const parts = [
		`${line.holding} ${plural(line.holding, "holds", "hold")} it`,
		line.notHolding &&
			`${line.notHolding} ${plural(line.notHolding, "doesn't", "don't")}`,
		line.left &&
			`${line.left} ${plural(line.left, "isn't", "aren't")} in the server`,
	].filter(Boolean);
	return (
		<>
			<b>{approved}</b> approved for {roleLabel[role]}: {parts.join(", ")}.
		</>
	);
}

const purgeScopes = [
	["both", "Internal and External"],
	["internal", "Internal only"],
	["external", "External only"],
] as const satisfies readonly (readonly [PurgeScope, string])[];

// The three action blocks.
function ActionBlocks({
	page,
	actions,
}: {
	page: FoxholePage;
	actions: Actions;
}) {
	const [role, setRole] = useState<FoxholeRole>("internal");
	const [text, setText] = useState("");
	const [unit, setUnit] = useState(units[0] ?? "");
	const [scope, setScope] = useState<PurgeScope>("both");
	const busy = actions.preview.isPending || actions.start.isPending;
	const { reAdd } = page;
	const toReAdd = reAdd.internal.notHolding + reAdd.external.notHolding;
	const open = (body: PreviewBody) =>
		actions.preview.mutate({ body, back: "actions" });

	return (
		<div className="three">
			<form
				onSubmit={(e) => {
					e.preventDefault();
					open({ kind: "add", role, text });
				}}
			>
				<Block
					title="Add members"
					footer={
						<Button
							type="submit"
							variant="filled"
							disabled={busy || !text.trim()}
						>
							Preview
						</Button>
					}
				>
					<div className="block-row">
						<Radio.Group
							label="Role"
							classNames={{ label: "field-label" }}
							value={role}
							onChange={(v) =>
								setRole(v === "external" ? "external" : "internal")
							}
						>
							<div className="radios">
								<Radio value="internal" label="Internal" />
								<Radio value="external" label="External" />
							</div>
						</Radio.Group>
						<Textarea
							label="Members, one a line"
							description="IDs, mentions, usernames or nicknames."
							inputWrapperOrder={["label", "input", "description"]}
							classNames={{
								label: "field-label",
								description: "field-hint",
								input: "field paste",
								root: "gap",
							}}
							autosize
							minRows={4}
							maxRows={14}
							spellCheck={false}
							value={text}
							onChange={(e) => setText(e.currentTarget.value)}
						/>
					</div>
				</Block>
			</form>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (isUnit(unit)) open({ kind: "roster_add", unit });
				}}
			>
				<Block
					title="Add a unit's roster"
					footer={
						<Button type="submit" variant="filled" disabled={busy}>
							Preview roster
						</Button>
					}
				>
					<div className="block-row">
						<Select
							label="Validated unit"
							description="Adds the whole roster to Internal."
							inputWrapperOrder={["label", "input", "description"]}
							data={units}
							value={unit}
							onChange={(v) => v && setUnit(v)}
							allowDeselect={false}
							w={200}
						/>
					</div>
				</Block>
			</form>
			<Block
				title="After a war"
				footer={
					<div className="inline">
						<Button
							variant="filled"
							disabled={busy || !toReAdd || page.running !== null}
							onClick={() =>
								actions.start.mutate({
									kind: "re_add",
									pairs: reAdd.pairs,
								})
							}
						>
							Re-add approved Foxholers
						</Button>
						{!toReAdd && (
							<span className="field-hint inl">
								Everyone approved holds their roles.
							</span>
						)}
					</div>
				}
			>
				<div className="block-row">
					<Radio.Group
						label="Purge"
						classNames={{ label: "field-label" }}
						value={scope}
						onChange={(v) =>
							setScope(purgeScopes.find(([s]) => s === v)?.[0] ?? "both")
						}
					>
						<div className="radios stack">
							{purgeScopes.map(([value, label]) => (
								<Radio key={value} value={value} label={label} />
							))}
						</div>
					</Radio.Group>
					<div className="field-hint">Notes and approvals stay.</div>
					<Button
						className="dl gap"
						disabled={busy}
						onClick={() => open({ kind: "purge", scope })}
					>
						Purge
					</Button>
				</div>
				<div className="block-row">
					<div className="field-label">Re-add approved Foxholers</div>
					<div className="ln">{reAddLine("internal", reAdd.internal)}</div>
					<div className="ln">{reAddLine("external", reAdd.external)}</div>
					<div className="field-hint">
						No preview. Skips anyone not in the server.
					</div>
				</div>
			</Block>
		</div>
	);
}

const matchedLabels = {
	id: "by ID",
	username: "by username",
	nickname: "by nickname",
	"global-name": "by global name",
};

function PreviewMember({
	m,
	by,
}: {
	m: Holder | undefined;
	by?: string;
}): ReactNode {
	if (!m) return <span className="off">none</span>;
	return (
		<>
			<Who m={m} />
			{by && <span className="mt"> {by}</span>} <RankCell h={m} />
			{m.holds.length > 0 && `, holds ${rolesLabel(m.holds)}`}
			{m.note && <span className="pn">Note: {m.note}</span>}
		</>
	);
}

function AddPreview({
	preview,
	role,
	picks,
	setPick,
}: {
	preview: Preview;
	role: FoxholeRole;
	picks: ReadonlyMap<number, string>;
	setPick: (line: number, id: string) => void;
}) {
	const label = roleLabel[role];
	const by = (l: { text: string; matchedBy: keyof typeof matchedLabels }) =>
		/^<@/.test(l.text) ? "by mention" : matchedLabels[l.matchedBy];
	const result = (l: PastedLine): ReactNode => {
		switch (l.result) {
			case "gets":
				return `gets ${label}`;
			case "holding":
				return <span className="off">already holds {label}</span>;
			case "same-member":
				return <span className="off">same member as line {l.sameAs}</span>;
			case "pick":
				return `matches ${l.choices.length} members, pick one`;
			case "no-match":
				return <span className="fl">no member matches</span>;
			case "no-such-id":
				return <span className="fl">no member has this ID</span>;
			case "too-many":
				return (
					<span className="fl">
						matches {l.matches} members. Paste an @username or ID.
					</span>
				);
		}
	};
	return (
		<table className="fx-list">
			<thead>
				<tr>
					<th className="num">Line</th>
					<th>Pasted</th>
					<th>Member</th>
					<th>Result</th>
				</tr>
			</thead>
			<tbody>
				{(preview.lines ?? []).map((l) => (
					<tr key={l.line}>
						<td className="num">{l.line}</td>
						<td>
							<code>{l.text}</code>
						</td>
						<td>
							{l.result === "pick" ? (
								<Radio.Group
									value={picks.get(l.line) ?? null}
									onChange={(id) => setPick(l.line, id)}
									aria-label={`Pick a member for line ${l.line}`}
								>
									<div className="radios stack">
										{l.choices.map((c) => (
											<Radio
												key={c.memberId}
												value={c.memberId}
												label={
													<>
														<PreviewMember m={preview.members[c.memberId]} />
														{c.result !== "gets" && (
															<span className="off">
																{" "}
																{c.result === "holding"
																	? `already holds ${label}`
																	: `same member as line ${c.sameAs}`}
															</span>
														)}
													</>
												}
											/>
										))}
									</div>
								</Radio.Group>
							) : "memberId" in l ? (
								<PreviewMember m={preview.members[l.memberId]} by={by(l)} />
							) : (
								<span className="off">none</span>
							)}
						</td>
						<td className="nw">{result(l)}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

const rosterResults = {
	gets: () => "gets Internal",
	holding: () => <span className="off">already holds Internal</span>,
	"not-in-server": () => <span className="fl">not in the server</span>,
	"no-discord": () => <span className="fl">no Discord account</span>,
};

function RosterPreview({ preview }: { preview: Preview }) {
	const rows = preview.roster ?? [];
	const holding = rows.filter((r) => r.result === "holding").length;
	return (
		<>
			<div className="block-row">
				{rows.length} {plural(rows.length, "person", "people")} on the roster.{" "}
				{holding} {plural(holding, "holds", "hold")} Internal now.
			</div>
			<table className="fx-list">
				<thead>
					<tr>
						<th>Forum username</th>
						<th>Member</th>
						<th>Result</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => (
						<tr key={`${r.trooper}-${r.memberId}`}>
							<td className="nw">{r.trooper}</td>
							<td>
								{r.memberId && preview.members[r.memberId] ? (
									<PreviewMember m={preview.members[r.memberId]} />
								) : (
									<span className="off">none</span>
								)}
							</td>
							<td className="nw">{rosterResults[r.result]()}</td>
						</tr>
					))}
				</tbody>
			</table>
		</>
	);
}

// A removal's, purge's, re-add's or Retry's changes, by what happens to
// each member.
function ChangesPreview({ preview }: { preview: Preview }) {
	const grants = preview.kind !== "removal" && preview.kind !== "purge";
	const changes = byTrooper(preview.changes);
	const doing = changes.filter((c) => !c.skip);
	const cleared = doing.filter((c) => c.clearApproval);
	const skipped = changes.flatMap((c) =>
		c.skip ? [{ ...c, skip: c.skip }] : [],
	);
	const noted = Object.values(preview.members).filter((m) => m.note);
	return (
		<>
			{groupBy(doing, (c) => c.role).map(([role, group]) => {
				const [first] = group;
				return (
					first && (
						<List
							key={role}
							title={`${grants ? "Gets" : "Loses"} ${roleLabel[first.role]}`}
							count={group.length}
							lines={[nameList(group)]}
						/>
					)
				);
			})}
			{cleared.length > 0 && (
				<List
					title="Approval cleared"
					count={cleared.length}
					lines={[
						nameList(cleared),
						<span key="why" className="off">
							Removing {rolesLabel(preview.roles)} also clears{" "}
							{plural(cleared.length, "this approval", "these approvals")}, so
							Re-add won't give it back.
						</span>,
					]}
				/>
			)}
			{skipped.length > 0 && (
				<List
					title="Skipped"
					count={skipped.length}
					lines={groupBy(skipped, (c) => `${c.role} ${c.skip}`).map(
						([, group]) => {
							const [first] = group;
							return (
								first && (
									<>
										{nameList(group)}{" "}
										<span className="off">
											{skipWords.preview[first.skip](
												group.length,
												roleLabel[first.role],
											)}
										</span>
									</>
								)
							);
						},
					)}
				/>
			)}
			{noted.length > 0 && (
				<List
					title="Notes"
					lines={noted.map((m) => (
						<>
							{m.displayName}: <span className="nt">{m.note}</span>
						</>
					))}
				/>
			)}
		</>
	);
}

// What the Confirm posts: what the preview showed, with their roles for a
// purge and a re-add, which change two, a roster add's troopers, and an
// add's lines that add nobody.
function confirmBody(
	body: PreviewBody,
	preview: Preview,
	add: ReturnType<typeof addConfirm>,
	retryOf: number | undefined,
): ActionBody {
	const { changes } = preview;
	const memberIds = changes.map((c) => c.id);
	const pairs = changes.map(({ id, role }) => ({ id, role }));
	switch (body.kind) {
		case "add":
			return {
				kind: "add",
				role: body.role,
				memberIds: add.memberIds,
				unmatched: add.unmatched,
				retryOf,
			};
		case "removal":
			return {
				kind: "removal",
				role: body.role,
				memberIds,
				clearApprovals: changes.filter((c) => c.clearApproval).map((c) => c.id),
				retryOf,
			};
		case "roster_add":
			return {
				kind: "roster_add",
				unit: body.unit,
				// A Retry's preview has no roster, only its changes.
				troopers: preview.roster
					? preview.roster.map(({ trooper, memberId }) => ({
							trooper,
							...(memberId && { memberId }),
						}))
					: changes.map((c) => ({
							trooper: c.trooper ?? c.displayName,
							memberId: c.id,
						})),
				retryOf,
			};
		case "purge":
			return { kind: "purge", scope: body.scope, pairs, retryOf };
		case "re_add":
			return { kind: "re_add", pairs, retryOf };
	}
}

function heading(body: PreviewBody, preview: Preview) {
	switch (body.kind) {
		case "add":
			return `Add ${roleLabel[body.role]}?`;
		case "removal":
			return `Remove ${roleLabel[body.role]}?`;
		case "roster_add":
			return `Add the ${body.unit} roster to Internal?`;
		case "purge":
			return `Purge ${rolesLabel(preview.roles)}?`;
		case "re_add":
			return "Re-add approved Foxholers?";
	}
}

function confirmLabel(body: PreviewBody, preview: Preview, n: number) {
	switch (body.kind) {
		case "add":
			return `Add ${roleLabel[body.role]} to ${members(n)}`;
		case "roster_add":
			return `Add Internal to ${members(n)}`;
		case "removal":
			return `Remove ${roleLabel[body.role]} from ${members(n)}`;
		case "purge":
			return `Purge ${rolesLabel(preview.roles)}`;
		case "re_add":
			return "Re-add approved Foxholers";
	}
}

function nobodyHint(body: PreviewBody, preview: Preview) {
	switch (body.kind) {
		case "add":
			return `No line gives ${roleLabel[body.role]} to anyone, so there's nothing to add.`;
		case "roster_add":
			return "Nobody listed would get Internal, so there's nothing to add.";
		case "removal":
			return `Nobody listed holds ${roleLabel[body.role]}, so there's nothing to remove.`;
		case "purge":
			return `Nobody holds ${rolesLabel(preview.roles)}, so there's nothing to purge.`;
		case "re_add":
			return "Everyone listed holds their roles or has left the server, so there's nobody to re-add.";
	}
}

function PreviewBlock({
	pending,
	page,
	actions,
}: {
	pending: Pending;
	page: FoxholePage;
	actions: Actions;
}) {
	const { body, preview, retry } = pending;
	const [picks, setPicks] = useState<ReadonlyMap<number, string>>(new Map());
	const add = addConfirm(preview.lines ?? [], picks);
	// Members, not role changes, which count one member twice for both roles.
	const n =
		body.kind === "add"
			? add.gets
			: new Set(preview.changes.flatMap((c) => (c.skip ? [] : [c.id]))).size;
	const danger = body.kind === "removal" || body.kind === "purge";
	const noted = Object.values(preview.members).filter((m) => m.note).length;
	const running = page.running !== null;

	return (
		<Block
			title={
				<span className={danger ? "danger-title" : undefined}>
					{retry ? `Retry ${retry.name}?` : heading(body, preview)}
				</span>
			}
			footer={
				<div className="inline">
					{n > 0 && (
						<Button
							variant="filled"
							className={danger ? "danger" : undefined}
							disabled={running || actions.start.isPending}
							onClick={() =>
								actions.start.mutate(confirmBody(body, preview, add, retry?.id))
							}
						>
							{retry ? `Retry ${members(n)}` : confirmLabel(body, preview, n)}
						</Button>
					)}
					<Button onClick={actions.cancel}>Cancel</Button>
					{n === 0 ? (
						<span className="field-hint inl">{nobodyHint(body, preview)}</span>
					) : (
						running && (
							<span className="field-hint inl">
								Another Foxhole action is running. Confirm once it ends.
							</span>
						)
					)}
				</div>
			}
		>
			{noted > 0 && body.kind !== "removal" && body.kind !== "purge" && (
				<div className="block-row">
					{noted}{" "}
					{plural(
						noted,
						"member in this preview has",
						"members in this preview have",
					)}{" "}
					a note.
				</div>
			)}
			{body.kind === "add" ? (
				<AddPreview
					preview={preview}
					role={body.role}
					picks={picks}
					setPick={(line, id) => setPicks(new Map(picks).set(line, id))}
				/>
			) : preview.roster ? (
				<RosterPreview preview={preview} />
			) : (
				<ChangesPreview preview={preview} />
			)}
			{n > 0 && body.kind !== "add" && (
				<div className="block-row">
					Takes about {preview.estimate.text} at one change a second. It keeps
					going if you close this tab.
				</div>
			)}
		</Block>
	);
}

export function WarActions({
	page,
	wait,
	report,
	actions,
}: {
	page: FoxholePage | undefined;
	wait: FoxholeWait["memberList"] | undefined;
	report: Report | null;
	actions: Actions;
}) {
	return (
		<>
			{actions.note && <Note tone="red">{actions.note}</Note>}
			{page && actions.pending && (
				<div hidden={!!wait}>
					<PreviewBlock
						key={actions.pending.seq}
						pending={actions.pending}
						page={page}
						actions={actions}
					/>
				</div>
			)}
			{report && (
				<div hidden={!!actions.pending && !wait}>
					<LatestReport report={report} actions={actions} />
				</div>
			)}
			{wait && <MemberListWait list={wait} then="You can start an action" />}
			{/* Kept mounted under a preview, so Cancel hands back what was typed. */}
			<div hidden={!!actions.pending || !!wait}>
				{page && <ActionBlocks page={page} actions={actions} />}
			</div>
		</>
	);
}
