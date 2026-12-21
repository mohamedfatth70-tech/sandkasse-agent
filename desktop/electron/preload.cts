import { contextBridge, ipcRenderer } from "electron";

// The renderer gets exactly one capability: reading the API connection details.
contextBridge.exposeInMainWorld("sandkasse", {
  getConnection: (): Promise<{ baseUrl: string; token: string }> => ipcRenderer.invoke("sandkasse:connection"),
});
