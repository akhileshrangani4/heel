import { z } from "zod";
import { condition, nonEmpty, textOf } from "./schema-base.ts";

/**
 * Provider fields, set by built-in definitions only: Linear, Notion, Stripe and
 * Slack ids, each typed so a wrong value is a load error.
 */

/** A Linear team key, compared upper-case as Linear shows it (`eng` and `ENG` are one team). */
export const TeamCondition = textOf(
  z
    .string()
    .regex(/^[A-Za-z0-9]{1,10}$/, "expected a Linear team key like ENG")
    .transform((k) => k.toUpperCase()),
  "a Linear team key",
  "TeamCondition",
);
const UUID = /^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/;
/** A UUID, with or without dashes, as heel compares it: dashed and lower-case. */
const dashedUuid = (id: string) => {
  const hex = id.replaceAll("-", "").toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
/** A Linear project id (the UUID, not the slug in its URL). */
export const ProjectCondition = textOf(
  z
    .string()
    .regex(UUID, "expected a Linear project id (a UUID), not its URL slug")
    .transform(dashedUuid),
  "a Linear project id",
  "ProjectCondition",
);
/** A Notion page or database id, with or without dashes, or `workspace`. */
export const ParentCondition = textOf(
  z
    .string()
    .regex(
      new RegExp(`(?:${UUID.source})|(?:^workspace$)`),
      "expected a Notion page or database id, or workspace",
    )
    .transform((id) => {
      if (id === "workspace") return id;
      return dashedUuid(id);
    }),
  "a Notion page or database id",
  "ParentCondition",
);
export const CustomerCondition = textOf(
  z.string().regex(/^cus_[A-Za-z0-9]{6,64}$/, "expected a Stripe customer id like cus_..."),
  "a Stripe customer id",
  "CustomerCondition",
);
export const ChannelCondition = textOf(
  z.string().regex(/^[CDG][A-Z0-9]{2,30}$/, "expected a Slack channel id like C0123ABCD"),
  "a Slack channel id",
  "ChannelCondition",
);
export const CurrencyCondition = textOf(
  z.string().regex(/^[a-z]{3}$/, "expected a lower-case three-letter currency code like usd"),
  "a currency code",
  "CurrencyCondition",
);
export const AmountCondition = condition(
  z.number(),
  z.strictObject({
    equals: z.number().optional(),
    one_of: nonEmpty(z.number()).optional(),
    max: z.number().optional(),
  }),
  "a number",
).meta({ id: "AmountCondition" });
