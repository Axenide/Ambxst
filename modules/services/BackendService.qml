import QtQuick
import Quickshell
import Quickshell.Io

pragma Singleton

// BackendService bridges QML to the ambxst Go daemon over a Unix socket.
// Protocol: line-delimited JSON-RPC (see backend/pkg/ipc).
// - reqSocket: shared request/response socket, id -> callback map.
// - Subscriptions: one dedicated Socket per consumer group; each sends
//   {"id":1,"method":"subscribe","params":{"services":[...]}} on connect
//   and streams {"id":1,"result":{"service":"x","data":...}} lines.
//
// Usage:
//   const handle = BackendService.addSubscription(["systemmonitor"], (service, data) => {...});
//   BackendService.setSubscriptionActive(handle, false); // pause polling
//   BackendService.removeSubscription(handle);
//
// Lifecycle: the daemon is launched by `ambxst` itself, not by this
// singleton. If the socket is missing we just keep retrying the
// connection — the user is expected to run `ambxst` (or autostart it)
// before the shell starts.
Singleton {
    id: root

    readonly property string socketPath: (Quickshell.env("XDG_RUNTIME_DIR") || "/tmp") + "/ambxst.sock"

    property bool connected: false

    // ---- request machinery ----
    property var pending: ({})
    property int nextId: 1

    // ---- subscriptions: keyed by integer handle ----
    property var subscriptions: ({})
    property int nextSubId: 1

    Timer {
        id: probeTimer
        interval: 500
        running: true
        repeat: true
        onTriggered: root.tryConnect()
    }

    // TEMP DEBUG PROBE: per-session timing log under /tmp (remove after diagnosis).
    property string debugLogPath: "/tmp/opencode/notif-debug/session-" + Qt.formatDateTime(new Date(), "yyyyMMdd-hhmmss") + ".log"

    function dbg(msg) {
        const line = Qt.formatDateTime(new Date(), "hh:mm:ss.zzz") + " " + String(msg).replace(/'/g, "?");
        Quickshell.execDetached(["/bin/sh", "-c", "mkdir -p /tmp/opencode/notif-debug && printf '%s\\n' '" + line + "' >> '" + debugLogPath + "'"]);
    }

    // If the socket isn't connected yet, queue the request and drain it
    // once connected — otherwise requests fired during startup are
    // silently dropped ("device not open").
    property var pendingQueue: []

    function _drainQueue() {
        if (!root.socketAvailable) return;
        if (root.pendingQueue.length > 0) root.dbg("drain queue n=" + root.pendingQueue.length);
        while (root.pendingQueue.length > 0) {
            const item = root.pendingQueue.shift();
            if (item.callback !== undefined) root.pending[item.id] = item.callback;
            reqSocket.write(item.msg + "\n");
            reqSocket.flush();
        }
    }

    function call(method, params, callback) {
        if (!params) params = {};
        const id = root.nextId++;
        const msg = JSON.stringify({id, method, params});
        if (callback !== undefined) root.pending[id] = callback;
        if (root.socketAvailable) {
            reqSocket.write(msg + "\n");
            reqSocket.flush();
            root._drainQueue();
        } else {
            root.dbg("queue " + method);
            root.pendingQueue.push({id, msg, callback});
        }
    }

    function notify(method, params) {
        if (!params) params = {};
        root.call(method, params, undefined);
    }

    function tryConnect() {
        if (root.socketAvailable) return;
        reqSocket.connected = true;
        if (reqSocket.connected) {
            root.socketAvailable = true;
            root._drainQueue();
        }
        const keys = Object.keys(root.subscriptions);
        for (let i = 0; i < keys.length; i++) {
            const sub = root.subscriptions[keys[i]];
            if (sub && sub.active && sub.ok) sub.socket.connected = true;
        }
    }

    property bool socketAvailable: false
    onSocketAvailableChanged: {
        root.dbg("socketAvailable=" + socketAvailable);
        if (!socketAvailable) probeTimer.running = true;
    }

    // Connect on the spot instead of waiting for probeTimer's first tick;
    // early requests are queued until the socket is up either way.
    Component.onCompleted: tryConnect()

    // Adds a subscription. Returns an integer handle.
    function addSubscription(services, callback) {
        const key = root.nextSubId++;
        const obj = subSocketFactory.createObject(root, {services: services, callback: callback});
        root.subscriptions[key] = {socket: obj, active: true, ok: true};
        if (root.socketAvailable) Qt.callLater(() => { if (root.subscriptions[key] && root.subscriptions[key].ok) obj.connected = true; });
        return key;
    }

    function setSubscriptionActive(key, active) {
        const sub = root.subscriptions[key];
        if (!sub || !sub.ok) return;
        sub.active = active;
        if (active) {
            if (!root.socketAvailable) {
                probeTimer.running = true;
                return;
            }
            sub.socket.connected = true;
        } else {
            sub.socket.connected = false;
        }
    }

    function removeSubscription(key) {
        const sub = root.subscriptions[key];
        if (!sub || !sub.ok) return;
        sub.ok = false;
        sub.socket.connected = false;
        sub.socket.destroy();
        delete root.subscriptions[key];
    }

    // Per-consumer subscription socket. Sends the subscribe request on every
    // connect and forwards matching ServiceEvents to the registered callback.
    Component {
        id: subSocketFactory
        Socket {
            id: sub
            property var services: []
            property var callback: null

            path: root.socketPath
            connected: false

            parser: SplitParser {
                onRead: (data) => {
                    if (!data) return;
                    try {
                        const msg = JSON.parse(data);
                        const ev = msg.result;
                        if (ev && ev.service && sub.callback) {
                            sub.callback(ev.service, ev.data);
                        }
                    } catch (e) {
                        console.warn("BackendService: failed to parse event:", e);
                    }
                }
            }

            onConnectionStateChanged: {
                root.dbg("subSocket connected=" + sub.connected);
                if (sub.connected) {
                    sub.write(JSON.stringify({id: 1, method: "subscribe", params: {services: sub.services}}) + "\n");
                    sub.flush();
                }
            }

            onError: (error) => {
                console.warn("BackendService: subscription socket error", error);
                root.dbg("subSocket error " + error);
                root.onSocketDown();
            }
        }
    }

    // Shared request/response socket.
    Socket {
        id: reqSocket
        path: root.socketPath
        connected: false

        parser: SplitParser {
            onRead: (data) => {
                if (!data) return;
                try {
                    const msg = JSON.parse(data);
                    if (typeof msg.id === "number" && msg.id !== 0) {
                        const cb = root.pending[msg.id];
                        delete root.pending[msg.id];
                        if (cb) cb(msg.result, msg.error);
                    }
                } catch (e) {
                    console.warn("BackendService: failed to parse response:", e);
                }
            }
        }

        onError: (error) => {
            console.warn("BackendService: request socket error", error);
            root.onSocketDown();
        }

        onConnectionStateChanged: {
            root.dbg("reqSocket connected=" + reqSocket.connected);
            root.socketAvailable = reqSocket.connected;
            if (reqSocket.connected) {
                root._drainQueue();
            } else {
                root.onSocketDown();
            }
        }
    }

    function onSocketDown() {
        socketAvailable = false;
        probeTimer.running = true;
    }
}
