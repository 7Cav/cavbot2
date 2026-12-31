import { Button, Group, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { useState } from "react";
import { saveFoxholeGroup, sessionQuery, settingsQuery } from "./api.ts";
import { Block, Note, zulu } from "./console.tsx";

const defaultGroupId = 323;

// "overtaken" is a stale save from a page with no change of its own.
const refusals = {
	stale:
		"Someone saved the Foxhole group after you opened this page, so your change was not saved. Their save is at the top of the change log. Your group is still in the field. Save again to keep it.",
	overtaken:
		"Someone saved the Foxhole group after you opened this page, so nothing was saved. The field shows their group now.",
	unchanged: "That is already the Foxhole group, so nothing was saved.",
	invalid: "Enter one forum group ID, a whole number above 0.",
};

// Postgres's integer tops out at 2^31 - 1.
export const groupIdOf = (text: string) => {
	const id = /^\d+$/.test(text) ? Number(text) : 0;
	return id > 0 && id <= 2 ** 31 - 1 ? id : undefined;
};

// The Foxhole group section (GLOSSARY.md, Foxhole group): the one forum
// group whose members are Foxhole managers.
export function FoxholeGroup() {
	const { data } = useSuspenseQuery(settingsQuery);
	const { foxholeGroup } = data;
	const queryClient = useQueryClient();
	// The field as the admin typed it, with the version it started from, so
	// a save over someone else's answers stale.
	const [draft, setDraft] = useState<{ version: number; text: string }>();
	const [refusal, setRefusal] = useState<keyof typeof refusals>();
	const stored = String(foxholeGroup.groupId);
	const value = draft?.text ?? stored;
	const dirty = value.trim() !== stored;
	const version = draft?.version ?? foxholeGroup.version;
	const edit = (text: string) => {
		setRefusal(undefined);
		setDraft({ version, text });
	};

	const save = useMutation({
		mutationFn: saveFoxholeGroup,
		onSuccess: async (result, { groupId }) => {
			if ("refused" in result) {
				// Nothing was saved, so a failed refresh shows as a failure.
				const fresh = await queryClient.fetchQuery(settingsQuery);
				if (result.refused !== "stale") return setRefusal(result.refused);
				const text = draft?.text.trim();
				if (!text || text === String(fresh.foxholeGroup.groupId)) {
					setDraft(undefined);
					return setRefusal("overtaken");
				}
				setRefusal("stale");
				setDraft({ version: fresh.foxholeGroup.version, text });
				return;
			}
			setRefusal(undefined);
			notifications.show({
				color: "green",
				title: "Saved.",
				message: `Foxhole group now ${groupId}.`,
			});
			// The field holds the saved group at the saved version until the
			// page has them.
			setDraft({ version: result.saved, text: String(groupId) });
			// The rail shows the Foxhole page to the new group's members.
			void queryClient.invalidateQueries({ queryKey: sessionQuery.queryKey });
			await queryClient.fetchQuery(settingsQuery).then(
				() => setDraft(undefined),
				() => {},
			);
		},
	});

	return (
		<div className="two">
			<form
				onSubmit={(e) => {
					e.preventDefault();
					const groupId = groupIdOf(value.trim());
					if (groupId === undefined) return setRefusal("invalid");
					save.mutate({ version, groupId });
				}}
			>
				<Block
					title="Foxhole group"
					footer={
						<Group gap={8}>
							<Button type="submit" variant="filled" disabled={save.isPending}>
								Save
							</Button>
							<Button
								disabled={save.isPending || value === String(defaultGroupId)}
								onClick={() => edit(String(defaultGroupId))}
							>
								{`Reset to ${defaultGroupId}`}
							</Button>
						</Group>
					}
				>
					{refusal && refusal !== "invalid" && (
						<div className="block-row">
							<Note tone="red">{refusals[refusal]}</Note>
						</div>
					)}
					<div className="block-row">
						<TextInput
							label="Forum group ID"
							description={`Its members are Foxhole managers. Default ${defaultGroupId}.`}
							error={refusal === "invalid" && refusals.invalid}
							inputWrapperOrder={["label", "input", "error", "description"]}
							inputContainer={(input) => (
								<div className="inline">
									{input}
									{dirty && <span className="off">was {stored}</span>}
								</div>
							)}
							classNames={{
								label: "field-label",
								description: "field-hint",
								error: "errtext",
								wrapper: "group-id",
								input: dirty ? "field dirty" : "field",
							}}
							inputMode="numeric"
							autoComplete="off"
							value={value}
							onChange={(e) => edit(e.currentTarget.value)}
							readOnly={save.isPending}
						/>
					</div>
				</Block>
			</form>
			<Block title="Change log">
				{foxholeGroup.changes.length ? (
					<table className="flatlog">
						<thead>
							<tr>
								<th>When</th>
								<th>Who</th>
								<th>From</th>
								<th>To</th>
							</tr>
						</thead>
						<tbody>
							{foxholeGroup.changes.map((c) => (
								<tr key={c.id}>
									<td>
										<time dateTime={c.at}>{zulu(new Date(c.at))}</time>
									</td>
									<td className="who">{c.by}</td>
									<td>
										<del>{c.before}</del>
									</td>
									<td>
										<ins>{c.after}</ins>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				) : (
					<div className="block-row">
						No changes made through the panel yet.
					</div>
				)}
			</Block>
		</div>
	);
}
