pragma Singleton
pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import qs.modules.services

Singleton {
    id: root

    property list<var> applications: []
    property bool applicationsReady: false
    property var iconPaths: ({})
    property var pendingApplicationCallbacks: []
    property bool applicationLoadInFlight: false
    property bool applicationReloadPending: false
    property int requestSerial: 0
    property int subscriptionHandle: -1

    signal eventReceived(string service, var data)

    function call(method, params, callback) {
        BackendService.call("axctl.call", {
            method: method,
            params: params || {}
        }, callback);
    }

    function imageUrl(path) {
        if (!path) return "";
        const value = String(path);
        return value.startsWith("/") ? "file://" + value : value;
    }

    function mergeIconPaths(paths) {
        const normalized = {};
        for (const name in paths || {})
            normalized[name] = root.imageUrl(paths[name]);
        root.iconPaths = Object.assign({}, root.iconPaths, normalized);
    }

    Timer {
        id: applicationReloadTimer
        interval: 1000
        onTriggered: root.loadApplications()
    }

    function loadApplications(callback) {
        if (callback) root.pendingApplicationCallbacks.push(callback);
        if (root.applicationLoadInFlight) {
            root.applicationReloadPending = true;
            return;
        }
        root.beginApplicationLoad();
    }

    function beginApplicationLoad() {
        root.applicationLoadInFlight = true;
        call("Application.Top", {limit: 0}, (entries, error) => {
            if (error) {
                console.warn("AxctlBackend: failed to list applications:", error);
                root.finishApplicationLoad([], error);
                return;
            }
            const names = [...new Set((entries || []).map(entry => entry.icon).filter(icon => !!icon))];
            call("Icon.ResolveMany", {
                names: names,
                size: 48,
                scale: 1
            }, (paths, iconError) => {
                if (iconError) console.warn("AxctlBackend: failed to resolve application icons:", iconError);
                root.mergeIconPaths(paths);
                const mapped = (entries || []).map(entry => root.mapApplication(entry));
                root.applications = mapped;
                root.applicationsReady = true;
                root.finishApplicationLoad(mapped, "");
            });
        });
    }

    function finishApplicationLoad(apps, error) {
        root.applicationLoadInFlight = false;
        const callbacks = root.pendingApplicationCallbacks;
        root.pendingApplicationCallbacks = [];
        for (let i = 0; i < callbacks.length; i++) {
            try {
                callbacks[i](apps, error);
            } catch (e) {
                console.warn("AxctlBackend: application load callback failed:", e);
            }
        }
        if (root.applicationReloadPending) {
            root.applicationReloadPending = false;
            if (!applicationReloadTimer.running) applicationReloadTimer.start();
        }
    }

    function searchApplications(query, callback) {
        const serial = ++root.requestSerial;
        call("Application.Search", {
            query: query,
            limit: 10
        }, (entries, error) => {
            if (serial !== root.requestSerial) return;
            if (error) {
                console.warn("AxctlBackend: application search failed:", error);
                if (callback) callback([], error);
                return;
            }
            const names = [...new Set((entries || []).map(entry => entry.icon).filter(icon => !!icon))];
            call("Icon.ResolveMany", {names: names, size: 48, scale: 1}, (paths, iconError) => {
                if (serial !== root.requestSerial) return;
                if (iconError) console.warn("AxctlBackend: failed to resolve search icons:", iconError);
                root.mergeIconPaths(paths);
                if (callback) callback((entries || []).map(entry => root.mapApplication(entry)), "");
            });
        });
    }

    function mapApplication(entry) {
        const icon = entry.icon || "application-x-executable";
        return Object.assign({}, entry, {
            icon: icon,
            iconPath: root.imageUrl(root.iconPaths[icon] || entry.iconPath) || "image://icon/" + icon,
            comment: entry.comment || "",
            categories: entry.categories || [],
            execString: entry.exec || "",
            runInTerminal: entry.terminal === true,
            execute: function () { root.launchApplication(entry.id); }
        });
    }

    function resolveIcon(name, size, callback) {
        if (!name) {
            if (callback) callback("");
            return;
        }
        if (Object.prototype.hasOwnProperty.call(root.iconPaths, name)) {
            if (callback) callback(root.iconPaths[name] || "");
            return;
        }
        call("Icon.Resolve", {name: name, size: size || 48, scale: 1}, (result, error) => {
            if (error) {
                if (callback) callback("");
                return;
            }
            const path = root.imageUrl(result?.path || "");
            root.iconPaths[name] = path;
            root.iconPaths = Object.assign({}, root.iconPaths);
            if (callback) callback(path);
        });
    }

    function launchApplication(id, actionId, uris, callback) {
        call("Application.Launch", {
            id: id,
            actionId: actionId || "",
            uris: uris || []
        }, (result, error) => {
            if (error) console.warn("AxctlBackend: application launch failed:", error);
            else root.loadApplications();
            if (callback) callback(result, error);
        });
    }

    Component.onCompleted: {
        subscriptionHandle = BackendService.addSubscription(["axctl"], (service, data) => {
            if (service === "applications.changed" && !applicationReloadTimer.running)
                applicationReloadTimer.start();
            root.eventReceived(service, data);
        });
        Qt.callLater(() => root.loadApplications());
    }

    Component.onDestruction: {
        if (subscriptionHandle >= 0) BackendService.removeSubscription(subscriptionHandle);
    }
}
