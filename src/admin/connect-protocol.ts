import { z } from "zod";
import { CredentialDeliveryChoice } from "../definitions/credential-delivery.ts";

/** `heel connect cli`: the program heel runs for a CLI account, and where its credential goes. */
export const CliConnectSchema = z.strictObject({
  command: z.string().min(1).max(64),
  bin: z.string().min(1).max(4_096),
  egress: z.array(z.string().max(255)).max(32),
  credentialEnv: z.string().max(64).nullable(),
  /** Hosts heel's egress proxy adds the credential for; the CLI gets a placeholder. */
  credentialHosts: z.array(z.string().max(255)).max(32).optional(),
  credentialAuth: z.string().max(128).nullable().optional(),
  /** `env`: the CLI gets the credential itself, by the operator's choice. */
  credentialDelivery: CredentialDeliveryChoice.nullable().optional(),
});

/** `heel connect mcp --command`: a local MCP server heel starts in the sandbox. */
export const StdioConnectSchema = z.strictObject({
  command: z.string().min(1).max(4_096),
  args: z.array(z.string().max(4_096)).max(64),
  egress: z.array(z.string().max(255)).max(32),
  credentialEnv: z.string().max(64).nullable(),
  /** Hosts heel's egress proxy adds the credential for; the server gets a placeholder. */
  credentialHosts: z.array(z.string().max(255)).max(32).optional(),
  credentialAuth: z.string().max(128).nullable().optional(),
  /** `env`: the server gets the credential itself, by the operator's choice. */
  credentialDelivery: CredentialDeliveryChoice.nullable().optional(),
  mounts: z.array(z.string().max(4_096)).max(16),
});
