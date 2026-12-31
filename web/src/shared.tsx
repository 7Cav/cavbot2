import { useSuspenseQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { sharedQuery } from "./api.ts";
import { Block, PageTitle } from "./console.tsx";
import { Downloads, RecordingFacts } from "./recordingFacts.tsx";

// The page a share link (GLOSSARY.md) opens.
export function Shared() {
	const key = useLocation().hash;
	const { data } = useSuspenseQuery(sharedQuery(key));
	if (!data)
		return (
			<>
				<PageTitle title="No recording here" />
				<div className="narrow">
					<Block>
						<div className="block-row">
							This share link was turned off, or its recording was deleted.
						</div>
					</Block>
				</div>
			</>
		);
	return (
		<>
			<PageTitle title={data.channelName} />
			<div className="narrow">
				<Block
					footer={
						<div className="rec-acts">
							<Downloads
								of={data}
								href={(file) =>
									`/api/shared/${file}?${new URLSearchParams({ key })}`
								}
							/>
						</div>
					}
				>
					<div className="rec-detail">
						<RecordingFacts of={data} />
					</div>
				</Block>
			</div>
		</>
	);
}
