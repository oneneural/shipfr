/** The scripts whose letters join, where a joiner or a non-joiner changes how a word is drawn. */
const JOINS =
	"\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Mongolian}\\p{Script=Nko}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}\\p{Script=Khmer}\\p{Script=Myanmar}";
/** Scripts written without spaces, where a zero width space says where a line may break. */
const UNSPACED = "\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}";
/** Every letter written from right to left, by its blocks. */
const RIGHT_TO_LEFT =
	/[\u0590-\u061b\u061d-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
/** What the direction marks LRM, RLM and ALM are written as. */
const MARKS = "\\u200e\\u200f\\u061c";

/** The characters that draw nothing but do their work where they stand, each only there and one at a time. */
const AT_WORK: readonly string[] = [
	// In an emoji: a family's joiners, the choice of its drawn form, a key's frame, and the flags made of tags.
	"(?<=\\p{Extended_Pictographic}\\ufe0f?|\\p{Emoji_Modifier})\\u200d(?=\\p{Extended_Pictographic})",
	"(?<=\\p{Extended_Pictographic})[\\ufe0e\\ufe0f]",
	"(?<=[0-9#*])\\ufe0f(?=\\u20e3)",
	"(?<=\\u{1f3f4})\\u{e0067}\\u{e0062}(?:\\u{e0065}\\u{e006e}\\u{e0067}|\\u{e0073}\\u{e0063}\\u{e0074}|\\u{e0077}\\u{e006c}\\u{e0073})\\u{e007f}",
	// In a word.
	`(?<=[${JOINS}])(?<!\\p{Default_Ignorable_Code_Point})[\\u200c\\u200d]`,
	`(?<!\\p{Default_Ignorable_Code_Point})[\\u200c\\u200d](?=[${JOINS}])`,
	`(?<=[${UNSPACED}])(?<!\\p{Default_Ignorable_Code_Point})\\u200b`,
	// The variant of a letter that is drawn.
	"(?<=\\p{Script=Han})[\\ufe00-\\ufe02\\u{e0100}-\\u{e01ef}]",
	"(?<=[\\u1820-\\u18aa])[\\u180b-\\u180f]",
];
/** The marks that say which way the text beside them runs, on a line that has letters of both directions. */
const TURNS = `(?<!\\p{Default_Ignorable_Code_Point})[${MARKS}]`;

/** What acts on a reader's screen or draws nothing there; a tab is ordinary, and a line break never gets here. */
const UNSEEN =
	"(?!\\t)[\\p{Cc}\\p{Zl}\\p{Zp}\\p{Cs}\\p{Default_Ignorable_Code_Point}\\ufff9-\\ufffb]";

const LINE = new RegExp(`(${AT_WORK.join("|")})|${UNSEEN}`, "gu");
const TURNED_LINE = new RegExp(`(${[...AT_WORK, TURNS].join("|")})|${UNSEEN}`, "gu");

/**
 * Text as a person sees it whole: each character that would act on the screen or that draws nothing is written as
 * `\uXXXX`, so what is read is what the text holds. Controls (line breaks and tabs aside), the Unicode line and
 * paragraph separators, direction overrides, and every character Unicode calls ignorable; one above U+FFFF as its two
 * halves, as JSON writes it. Left where they do their work: the joiners of Persian, Hindi and emoji, an emoji's or a
 * letter's variant, Thai's zero width space, and the direction marks on a line with right-to-left letters.
 */
export function visibleText(text: string): string {
	return text
		.split("\n")
		.map((line, i, lines) => {
			// CRLF ends a line too; a CR alone goes back over it.
			const end = i < lines.length - 1 && line.endsWith("\r") ? "\r" : "";
			const own = end === "" ? line : line.slice(0, -1);
			const shown = own.replace(RIGHT_TO_LEFT.test(own) ? TURNED_LINE : LINE, (found, atWork) =>
				atWork === undefined ? escaped(found) : found,
			);
			return shown + end;
		})
		.join("\n");
}

function escaped(character: string): string {
	return Array.from(
		{ length: character.length },
		(_, i) => `\\u${character.charCodeAt(i).toString(16).padStart(4, "0")}`,
	).join("");
}
