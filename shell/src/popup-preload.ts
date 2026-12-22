// The pop-up window's preload script, bundled as its own file (popup-preload.cjs). It runs in the
// page's sandboxed process before the page and gives it six functions and nothing else, on
// window.cleatPopup: fit(height), the height its sheet needs (D0056); leave(moves), the task has
// started and the sheet is letting go, the window moving with it unless `moves` is false (D0093);
// ownEscape(on), Esc closes a list in the page for now, not the window; keep(on), it holds
// a task not yet started, and is to be there as it is the next time; hide(), put it away; seen(), the
// titles of the windows on screen as it opened, the front one first (D0131; [] when the shell can't
// see them). The main process takes them only from the pop-up's own main frame on the runner's origin.
import { contextBridge, ipcRenderer } from "electron";
import { POPUP_ESCAPE, POPUP_FIT, POPUP_HIDE, POPUP_KEEP, POPUP_LEAVE, POPUP_SEEN } from "./popup";

contextBridge.exposeInMainWorld("cleatPopup", {
  fit: (height: unknown): void => {
    if (typeof height === "number" && Number.isFinite(height)) ipcRenderer.send(POPUP_FIT, height);
  },
  leave: (moves: unknown): void => ipcRenderer.send(POPUP_LEAVE, moves === true),
  ownEscape: (on: unknown): void => ipcRenderer.send(POPUP_ESCAPE, on === true),
  keep: (on: unknown): void => ipcRenderer.send(POPUP_KEEP, on === true),
  hide: (): void => ipcRenderer.send(POPUP_HIDE),
  seen: async (): Promise<string[]> => {
    const titles: unknown = await ipcRenderer.invoke(POPUP_SEEN);
    return Array.isArray(titles) ? titles.filter((t): t is string => typeof t === "string") : [];
  },
});
