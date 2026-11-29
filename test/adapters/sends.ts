import { oneRule } from "../helpers/pipeline.ts";

export const SEND = { action: "email.send", recipients: ["bob@vendor.com"] };
export const ALLOW_SENDS = oneRule("{ action: email.send }");
