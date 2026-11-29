import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import type { ListenAddress } from "../config/schema.ts";

export type PlaneState = { state: "listening"; url: string } | { state: "refused"; reason: string };

type FetchCallback = Parameters<typeof getRequestListener>[0];

/** Pure: the URL a TCP listener answers on, with IPv6 hosts bracketed. */
export function listenerUrl(address: Pick<AddressInfo, "address" | "family" | "port">): string {
  if (address.family === "IPv6") return `http://[${address.address}]:${address.port}`;
  return `http://${address.address}:${address.port}`;
}

export function listenHttp(fetch: FetchCallback, address: ListenAddress): Promise<Server> {
  const server = createServer(getRequestListener(fetch));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(address.port, address.host, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

export function boundUrl(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("an HTTP listener has no TCP address after binding");
  }
  return listenerUrl(address);
}

export function closeHttp(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
    // Drop idle keep-alive connections, or close() waits for their timeout.
    server.closeAllConnections();
  });
}
