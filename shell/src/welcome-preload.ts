// The welcome window's preload script, bundled as its own file (welcome-preload.cjs). It runs in the
// page's sandboxed process before the page and gives it one function and nothing else:
// window.cleatWelcome.pickFolder(), the OS's folder dialog, answering { path } (as the runner sees it),
// { error } or null when the person closed it (D0079). The main process answers only the welcome
// window's own main frame on the runner's origin.
import { contextBridge, ipcRenderer } from "electron";
import { WELCOME_PICK } from "./welcome";

contextBridge.exposeInMainWorld("cleatWelcome", {
  pickFolder: (): Promise<{ path: string } | { error: string } | null> => ipcRenderer.invoke(WELCOME_PICK),
});
