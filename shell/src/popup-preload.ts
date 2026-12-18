// The pop-up window's preload script, bundled as its own file (popup-preload.cjs). It runs in the
// page's sandboxed process before the page and gives it three functions and nothing else, on
// window.cleatPopup: fit(height), the height its sheet needs (D0056); leave(moves), the task has
// started and the sheet is letting go, the window moving with it unless `moves` is false (D0093);
// ownEscape(on), Esc closes a list in the page for now, not the window. The main process takes them
// only from the pop-up's own main frame on the runner's origin.
import { contextBridge, ipcRenderer } from "electron";
import { POPUP_ESCAPE, POPUP_FIT, POPUP_LEAVE } from "./popup";

contextBridge.exposeInMainWorld("cleatPopup", {
  fit: (height: unknown): void => {
    if (typeof height === "number" && Number.isFinite(height)) ipcRenderer.send(POPUP_FIT, height);
  },
  leave: (moves: unknown): void => ipcRenderer.send(POPUP_LEAVE, moves === true),
  ownEscape: (on: unknown): void => ipcRenderer.send(POPUP_ESCAPE, on === true),
});
