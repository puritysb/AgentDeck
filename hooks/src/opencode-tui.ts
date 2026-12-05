// OpenCode 2 runs the observer in a shared service. Only its TUI process
// knows which conversation is currently displayed by this terminal.
export const openCodeTuiSource = `import { Plugin } from "@opencode/plugin/tui";
import { createServer } from "node:net";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default Plugin.define({
  id: "agentdeck-window",
  setup(context) {
    if (process.platform !== "darwin") return;
    const dir = join(tmpdir(), "ad-oc-" + process.getuid());
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const st = lstatSync(dir);
      if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077)) return;
    } catch { return; }
    const path = join(dir, process.pid + ".sock");
    const server = createServer(socket => {
      socket.on("error", () => socket.destroy());
      socket.setTimeout(500, () => socket.destroy());
      try {
        const route = context.ui.router.current();
        socket.end(route?.type === "session" && /^ses_[a-zA-Z0-9]{1,96}$/.test(route.sessionID) ? route.sessionID : "");
      } catch { socket.end(); }
    });
    server.maxConnections = 4;
    server.on("error", () => {});
    server.listen(path, () => {
      try { chmodSync(path, 0o600); } catch { server.close(); }
    });
    server.unref();
    return () => server.close();
  },
});
`;
