// The dock window's preload script, bundled as its own file (dock-preload.cjs). It runs in the
// page's sandboxed process before the page, and gives the page two functions and nothing else:
// window.cleatDock.setState(state, wings), onChat(callback), which the shell calls to grow the
// island into the chat (the tray's "Open chat", a link to the chat view: D0042), and
// onChatKey(callback), for the chat's hotkey (D0046), which the page takes as "into the chat, or out
// of it". The main process decides whether to take a setState; onChat hands the page a session id or
// null, onChatKey nothing at all. onPlugin(callback) hands it a plugin's id when that plugin's hotkey
// is pressed (D0057). onAway(callback), with nothing, when the pop-up opens: the page puts an open
// dock or chat away, so it does not cover the pop-up.
import { contextBridge, ipcRenderer } from "electron";
import { DOCK_AWAY_CHANNEL, DOCK_CHANNEL, DOCK_CHAT_CHANNEL, DOCK_CHAT_KEY_CHANNEL, DOCK_PLUGIN_CHANNEL } from "./dock";

contextBridge.exposeInMainWorld("cleatDock", {
  setState: (state: unknown, wings?: unknown): void => {
    ipcRenderer.send(DOCK_CHANNEL, state, wings === true);
  },
  onChat: (callback: unknown): void => {
    if (typeof callback !== "function") return;
    ipcRenderer.on(DOCK_CHAT_CHANNEL, (_event, session: unknown) => {
      callback(typeof session === "string" && session ? session : null);
    });
  },
  onChatKey: (callback: unknown): void => {
    if (typeof callback !== "function") return;
    ipcRenderer.on(DOCK_CHAT_KEY_CHANNEL, () => callback());
  },
  onPlugin: (callback: unknown): void => {
    if (typeof callback !== "function") return;
    ipcRenderer.on(DOCK_PLUGIN_CHANNEL, (_event, id: unknown) => {
      if (typeof id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(id)) callback(id);
    });
  },
  onAway: (callback: unknown): void => {
    if (typeof callback !== "function") return;
    ipcRenderer.on(DOCK_AWAY_CHANNEL, () => callback());
  },
});
