import type { CredentialDeliveryChoice } from "../definitions/credential-delivery.ts";
import type { CredentialPayload } from "./credential.ts";

export interface ConnectInput {
  /** The platform heel runs on, for advice that differs there; defaults to this process's. */
  platform?: NodeJS.Platform;
  orgId: string;
  ownerId: string;
  provider: string;
  alias: string;
  credential?: CredentialPayload;
  /** For `mcp`: the upstream server's URL (a remote server). */
  url?: string;
  /** For `http`: the base URL, `--auth`, and the OpenAPI file's text. */
  http?: { baseUrl: string; auth: string; openapi: string };
  /** For `cli`: the command name, the binary heel runs, extra egress, and where the credential goes. */
  cli?: {
    command: string;
    bin: string;
    egress: string[];
    credentialEnv: string | null;
    /** Hosts heel's egress proxy adds the credential for; the CLI gets a placeholder. */
    credentialHosts?: string[] | undefined;
    /** `bearer` (the default), `basic` or `header:<Name>`. */
    credentialAuth?: string | null | undefined;
    /** `env` to give the CLI the credential itself (`--credential-delivery env`). */
    credentialDelivery?: CredentialDeliveryChoice | null | undefined;
  };
  /** For a remote `mcp` server that wants OAuth sign-in. */
  oauth?: boolean;
  /**
   * For a remote `mcp` server that signs in only apps registered ahead of
   * time: the OAuth client its owner registered there. Implies `oauth`. The
   * secret, if any, is sealed in the vault, never stored in settings.
   */
  oauthClient?: { clientId: string; clientSecret?: string | undefined };
  /** For a remote `mcp` server an agent asked for: contacted only on public https hosts. */
  publicOnly?: boolean;
  /** For `mcp`: a local server heel starts in the sandbox, instead of a URL. */
  stdio?: {
    command: string;
    args: string[];
    egress: string[];
    credentialEnv: string | null;
    /** Hosts heel's egress proxy adds the credential for; the server gets a placeholder. */
    credentialHosts?: string[] | undefined;
    /** `bearer` (the default), `basic` or `header:<Name>`. */
    credentialAuth?: string | null | undefined;
    /** `env` to give the server the credential itself (`--credential-delivery env`). */
    credentialDelivery?: CredentialDeliveryChoice | null | undefined;
    mounts: string[];
  };
}
