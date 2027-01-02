// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The settings a config can hold, read from the config schema, so that a host can draw them without knowing their keys. */

import { z } from "zod";
import { AkmConfigBaseSchema } from "./config-schema";
import { resolveSchemaAt, unwrap, wrapped } from "./config-walker";
import { settingNames } from "./schema/primitives";

export interface ConfigSetting {
  key: string;
  /** What the setting takes: `choice` one of `choices`, `list` texts, `json` a value of any other shape. */
  kind: "boolean" | "number" | "choice" | "text" | "list" | "json";
  choices?: string[];
  /** What a text, or each text of a list, is the name of. */
  names?: "bundle" | "connection" | "harness" | "rule";
  description?: string;
}

/** What the schema, or the one it wraps, says about a setting. */
function annotation(schema: z.ZodTypeAny): { description?: string; deprecated?: boolean } {
  const inner = wrapped(schema);
  return schema.meta() ?? (inner ? annotation(inner) : {});
}

function setting(key: string, schema: z.ZodTypeAny): ConfigSetting | undefined {
  const type = unwrap(schema);
  const { description } = annotation(schema);
  const of = (kind: ConfigSetting["kind"], more?: Partial<ConfigSetting>): ConfigSetting => ({
    key,
    kind,
    ...more,
    ...(description ? { description } : {}),
  });
  if (type instanceof z.ZodLiteral) return undefined;
  if (type instanceof z.ZodBoolean) return of("boolean");
  if (type instanceof z.ZodNumber) return of("number");
  if (type instanceof z.ZodEnum) return of("choice", { choices: type.options.map(String) });
  if (type instanceof z.ZodArray) {
    const element = unwrap(type.element as z.ZodTypeAny);
    const texts = element instanceof z.ZodUnion ? (element.options as z.ZodTypeAny[]) : [element];
    return texts.some((option) => unwrap(option) instanceof z.ZodString)
      ? of("list", settingNames.get(element))
      : of("json");
  }
  if (type instanceof z.ZodObject || type instanceof z.ZodRecord) return of("json");
  // What else there is takes text: a string, a number that may be `null`, a value akm does not define.
  return of("text", settingNames.get(type));
}

/** The setting at a key a config holds; `undefined` for one akm has no such setting for, or that is not the person's to set. */
export function settingAt(path: string[], config: Record<string, unknown>): ConfigSetting | undefined {
  const schema = resolveSchemaAt(path, config);
  const parent = resolveSchemaAt(path.slice(0, -1), config);
  if (!schema || !parent) return undefined;
  // An object at a key akm fixes is a section (`upgrade`); under a name a person chose it is a setting (`harnesses.claude`).
  if (unwrap(schema) instanceof z.ZodObject && !(unwrap(parent) instanceof z.ZodRecord)) return undefined;
  return setting(path.join("."), schema);
}

/** Every setting with a key of its own, but for the deprecated ones. What is under a name a person chose (a bundle's `path`) is not here. */
export function configSettings(): ConfigSetting[] {
  const found: ConfigSetting[] = [];
  const walk = (schema: z.ZodTypeAny, path: string[]) => {
    const type = unwrap(schema);
    if (annotation(schema).deprecated) return;
    if (type instanceof z.ZodObject) {
      for (const [key, field] of Object.entries(type.shape)) walk(field as z.ZodTypeAny, [...path, key]);
      return;
    }
    if (type instanceof z.ZodRecord && !(unwrap(type.valueType as z.ZodTypeAny) instanceof z.ZodUnknown)) return;
    const one = setting(path.join("."), schema);
    if (one) found.push(one);
  };
  walk(AkmConfigBaseSchema, []);
  return found;
}
