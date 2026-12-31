import { Anchor, Button, Progress, Tabs } from "@mantine/core";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Fragment, type ReactNode, useState } from "react";
import { type FoxholePage, foxholeQuery, stopAction } from "./api.ts";
import { Block, Note, PageTitle, zulu } from "./console.tsx";
import {
	type Actions,
	notYetLabel,
	ReportLists,
	RetryReport,
	type Tab,
	useActions,
	WarActions,
} from "./foxholeActions.tsx";
import { Holders, NoRole, nameList, Who } from "./foxholeHolders.tsx";
import { type Filter, filters, rolesLabel } from "./foxholeModel.ts";
import { MemberListWait } from "./status.tsx";

const tabs = ["holders", "norole", "actions", "log"] as const;

// The Foxhole page (GLOSSARY.md). Until the whole member list arrives, a
// notice takes the place of whatever needs it.
export function Foxhole() {
	const { data } = useSuspenseQuery(foxholeQuery);
	const full = "refused" in data ? undefined : data;
	const wait = "refused" in data ? data.memberList : undefined;
	// The last page with the lists. It stays mounted but hidden through a wait,
	// so what was typed, picked or previewed is still there after it.
	const [page, setPage] = useState<FoxholePage>();
	if (full && full !== page) setPage(full);

	const [tab, setTab] = useState<Tab>("holders");
	// Holders and No role share the search.
	const [search, setSearch] = useState("");
	const [filter, setFilter] = useState<Filter>(filters[0]);
	// The selection (GLOSSARY.md) lasts through searches, filters and tabs.
	const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
	const actions = useActions(setTab, () => setSelection(new Set()));

	return (
		<>
			<PageTitle title="Foxhole" />
			{full && !full.connected && (
				<Note tone="gray">
					Cavbot2 has lost its connection to Discord. The holder list may be out
					of date.
				</Note>
			)}
			{full && full.missingRoles.length > 0 && (
				<Note tone="gray">
					The server has no {rolesLabel(full.missingRoles)} Foxhole role, so
					nothing can give or take it.
				</Note>
			)}
			{data.running && (
				<Running
					running={data.running}
					toActions={tab === "actions" ? undefined : () => setTab("actions")}
				/>
			)}
			<Tabs
				value={tab}
				onChange={(v) => {
					const next = tabs.find((t) => t === v);
					if (next) setTab(next);
				}}
				classNames={{ list: "fx-tabs", tab: "fx-tab" }}
			>
				<Tabs.List>
					<Tabs.Tab value="holders">
						Holders {full && <span className="ct">{full.counts.all}</span>}
					</Tabs.Tab>
					<Tabs.Tab value="norole">
						No role {full && <span className="ct">{full.counts.noRole}</span>}
					</Tabs.Tab>
					<Tabs.Tab value="actions">War actions</Tabs.Tab>
					<Tabs.Tab value="log">Change log</Tabs.Tab>
				</Tabs.List>
				<Tabs.Panel value="holders">
					{wait && <MemberListWait list={wait} then="The holders show" />}
					<div hidden={!!wait}>
						{page && (
							<Holders
								page={page}
								search={search}
								setSearch={setSearch}
								filter={filter}
								setFilter={setFilter}
								toNoRole={() => setTab("norole")}
								selection={selection}
								setSelection={setSelection}
								onRemove={(role, memberIds) =>
									actions.preview.mutate({
										body: { kind: "removal", role, memberIds },
										back: "holders",
									})
								}
							/>
						)}
					</div>
				</Tabs.Panel>
				<Tabs.Panel value="norole">
					{wait && <MemberListWait list={wait} then="The members show" />}
					<div hidden={!!wait}>
						{page && (
							<NoRole
								page={page}
								search={search}
								setSearch={setSearch}
								toHolders={() => {
									// The link counts matches under every filter.
									setFilter(filters[0]);
									setTab("holders");
								}}
							/>
						)}
					</div>
				</Tabs.Panel>
				<Tabs.Panel value="actions">
					<WarActions
						page={page}
						wait={wait}
						report={data.latestReport}
						actions={actions}
					/>
				</Tabs.Panel>
				<Tabs.Panel value="log">
					<ChangeLog log={data.log} actions={actions} />
				</Tabs.Panel>
			</Tabs>
		</>
	);
}

// The running action, on every tab. The bar moves only when the page asks
// again, every 3 s.
function Running({
	running,
	toActions,
}: {
	running: NonNullable<FoxholePage["running"]>;
	toActions: (() => void) | undefined;
}) {
	const queryClient = useQueryClient();
	const stop = useMutation({
		mutationFn: stopAction,
		// A stale Stop means the action has ended, which the page shows.
		onSuccess: () =>
			queryClient.refetchQueries({ queryKey: foxholeQuery.queryKey }),
	});
	const { reportId } = running;
	return (
		<div className="status" role="status">
			<span>
				<b>{running.name}</b> is running. {running.done} of {running.total}{" "}
				done, about {running.left} left.
			</span>
			<Progress
				className="bar"
				value={running.total ? (running.done / running.total) * 100 : 0}
				transitionDuration={0}
				aria-label="Progress"
			/>
			{toActions && (
				<Anchor component="button" type="button" onClick={toActions}>
					War actions
				</Anchor>
			)}
			<span className="end">
				{running.stopPressedBy ? (
					`Stopping: ${running.stopPressedBy} pressed Stop.`
				) : reportId !== undefined ? (
					<Button
						className="sm dl"
						disabled={stop.isPending}
						onClick={() => stop.mutate(reportId)}
					>
						Stop
					</Button>
				) : null}
			</span>
		</div>
	);
}

type LogRow = FoxholePage["log"][number];

const saveLabels = {
	approve: "Approve",
	clear_approval: "Clear approval",
	note: "Note",
};

function logDetail(row: LogRow): ReactNode {
	if (row.type === "report") {
		const { changed, skipped, failed, notAttempted, addedNobody } = row.counts;
		const parts = [
			changed && `changed ${changed}`,
			skipped && `skipped ${skipped}`,
			failed && `failed ${failed}`,
			notAttempted && `${notYetLabel(row).toLowerCase()} ${notAttempted}`,
			addedNobody && `added nobody ${addedNobody}`,
			row.outcome === "stopped" && `stopped by ${row.stoppedBy}`,
			row.outcome === "running" && "running",
			row.outcome === "restart" && "cut off before it ended",
		].filter(Boolean);
		return parts.join(", ") || "nobody changed";
	}
	const [first] = row.members;
	if (row.action === "note")
		return (
			first && (
				<>
					<Who m={first} /> <del>{row.note?.before || "none"}</del>{" "}
					<ins>{row.note?.after || "none"}</ins>
				</>
			)
		);
	const Mark = row.action === "approve" ? "ins" : "del";
	const groups = new Map<string, typeof row.members>();
	for (const m of row.members) {
		const key = rolesLabel(m.roles ?? []);
		groups.set(key, [...(groups.get(key) ?? []), m]);
	}
	return [...groups].map(([roles, ms], i) => (
		<span key={roles}>
			{i > 0 && "; "}
			{nameList(ms)} <Mark>approved {roles}</Mark>
		</span>
	));
}

function ChangeLog({
	log,
	actions,
}: {
	log: FoxholePage["log"];
	actions: Actions;
}) {
	// The reports standing open, by ID.
	const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
	const toggle = (id: number) => {
		const next = new Set(open);
		if (!next.delete(id)) next.add(id);
		setOpen(next);
	};
	return (
		<Block title="Change log">
			{log.length ? (
				<table className="flatlog fx-log">
					<tbody>
						{log.map((row) => {
							const report =
								row.type === "report" && row.members.length ? row : undefined;
							const opened = report && open.has(report.id);
							return (
								<Fragment key={`${row.type}-${row.id}`}>
									{/* The arrow's click, a key press included, bubbles to the row. */}
									<tr
										className={report && "fx-opens"}
										onClick={report && (() => toggle(report.id))}
									>
										<td className="fx-mark">
											{report && (
												<button
													type="button"
													className="fx-open"
													aria-expanded={opened}
													aria-label={`Members of ${report.name}, ${zulu(new Date(report.at))}`}
												/>
											)}
										</td>
										<td>
											<time dateTime={row.at}>{zulu(new Date(row.at))}</time>
										</td>
										<td className="who">{row.by}</td>
										<td>
											{row.type === "report"
												? row.name
												: saveLabels[row.action]}
										</td>
										<td>{logDetail(row)}</td>
									</tr>
									{opened && (
										<tr className="cont">
											<td colSpan={5} className="fx-opened">
												<div>
													<ReportLists report={report} />
													{report.retry && (
														<div className="submit-row">
															<RetryReport
																report={report}
																actions={actions}
																back="log"
															/>
														</div>
													)}
												</div>
											</td>
										</tr>
									)}
								</Fragment>
							);
						})}
					</tbody>
				</table>
			) : (
				<div className="block-row">No changes made on this page yet.</div>
			)}
		</Block>
	);
}
