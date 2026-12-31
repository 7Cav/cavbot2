import { Button } from "@mantine/core";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, Navigate, Outlet, useLocation } from "@tanstack/react-router";
import {
	type HubsPage,
	hubsQuery,
	refreshHubs,
	saveModeratorRoles,
} from "./api.ts";
import {
	Block,
	Note,
	PageTitle,
	useDesktop,
	zulu,
	zuluDate,
} from "./console.tsx";
import { HubPane } from "./hubForm.tsx";
import { HubLog } from "./hubLog.tsx";
import { RoleSetForm } from "./roleSet.tsx";

// The Hubs page (GLOSSARY.md, Hub): the list, and beside it the pane of what
// the admin picked, each at its own address. A phone shows one at a time.
export function Hubs() {
	const { data } = useSuspenseQuery(hubsQuery);
	const atList = useLocation().pathname.replace(/\/$/, "") === "/hubs";
	return (
		<>
			<PageTitle title="Hubs" />
			{!data.connected && (
				<Note tone="gray">
					Cavbot2 has lost its connection to Discord. Channel and role details
					on this page may be out of date.
				</Note>
			)}
			<div className="hubs" data-at-list={atList || undefined}>
				<HubList data={data} />
				<div className="hubs-pane">
					<Link to="/hubs" className="hubs-back">
						All hubs
					</Link>
					<Outlet />
				</div>
			</div>
		</>
	);
}

type Hub = HubsPage["hubs"][number];

const stateOf = (hub: Hub) => {
	if (hub.broken) return <span className="fl">broken</span>;
	if (!hub.enabled) return <span className="off">off</span>;
	return hub.failure && <span className="fl">failed</span>;
};

function HubList({ data }: { data: HubsPage }) {
	return (
		<nav className="block hubs-list" aria-label="Hubs">
			<div className="hubs-add">
				<Button component={Link} to="/hubs/new" variant="filled" className="sm">
					Add a hub
				</Button>
				<span className="off">spawned now</span>
			</div>
			{data.hubs.map((hub) => (
				<Link
					key={hub.id}
					to="/hubs/$hubId"
					params={{ hubId: String(hub.id) }}
					className="hubs-item"
				>
					{hub.baseString} {stateOf(hub)}
					<span className="end">{hub.spawned}</span>
				</Link>
			))}
			{data.hubs.length === 0 && <div className="hubs-item">No hubs yet.</div>}
			<div className="hubs-group">Every hub</div>
			<Link to="/hubs/moderators" className="hubs-item">
				Moderator roles
				<span className="end">{data.moderators.roleIds.length}</span>
			</Link>
			{data.removed.length > 0 && <div className="hubs-group">Removed</div>}
			{data.removed.map((hub) => (
				<Link
					key={hub.id}
					to="/hubs/removed/$hubId"
					params={{ hubId: String(hub.id) }}
					className="hubs-item"
				>
					{hub.baseString}
					<time className="end" dateTime={hub.at}>
						{zuluDate(new Date(hub.at))}
					</time>
				</Link>
			))}
		</nav>
	);
}

// The page's own address, where nothing is picked. Beside the list it opens
// the first hub, and a phone shows the list alone.
export function FirstHub() {
	const { data } = useSuspenseQuery(hubsQuery);
	const beside = useDesktop();
	const [first] = data.hubs;
	if (!beside) return null;
	return first ? (
		<Navigate to="/hubs/$hubId" params={{ hubId: String(first.id) }} replace />
	) : (
		<Navigate to="/hubs/new" replace />
	);
}

export function PickedHub({ hubId }: { hubId: string }) {
	const { data } = useSuspenseQuery(hubsQuery);
	const hub = data.hubs.find((h) => String(h.id) === hubId);
	if (hub) return <HubPane key={hub.id} hub={hub} page={data} />;
	// Someone removed it, or it was just removed here.
	if (data.removed.some((h) => String(h.id) === hubId))
		return <Navigate to="/hubs/removed/$hubId" params={{ hubId }} replace />;
	return <NoHub />;
}

const NoHub = () => (
	<Block title="No such hub">
		<div className="block-row">The panel has no hub at this address.</div>
	</Block>
);

// A removed hub (GLOSSARY.md) with its change log.
export function RemovedHub({ hubId }: { hubId: string }) {
	const { data } = useSuspenseQuery(hubsQuery);
	const hub = data.removed.find((h) => String(h.id) === hubId);
	if (!hub) return <NoHub />;
	// Not while another hub stands on the channel.
	const free = data.voiceChannels.some((c) => c.id === hub.channelId);
	return (
		<>
			<Block title={hub.baseString}>
				<div className="block-row ln">
					{hub.by} removed this hub, {zulu(new Date(hub.at))}.{" "}
					{hub.channelName
						? `Its voice channel, ${hub.channelName}, is still in the server.`
						: "Its voice channel is not in the server."}
					{free && (
						<>
							{" "}
							<Link to="/hubs/new">Register it</Link> to make it a hub again,
							with the default settings.
						</>
					)}
				</div>
			</Block>
			<HubLog changes={hub.changes} />
		</>
	);
}

export function Moderators() {
	const { data } = useSuspenseQuery(hubsQuery);
	return (
		<RoleSetForm
			title="Moderator roles for every hub"
			label="Moderator roles"
			description="Each hub can add its own."
			set="the moderator roles for every hub"
			one="a moderator role"
			stored={data.moderators}
			roles={data}
			save={saveModeratorRoles}
			refresh={async () => (await refreshHubs()).moderators.version}
		/>
	);
}
