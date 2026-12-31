import { Button, TagsInput } from "@mantine/core";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { saveJoinersGroups, settingsQuery } from "./api.ts";
import { Block, Note, zulu } from "./console.tsx";
import { groupIdOf } from "./foxholeGroup.tsx";
import { useSetForm } from "./roleSet.tsx";

const refusals = {
	stale:
		"Someone saved the Joiners groups after you opened this page, so your changes were not saved. Their save is at the top of the change log. Your groups are still in the field. Save again to keep them.",
	overtaken:
		"Someone saved the Joiners groups after you opened this page, so nothing was saved. The field shows their groups now.",
	unchanged: "Those are already the Joiners groups, so nothing was saved.",
};

// The Joiners groups section (GLOSSARY.md, Joiners group): the forum groups
// whose members open the Joiners page.
export function JoinersGroups() {
	const { data } = useSuspenseQuery(settingsQuery);
	const { groupIds, version, changes } = data.joinersGroups;
	const queryClient = useQueryClient();
	const [invalid, setInvalid] = useState(false);
	const form = useSetForm({
		stored: { version, ids: groupIds.map(String) },
		save: (version, ids) =>
			saveJoinersGroups({ version, groupIds: ids.map(Number) }),
		refresh: async () =>
			(await queryClient.fetchQuery(settingsQuery)).joinersGroups.version,
		savedText: (ids) => `Joiners groups now: ${ids.join(", ") || "none"}`,
	});

	return (
		<div className="two">
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (form.value.some((id) => !groupIdOf(id))) return setInvalid(true);
					form.save();
				}}
			>
				<Block
					title="Joiners groups"
					footer={
						<Button type="submit" variant="filled" disabled={form.saving}>
							Save
						</Button>
					}
				>
					{form.refusal && (
						<div className="block-row">
							<Note tone="red">{refusals[form.refusal]}</Note>
						</div>
					)}
					<div className="block-row">
						<TagsInput
							label="Forum group IDs"
							description="Their members open the Joiners page. Panel admins always do. Separate IDs with a comma, a space or Enter."
							error={invalid && "Enter forum group IDs, whole numbers above 0."}
							inputWrapperOrder={["label", "input", "error", "description"]}
							inputMode="numeric"
							splitChars={[",", " ", "\n", "\t"]}
							value={form.value}
							onChange={(ids) => {
								setInvalid(false);
								// Mantine keeps the space typed after a comma.
								form.edit([
									...new Set(ids.map((id) => id.trim()).filter(Boolean)),
								]);
							}}
							readOnly={form.saving}
						/>
					</div>
				</Block>
			</form>
			<Block title="Change log">
				{changes.length ? (
					<table className="flatlog">
						<thead>
							<tr>
								<th>When</th>
								<th>Who</th>
								<th>Change</th>
							</tr>
						</thead>
						<tbody>
							{changes.map((c) => (
								<tr key={c.id}>
									<td>
										<time dateTime={c.at}>{zulu(new Date(c.at))}</time>
									</td>
									<td className="who">{c.by}</td>
									<td>
										{c.added.map((id) => (
											<ins key={id}>+ {id} </ins>
										))}
										{c.removed.map((id) => (
											<span key={id}>
												<del>{id}</del>{" "}
											</span>
										))}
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
