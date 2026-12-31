import { type ArkErrors, type } from "arktype";
import { validator } from "hono/validator";

// Checks a JSON body. The client posts only bodies that fit, so one that does
// not gets a 400 with no words.
export const json = <T>(check: (value: unknown) => T | ArkErrors) =>
	validator("json", (value, c) => {
		const body = check(value);
		return body instanceof type.errors ? c.json({}, 400) : body;
	});
