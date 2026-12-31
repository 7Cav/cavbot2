import {
	Alert,
	type AlertProps,
	Anchor,
	AppShell,
	Burger,
	Button,
	ColorSwatch,
	NavLink,
	Paper,
	Text,
	Title,
} from "@mantine/core";
import { useDisclosure, useDocumentTitle, useMediaQuery } from "@mantine/hooks";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { frameQuery, sessionQuery } from "./api.ts";
import logo from "./assets/logo-m.png";

// Whether the rail stands beside the page.
export const useDesktop = () =>
	useMediaQuery("(min-width: 48em)", true, { getInitialValueInEffect: false });

// Every page's frame: the rail beside the page, or a top bar with a menu
// under 48em. The rail shows the signed-in user once the session is known.
export function Console({ children }: { children: ReactNode }) {
	const { data: frame } = useSuspenseQuery(frameQuery);
	const { data: user } = useQuery({ ...sessionQuery, enabled: false });
	const [opened, { toggle, close }] = useDisclosure();
	const desktop = useDesktop();
	const { pathname } = useLocation();
	const mark = user ? (
		<Link to="/" className="mark">
			<img src={logo} alt="cavbot2 panel" />
		</Link>
	) : (
		<a href={frame.forumUrl} className="mark">
			<img src={logo} alt="7Cav forum" />
		</a>
	);
	return (
		<AppShell
			header={{ height: 52, collapsed: desktop }}
			navbar={{
				width: 240,
				breakpoint: "sm",
				collapsed: { mobile: !opened },
			}}
		>
			<AppShell.Header className="topbar">
				<Burger opened={opened} onClick={toggle} size="sm" aria-label="Menu" />
				{mark}
			</AppShell.Header>
			<AppShell.Navbar className="rail">
				{desktop && <div className="rail-mark">{mark}</div>}
				{user && (
					<nav className="rail-nav">
						{user.admin && (
							<NavLink
								component={Link}
								to="/hubs"
								label="Hubs"
								active={pathname.startsWith("/hubs")}
								onClick={close}
							/>
						)}
						{user.admin && (
							<NavLink
								component={Link}
								to="/settings"
								label="Settings"
								active={pathname === "/settings"}
								onClick={close}
							/>
						)}
						{(user.admin || user.foxholeManager) && (
							<NavLink
								component={Link}
								to="/foxhole"
								label="Foxhole"
								active={pathname === "/foxhole"}
								onClick={close}
							/>
						)}
						{user.admin && (
							<NavLink
								component={Link}
								to="/metrics"
								label="Metrics"
								active={pathname === "/metrics"}
								onClick={close}
							/>
						)}
						{(user.admin || user.joinersViewer) && (
							<NavLink
								component={Link}
								to="/joiners"
								label="Joiners"
								active={pathname === "/joiners"}
								onClick={close}
							/>
						)}
						<NavLink
							component={Link}
							to="/recordings"
							label="Recordings"
							active={pathname.startsWith("/recordings")}
							onClick={close}
						/>
					</nav>
				)}
				<div className="rail-grow" />
				{user && (
					<div className="rail-me">
						<Text size="xs" c="dimmed">
							Signed in as
						</Text>
						<div className="rail-name">{user.username}</div>
						<form method="post" action="/auth/signout">
							<Button type="submit">Sign out</Button>
						</form>
					</div>
				)}
				<div className="rail-foot">
					<Anchor href={frame.forumUrl}>Back to the forum</Anchor>
				</div>
				<div className="rail-ver">{`cavbot2 ${frame.version}`}</div>
			</AppShell.Navbar>
			<AppShell.Main>
				<main className="body">{children}</main>
			</AppShell.Main>
		</AppShell>
	);
}

// A page's heading, its line under it, and the browser tab's title.
export function PageTitle({ title, desc }: { title: string; desc?: string }) {
	useDocumentTitle(`${title} · cavbot2 panel`);
	return (
		<>
			<Title order={1} className="title">
				{title}
			</Title>
			{desc && <Text className="desc">{desc}</Text>}
		</>
	);
}

// A forum block: a gold-ruled header, rows, and a submit bar.
export function Block({
	title,
	children,
	footer,
}: {
	title?: ReactNode;
	children?: ReactNode;
	footer?: ReactNode;
}) {
	return (
		<Paper className="block">
			{title && (
				<Title order={2} className="block-header">
					{title}
				</Title>
			)}
			{children}
			{footer && <div className="submit-row">{footer}</div>}
		</Paper>
	);
}

// A note with a stripe: red for a refusal, gray for a notice that refuses
// nothing, green for a result. Red always means something was refused.
export function Note({
	tone,
	...props
}: AlertProps & { tone: "red" | "gray" | "green" }) {
	return <Alert className="note" data-tone={tone} {...props} />;
}

// Why a stored role can't be chosen again.
export const reasons = {
	deleted: "not in the server",
	managed: "managed by an integration",
};

const monthNames = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

export const monthYear = (at: Date) =>
	`${monthNames[at.getUTCMonth()]} ${at.getUTCFullYear()}`;

export const zuluDate = (at: Date) => `${at.getUTCDate()} ${monthYear(at)}`;

// A time as the regiment writes it, in Zulu (GLOSSARY.md).
export const zulu = (at: Date) =>
	`${zuluDate(at)} ${String(at.getUTCHours()).padStart(2, "0")}${String(at.getUTCMinutes()).padStart(2, "0")}z`;

export const Dot = ({ colour }: { colour: string | null | undefined }) => (
	<ColorSwatch
		color={colour ?? "var(--line-hi)"}
		size={10}
		withShadow={false}
	/>
);
