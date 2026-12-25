pragma Singleton
pragma ComponentBehavior: Bound

// From https://github.com/caelestia-dots/shell with modifications.
// License: GPLv3

import Quickshell
import Quickshell.Io
import qs.modules.services
import QtQuick

/**
 * Brightness via axctl: native sysfs/DDC-CI, no external tools required.
 * The axctl daemon coalesces rapid writes per device and emits one
 * brightness.changed event per successful hardware apply.
 */
Singleton {
    id: root

    signal brightnessChanged(real value, var screen)

    property var devices: []
    readonly property list<BrightnessMonitor> monitors: Quickshell.screens.map(screen => monitorComp.createObject(root, {
            screen
        }))

    property bool syncBrightness: StateService.get("syncBrightness", false)

    property var suspendConnections: Connections {
        target: SuspendManager
        function onWakingUp() {
            // Re-list devices on wake with a delay
            devicesTimer.restart();
        }
    }

    onSyncBrightnessChanged: {
        if (StateService.initialized) {
            StateService.set("syncBrightness", syncBrightness);
        }
    }

    Connections {
        target: StateService
        function onStateLoaded() {
            root.syncBrightness = StateService.get("syncBrightness", false);
        }
    }

    Connections {
        target: AxctlBackend
        function onEventReceived(service, data) {
            if (service !== "brightness.changed" || !data || data.value === undefined || !data.monitor)
                return;
            const mon = root.monitors.find(m => m.deviceName === data.monitor || m.deviceKey === data.monitor);
            if (!mon)
                return;
            const value = Math.max(0, Math.min(1, data.value));
            if (Date.now() - mon.lastUserWriteAt < 1500 && Math.abs(value - mon.lastUserWriteValue) < 0.05)
                return;
            mon.brightness = value;
        }
    }

    function isInternalScreen(screen: ShellScreen): bool {
        if (!screen || !screen.name)
            return false;
        const lower = screen.name.toLowerCase();
        return lower.includes("edp") || lower.includes("lvds") || lower.includes("dsi");
    }

    function getMonitorForScreen(screen: ShellScreen): var {
        return monitors.find(m => m.screen === screen);
    }

    function increaseBrightness(): void {
        const focusedName = AxctlService.focusedMonitor.name;
        const monitor = monitors.find(m => focusedName === m.screen.name);
        if (monitor)
            monitor.setBrightness(monitor.brightness + 0.05);
    }

    function decreaseBrightness(): void {
        const focusedName = AxctlService.focusedMonitor.name;
        const monitor = monitors.find(m => focusedName === m.screen.name);
        if (monitor)
            monitor.setBrightness(monitor.brightness - 0.05);
    }

    function increaseAll(): void {
        for (let i = 0; i < monitors.length; i++) {
            const mon = monitors[i];
            if (mon && mon.ready)
                mon.setBrightness(mon.brightness + 0.05);
        }
    }

    function decreaseAll(): void {
        for (let i = 0; i < monitors.length; i++) {
            const mon = monitors[i];
            if (mon && mon.ready)
                mon.setBrightness(mon.brightness - 0.05);
        }
    }

    reloadableId: "brightness"

    onMonitorsChanged: {
        devices = [];
        // Debounce listing to avoid repeated RPCs during wake/screen changes
        devicesTimer.restart();
    }

    Component.onCompleted: {
        Qt.callLater(() => devicesTimer.restart());
    }

    Timer {
        id: devicesTimer
        interval: 1000
        repeat: false
        onTriggered: {
            if (SuspendManager.isSuspending)
                return;
            AxctlBackend.call("Brightness.List", {}, (result, error) => {
                if (error) {
                    console.warn("Brightness: failed to list devices:", error);
                    return;
                }
                root.devices = result || [];
            });
        }
    }

    component BrightnessMonitor: QtObject {
        id: monitor

        required property ShellScreen screen
        readonly property int monitorIndex: root.monitors.indexOf(this)
        readonly property bool isInternal: root.isInternalScreen(screen)
        // Devices are classified by name prefix, never by `kind`: names are
        // stable across axctl versions while kind values changed.
        readonly property var device: {
            const usedNames = [];
            for (let i = 0; i < monitorIndex; ++i) {
                const mon = root.monitors[i];
                if (mon && mon.deviceName && !usedNames.includes(mon.deviceName))
                    usedNames.push(mon.deviceName);
            }

            if (monitor.isInternal) {
                return root.devices.find(d => d && d.name && d.name.startsWith("backlight") && !usedNames.includes(d.name)) || null;
            }

            const candidates = root.devices.filter(d => d && d.name && d.name.startsWith("ddc-") && !usedNames.includes(d.name));
            if (candidates.length === 0)
                return null;

            const normalize = value => (value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
            const screenModel = normalize(screen && screen.model ? screen.model : "");
            if (screenModel) {
                for (let i = 0; i < candidates.length; ++i) {
                    const deviceModel = normalize(candidates[i].model);
                    if (deviceModel && (deviceModel === screenModel || deviceModel.includes(screenModel) || screenModel.includes(deviceModel)))
                        return candidates[i];
                }
            }

            return candidates[0];
        }
        readonly property string deviceName: monitor.device && monitor.device.name ? monitor.device.name : ""
        readonly property string deviceKey: monitor.device && monitor.device.key ? monitor.device.key : monitor.deviceName
        property real brightness
        property bool ready: false

        // Echo-skip state: ignore refreshes/events racing a recent user write.
        property real lastUserWriteValue: 0
        property int lastUserWriteAt: 0
        property int requestSerial: 0

        onBrightnessChanged: {
            if (monitor.ready) {
                root.brightnessChanged(monitor.brightness, monitor.screen);
            }
        }

        function initialize() {
            if (!monitor.deviceName) {
                monitor.ready = false;
                return;
            }
            const serial = ++monitor.requestSerial;
            const name = monitor.deviceName;
            const fallback = monitor.device ? monitor.device.brightness : undefined;
            AxctlBackend.call("Brightness.Get", {
                monitor: name
            }, (result, error) => {
                if (serial !== monitor.requestSerial)
                    return;
                if (!error && result && result.brightness !== undefined) {
                    monitor.brightness = Math.max(0, Math.min(1, result.brightness));
                    monitor.ready = true;
                    return;
                }
                if (error)
                    console.warn("Brightness: failed to get brightness for", name, ":", error);
                if (fallback !== undefined) {
                    monitor.brightness = Math.max(0, Math.min(1, fallback));
                    monitor.ready = true;
                }
            });
        }

        // Re-reads hardware brightness without flipping `ready` off, applying
        // echo-skip so a stale read cannot stomp an in-flight user write.
        function silentRefresh() {
            if (!monitor.deviceName)
                return;
            const serial = ++monitor.requestSerial;
            const name = monitor.deviceName;
            AxctlBackend.call("Brightness.Get", {
                monitor: name
            }, (result, error) => {
                if (serial !== monitor.requestSerial)
                    return;
                if (error || !result || result.brightness === undefined)
                    return;
                const newVal = Math.max(0, Math.min(1, result.brightness));
                if (Date.now() - monitor.lastUserWriteAt < 1500 && Math.abs(newVal - monitor.lastUserWriteValue) < 0.05)
                    return;
                monitor.ready = true;
                monitor.brightness = newVal;
            });
        }

        function setBrightness(value: real): void {
            value = Math.max(0.01, Math.min(1, value));
            monitor.brightness = value;
            monitor.lastUserWriteAt = Date.now();
            monitor.lastUserWriteValue = value;
            if (!monitor.deviceName)
                return;
            const name = monitor.deviceName;
            const written = monitor.brightness;
            // The axctl daemon coalesces rapid writes, so no local debounce.
            AxctlBackend.call("Brightness.Set", {
                monitor: name,
                value: written
            }, (_result, error) => {
                if (error)
                    console.warn("Brightness: failed to set brightness for", name, ":", error);
            });
        }

        Component.onCompleted: {
            initialize();
        }

        onDeviceNameChanged: {
            initialize();
        }
    }

    Component {
        id: monitorComp

        BrightnessMonitor {}
    }

    IpcHandler {
        target: "brightness"

        function increment() {
            onPressed: root.increaseBrightness();
        }

        function decrement() {
            onPressed: root.decreaseBrightness();
        }

        function set(value: real, monitorName: string) {
            if (!monitorName || monitorName === "") {
                // Set all monitors
                for (let i = 0; i < root.monitors.length; ++i) {
                    const mon = root.monitors[i];
                    if (mon && mon.ready) {
                        mon.setBrightness(value);
                    }
                }
            } else {
                // Set specific monitor
                const monitor = root.monitors.find(m => m.screen.name === monitorName);
                if (monitor && monitor.ready) {
                    monitor.setBrightness(value);
                } else {
                    console.warn("Monitor not found or not ready:", monitorName);
                }
            }
        }

        function adjust(delta: real, monitorName: string) {
            // Mirrors ControlSliderRow.onValueChanged: read the current
            // QML value, apply the step, clamp, and pass the ABSOLUTE target
            // to setBrightness — the same call signature the slider uses.
            // IPC doesn't know which bar the user is on, so bind keys affect
            // every ready monitor (parallels how global media keys affect
            // the default sink via wpctl).
            const targets = (monitorName && monitorName !== "")
                ? [root.monitors.find(m => m.screen.name === monitorName)].filter(x => x)
                : root.monitors;
            for (let i = 0; i < targets.length; ++i) {
                const mon = targets[i];
                if (!mon || !mon.ready) continue;
                const target = Math.max(0.01, Math.min(1, mon.brightness + delta));
                mon.setBrightness(target);
            }
        }

        // pull re-reads each monitor's actual brightness without flipping
        // `ready` so an active slider drag or held brightness key isn't
        // interrupted. Used after `ambxst brightness -r` so the OSD picks
        // up the restored values.
        function pull(monitorName: string) {
            if (monitorName && monitorName !== "") {
                const mon = root.monitors.find(m => m.screen.name === monitorName);
                if (mon) {
                    mon.silentRefresh();
                } else {
                    console.warn("Monitor not found for pull:", monitorName);
                }
                return;
            }
            for (let i = 0; i < root.monitors.length; ++i) {
                const mon = root.monitors[i];
                if (mon) mon.silentRefresh();
            }
        }
    }
}
