import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";

const rpc = createMessageConnection(
  new StreamMessageReader(process.stdin),
  new StreamMessageWriter(process.stdout)
);
rpc.onRequest("initialize", () => ({ capabilities: { textDocumentSync: 1 } }));
rpc.onRequest("shutdown", () => null);
rpc.onNotification("exit", () => process.exit(0));
rpc.onRequest("textDocument/hover", () => process.exit(23));

function publish({ textDocument, contentChanges }) {
  const text = contentChanges?.[0].text ?? textDocument.text;
  const diagnostics = text.split("\n").flatMap((line, index) =>
    line === "broken"
      ? [
          {
            range: { start: { line: index, character: 0 }, end: { line: index, character: 6 } },
            severity: 1,
            message: "Invalid expression",
            source: "fixture",
          },
        ]
      : []
  );
  // Match VS Code's Windows URI serialization and use equivalent percent encoding on POSIX.
  const uri = textDocument.uri
    .replace(/\/([A-Z]):\//, (_, drive) => `/${drive.toLowerCase()}%3A/`)
    .replace("example", "%65xample");
  return rpc.sendNotification("textDocument/publishDiagnostics", {
    uri,
    version: textDocument.version,
    diagnostics,
  });
}
rpc.onNotification("textDocument/didOpen", publish);
rpc.onNotification("textDocument/didChange", publish);
rpc.listen();
