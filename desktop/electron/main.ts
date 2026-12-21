import { app, BrowserWindow, ipcMain, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../../src/server/main.js";

const here = path.dirname(fileURLToPath(import.meta.url));
let connection: { baseUrl: string; token: string } | null = null;

async function boot(): Promise<void> {
  // Embedded API: loopback only, random per-launch bearer token held in the main process.
  const { token, config } = await startServer({ ...process.env, SANDKASSE_API_TOKEN: undefined });
  connection = { baseUrl: `http://127.0.0.1:${config.port}`, token };

  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: "#0f1117",
    title: "Sandkasse",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  // Lock navigation: the renderer may only ever show our bundled UI.
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  const dev = process.env.SANDKASSE_UI_DEV;
  if (dev) await win.loadURL(dev);
  else await win.loadFile(path.join(here, "..", "..", "..", "dist-ui", "index.html"));
}

ipcMain.handle("sandkasse:connection", (event) => {
  // Only our own window's top frame may obtain the token.
  if (!connection || event.senderFrame?.parent) throw new Error("unavailable");
  return connection;
});

app.whenReady().then(boot).catch((e) => {
  console.error(e);
  app.exit(1);
});
app.on("window-all-closed", () => app.quit());
