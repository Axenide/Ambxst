pragma Singleton
pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import qs.modules.services

Singleton {
    id: root

    property list<var> items: []
    property bool ready: false

    // Monotonic serial for loadItems(): tray events can fire overlapping
    // refreshes, and only the newest one may commit its result.
    property int loadSerial: 0

    Connections {
        target: AxctlBackend
        function onEventReceived(service, _data) {
            if (service === "tray.changed" || service === "tray.removed")
                root.loadItems();
        }
    }

    function call(method, params, callback) {
        AxctlBackend.call(method, params || {}, callback);
    }

    // Best available identity for pinning a tray item across app restarts.
    //
    // `id` and `service` are both the D-Bus *unique* name
    // (":1.36/StatusNotifierItem"): the bus hands out a new one on every
    // launch, so a pin keyed on it dies with the process. Mapping back to a
    // well-known name is not possible either — most SNI apps own none, and
    // the StatusNotifierWatcher only reports unique names. `objectPath` is
    // usually the generic "/StatusNotifierItem" and collides between apps.
    //
    // So this falls back to what the app publishes about itself, which is a
    // heuristic, not an identity:
    //   - values are not always permanent (a title can track state, e.g.
    //     openrgb's GPU mode; NetworkManager swaps iconName per connection);
    //   - values are not guaranteed unique (two apps may share an iconName).
    // A pin survives a restart for apps that keep these values stable; it is
    // best-effort for the rest, and every operation treats both candidates
    // (pinKeys) as equal.
    function pinKey(item) {
        if (!item) return "";
        return item.iconName || item.title || "";
    }

    // Every value a stored pin for this item may hold: a pin written before
    // an app started publishing an iconName holds its title, and vice versa.
    function pinKeys(item) {
        if (!item) return [];
        const keys = [];
        if (item.iconName) keys.push(item.iconName);
        if (item.title) keys.push(item.title);
        return keys;
    }

    function isPinned(item, pins) {
        const list = pins ?? [];
        return root.pinKeys(item).some(key => list.includes(key));
    }

    // Pins for the given items with every candidate dropped. Removing only
    // the dragged key would leave a legacy pin in place and the item hidden.
    function unpin(item, pins) {
        const keys = root.pinKeys(item);
        if (keys.length === 0) return pins ?? [];
        return (pins ?? []).filter(entry => !keys.includes(entry));
    }

    // The drop payload carries pinKey(item); map it back to the live item so
    // its other candidate can be restored too. Matches either candidate, not
    // just the preferred one: the payload is captured when the drag starts,
    // and an app that publishes an iconName in between would otherwise miss,
    // leaving the drop with no item and doing nothing.
    function itemForPin(key) {
        if (!key) return null;
        return root.items.find(entry => root.pinKeys(entry).includes(key)) || null;
    }

    function mapItem(item, paths) {
        return Object.assign({}, item, {
            iconPath: AxctlBackend.imageUrl(item.iconPath || (paths || {})[item.iconName] || ""),
            hasMenu: !!item.menu || item.itemIsMenu
        });
    }

    function loadItems(callback) {
        const serial = ++root.loadSerial;

        call("Tray.List", {}, (entries, error) => {
            if (serial !== root.loadSerial) return;
            if (error) {
                console.warn("AxctlSystemTray: failed to list tray items:", error);
                if (callback) callback([], error);
                return;
            }
            const names = [...new Set((entries || []).map(item => item.iconName).filter(Boolean))];
            call("Icon.ResolveMany", {names: names, size: 48, scale: 1}, (paths, iconError) => {
                if (serial !== root.loadSerial) return;
                if (iconError) console.warn("AxctlSystemTray: failed to resolve tray icons:", iconError);
                root.items = (entries || []).map(item => root.mapItem(item, paths));
                root.ready = true;
                if (callback) callback(root.items, "");
            });
        });
    }

    function activate(id, callback) {
        call("Tray.Activate", {id: id}, callback);
    }

    function secondaryActivate(id, callback) {
        call("Tray.SecondaryActivate", {id: id}, callback);
    }

    function contextMenu(id, x, y, callback) {
        call("Tray.ContextMenu", {id: id, x: x || 0, y: y || 0}, callback);
    }

    function scroll(id, delta, orientation) {
        call("Tray.Scroll", {id: id, delta: delta, orientation: orientation || "vertical"});
    }

    function loadMenu(id, callback) {
        call("Tray.Menu", {id: id}, (result, error) => {
            if (error) {
                if (callback) callback([], error);
                return;
            }
            const items = result?.items || [];
            const iconNames = [];
            const collect = nodes => {
                for (let i = 0; i < nodes.length; i++) {
                    if (nodes[i].iconName) iconNames.push(nodes[i].iconName);
                    collect(nodes[i].children || []);
                }
            };
            collect(items);
            const names = [...new Set(iconNames)];
            call("Icon.ResolveMany", {names: names, size: 32, scale: 1}, (paths, iconError) => {
                if (iconError) console.warn("AxctlSystemTray: failed to resolve menu icons:", iconError);
                const mapIcons = nodes => nodes.map(item => Object.assign({}, item, {
                    iconPath: AxctlBackend.imageUrl(item.iconData || (paths || {})[item.iconName] || (item.iconName ? "image://icon/" + item.iconName : "")),
                    children: mapIcons(item.children || [])
                }));
                if (callback) callback(mapIcons(items), "");
            });
        });
    }

    function menuEvent(id, menuId, event) {
        call("Tray.MenuEvent", {id: id, menuId: menuId, event: event || "clicked"});
    }

    Component.onCompleted: {
        root.loadItems();
    }
}
