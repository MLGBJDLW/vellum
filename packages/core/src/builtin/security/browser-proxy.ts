import { createServer, type OutgoingHttpHeaders, request } from "node:http";
import { connect, type Socket } from "node:net";
import { validateUrlWithDNS } from "./url-validator.js";

/** Bind every browser connection, including redirects and subresources, to an approved address.
 * CONNECT tunnels leave TLS negotiation, cookies and origin policy entirely in Chromium.
 */
export async function startBrowserProxy(): Promise<{ server: string; close(): void }> {
  const sockets = new Set<Socket>();
  const server = createServer(async (incoming, outgoing) => {
    try {
      const target = await validateUrlWithDNS(incoming.url ?? "");
      const address = target.resolvedIPs[0];
      if (!target.valid || !address || target.url.protocol !== "http:") throw new Error("Blocked");
      if (outgoing.destroyed) return;
      const headers: OutgoingHttpHeaders = { ...incoming.headers, host: target.url.host };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      const upstream = request(
        {
          hostname: address,
          port: target.url.port || 80,
          method: incoming.method,
          path: target.url.pathname + target.url.search,
          headers,
          agent: false,
        },
        (response) => {
          outgoing.writeHead(response.statusCode ?? 502, response.headers);
          response.on("error", () => outgoing.destroy());
          response.pipe(outgoing);
        }
      );
      upstream.on("error", () => outgoing.destroy());
      outgoing.on("close", () => upstream.destroy());
      incoming.pipe(upstream);
    } catch {
      outgoing.writeHead(403).end();
    }
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("connect", async (incoming, client, head) => {
    try {
      const authority = incoming.url ?? "";
      if (!/^(?:[\w.-]+|\[[0-9a-f:]+\]):\d+$/i.test(authority))
        throw new Error("Invalid authority");
      const target = await validateUrlWithDNS(`https://${authority}/`);
      const address = target.resolvedIPs[0];
      if (!target.valid || !address) throw new Error("Blocked");
      if (client.destroyed) return;
      const upstream = connect(Number(target.url.port || 443), address);
      client.on("error", () => upstream.destroy());
      client.on("close", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
      upstream.on("close", () => client.destroy());
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
    } catch {
      client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Browser proxy failed to bind");
  return {
    server: `http://127.0.0.1:${address.port}`,
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
