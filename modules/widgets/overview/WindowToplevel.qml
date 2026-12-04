import QtQuick
import Quickshell.Hyprland
import Quickshell.Wayland

QtObject {
    id: root

    property var windowData: null

    readonly property var toplevel: {
        const address = String(windowData?.address ?? "").toLowerCase();
        if (address.length > 0) {
            const hyprlandWindow = Hyprland.toplevels.values.find(window =>
                String(window.address ?? "").toLowerCase() === address
            );
            if (hyprlandWindow?.wayland)
                return hyprlandWindow.wayland;
        }

        const toplevels = ToplevelManager.toplevels.values;
        const appId = String(windowData?.class ?? "").toLowerCase();
        const title = String(windowData?.title ?? "");
        const appMatches = appId.length > 0
            ? toplevels.filter(window => String(window.appId ?? "").toLowerCase() === appId)
            : [];
        const appTitleMatch = title.length > 0
            ? appMatches.find(window => window.title === title)
            : null;
        if (appTitleMatch)
            return appTitleMatch;
        if (appMatches.length === 1)
            return appMatches[0];

        const titleMatches = title.length > 0
            ? toplevels.filter(window => window.title === title)
            : [];
        return titleMatches.length === 1 ? titleMatches[0] : null;
    }
}
