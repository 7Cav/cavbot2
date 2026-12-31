import { createTheme, type MantineColorsTuple } from "@mantine/core";

// The forum's look (deprecated/PRODUCT.md, Look) as a Mantine theme. The
// colours are 7cav.us's tokens. panel.css draws the parts Mantine has no
// setting for: the button bevel, the block header and the rail.

// Shade 5 is the forum's gold, #ebc729.
const gold: MantineColorsTuple = [
	"#fdf8e1",
	"#f9edb8",
	"#f4e28b",
	"#f0d65f",
	"#edcd40",
	"#ebc729",
	"#e5bf15",
	"#cba70c",
	"#b39305",
	"#9a7e00",
];

// Mantine's dark scheme reads these slots: 0 text, 2 dimmed, 3 placeholder,
// 4 a field's edge, 5 hover, 6 a field, 7 the page. A field's edge is
// #6b6b6b, which AA wants at 3:1 on every surface.
const dark: MantineColorsTuple = [
	"#a1a1a1",
	"#c4c4c4",
	"#8d8d8d",
	"#8d8d8d",
	"#6b6b6b",
	"#212121",
	"#1c1c1c",
	"#121212",
	"#0e0e0e",
	"#0a0a0a",
];

const sans = "Roboto, 'Segoe UI', 'Helvetica Neue', Helvetica, sans-serif";

// A part's own class name, since Mantine names it after the component.
const fieldClasses = {
	label: "field-label",
	description: "field-hint",
	error: "errtext",
	input: "field",
	dropdown: "dropdown",
	option: "option",
};

export const theme = createTheme({
	colors: { gold, dark },
	primaryColor: "gold",
	primaryShade: 5,
	// Black on gold, as the forum's call-to-action buttons draw it.
	autoContrast: true,
	fontFamily: sans,
	headings: { fontFamily: sans, fontWeight: "400" },
	fontSizes: { xs: "12px", sm: "13px", md: "15px", lg: "18px", xl: "22px" },
	radius: { xs: "2px", sm: "3px", md: "3px", lg: "4px", xl: "6px" },
	defaultRadius: "sm",
	cursorType: "pointer",
	respectReducedMotion: true,
	components: {
		Button: { defaultProps: { variant: "default" } },
		MultiSelect: { classNames: fieldClasses },
		Select: { classNames: fieldClasses },
		TagsInput: { classNames: fieldClasses },
	},
});
