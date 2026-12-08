// The CLI bundle aliases `@earendil-works/pi-ai` to this file. The tools only need
// `StringEnum`, and bundling the real package would drag in every model provider SDK.
import { Type } from "typebox";

export function StringEnum<const T extends readonly string[]>(
  values: T,
  options?: { description?: string; default?: T[number] },
) {
  return Type.Unsafe<T[number]>({
    type: "string",
    enum: values,
    ...(options?.description && { description: options.description }),
    ...(options?.default && { default: options.default }),
  });
}
