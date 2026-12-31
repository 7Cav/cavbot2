// Read once at startup, so a missing variable stops the bot before it logs in.
function required(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set. See .env.example.`);
	return value;
}

// A DSN that does not parse would reach the logs in the URL error, password
// and all.
function dsn(name: string): string {
	const value = required(name);
	if (!URL.canParse(value)) throw new Error(`${name} does not parse as a URL.`);
	return value;
}

function url(name: string): string {
	const value = required(name);
	if (!URL.canParse(value)) throw new Error(`${name} does not parse as a URL.`);
	return value;
}

// Genstaff, S6 HQ and Regimental Technical Aides.
const defaultAdminGroupIds = [71, 47, 44];

// A typo here would leave the panel with no admin, so it stops the bot.
function groupIds(raw: string | undefined) {
	if (!raw) return defaultAdminGroupIds;
	const ids = raw
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
	if (!ids.length || !ids.every((id) => /^\d+$/.test(id)))
		throw new Error("PANEL_GROUP_IDS is not a list of forum group IDs.");
	return ids.map(Number);
}

// The panel listens only when PANEL_ADDR is set, such as ":8080". Then every
// other PANEL_ variable but PANEL_GROUP_IDS is required.
function panel() {
	const addr = process.env.PANEL_ADDR;
	if (!addr) return undefined;
	const port = /^(.*):(\d+)$/.exec(addr);
	if (!port) throw new Error("PANEL_ADDR is not host:port or :port.");
	return {
		host: port[1] || undefined,
		port: Number(port[2]),
		// Every address the panel writes, its OAuth redirect too, starts with
		// this. It reads no proxy header.
		baseUrl: new URL(url("PANEL_BASE_URL")).origin,
		clientId: required("PANEL_OAUTH_CLIENT_ID"),
		clientSecret: required("PANEL_OAUTH_CLIENT_SECRET"),
		authorizeUrl: url("PANEL_OAUTH_AUTHORIZE_URL"),
		tokenUrl: url("PANEL_OAUTH_TOKEN_URL"),
		userinfoUrl: url("PANEL_OAUTH_USERINFO_URL"),
		adminGroupIds: groupIds(process.env.PANEL_GROUP_IDS),
	};
}
export type PanelConfig = NonNullable<ReturnType<typeof panel>>;

export const env = {
	discordToken: required("DISCORD_TOKEN"),
	guildId: required("GUILD_ID"),
	cavApiToken: required("BEARER"),
	botDbDsn: dsn("BOT_DB_DSN"),
	// Production sets an address that skips Cloudflare. A value that does not
	// parse as a URL stops the bot here. Any path in it is dropped.
	cavApiOrigin: new URL(process.env.CAV_API_BASE_URL || "https://api.7cav.us")
		.origin,
	panel: panel(),
	// The Foxhole roles are this name plus " Internal" and " External".
	foxholeRoleBaseName: process.env.FOXHOLE_ROLE_BASE_NAME || "Verified Foxhole",
	// A game whose Winged Aviator role is unset has its winged aviators off.
	wingedAviatorRoleIds: {
		Arma: process.env.WINGED_AVIATOR_ARMA_ROLE_ID || undefined,
		DCS: process.env.WINGED_AVIATOR_DCS_ROLE_ID || undefined,
	},
	// Empty means nobody can record.
	recorderTokens: (process.env.RECORDER_TOKENS ?? "")
		.split(",")
		.map((token) => token.trim())
		.filter(Boolean),
	// Each recording's files go in a folder of their own in here.
	recordingsDir: process.env.RECORDINGS_DIR || "recordings",
	// The release tag, from the image build. The panel shows it.
	version: process.env.VERSION || "dev",
};
