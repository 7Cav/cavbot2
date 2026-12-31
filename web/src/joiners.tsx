import { Button } from "@mantine/core";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type JoinersReport, joinersQuery, sessionQuery } from "./api.ts";
import { Block, Note, PageTitle, zulu } from "./console.tsx";
import { Funnel, Spark, shown, Tips, weekLabel } from "./metricsCharts.tsx";
import { MemberListWait } from "./status.tsx";

// The address holds the shown week, as any of its days, and the AO whose
// joiners are listed, as its role ID or noAo.
export type JoinersSearch = { week?: string; ao?: string };

export const joinersSearch = (
	search: Record<string, unknown>,
): JoinersSearch => ({
	...(typeof search.week === "string" && { week: search.week }),
	...(typeof search.ao === "string" && { ao: search.ao }),
});

const noAo = "none";

// The Joiners page (GLOSSARY.md): a week's new members by AO role, and the
// whole server's pipeline in group totals.
export function Joiners({ week, ao }: JoinersSearch) {
	const { data } = useSuspenseQuery(joinersQuery(week));
	return (
		<>
			<PageTitle
				title="Joiners"
				desc="New server members by AO role, in Zulu. A week starts Monday 0000z."
			/>
			{"memberList" in data ? (
				<MemberListWait list={data.memberList} then="The page loads" />
			) : (
				<Report report={data} search={{ week, ao }} />
			)}
		</>
	);
}

function Report({
	report,
	search,
}: {
	report: JoinersReport;
	search: JoinersSearch;
}) {
	const { pipeline } = report;
	const rows = [
		...report.aos.map((ao) => ({ ...ao, key: ao.roleId })),
		{ ...report.noAo, key: noAo, name: "No AO role" },
	];
	const selected = rows.find((r) => r.key === search.ao) ?? rows[0];
	return (
		<Tips>
			{!report.connected && (
				<Note tone="gray">
					Cavbot2 has lost its connection to Discord. The figures on this page
					may be out of date.
				</Note>
			)}
			<div className="jn-page">
				<Block
					title={
						<span className="jn-head">
							AOs <small>{weekLabel(report.week).span}</small>
							<span className="jn-weeks">
								<WeekButton
									label="Previous week"
									week={report.previous}
									ao={selected?.key}
								/>
								<WeekButton
									label="Next week"
									week={report.next}
									ao={selected?.key}
								/>
							</span>
						</span>
					}
				>
					<div className="scroll">
						<table className="mx-table">
							<thead>
								<tr>
									<th>AO</th>
									<th className="num">Joiners</th>
									<th className="num">4-week average</th>
									<th>Joiners, 12 weeks</th>
								</tr>
							</thead>
							<tbody>
								{rows.map(({ key, name, ...row }) => (
									<tr
										key={key}
										className={
											key === selected?.key ? "is-selected" : undefined
										}
									>
										<th
											scope="row"
											className={key === noAo ? "jn-quiet" : undefined}
										>
											<Link
												to="/joiners"
												search={{ ...search, ao: key }}
												resetScroll={false}
												aria-current={key === selected?.key || undefined}
											>
												{name}
											</Link>
										</th>
										<Figures row={row} week={report.week} />
									</tr>
								))}
								<tr>
									<th scope="row" className="jn-quiet">
										Joined and left
									</th>
									<Figures row={report.left} week={report.week} />
								</tr>
							</tbody>
						</table>
					</div>
					<div className="block-row mx-note">
						{report.aos.length ? (
							"A member with two AO roles counts in each."
						) : (
							<NoAoRoles />
						)}
					</div>
				</Block>
				{selected && (
					<div className="jn-list">
						<Block
							title={
								<>
									{selected.name}{" "}
									<span className="ct">{shown(selected.count)}</span>
								</>
							}
						>
							<Members members={selected.members} />
						</Block>
					</div>
				)}
				<Block title="Pipeline, joined 5 to 8 weeks ago">
					<Funnel
						steps={[
							["Joined", pipeline.joined],
							["Stayed past 24 h", pipeline.stayed],
							["Holds an AO role", pipeline.holdsAo],
							["Talked", pipeline.talked],
							["Holds a rank role", pipeline.holdsRank],
						]}
					/>
					<div className="block-row mx-note">
						Whole server. Talked: sent a message or was in voice.
					</div>
				</Block>
			</div>
		</Tips>
	);
}

function WeekButton({
	label,
	week,
	ao,
}: {
	label: "Previous week" | "Next week";
	week: string | null;
	ao: string | undefined;
}) {
	const arrow = label === "Next week" ? "›" : "‹";
	// Past the weeks the page offers.
	if (!week)
		return (
			<Button className="sm" aria-label={label} disabled>
				{arrow}
			</Button>
		);
	return (
		<Button
			className="sm"
			aria-label={label}
			renderRoot={(props) => (
				<Link
					{...props}
					to="/joiners"
					search={{ week, ao }}
					resetScroll={false}
				/>
			)}
		>
			{arrow}
		</Button>
	);
}

function Figures({ row, week }: { row: JoinersReport["left"]; week: string }) {
	return (
		<>
			<td className="num">{shown(row.count)}</td>
			<td className="num">{shown(row.average, (n) => n.toFixed(1))}</td>
			<td>
				<Spark
					series={row.trend}
					monday={week}
					label="Joiners in each week"
					unit="joined"
				/>
			</td>
		</>
	);
}

function NoAoRoles() {
	const { data: user } = useQuery({ ...sessionQuery, enabled: false });
	return (
		<>
			No AO roles are set.
			{user?.admin && (
				<>
					{" "}
					<Link to="/settings" hash="ao-roles">
						Settings
					</Link>
				</>
			)}
		</>
	);
}

function Members({ members }: { members: JoinersReport["noAo"]["members"] }) {
	return (
		<div className="scroll">
			<table className="mx-table">
				<thead>
					<tr>
						<th>Member</th>
						<th>Discord</th>
						<th>Joined</th>
					</tr>
				</thead>
				<tbody>
					{members.map((m) => (
						<tr key={m.id}>
							<th scope="row">{m.displayName}</th>
							<td className="jn-user">{m.username}</td>
							<td>
								<time dateTime={m.joinedAt}>{zulu(new Date(m.joinedAt))}</time>
							</td>
						</tr>
					))}
					{!members.length && (
						<tr>
							<td colSpan={3}>Nobody joined that week.</td>
						</tr>
					)}
				</tbody>
			</table>
		</div>
	);
}
