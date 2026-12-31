import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import {
	saveAoRoles,
	saveImmuneRoles,
	saveRecordingRoles,
	settingsQuery,
} from "./api.ts";
import { Note, PageTitle } from "./console.tsx";
import { FoxholeGroup } from "./foxholeGroup.tsx";
import { JoinersGroups } from "./joinersGroups.tsx";
import { RankRoles } from "./rankRoles.tsx";
import { RoleSetForm } from "./roleSet.tsx";

export function Settings() {
	const { data } = useSuspenseQuery(settingsQuery);
	const queryClient = useQueryClient();
	return (
		<>
			<PageTitle
				title="Settings"
				desc="The settings here apply to the whole server."
			/>
			{!data.connected && (
				<Note tone="gray">
					Cavbot2 has lost its connection to Discord. Role details on this page
					may be out of date.
				</Note>
			)}
			<RoleSetForm
				title="Warnings"
				label="Immune roles"
				description="/warn refuses members holding one of these roles. Bots and server admins are always immune."
				set="the immune roles"
				one="an immune role"
				stored={{
					version: data.version,
					roleIds: data.immune,
					changes: data.changes,
				}}
				roles={data}
				save={saveImmuneRoles}
				refresh={async () =>
					(await queryClient.fetchQuery(settingsQuery)).version
				}
			/>
			<RoleSetForm
				title="Voice recording"
				label="Recording roles"
				description="Holders can start a recording with /record and stop any recording. With none set, nobody can record."
				set="the recording roles"
				one="a recording role"
				stored={data.recordingRoles}
				roles={data}
				save={saveRecordingRoles}
				refresh={async () =>
					(await queryClient.fetchQuery(settingsQuery)).recordingRoles.version
				}
			/>
			<RankRoles />
			<div id="ao-roles">
				<RoleSetForm
					title="AO roles"
					label="Roles"
					description="The Joiners page counts new members by these roles."
					set="the AO roles"
					one="an AO role"
					stored={data.aoRoles}
					roles={data}
					save={saveAoRoles}
					refresh={async () =>
						(await queryClient.fetchQuery(settingsQuery)).aoRoles.version
					}
				/>
			</div>
			<FoxholeGroup />
			<JoinersGroups />
		</>
	);
}
