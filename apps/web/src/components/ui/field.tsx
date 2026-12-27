import { cloneElement, type ReactElement, type ReactNode } from "react";
import { CodedText, Hint } from "../hint.tsx";

/** A form's text input. */
export const INPUT =
	"h-8 w-full rounded-sm border border-field bg-background px-2.5 text-sm outline-none transition-colors duration-100 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring/40 aria-invalid:border-destructive";

/** A labelled field, with its note, or the problem with what is typed and what to do. */
export function Field({
	id,
	label,
	problem,
	hint,
	note,
	children,
}: {
	id: string;
	label: string;
	problem: string | null;
	hint: string | null;
	note: ReactNode;
	children: ReactElement<{ "aria-invalid"?: boolean | undefined; "aria-describedby"?: string }>;
}): ReactElement {
	const described = `${id}-note`;
	return (
		<div className="flex flex-col gap-1.5" data-field={id.split("-").at(-1)}>
			<label htmlFor={id} className="font-medium text-sm">
				{label}
			</label>
			{cloneElement(children, {
				"aria-invalid": problem !== null || undefined,
				"aria-describedby": described,
			})}
			<div id={described} className="flex flex-col gap-0.5 text-xs empty:hidden">
				{problem === null ? (
					note === null ? null : (
						<p className="text-muted-foreground">{note}</p>
					)
				) : (
					<>
						<p role="alert" data-field-problem="" className="text-destructive">
							<CodedText text={problem} />
						</p>
						{hint === null ? null : <Hint text={hint} />}
					</>
				)}
			</div>
		</div>
	);
}
