/**
 * Where things live inside the sandbox: heel's own directories, the egress
 * relay and its socket, and the CA bundle a sandbox with credential hosts
 * trusts.
 */
export const SANDBOX_HOME = "/heel/home";
export const SANDBOX_RUN = "/heel/run";
export const SANDBOX_TMP = "/tmp";
export const SANDBOX_RELAY = "/heel/relay.ts";
export const SANDBOX_EGRESS_SOCKET = `${SANDBOX_RUN}/egress.sock`;
/** The CA bundle a sandbox with credential hosts trusts. */
export const SANDBOX_CA_FILE = "ca.pem";
export const SANDBOX_CA_PATH = `${SANDBOX_RUN}/${SANDBOX_CA_FILE}`;
/** Where common TLS stacks read a CA bundle from: OpenSSL and Go, Node, Python requests, curl, git. */
export const TRUST_ENV = [
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
] as const;
/** The relay's loopback port inside the sandbox's own network namespace. */
export const RELAY_PORT = 3128;
